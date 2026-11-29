import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Fixed-window rate-limit counters (docs/CRM.md D-09, §8.3).
 *
 * - `scope` is a TypeScript union in application code, not a DB enum; the DB
 *   only enforces the lowercase snake_case format.
 * - `key_hash` holds an HMAC-SHA256 hex digest (64 lowercase hex chars). Raw
 *   identifiers (IP, email, ...) are never stored, so the table holds no direct PII.
 * - Rows are expired by `expires_at`; the index supports the cleanup sweep.
 */
export const rateLimitBuckets = pgTable(
  "rate_limit_buckets",
  {
    scope: text("scope").notNull(),
    keyHash: text("key_hash").notNull(),
    windowStart: timestamp("window_start", { withTimezone: true }).notNull(),
    hits: integer("hits").notNull().default(1),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: "rate_limit_buckets_pkey",
      columns: [table.scope, table.keyHash, table.windowStart],
    }),
    check("rate_limit_buckets_scope_format_chk", sql`${table.scope} ~ '^[a-z_]+$'`),
    check("rate_limit_buckets_key_hash_format_chk", sql`${table.keyHash} ~ '^[0-9a-f]{64}$'`),
    check("rate_limit_buckets_hits_chk", sql`${table.hits} >= 1`),
    index("rate_limit_buckets_expires_idx").on(table.expiresAt),
  ],
);

export type RateLimitBucket = typeof rateLimitBuckets.$inferSelect;
export type NewRateLimitBucket = typeof rateLimitBuckets.$inferInsert;
