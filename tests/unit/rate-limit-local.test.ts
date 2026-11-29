/**
 * TEST-database coverage of the CRM F3 rate-limit foundation
 * (docs/CRM.md §8.3): atomic counting under concurrency, limit boundary and
 * Retry-After, window rollover, skip-IP, bounded cleanup, hashed keys, DB
 * constraints, fail-closed secret handling and rollback independence.
 * Excluded from portable `pnpm test:ci` by the `-local` suffix.
 *
 * A fixed bucket-aligned clock (`options.now`) is used everywhere so no test
 * depends on real window boundaries.
 */
import { createHash } from "node:crypto";

import { asc, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import * as schema from "@/db/schema";
import { rateLimitBuckets } from "@/db/schema";
import { HashSecretValidationError, hmacHex } from "@/lib/hmac";
import { ApiError, apiErrorResponse } from "@/lib/http";
import {
  RATE_LIMIT_POLICIES,
  deleteExpiredRateLimitBuckets,
  enforceRateLimits,
  type RateLimitDb,
  type RateLimitScope,
} from "@/lib/rate-limit";
import { deleteExpiredRateLimitBucketsAt, enforceRateLimitsAt } from "@/lib/rate-limit/service";
import {
  EXPECTED_ROOT,
  PROTECTED_HOST_PORT,
  loadValidatedCredentials,
} from "../../scripts/drizzle-credentials.mjs";
import { resetTestDatabase } from "../support/test-db-cleanup";

const credentials = loadValidatedCredentials("test");

const FAKE_SECRET = "local-test-fake-hash-secret-0123456789abcdef0123";
// 2030-01-01T00:00:00Z is divisible by 60, 600, 3600 and 86400 seconds.
const T0 = new Date("2030-01-01T00:00:00.000Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const HEX64 = /^[0-9a-f]{64}$/;

function connect(max: number) {
  return postgres({
    host: credentials.host,
    port: credentials.port,
    database: credentials.database,
    username: credentials.user,
    password: credentials.password,
    max,
    idle_timeout: 5,
    connect_timeout: 10,
    prepare: false,
    onnotice: () => {},
  });
}

function fakeHash(i: number): string {
  return createHash("sha256").update(`rate-limit-local-${i}`).digest("hex");
}

/** Postgres constraint name from a (possibly drizzle-wrapped) error. */
async function violatedConstraint(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
  } catch (error) {
    let current: unknown = error;
    for (let depth = 0; depth < 5 && current; depth += 1) {
      const name = (current as { constraint_name?: string }).constraint_name;
      if (name) return name;
      current = (current as { cause?: unknown }).cause;
    }
    throw error;
  }
  throw new Error("expected the statement to be rejected");
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to reject");
}

describe("CRM F3 rate-limit foundation against TEST database", () => {
  let sql: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;

  beforeAll(async () => {
    expect(EXPECTED_ROOT).toBe("/home/pav4o71/Projects/nomi-numi-shop");
    expect(credentials.database).toBe("nomi_numi_shop_test");
    expect(credentials.port).toBe(55433);
    expect(String(credentials.port)).not.toBe(PROTECTED_HOST_PORT);

    sql = connect(4);
    const identity = await sql`
      SELECT current_database() AS database_name, current_user AS database_user
    `;
    expect(identity[0]?.database_name).toBe("nomi_numi_shop_test");
    expect(identity[0]?.database_user).toBe("nomi_numi_test");
    db = drizzle(sql, { schema });
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await resetTestDatabase(sql);
    await sql.end({ timeout: 5 });
  });

  beforeEach(async () => {
    vi.stubEnv("NOMI_HASH_SECRET", FAKE_SECRET);
    await resetTestDatabase(sql);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const allRows = () =>
    db
      .select()
      .from(rateLimitBuckets)
      .orderBy(asc(rateLimitBuckets.scope), asc(rateLimitBuckets.windowStart));

  async function insertExpired(count: number, startIndex: number, now: Date) {
    await db.insert(rateLimitBuckets).values(
      Array.from({ length: count }, (_, n) => {
        const i = startIndex + n;
        const expiresAt = new Date(now.getTime() - (i + 1) * 1000 - 3_600_000);
        return {
          scope: "cleanup_test",
          keyHash: fakeHash(i),
          windowStart: new Date(expiresAt.getTime() - 60_000),
          hits: 1,
          expiresAt,
        };
      }),
    );
  }

  describe("atomic counting", () => {
    it("counts N parallel hits exactly and enforces the limit under concurrency", async () => {
      const wide = connect(12);
      try {
        const wideDb = drizzle(wide, { schema });

        await Promise.all(
          Array.from({ length: 25 }, () =>
            enforceRateLimitsAt(
              wideDb,
              [{ scope: "contact_email", key: "parallel@nomi-numi.test", limit: 1000 }],
              { now: T0, random: () => 0.5 },
            ),
          ),
        );
        const rows = await allRows();
        expect(rows).toHaveLength(1);
        expect(rows[0]?.hits).toBe(25);

        const settled = await Promise.allSettled(
          Array.from({ length: 12 }, () =>
            enforceRateLimitsAt(
              wideDb,
              [{ scope: "contact_email", key: "limited@nomi-numi.test", limit: 5 }],
              { now: T0, random: () => 0.5 },
            ),
          ),
        );
        const fulfilled = settled.filter((r) => r.status === "fulfilled");
        const rejected = settled.filter((r): r is PromiseRejectedResult => r.status === "rejected");
        expect(fulfilled).toHaveLength(5);
        expect(rejected).toHaveLength(7);
        for (const r of rejected) {
          expect(r.reason).toBeInstanceOf(ApiError);
          expect((r.reason as ApiError).code).toBe("RATE_LIMITED");
        }
        const limited = (await allRows()).find(
          (row) => row.keyHash === hmacHex("rate_limit_contact_email", "limited@nomi-numi.test"),
        );
        expect(limited?.hits).toBe(12); // rejected attempts are counted too
      } finally {
        await wide.end({ timeout: 5 });
      }
    });
  });

  describe("limit boundary and Retry-After", () => {
    it("allows exactly the limit, then throws RATE_LIMITED with a precise Retry-After", async () => {
      const email = "boundary@nomi-numi.test";
      const now = at(100);
      const call = () =>
        enforceRateLimitsAt(db, [{ scope: "contact_email", key: email }], {
          now,
          random: () => 0.5,
        });
      expect(RATE_LIMIT_POLICIES.contact_email).toMatchObject({ limit: 3, windowSeconds: 3600 });

      for (let n = 1; n <= 3; n += 1) {
        await expect(call()).resolves.toEqual({ checked: 1, skipped: 0 });
      }
      const error = await rejection(call());
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("RATE_LIMITED");
      expect((error as ApiError).retryAfterSeconds).toBe(3500);

      const response = apiErrorResponse(error);
      expect(response?.status).toBe(429);
      expect(response?.headers.get("Retry-After")).toBe("3500");
      const body = JSON.stringify(await response?.json());
      expect(body).not.toContain(email);
      expect(body).not.toContain("contact_email");
      expect(body).not.toMatch(/\b3\b/);
      expect(body).not.toContain("3600");
    });
  });

  describe("window rollover", () => {
    it("starts a new bucket when the window elapses", async () => {
      const check = [{ scope: "contact_email", key: "roll@nomi-numi.test" }] as const;
      const opts = (now: Date) => ({ now, random: () => 0.5 });

      for (let n = 0; n < 3; n += 1) await enforceRateLimitsAt(db, check, opts(T0));
      await expect(enforceRateLimitsAt(db, check, opts(T0))).rejects.toMatchObject({
        code: "RATE_LIMITED",
      });

      await expect(enforceRateLimitsAt(db, check, opts(at(3600)))).resolves.toEqual({
        checked: 1,
        skipped: 0,
      });

      const rows = await allRows();
      expect(rows).toHaveLength(2);
      expect(new Set(rows.map((r) => r.windowStart.getTime())).size).toBe(2);
      expect(rows.map((r) => r.hits)).toEqual([4, 1]);
      for (const row of rows) {
        expect(row.expiresAt.getTime()).toBe(row.windowStart.getTime() + 3600 * 1000);
      }
      expect(rows[0]?.windowStart.getTime()).toBe(T0.getTime());
      expect(rows[1]?.windowStart.getTime()).toBe(at(3600).getTime());
    });
  });

  describe("skip-IP and fail-closed keys", () => {
    const opts = { now: T0, random: () => 0.5 };

    it("writes nothing for a null ip key", async () => {
      await expect(
        enforceRateLimitsAt(db, [{ scope: "contact_ip", key: null }], opts),
      ).resolves.toEqual({ checked: 0, skipped: 1 });
      expect(await allRows()).toHaveLength(0);
    });

    it("writes only the email row for a mixed call", async () => {
      await expect(
        enforceRateLimitsAt(
          db,
          [
            { scope: "contact_ip", key: null },
            { scope: "contact_email", key: "a@b.test" },
          ],
          opts,
        ),
      ).resolves.toEqual({ checked: 1, skipped: 1 });
      const rows = await allRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.scope).toBe("contact_email");
    });

    it.each(["", "   ", "\t\n"])(
      "throws for a blank ip key %j and writes no row",
      async (blank) => {
        await expect(
          enforceRateLimitsAt(db, [{ scope: "coupon_ip", key: blank }], opts),
        ).rejects.toThrow("Rate-limit key is required for this scope");
        expect(await allRows()).toHaveLength(0);
      },
    );

    it("shares one bucket for an IPv4 and its IPv4-mapped IPv6 form", async () => {
      await enforceRateLimitsAt(db, [{ scope: "contact_ip", key: "203.0.113.7" }], opts);
      await enforceRateLimitsAt(db, [{ scope: "contact_ip", key: "::ffff:203.0.113.7" }], opts);
      const rows = await allRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.hits).toBe(2);
      expect(rows[0]?.keyHash).toBe(hmacHex("rate_limit_contact_ip", "203.0.113.7"));
    });

    it("buckets IPv6 per /64", async () => {
      await enforceRateLimitsAt(db, [{ scope: "contact_ip", key: "2001:db8:1:2::1" }], opts);
      await enforceRateLimitsAt(db, [{ scope: "contact_ip", key: "2001:db8:1:2:ffff::9" }], opts);
      let rows = await allRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.hits).toBe(2);
      expect(rows[0]?.keyHash).toBe(hmacHex("rate_limit_contact_ip", "2001:0db8:0001:0002::/64"));

      await enforceRateLimitsAt(db, [{ scope: "contact_ip", key: "2001:db8:1:3::1" }], opts);
      rows = await allRows();
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.hits).sort()).toEqual([1, 2]);
    });

    it.each(["not-an-ip", "999.1.1.1", "1.2.3", "2001:db8::zz"])(
      "throws for the invalid ip %j and writes no row",
      async (bad) => {
        await expect(
          enforceRateLimitsAt(db, [{ scope: "contact_ip", key: bad }], opts),
        ).rejects.toThrow("Invalid IP address for rate-limit key");
        expect(await allRows()).toHaveLength(0);
      },
    );

    it.each<RateLimitScope>([
      "coupon_session",
      "review_customer",
      "contact_email",
      "public_global",
    ])("throws for a null %s key and writes no row, even beside a valid check", async (scope) => {
      await expect(enforceRateLimitsAt(db, [{ scope, key: null }], opts)).rejects.toThrow();
      await expect(
        enforceRateLimitsAt(
          db,
          [
            { scope: "newsletter_email", key: "valid@nomi-numi.test" },
            { scope, key: null },
          ],
          opts,
        ),
      ).rejects.toThrow();
      await expect(enforceRateLimitsAt(db, [{ scope, key: "   " }], opts)).rejects.toThrow();
      expect(await allRows()).toHaveLength(0);
    });
  });

  describe("stop at the first exceeded bucket", () => {
    const opts = { now: T0, random: () => 0.5 };
    const emailHash = (email: string) => hmacHex("rate_limit_contact_email", email);

    it("does not increment or create later buckets once one is exceeded", async () => {
      const global = [{ scope: "public_global", key: "ep", limit: 1 }] as const;
      await enforceRateLimitsAt(db, global, opts);
      await expect(enforceRateLimitsAt(db, global, opts)).rejects.toMatchObject({
        code: "RATE_LIMITED",
      });

      await expect(
        enforceRateLimitsAt(
          db,
          [...global, { scope: "contact_email", key: "new@nomi-numi.test" }],
          opts,
        ),
      ).rejects.toMatchObject({ code: "RATE_LIMITED" });

      const rows = await allRows();
      expect(rows.filter((r) => r.scope === "contact_email")).toHaveLength(0);
      expect(rows.find((r) => r.scope === "public_global")?.hits).toBe(3);
    });

    it("increments both buckets when the first passes and the second exceeds", async () => {
      const email = "second@nomi-numi.test";
      await enforceRateLimitsAt(db, [{ scope: "contact_email", key: email, limit: 1 }], opts);

      const error = await rejection(
        enforceRateLimitsAt(
          db,
          [
            { scope: "public_global", key: "fresh", limit: 5 },
            { scope: "contact_email", key: email, limit: 1 },
          ],
          opts,
        ),
      );
      expect(error).toMatchObject({ code: "RATE_LIMITED" });
      const rows = await allRows();
      expect(rows.find((r) => r.scope === "public_global")?.hits).toBe(1);
      expect(rows.find((r) => r.keyHash === emailHash(email))?.hits).toBe(2);
    });
  });

  describe("bounded cleanup", () => {
    it("deletes at most 500 expired rows per call and never unexpired ones", async () => {
      await insertExpired(600, 0, T0);
      await db.insert(rateLimitBuckets).values(
        Array.from({ length: 50 }, (_, n) => ({
          scope: "cleanup_test",
          keyHash: fakeHash(10_000 + n),
          windowStart: at(-60),
          hits: 1,
          expiresAt: at(3600 + n),
        })),
      );
      const counts = async () => {
        const rows = await allRows();
        const expired = rows.filter((r) => r.expiresAt.getTime() < T0.getTime());
        return {
          expired: expired.length,
          unexpired: rows.length - expired.length,
          expired_rows: expired,
        };
      };

      expect(await deleteExpiredRateLimitBucketsAt(db, { now: T0 })).toBe(500);
      const afterFirst = await counts();
      expect(afterFirst).toMatchObject({ expired: 100, unexpired: 50 });
      // oldest first: the survivors are the 100 most recently expired (i = 0..99)
      expect(new Set(afterFirst.expired_rows.map((r) => r.keyHash))).toEqual(
        new Set(Array.from({ length: 100 }, (_, i) => fakeHash(i))),
      );

      expect(await deleteExpiredRateLimitBucketsAt(db, { now: T0 })).toBe(100);
      expect(await counts()).toMatchObject({ expired: 0, unexpired: 50 });
      expect(await deleteExpiredRateLimitBucketsAt(db, { now: T0 })).toBe(0);
      expect(await counts()).toMatchObject({ expired: 0, unexpired: 50 });
    });

    it("honours a smaller explicit limit and rejects out-of-range limits", async () => {
      await insertExpired(10, 0, T0);
      expect(await deleteExpiredRateLimitBucketsAt(db, { now: T0, limit: 4 })).toBe(4);
      await expect(deleteExpiredRateLimitBucketsAt(db, { now: T0, limit: 501 })).rejects.toThrow();
      await expect(deleteExpiredRateLimitBucketsAt(db, { now: T0, limit: 0 })).rejects.toThrow();
      expect(await allRows()).toHaveLength(6);
    });

    it("does not delete a row expiring exactly at now", async () => {
      await db.insert(rateLimitBuckets).values({
        scope: "cleanup_test",
        keyHash: fakeHash(1),
        windowStart: at(-60),
        hits: 1,
        expiresAt: T0,
      });
      expect(await deleteExpiredRateLimitBucketsAt(db, { now: T0 })).toBe(0);
    });

    it("sweeps from enforceRateLimitsAt only when random() < 0.01", async () => {
      await insertExpired(5, 0, T0);
      const check = [{ scope: "contact_email", key: "sweep@nomi-numi.test" }] as const;
      const expiredCount = async () =>
        (await allRows()).filter((r) => r.scope === "cleanup_test").length;

      await enforceRateLimitsAt(db, check, { now: T0, random: () => 0.5 });
      expect(await expiredCount()).toBe(5);
      await enforceRateLimitsAt(db, check, { now: T0, random: () => 0.01 });
      expect(await expiredCount()).toBe(5);

      await enforceRateLimitsAt(db, check, { now: T0, random: () => 0 });
      expect(await expiredCount()).toBe(0);
      // the live bucket survived the sweep
      expect((await allRows()).filter((r) => r.scope === "contact_email")[0]?.hits).toBe(3);
    });
  });

  describe("no raw values in keys", () => {
    it("stores only namespaced HMAC hashes of normalized keys", async () => {
      const opts = { now: T0, random: () => 0.5 };
      await enforceRateLimitsAt(
        db,
        [
          { scope: "contact_email", key: "  Shopper@Nomi-Numi.TEST " },
          { scope: "contact_ip", key: "203.0.113.7" },
          { scope: "coupon_ip", key: "203.0.113.7" },
        ],
        opts,
      );
      const rows = await allRows();
      expect(rows).toHaveLength(3);
      for (const row of rows) {
        expect(row.keyHash).toMatch(HEX64);
        expect(row.keyHash.toLowerCase()).not.toContain("shopper");
        expect(row.keyHash).not.toContain("203.0.113.7");
      }

      const byScope = (scope: string) => rows.find((r) => r.scope === scope);
      expect(byScope("contact_email")?.keyHash).toBe(
        hmacHex("rate_limit_contact_email", "shopper@nomi-numi.test"),
      );
      expect(byScope("contact_ip")?.keyHash).toBe(hmacHex("rate_limit_contact_ip", "203.0.113.7"));
      expect(byScope("coupon_ip")?.keyHash).toBe(hmacHex("rate_limit_coupon_ip", "203.0.113.7"));
      expect(byScope("contact_ip")?.keyHash).not.toBe(byScope("coupon_ip")?.keyHash);

      await enforceRateLimitsAt(
        db,
        [{ scope: "contact_email", key: "SHOPPER@nomi-numi.test" }],
        opts,
      );
      const emailRows = (await allRows()).filter((r) => r.scope === "contact_email");
      expect(emailRows).toHaveLength(1);
      expect(emailRows[0]?.hits).toBe(2);
    });
  });

  describe("database constraints", () => {
    const valid = () => ({
      scope: "constraint_test",
      keyHash: fakeHash(1),
      windowStart: T0,
      hits: 1,
      expiresAt: at(60),
    });

    it("accepts a valid direct insert", async () => {
      await db.insert(rateLimitBuckets).values(valid());
      expect(await allRows()).toHaveLength(1);
    });

    it("rejects a raw email key_hash", async () => {
      expect(
        await violatedConstraint(
          db.insert(rateLimitBuckets).values({ ...valid(), keyHash: "shopper@nomi-numi.test" }),
        ),
      ).toBe("rate_limit_buckets_key_hash_format_chk");
    });

    it("rejects an uppercase-hex key_hash", async () => {
      expect(
        await violatedConstraint(
          db.insert(rateLimitBuckets).values({ ...valid(), keyHash: fakeHash(1).toUpperCase() }),
        ),
      ).toBe("rate_limit_buckets_key_hash_format_chk");
    });

    it("rejects a malformed scope", async () => {
      expect(
        await violatedConstraint(
          db.insert(rateLimitBuckets).values({ ...valid(), scope: "Bad-Scope" }),
        ),
      ).toBe("rate_limit_buckets_scope_format_chk");
    });

    it("rejects hits below 1", async () => {
      expect(
        await violatedConstraint(db.insert(rateLimitBuckets).values({ ...valid(), hits: 0 })),
      ).toBe("rate_limit_buckets_hits_chk");
    });

    it("rejects a duplicate primary key", async () => {
      await db.insert(rateLimitBuckets).values(valid());
      expect(await violatedConstraint(db.insert(rateLimitBuckets).values(valid()))).toBe(
        "rate_limit_buckets_pkey",
      );
    });
  });

  describe("fail closed on the hash secret", () => {
    const checks = [{ scope: "contact_email", key: "secret@nomi-numi.test" }] as const;

    it.each<[string, string | undefined]>([
      ["unset", undefined],
      ["short", "short"],
      ["placeholder", "REPLACE_ME_WITH_A_GENERATED_SECRET_0123456789"],
      ["whitespace-containing", "abc def ghijklmnopqrstuvwxyz0123456789"],
      ["too weak", "a".repeat(40)],
    ])("refuses to enforce and writes nothing when the secret is %s", async (_label, secret) => {
      vi.stubEnv("NOMI_HASH_SECRET", secret);
      await expect(
        enforceRateLimitsAt(db, checks, { now: T0, random: () => 0.5 }),
      ).rejects.toBeInstanceOf(HashSecretValidationError);
      expect(await allRows()).toHaveLength(0);

      // The secret is validated first, even when every check would be skipped.
      await expect(
        enforceRateLimitsAt(db, [{ scope: "contact_ip", key: null }], { now: T0 }),
      ).rejects.toBeInstanceOf(HashSecretValidationError);
      expect(await allRows()).toHaveLength(0);

      // An empty check list never reads the env.
      await expect(enforceRateLimitsAt(db, [], { now: T0 })).resolves.toEqual({
        checked: 0,
        skipped: 0,
      });
    });
  });

  describe("transactions", () => {
    it("keeps the counted attempt when a later business transaction rolls back", async () => {
      await enforceRateLimitsAt(db, [{ scope: "contact_email", key: "tx@nomi-numi.test" }], {
        now: T0,
        random: () => 0.5,
      });

      await expect(
        db.transaction(async (tx) => {
          await tx.insert(rateLimitBuckets).values({
            scope: "rolled_back",
            keyHash: fakeHash(7),
            windowStart: T0,
            hits: 1,
            expiresAt: at(60),
          });
          throw new Error("business failure");
        }),
      ).rejects.toThrow("business failure");

      const rows = await allRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ scope: "contact_email", hits: 1 });
      expect(
        await db.select().from(rateLimitBuckets).where(eq(rateLimitBuckets.scope, "rolled_back")),
      ).toHaveLength(0);
    });

    it("refuses to run inside a real transaction and writes nothing", async () => {
      await db.transaction(async (tx) => {
        const handle = tx as unknown as RateLimitDb;
        await expect(
          enforceRateLimits(handle, [{ scope: "contact_email", key: "tx@nomi-numi.test" }]),
        ).rejects.toThrow("Rate limiter must not run inside a transaction");
        await expect(deleteExpiredRateLimitBuckets(handle)).rejects.toThrow(
          "Rate limiter must not run inside a transaction",
        );
        await expect(
          enforceRateLimitsAt(handle, [{ scope: "contact_email", key: "tx@nomi-numi.test" }], {
            now: T0,
          }),
        ).rejects.toThrow("Rate limiter must not run inside a transaction");
      });
      expect(await allRows()).toHaveLength(0);
    });
  });

  describe("per-call overrides and default windows", () => {
    it("honours a limit override", async () => {
      const check = [{ scope: "public_global", key: "override-endpoint", limit: 2 }] as const;
      const opts = { now: at(125), random: () => 0.5 };
      await enforceRateLimitsAt(db, check, opts);
      await enforceRateLimitsAt(db, check, opts);
      await expect(enforceRateLimitsAt(db, check, opts)).rejects.toMatchObject({
        code: "RATE_LIMITED",
      });
      expect((await allRows())[0]?.hits).toBe(3);
    });

    it.each([
      ["limit 0", { limit: 0 }],
      ["negative limit", { limit: -1 }],
      ["fractional limit", { limit: 1.5 }],
    ])("rejects %s before writing", async (_label, override) => {
      await expect(
        enforceRateLimitsAt(
          db,
          [{ scope: "contact_email", key: "x@nomi-numi.test", ...override }],
          { now: T0 },
        ),
      ).rejects.toThrow();
      expect(await allRows()).toHaveLength(0);
    });

    it("bins window_start to the scope's default window (coupon_session, 600 s)", async () => {
      expect(RATE_LIMIT_POLICIES.coupon_session.windowSeconds).toBe(600);
      await enforceRateLimitsAt(db, [{ scope: "coupon_session", key: "sess-1" }], {
        now: at(725),
        random: () => 0.5,
      });
      const rows = await allRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.windowStart.getTime()).toBe(at(600).getTime());
      expect(rows[0]?.expiresAt.getTime()).toBe(at(1200).getTime());
    });
  });

  describe("production clock path (no injected clock)", () => {
    it("uses the database clock for window and expiry", async () => {
      const email = "clock@nomi-numi.test";
      // Timestamps stay as text and are compared in SQL: no JS date parsing.
      const dbNow = async () => (await sql<{ t: string }[]>`SELECT now()::text AS t`)[0]!.t;
      const read = (t0: string, t1: string) =>
        sql<
          {
            hits: number;
            starts_before_t1: boolean;
            ends_after_t0: boolean;
            span_seconds: number;
          }[]
        >`
          SELECT hits,
                 (window_start <= ${t1}::timestamptz) AS starts_before_t1,
                 (expires_at > ${t0}::timestamptz) AS ends_after_t0,
                 extract(epoch from (expires_at - window_start))::int AS span_seconds
          FROM rate_limit_buckets ORDER BY window_start
        `;

      const t0 = await dbNow();
      await expect(
        enforceRateLimits(db, [{ scope: "contact_email", key: email }]),
      ).resolves.toEqual({ checked: 1, skipped: 0 });
      let rows = await read(t0, await dbNow());
      expect(rows).toHaveLength(1);
      expect(rows[0]?.hits).toBe(1);

      await enforceRateLimits(db, [{ scope: "contact_email", key: email }]);
      const t1 = await dbNow();
      rows = await read(t0, t1);
      // A call may land in the next window; the hit total is 2 either way.
      expect(rows.reduce((sum, r) => sum + r.hits, 0)).toBe(2);
      if (rows.length === 1) expect(rows[0]?.hits).toBe(2);

      // Every bucket was started no later than t1 and expires after t0, so it
      // covered the database clock during the calls even across an hour turn.
      for (const row of rows) {
        expect(row.starts_before_t1).toBe(true);
        expect(row.ends_after_t0).toBe(true);
        expect(row.span_seconds).toBe(3600);
      }
    });

    it("throws RATE_LIMITED with a bounded retryAfterSeconds over the limit", async () => {
      const check = [{ scope: "contact_email", key: "over@nomi-numi.test", limit: 1 }] as const;
      let error: unknown;
      // At most one window roll can happen, so one of three calls must reject.
      for (let n = 0; n < 3 && !error; n += 1) {
        error = await enforceRateLimits(db, check).then(
          () => undefined,
          (e: unknown) => e,
        );
      }
      expect(error).toBeInstanceOf(ApiError);
      expect((error as ApiError).code).toBe("RATE_LIMITED");
      const retry = (error as ApiError).retryAfterSeconds!;
      expect(retry).toBeGreaterThanOrEqual(1);
      expect(retry).toBeLessThanOrEqual(3600);
    });

    it("public cleanup deletes expired rows", async () => {
      await insertExpired(2, 0, new Date());
      expect(await deleteExpiredRateLimitBuckets(db)).toBeGreaterThanOrEqual(1);
    });
  });
});
