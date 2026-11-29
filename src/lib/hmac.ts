/**
 * Keyed hashing for identifiers that must not be stored raw (rate-limit keys,
 * and later email/IP hashes). docs/CRM.md §6.4, §8.3.
 *
 * Server-only: never import this from a client component (there is no
 * `server-only` package; server-only modules are marked by comment).
 *
 * The secret is read at call time, never at module load, so `next build` and
 * plain imports do not need it. An invalid secret throws, so callers fail
 * closed. The secret is never defaulted and never logged.
 */

import { createHmac } from "node:crypto";

import { isPlaceholderSecret } from "@/lib/env-secrets";

export class HashSecretValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HashSecretValidationError";
  }
}

const NAMESPACE_PATTERN = /^[a-z][a-z0-9_]*$/;

const PRODUCTION_FORBIDDEN_MARKERS = ["not-for-production", "local-e2e-", "-fake-"] as const;
const MIN_DISTINCT_CHARS = 10;

/**
 * Validate a raw `NOMI_HASH_SECRET` value and return it unchanged. With
 * `production: true`, committed test/stub values are rejected as well.
 */
export function parseHashSecret(
  value: string | undefined,
  options: { production?: boolean } = {},
): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new HashSecretValidationError("NOMI_HASH_SECRET is required");
  }
  if (/\s/.test(value)) {
    throw new HashSecretValidationError("NOMI_HASH_SECRET must not contain whitespace");
  }
  if (value.length < 32) {
    throw new HashSecretValidationError("NOMI_HASH_SECRET must be at least 32 characters");
  }
  if (isPlaceholderSecret(value)) {
    throw new HashSecretValidationError("NOMI_HASH_SECRET must not be a placeholder value");
  }
  if (new Set(value).size < MIN_DISTINCT_CHARS) {
    throw new HashSecretValidationError("NOMI_HASH_SECRET is too weak");
  }
  if (options.production) {
    const lower = value.toLowerCase();
    if (PRODUCTION_FORBIDDEN_MARKERS.some((marker) => lower.includes(marker))) {
      throw new HashSecretValidationError(
        "NOMI_HASH_SECRET must not be a test value in production",
      );
    }
  }
  return value;
}

function readSecret(): string {
  // Read at call time, never at module load.
  return parseHashSecret(process.env.NOMI_HASH_SECRET, {
    production: process.env.NODE_ENV === "production",
  });
}

/** Throws unless `NOMI_HASH_SECRET` is configured and valid (same rules as `hmacHex`). */
export function assertHashSecretConfigured(): void {
  readSecret();
}

/**
 * HMAC-SHA256 of `${namespace}:${value}` as 64 lowercase hex characters.
 * `namespace` must match `^[a-z][a-z0-9_]*$` (no `:`), keeping the input
 * unambiguous across namespaces.
 */
export function hmacHex(namespace: string, value: string): string {
  if (!NAMESPACE_PATTERN.test(namespace)) {
    throw new Error("hmacHex namespace must match ^[a-z][a-z0-9_]*$");
  }
  const secret = readSecret();
  return createHmac("sha256", secret).update(`${namespace}:${value}`).digest("hex");
}
