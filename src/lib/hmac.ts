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

/** Validate a raw `NOMI_HASH_SECRET` value and return it unchanged. */
export function parseHashSecret(value: string | undefined): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new HashSecretValidationError("NOMI_HASH_SECRET is required");
  }
  if (value.length < 32) {
    throw new HashSecretValidationError("NOMI_HASH_SECRET must be at least 32 characters");
  }
  if (isPlaceholderSecret(value)) {
    throw new HashSecretValidationError("NOMI_HASH_SECRET must not be a placeholder value");
  }
  return value;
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
  const secret = parseHashSecret(process.env.NOMI_HASH_SECRET);
  return createHmac("sha256", secret).update(`${namespace}:${value}`).digest("hex");
}
