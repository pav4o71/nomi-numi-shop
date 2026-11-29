/**
 * Shared database boundary types for dependency injection.
 *
 * Type-only: importing this module never loads the runtime client or env.
 * `getRuntimeDb()` is assignable to `AppDb` without a cast.
 */

import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgTransaction } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase, PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";

export type AppSchema = typeof import("@/db/schema");

export type AppDb = PostgresJsDatabase<AppSchema>;

export type AppTx = PgTransaction<
  PostgresJsQueryResultHKT,
  AppSchema,
  ExtractTablesWithRelations<AppSchema>
>;

/** A database handle or an open transaction. */
export type AppExecutor = AppDb | AppTx;
