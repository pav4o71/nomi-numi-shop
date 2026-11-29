/**
 * Postgres fixed-window rate limiter (docs/CRM.md §8.3, D-13).
 * Server-only: never import from a client component.
 *
 * - Keys are HMAC values (`hmacHex`); raw IP or email is never stored or bound
 *   as a `key_hash` parameter.
 * - O-9: the client-IP source is undecided. A `null` key is allowed only for
 *   `ip` scopes and that check is skipped. For every other key kind a `null`
 *   key throws (fail closed): session, email, customer and global buckets are
 *   never skipped.
 */

import { sql } from "drizzle-orm";

import type { AppDb } from "@/db/types";
import { ApiError } from "@/lib/http";
import { hmacHex } from "@/lib/hmac";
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
 * excludes transactions while accepting `getRuntimeDb()`.
 */
export type RateLimitDb = AppDb & { rollback?: never };

export type RateLimitCheck = {
  scope: RateLimitScope;
  /** Raw identifier (IP, email, session id, customer id, endpoint name) or null if unknown. */
  key: string | null;
  /** Per-call override; positive integer. */
  limit?: number;
  /** Per-call override; integer in [1, 86400]. */
  windowSeconds?: number;
};

export type RateLimitOptions = {
  /** Tests only: fixed clock. Default is SQL `now()`. */
  now?: Date;
  /** Injectable randomness for the cleanup sweep. Default `Math.random`. */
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

type Prepared = { scope: RateLimitScope; keyHash: string; limit: number; windowSeconds: number };

function normalizeKey(kind: string, key: string): string {
  const trimmed = key.trim();
  return kind === "email" ? trimmed.toLowerCase() : trimmed;
}

function assertPositiveInt(name: string, value: number, max?: number): void {
  if (!Number.isInteger(value) || value < 1 || (max !== undefined && value > max)) {
    throw new Error(`Invalid rate-limit ${name}`);
  }
}

function nowExpr(now: Date | undefined) {
  return now ? sql`${now.toISOString()}::timestamptz` : sql`now()`;
}

function prepare(checks: readonly RateLimitCheck[]): { prepared: Prepared[]; skipped: number } {
  const prepared: Prepared[] = [];
  let skipped = 0;
  for (const check of checks) {
    const policy = RATE_LIMIT_POLICIES[check.scope];
    if (!policy) throw new Error("Unknown rate-limit scope");
    const limit = check.limit ?? policy.limit;
    const windowSeconds = check.windowSeconds ?? policy.windowSeconds;
    assertPositiveInt("limit", limit);
    assertPositiveInt("windowSeconds", windowSeconds, MAX_WINDOW_SECONDS);

    const normalized = check.key === null ? "" : normalizeKey(policy.keyKind, check.key);
    if (normalized === "") {
      if (policy.keyKind === "ip") {
        skipped += 1;
        continue;
      }
      throw new Error("Rate-limit key is required for this scope");
    }
    prepared.push({
      scope: check.scope,
      keyHash: hmacHex(`rate_limit_${check.scope}`, normalized),
      limit,
      windowSeconds,
    });
  }
  return { prepared, skipped };
}

/**
 * Increment every non-skipped bucket, then throw `ApiError("RATE_LIMITED")`
 * if any exceeded its limit. Every attempt is counted, including rejected ones.
 *
 * TRANSACTIONS: call this on the runtime DB handle BEFORE and OUTSIDE any
 * business transaction, so a rejected or rolled-back operation still counts its
 * attempt. It accepts `RateLimitDb` (`AppDb` minus transactions), not
 * `AppExecutor`: passing a transaction does not typecheck. Never call `getRuntimeDb()` inside a transaction (D-06,
 * `max: 1` pool deadlock).
 *
 * Increment and hmac-secret failures propagate (fail closed). Cleanup failures
 * are swallowed and never change the result.
 */
export async function enforceRateLimits(
  db: RateLimitDb,
  checks: readonly RateLimitCheck[],
  options: RateLimitOptions = {},
): Promise<RateLimitResult> {
  const { prepared, skipped } = prepare(checks);
  if (prepared.length === 0) return { checked: 0, skipped };

  const now = nowExpr(options.now);
  let exceeded = false;
  let retryAfterSeconds = 1;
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
      exceeded = true;
      retryAfterSeconds = Math.max(retryAfterSeconds, Number(row.retry_after));
    }
  }

  if ((options.random ?? Math.random)() < CLEANUP_PROBABILITY) {
    try {
      await deleteExpiredRateLimitBuckets(db, { now: options.now });
    } catch {
      console.error("Rate-limit bucket cleanup failed");
    }
  }

  if (exceeded) {
    throw new ApiError("RATE_LIMITED", RATE_LIMITED_MESSAGE, { retryAfterSeconds });
  }
  return { checked: prepared.length, skipped };
}

/**
 * Delete at most `limit` (default and max 500) rows with `expires_at < now`,
 * oldest first, via a PK-keyed subquery. Returns the deleted count.
 */
export async function deleteExpiredRateLimitBuckets(
  db: RateLimitDb,
  options: { limit?: number; now?: Date } = {},
): Promise<number> {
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
