import { randomUUID } from "node:crypto";

/**
 * Prefix grammar: lowercase ASCII segments joined by single underscores
 * (`prod`, `crt_itm`, `pay_evt`). Keeps ids greppable and safe in URLs.
 */
const ID_PREFIX_PATTERN = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const ID_PREFIX_MAX_LENGTH = 24;

/** Opaque text primary key `prefix_<uuid>`. Throws on an invalid prefix. */
export function createId(prefix: string): string {
  if (
    typeof prefix !== "string" ||
    prefix.length > ID_PREFIX_MAX_LENGTH ||
    !ID_PREFIX_PATTERN.test(prefix)
  ) {
    throw new Error(`Invalid id prefix: ${JSON.stringify(prefix)}`);
  }
  return `${prefix}_${randomUUID()}`;
}
