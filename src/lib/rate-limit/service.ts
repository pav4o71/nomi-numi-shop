/**
 * Postgres fixed-window rate limiter (docs/CRM.md §8.3, D-13).
 * Server-only: never import from a client component.
 *
 * - Keys are HMAC values (`hmacHex`); raw IP or email is never stored or bound
 *   as a `key_hash` parameter.
 * - O-9: the client-IP source is undecided. Only an explicit `key: null` on an
 *   `ip` scope is skipped. A blank string, or a null key on any other kind,
 *   throws (fail closed): session, email, customer and global buckets are
 *   never skipped.
 * - Consumers import only from `@/lib/rate-limit` (index); the `*At` variants
 *   here carry test-only hooks.
 */

import { sql } from "drizzle-orm";

import type { AppDb } from "@/db/types";
import { assertHashSecretConfigured, hmacHex } from "@/lib/hmac";
import { ApiError } from "@/lib/http/api-error";
import { normalizeIpKey } from "@/lib/rate-limit/ip";
import {
  MAX_WINDOW_SECONDS,
  RATE_LIMIT_POLICIES,
  type RateLimitScope,
} from "@/lib/rate-limit/scopes";

/**
 * `AppDb` that rejects an open transaction at compile time. `AppTx` is
 * structurally assignable to `AppDb` (`PgTransaction extends PgDatabase`), so a
 * plain `AppDb` parameter would NOT stop callers passing `tx`. A transaction
 * has a `rollback()` method; the runtime handle does not, so `rollback?: never`
 * excludes transactions while accepting `getRuntimeDb()`. A runtime guard
 * repeats the check.
 */
export type RateLimitDb = AppDb & { rollback?: never };

export type RateLimitCheck = {
  scope: RateLimitScope;
  /** Raw identifier (IP, email, session id, customer id, endpoint name); `null` = unknown. */
  key: string | null;
  /** Per-call override; positive integer. The window always comes from the scope policy. */
  limit?: number;
};

/** Test-only hooks. */
export type RateLimitTestOptions = {
  /** Fixed clock. Default is SQL `now()`. */
  now?: Date;
  /** Randomness for the cleanup sweep. Default `Math.random`. */
  random?: () => number;
};

export type RateLimitResult = {
  /** Number of buckets incremented (skipped IP checks are not counted). */
  checked: number;
  skipped: number;
};

export const RATE_LIMITED_MESSAGE = "Too many requests. Try again later.";
export const CLEANUP_PROBABILITY = 0.01;
export const CLEANUP_BATCH_MAX = 500;
const TX_MESSAGE = "Rate limiter must not run inside a transaction";

type Prepared = { scope: RateLimitScope; keyHash: string; limit: number; windowSeconds: number };

function assertPositiveInt(name: string, value: number, max?: number): void {
  if (!Number.isInteger(value) || value < 1 || (max !== undefined && value > max)) {
    throw new Error(`Invalid rate-limit ${name}`);
  }
}

function assertNotTransaction(db: unknown): void {
  if (typeof (db as { rollback?: unknown }).rollback === "function") {
    throw new Error(TX_MESSAGE);
  }
}

function nowExpr(now: Date | undefined) {
  return now ? sql`${now.toISOString()}::timestamptz` : sql`now()`;
}

function normalizeKey(kind: string, key: string): string {
  const trimmed = key.trim();
  if (trimmed === "") throw new Error("Rate-limit key is required for this scope");
  if (kind === "ip") return normalizeIpKey(trimmed);
  return kind === "email" ? trimmed.toLowerCase() : trimmed;
}

function prepare(checks: readonly RateLimitCheck[]): { prepared: Prepared[]; skipped: number } {
  const prepared: Prepared[] = [];
  let skipped = 0;
  for (const check of checks) {
    if (!Object.hasOwn(RATE_LIMIT_POLICIES, check.scope)) {
      throw new Error("Unknown rate-limit scope");
    }
    const policy = RATE_LIMIT_POLICIES[check.scope];
    const limit = check.limit ?? policy.limit;
    assertPositiveInt("limit", limit);
    assertPositiveInt("windowSeconds", policy.windowSeconds, MAX_WINDOW_SECONDS);

    if (check.key === null) {
      if (policy.keyKind === "ip") {
        skipped += 1;
        continue;
      }
      throw new Error("Rate-limit key is required for this scope");
    }
    const normalized = normalizeKey(policy.keyKind, check.key);
    prepared.push({
      scope: check.scope,
      keyHash: hmacHex(`rate_limit_${check.scope}`, normalized),
      limit,
      windowSeconds: policy.windowSeconds,
    });
  }
  return { prepared, skipped };
}

/**
 * Increment buckets in the given order and throw `ApiError("RATE_LIMITED")` at
 * the first bucket over its limit; later buckets are not incremented or
 * created (the rejecting bucket has already counted the attempt). List coarse
 * buckets (`public_global`, IP) first. Every attempt is counted, including
 * rejected ones.
 *
 * Validation and hashing of all checks happen before any SQL. If `checks` is
 * non-empty the hash secret is validated first, even when every check is
 * skipped. Only an explicit `key: null` on an `ip` scope is skipped (O-9);
 * blank keys and null keys on other kinds throw. Keys are HMAC values: raw IP
 * or email is never stored.
 *
 * TRANSACTIONS: call this on the runtime DB handle BEFORE and OUTSIDE any
 * business transaction, so a rejected or rolled-back operation still counts its
 * attempt. It accepts `RateLimitDb` (`AppDb` minus transactions), not
 * `AppExecutor`, and throws at runtime if given a transaction. Never call
 * `getRuntimeDb()` inside a transaction (D-06, `max: 1` pool deadlock).
 *
 * Increment and hmac-secret failures propagate (fail closed). Cleanup failures
 * are swallowed and never change the result.
 */
export async function enforceRateLimits(
  db: RateLimitDb,
  checks: readonly RateLimitCheck[],
): Promise<RateLimitResult> {
  return enforceRateLimitsAt(db, checks);
}

/** Tests only: `enforceRateLimits` with an injectable clock and randomness. */
export async function enforceRateLimitsAt(
  db: RateLimitDb,
  checks: readonly RateLimitCheck[],
  options: RateLimitTestOptions = {},
): Promise<RateLimitResult> {
  assertNotTransaction(db);
  if (checks.length > 0) assertHashSecretConfigured();
  const { prepared, skipped } = prepare(checks);
  if (prepared.length === 0) return { checked: 0, skipped };

  const now = nowExpr(options.now);
  let retryAfterSeconds: number | null = null;
  for (const item of prepared) {
    const window = sql`make_interval(secs => ${item.windowSeconds})`;
    const start = sql`date_bin(${window}, ${now}, timestamptz 'epoch')`;
    const rows = await db.execute<{ hits: number; retry_after: number }>(sql`
      INSERT INTO rate_limit_buckets (scope, key_hash, window_start, hits, expires_at)
      VALUES (${item.scope}, ${item.keyHash}, ${start}, 1, ${start} + ${window})
      ON CONFLICT (scope, key_hash, window_start)
      DO UPDATE SET hits = rate_limit_buckets.hits + 1
      RETURNING hits, ceil(extract(epoch from (expires_at - ${now})))::int AS retry_after
    `);
    const row = rows[0];
    if (!row) throw new Error("Rate-limit increment returned no row");
    if (Number(row.hits) > item.limit) {
      retryAfterSeconds = Math.max(1, Number(row.retry_after));
      break;
    }
  }

  if ((options.random ?? Math.random)() < CLEANUP_PROBABILITY) {
    try {
      await deleteExpiredRateLimitBucketsAt(db, { now: options.now });
    } catch {
      console.error("Rate-limit bucket cleanup failed");
    }
  }

  if (retryAfterSeconds !== null) {
    throw new ApiError("RATE_LIMITED", RATE_LIMITED_MESSAGE, { retryAfterSeconds });
  }
  return { checked: prepared.length, skipped };
}

/**
 * Delete at most `limit` (default and max 500) rows with `expires_at < now()`,
 * oldest first, via a PK-keyed subquery. Returns the deleted count. Must not
 * run inside a transaction.
 */
export async function deleteExpiredRateLimitBuckets(
  db: RateLimitDb,
  options: { limit?: number } = {},
): Promise<number> {
  return deleteExpiredRateLimitBucketsAt(db, { limit: options.limit });
}

/** Tests only: cleanup with an injectable clock. */
export async function deleteExpiredRateLimitBucketsAt(
  db: RateLimitDb,
  options: { limit?: number; now?: Date } = {},
): Promise<number> {
  assertNotTransaction(db);
  const limit = options.limit ?? CLEANUP_BATCH_MAX;
  assertPositiveInt("cleanup limit", limit, CLEANUP_BATCH_MAX);
  const now = nowExpr(options.now);
  const rows = await db.execute(sql`
    DELETE FROM rate_limit_buckets
    WHERE (scope, key_hash, window_start) IN (
      SELECT scope, key_hash, window_start FROM rate_limit_buckets
      WHERE expires_at < ${now}
      ORDER BY expires_at
      LIMIT ${limit}
    )
    RETURNING 1
  `);
  return rows.length;
}
