import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppDb, AppTx } from "@/db/types";
import { ApiError } from "@/lib/http";
import { hmacHex } from "@/lib/hmac";
import {
  RATE_LIMIT_POLICIES,
  RATE_LIMIT_SCOPES,
  deleteExpiredRateLimitBuckets,
  enforceRateLimits,
  type RateLimitScope,
} from "@/lib/rate-limit";

const FAKE_SECRET = "unit-fake-nomi-hash-secret-0123456789abcdef";

function stubDb(rows: Array<Record<string, unknown>> = [{ hits: 1, retry_after: 60 }]) {
  const execute = vi.fn(async () => rows);
  return { db: { execute } as unknown as AppDb, execute };
}

beforeEach(() => {
  vi.stubEnv("NOMI_HASH_SECRET", FAKE_SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("rate-limit policies", () => {
  it("every scope matches the DB format and has a policy", () => {
    for (const scope of RATE_LIMIT_SCOPES) {
      expect(scope).toMatch(/^[a-z_]+$/);
      expect(RATE_LIMIT_POLICIES[scope]).toBeDefined();
    }
    expect(Object.keys(RATE_LIMIT_POLICIES).sort()).toEqual([...RATE_LIMIT_SCOPES].sort());
  });

  it("applies the coordinator defaults", () => {
    const expected: Record<RateLimitScope, [number, number, string]> = {
      newsletter_ip: [5, 600, "ip"],
      contact_ip: [5, 600, "ip"],
      confirm_ip: [5, 600, "ip"],
      attribution_ip: [5, 600, "ip"],
      newsletter_email: [3, 3600, "email"],
      contact_email: [3, 3600, "email"],
      coupon_session: [10, 600, "session"],
      coupon_ip: [10, 600, "ip"],
      review_customer: [5, 3600, "customer"],
      public_global: [300, 3600, "endpoint"],
    };
    for (const scope of RATE_LIMIT_SCOPES) {
      const p = RATE_LIMIT_POLICIES[scope];
      expect([p.limit, p.windowSeconds, p.keyKind]).toEqual(expected[scope]);
    }
  });
});

describe("enforceRateLimits (stubbed db)", () => {
  it("skips ip scopes with null or blank key and never touches the db when all skipped", async () => {
    const { db, execute } = stubDb();
    const result = await enforceRateLimits(db, [
      { scope: "coupon_ip", key: null },
      { scope: "newsletter_ip", key: "   " },
    ]);
    expect(result).toEqual({ checked: 0, skipped: 2 });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(["coupon_session", "newsletter_email", "review_customer", "public_global"] as const)(
    "throws for a null key on non-ip scope %s, even if an ip check is skipped",
    async (scope) => {
      const { db, execute } = stubDb();
      await expect(
        enforceRateLimits(db, [
          { scope: "coupon_ip", key: null },
          { scope, key: null },
        ]),
      ).rejects.toThrow("Rate-limit key is required");
      await expect(enforceRateLimits(db, [{ scope, key: "  " }])).rejects.toThrow();
      expect(execute).not.toHaveBeenCalled();
    },
  );

  it("counts non-skipped checks and executes one statement each", async () => {
    const { db, execute } = stubDb();
    const result = await enforceRateLimits(
      db,
      [
        { scope: "coupon_session", key: "sess_1" },
        { scope: "coupon_ip", key: null },
        { scope: "newsletter_email", key: " A@B.com " },
      ],
      { random: () => 0.5 },
    );
    expect(result).toEqual({ checked: 2, skipped: 1 });
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("maps over-limit to RATE_LIMITED with max retryAfterSeconds and no key leakage", async () => {
    const rows = [
      { hits: 11, retry_after: 42 },
      { hits: 4, retry_after: 100 },
    ];
    let i = 0;
    const execute = vi.fn(async () => [rows[i++]]);
    const db = { execute } as unknown as AppDb;
    const promise = enforceRateLimits(
      db,
      [
        { scope: "coupon_session", key: "secret-session-id" },
        { scope: "newsletter_email", key: "x@y.com", limit: 3 },
      ],
      { random: () => 0.5 },
    );
    await expect(promise).rejects.toBeInstanceOf(ApiError);
    const error = (await promise.catch((e) => e)) as ApiError;
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.retryAfterSeconds).toBe(100);
  });

  it("reports retryAfterSeconds from exceeded buckets only, minimum 1", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce([{ hits: 11, retry_after: 0 }])
      .mockResolvedValueOnce([{ hits: 1, retry_after: 500 }]);
    const db = { execute } as unknown as AppDb;
    const error = (await enforceRateLimits(
      db,
      [
        { scope: "coupon_session", key: "s" },
        { scope: "public_global", key: "e" },
      ],
      { random: () => 0.5 },
    ).catch((e) => e)) as ApiError;
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.retryAfterSeconds).toBe(1);
    expect(error.message).toBe("Too many requests. Try again later.");
    expect(error.message).not.toMatch(/coupon|session|10/);
  });

  it("passes at exactly the limit", async () => {
    const { db } = stubDb([{ hits: 10, retry_after: 60 }]);
    await expect(
      enforceRateLimits(db, [{ scope: "coupon_session", key: "s" }], { random: () => 0.5 }),
    ).resolves.toEqual({ checked: 1, skipped: 0 });
  });

  it("binds only HMAC values for key_hash, never the raw key", async () => {
    const { db, execute } = stubDb();
    await enforceRateLimits(db, [{ scope: "newsletter_email", key: " Person@Example.COM " }], {
      random: () => 0.5,
    });
    const expected = hmacHex("rate_limit_newsletter_email", "person@example.com");
    const query = (execute.mock.calls[0] as unknown[])[0] as { queryChunks: unknown[] };
    const serialized = JSON.stringify(query.queryChunks);
    expect(serialized).toContain(expected);
    expect(serialized.toLowerCase()).not.toContain("person@example.com");
  });

  it("validates overrides", async () => {
    const { db, execute } = stubDb();
    for (const override of [
      { limit: 0 },
      { limit: 1.5 },
      { windowSeconds: 0 },
      { windowSeconds: 86_401 },
      { windowSeconds: Number.NaN },
    ]) {
      await expect(
        enforceRateLimits(db, [{ scope: "coupon_session", key: "s", ...override }]),
      ).rejects.toThrow(/Invalid rate-limit/);
    }
    expect(execute).not.toHaveBeenCalled();
  });

  it("fails closed when the hash secret is invalid", async () => {
    vi.stubEnv("NOMI_HASH_SECRET", "short");
    const { db, execute } = stubDb();
    await expect(enforceRateLimits(db, [{ scope: "coupon_session", key: "s" }])).rejects.toThrow(
      "NOMI_HASH_SECRET",
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it("propagates increment failures", async () => {
    const execute = vi.fn().mockRejectedValue(new Error("db down"));
    const db = { execute } as unknown as AppDb;
    await expect(enforceRateLimits(db, [{ scope: "coupon_session", key: "s" }])).rejects.toThrow(
      "db down",
    );
  });

  it("runs cleanup with probability < 0.01 and swallows cleanup failures", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const execute = vi
      .fn()
      .mockResolvedValueOnce([{ hits: 1, retry_after: 60 }])
      .mockRejectedValueOnce(new Error("cleanup boom with sess_1"));
    const db = { execute } as unknown as AppDb;
    await expect(
      enforceRateLimits(db, [{ scope: "coupon_session", key: "sess_1" }], { random: () => 0.005 }),
    ).resolves.toEqual({ checked: 1, skipped: 0 });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(consoleError).toHaveBeenCalledWith("Rate-limit bucket cleanup failed");

    const { db: db2, execute: execute2 } = stubDb();
    await enforceRateLimits(db2, [{ scope: "coupon_session", key: "s" }], { random: () => 0.01 });
    expect(execute2).toHaveBeenCalledTimes(1);
  });

  it("does not accept a transaction handle at compile time", () => {
    const tx = {} as AppTx;
    // @ts-expect-error AppTx has rollback(), excluded by RateLimitDb (D-06: limiter runs outside transactions).
    const call = () => enforceRateLimits(tx, []);
    expect(typeof call).toBe("function");
  });
});

describe("deleteExpiredRateLimitBuckets (stubbed db)", () => {
  it("returns the deleted count and validates the limit", async () => {
    const { db, execute } = stubDb([{}, {}, {}]);
    await expect(deleteExpiredRateLimitBuckets(db)).resolves.toBe(3);
    expect(execute).toHaveBeenCalledTimes(1);
    await expect(deleteExpiredRateLimitBuckets(db, { limit: 501 })).rejects.toThrow();
    await expect(deleteExpiredRateLimitBuckets(db, { limit: 0 })).rejects.toThrow();
    await expect(deleteExpiredRateLimitBuckets(db, { limit: 500 })).resolves.toBe(3);
  });
});
