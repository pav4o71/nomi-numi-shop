import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppDb, AppTx } from "@/db/types";
import { ApiError } from "@/lib/http";
import { hmacHex } from "@/lib/hmac";
import {
  MAX_WINDOW_SECONDS,
  RATE_LIMIT_POLICIES,
  RATE_LIMIT_SCOPES,
  deleteExpiredRateLimitBuckets,
  enforceRateLimits,
  type RateLimitCheck,
  type RateLimitScope,
} from "@/lib/rate-limit";
import { normalizeIpKey } from "@/lib/rate-limit/ip";
import { enforceRateLimitsAt } from "@/lib/rate-limit/service";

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

  it("policy windows are integers within bounds and policies are frozen", () => {
    expect(Object.isFrozen(RATE_LIMIT_POLICIES)).toBe(true);
    for (const scope of RATE_LIMIT_SCOPES) {
      const p = RATE_LIMIT_POLICIES[scope];
      expect(Object.isFrozen(p)).toBe(true);
      expect(Number.isInteger(p.windowSeconds)).toBe(true);
      expect(p.windowSeconds).toBeGreaterThanOrEqual(1);
      expect(p.windowSeconds).toBeLessThanOrEqual(MAX_WINDOW_SECONDS);
    }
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
  it("skips ip scopes with null key and never touches the db when all skipped", async () => {
    const { db, execute } = stubDb();
    const result = await enforceRateLimits(db, [
      { scope: "coupon_ip", key: null },
      { scope: "newsletter_ip", key: null },
    ]);
    expect(result).toEqual({ checked: 0, skipped: 2 });
    expect(execute).not.toHaveBeenCalled();
  });

  it.each(["", "   "])("throws for a blank ip key %j", async (key) => {
    const { db, execute } = stubDb();
    await expect(enforceRateLimits(db, [{ scope: "coupon_ip", key }])).rejects.toThrow(
      "Rate-limit key is required for this scope",
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it("throws for an invalid ip key", async () => {
    const { db, execute } = stubDb();
    await expect(enforceRateLimits(db, [{ scope: "coupon_ip", key: "nope" }])).rejects.toThrow(
      "Invalid IP address for rate-limit key",
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it("an all-skipped call with a bad secret still throws", async () => {
    vi.stubEnv("NOMI_HASH_SECRET", "short");
    const { db, execute } = stubDb();
    await expect(enforceRateLimits(db, [{ scope: "coupon_ip", key: null }])).rejects.toThrow(
      "NOMI_HASH_SECRET",
    );
    expect(execute).not.toHaveBeenCalled();
    await expect(enforceRateLimits(db, [])).resolves.toEqual({ checked: 0, skipped: 0 });
  });

  it("refuses a transaction-like handle at runtime", async () => {
    const execute = vi.fn();
    const fakeTx = { execute, rollback: () => {} } as unknown as AppDb;
    await expect(
      enforceRateLimits(fakeTx, [{ scope: "coupon_session", key: "s" }]),
    ).rejects.toThrow("Rate limiter must not run inside a transaction");
    await expect(deleteExpiredRateLimitBuckets(fakeTx)).rejects.toThrow(
      "Rate limiter must not run inside a transaction",
    );
    expect(execute).not.toHaveBeenCalled();
  });

  it("stops at the first exceeded bucket", async () => {
    const execute = vi.fn().mockResolvedValueOnce([{ hits: 301, retry_after: 77 }]);
    const db = { execute } as unknown as AppDb;
    const error = (await enforceRateLimitsAt(
      db,
      [
        { scope: "public_global", key: "endpoint" },
        { scope: "coupon_session", key: "s" },
      ],
      { random: () => 0.5 },
    ).catch((e) => e)) as ApiError;
    expect(error.code).toBe("RATE_LIMITED");
    expect(error.retryAfterSeconds).toBe(77);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("still runs the cleanup decision when stopping early", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce([{ hits: 301, retry_after: 5 }])
      .mockResolvedValueOnce([]);
    const db = { execute } as unknown as AppDb;
    await enforceRateLimitsAt(db, [{ scope: "public_global", key: "e" }], {
      random: () => 0,
    }).catch(() => undefined);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("rejects a windowSeconds key on a check at compile time", () => {
    // @ts-expect-error windowSeconds is not a per-call option; the window comes from the policy.
    const check: RateLimitCheck = { scope: "coupon_session", key: "s", windowSeconds: 5 };
    expect(check.scope).toBe("coupon_session");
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
    const result = await enforceRateLimitsAt(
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
    const promise = enforceRateLimitsAt(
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
    expect(error.retryAfterSeconds).toBe(42);
  });

  it("reports retryAfterSeconds from exceeded buckets only, minimum 1", async () => {
    const execute = vi
      .fn()
      .mockResolvedValueOnce([{ hits: 11, retry_after: 0 }])
      .mockResolvedValueOnce([{ hits: 1, retry_after: 500 }]);
    const db = { execute } as unknown as AppDb;
    const error = (await enforceRateLimitsAt(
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
      enforceRateLimitsAt(db, [{ scope: "coupon_session", key: "s" }], { random: () => 0.5 }),
    ).resolves.toEqual({ checked: 1, skipped: 0 });
  });

  it("binds only HMAC values for key_hash, never the raw key", async () => {
    const { db, execute } = stubDb();
    await enforceRateLimitsAt(db, [{ scope: "newsletter_email", key: " Person@Example.COM " }], {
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
    for (const override of [{ limit: 0 }, { limit: 1.5 }]) {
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
      enforceRateLimitsAt(db, [{ scope: "coupon_session", key: "sess_1" }], {
        random: () => 0.005,
      }),
    ).resolves.toEqual({ checked: 1, skipped: 0 });
    expect(execute).toHaveBeenCalledTimes(2);
    expect(consoleError).toHaveBeenCalledWith("Rate-limit bucket cleanup failed");

    const { db: db2, execute: execute2 } = stubDb();
    await enforceRateLimitsAt(db2, [{ scope: "coupon_session", key: "s" }], { random: () => 0.01 });
    expect(execute2).toHaveBeenCalledTimes(1);
  });

  it("does not accept a transaction handle at compile time", () => {
    const tx = {} as AppTx;
    // @ts-expect-error AppTx has rollback(), excluded by RateLimitDb (D-06: limiter runs outside transactions).
    const call = () => enforceRateLimits(tx, []);
    expect(typeof call).toBe("function");
  });
});

describe("normalizeIpKey", () => {
  it("keeps IPv4 as-is and trims", () => {
    expect(normalizeIpKey(" 203.0.113.9 ")).toBe("203.0.113.9");
  });
  it("collapses IPv4-mapped IPv6 to IPv4", () => {
    expect(normalizeIpKey("::ffff:1.2.3.4")).toBe("1.2.3.4");
    expect(normalizeIpKey("::ffff:0102:0304")).toBe("1.2.3.4");
    expect(normalizeIpKey("0:0:0:0:0:FFFF:102:304")).toBe("1.2.3.4");
  });
  it("maps IPv6 to its /64, compressed or full", () => {
    const expected = "2001:0db8:0001:0002::/64";
    expect(normalizeIpKey("2001:db8:1:2:aaaa:bbbb:cccc:dddd")).toBe(expected);
    expect(normalizeIpKey("2001:0DB8:0001:0002:0000:0000:0000:0001")).toBe(expected);
    expect(normalizeIpKey("2001:db8:1:2::1")).toBe(expected);
    expect(normalizeIpKey("2001:db8:1:2:ffff::")).toBe(expected);
    expect(normalizeIpKey("2001:db8::1")).toBe("2001:0db8:0000:0000::/64");
    expect(normalizeIpKey("::1")).toBe("0000:0000:0000:0000::/64");
  });
  it("strips a zone id", () => {
    expect(normalizeIpKey("fe80::1%eth0")).toBe("fe80:0000:0000:0000::/64");
  });
  it.each(["", "   ", "garbage", "1.2.3", "1.2.3.4.5", "2001:db8::g", "1.2.3.256"])(
    "throws for %j",
    (raw) => {
      expect(() => normalizeIpKey(raw)).toThrow("Invalid IP address for rate-limit key");
    },
  );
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
