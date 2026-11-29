import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  assertHashSecretConfigured,
  hmacHex,
  HashSecretValidationError,
  parseHashSecret,
} from "@/lib/hmac";

const FAKE_SECRET = "unit-fake-nomi-hash-secret-0123456789abcdef";

describe("hmacHex", () => {
  beforeEach(() => {
    vi.stubEnv("NOMI_HASH_SECRET", FAKE_SECRET);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("is deterministic 64-char lowercase hex", () => {
    const a = hmacHex("rate_limit_coupon_ip", "203.0.113.9");
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(hmacHex("rate_limit_coupon_ip", "203.0.113.9")).toBe(a);
  });

  it("separates namespaces and values", () => {
    expect(hmacHex("ns_a", "v")).not.toBe(hmacHex("ns_b", "v"));
    expect(hmacHex("ns_a", "v1")).not.toBe(hmacHex("ns_a", "v2"));
  });

  it.each(["", "A", "1a", "a:b", "a b", "a-b", "a\n"])("rejects invalid namespace %j", (ns) => {
    expect(() => hmacHex(ns, "v")).toThrow(/namespace/);
  });

  it("reads the secret at call time", () => {
    const first = hmacHex("ns_a", "v");
    vi.stubEnv("NOMI_HASH_SECRET", "another-unit-fake-hash-secret-0123456789abcdef");
    expect(hmacHex("ns_a", "v")).not.toBe(first);
  });

  it("throws when the secret is missing or empty", () => {
    vi.stubEnv("NOMI_HASH_SECRET", "");
    expect(() => hmacHex("ns_a", "v")).toThrow("NOMI_HASH_SECRET is required");
    vi.stubEnv("NOMI_HASH_SECRET", undefined);
    expect(() => hmacHex("ns_a", "v")).toThrow(HashSecretValidationError);
  });

  it("throws when the secret is short", () => {
    vi.stubEnv("NOMI_HASH_SECRET", "x".repeat(31));
    expect(() => hmacHex("ns_a", "v")).toThrow("NOMI_HASH_SECRET must be at least 32 characters");
  });

  it.each([
    "REPLACE_ME_WITH_A_GENERATED_SECRET_0123456789",
    "please-change-me-0123456789abcdef01234567",
    "your-secret-goes-here-0123456789abcdef0123",
    "an-example-value-0123456789abcdef01234567",
  ])("throws on placeholder secret %s", (secret) => {
    vi.stubEnv("NOMI_HASH_SECRET", secret);
    expect(() => hmacHex("ns_a", "v")).toThrow("NOMI_HASH_SECRET must not be a placeholder value");
  });
});

describe("parseHashSecret", () => {
  it("returns a valid secret unchanged and sets error name", () => {
    expect(parseHashSecret(FAKE_SECRET)).toBe(FAKE_SECRET);
    try {
      parseHashSecret(undefined);
    } catch (error) {
      expect((error as Error).name).toBe("HashSecretValidationError");
    }
  });

  it("accepts the Playwright stub values", () => {
    expect(() =>
      parseHashSecret("ci-stub-hash-secret-not-for-production-0123456789abcdef"),
    ).not.toThrow();
    expect(() => parseHashSecret("local-e2e-hash-secret-0123456789abcdef0123")).not.toThrow();
  });
});

describe("tracked .env.example", () => {
  it("rejects the exact NOMI_HASH_SECRET placeholder", () => {
    const exampleEnv = readFileSync(new URL("../../.env.example", import.meta.url), "utf8");
    const exampleSecret = exampleEnv.match(/^NOMI_HASH_SECRET=(.*)$/m)?.[1];
    expect(exampleSecret).toBeDefined();
    expect(exampleSecret).not.toBe("");

    expect(() => parseHashSecret(exampleSecret)).toThrow(HashSecretValidationError);
    expect(() => parseHashSecret(exampleSecret)).toThrow("must not be a placeholder");
  });
});

describe("stronger secret validation", () => {
  const STUBS = [
    "ci-stub-hash-secret-not-for-production-0123456789abcdef",
    "local-e2e-hash-secret-0123456789abcdef0123",
    FAKE_SECRET,
  ];

  it("rejects whitespace anywhere", () => {
    expect(() => parseHashSecret(" ".repeat(32))).toThrow(
      "NOMI_HASH_SECRET must not contain whitespace",
    );
    expect(() => parseHashSecret(`${"abcdefghij0123456789".repeat(2)}\n`)).toThrow(/whitespace/);
    expect(() => parseHashSecret("abcdefghij 0123456789abcdefghij0123456789")).toThrow(
      /whitespace/,
    );
  });

  it("rejects low-variety secrets but accepts a random hex secret", () => {
    expect(() => parseHashSecret("a".repeat(32))).toThrow("NOMI_HASH_SECRET is too weak");
    expect(() => parseHashSecret("abababababababababababababababab")).toThrow(/too weak/);
    expect(() => parseHashSecret(randomBytes(24).toString("hex"))).not.toThrow();
  });

  it("accepts stubs outside production and rejects them in production", () => {
    for (const stub of STUBS) {
      expect(() => parseHashSecret(stub)).not.toThrow();
      expect(() => parseHashSecret(stub, { production: false })).not.toThrow();
      expect(() => parseHashSecret(stub, { production: true })).toThrow(
        "NOMI_HASH_SECRET must not be a test value in production",
      );
    }
    expect(() =>
      parseHashSecret("LOCAL-E2E-0123456789abcdef0123456789", { production: true }),
    ).toThrow(/test value in production/);
  });

  it("hmacHex and assertHashSecretConfigured read NODE_ENV at call time", () => {
    vi.stubEnv("NOMI_HASH_SECRET", FAKE_SECRET);
    vi.stubEnv("NODE_ENV", "test");
    expect(() => assertHashSecretConfigured()).not.toThrow();
    expect(() => hmacHex("ns_a", "v")).not.toThrow();
    vi.stubEnv("NODE_ENV", "production");
    expect(() => assertHashSecretConfigured()).toThrow(/test value in production/);
    expect(() => hmacHex("ns_a", "v")).toThrow(/test value in production/);
    vi.stubEnv("NOMI_HASH_SECRET", randomBytes(24).toString("hex"));
    expect(() => assertHashSecretConfigured()).not.toThrow();
    vi.unstubAllEnvs();
  });

  it("assertHashSecretConfigured throws for a missing secret", () => {
    vi.stubEnv("NOMI_HASH_SECRET", undefined);
    expect(() => assertHashSecretConfigured()).toThrow("NOMI_HASH_SECRET is required");
    vi.unstubAllEnvs();
  });
});
