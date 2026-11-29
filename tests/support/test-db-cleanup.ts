/**
 * Shared TEST database cleanup (CRM F2).
 *
 * One foreign-key-ordered table list (children before parents) is the single
 * source of truth for every `*-local.test.ts` suite. Each later schema step
 * appends its tables here; the portable test `test-support-cleanup.test.ts`
 * fails CI when a schema table is missing/duplicated or the order violates a
 * foreign key.
 *
 * Execution: plain `DELETE FROM` in list order inside one transaction, never
 * `TRUNCATE`. DELETE honours row-level FK RESTRICT and fires row triggers, so
 * a wrong list order fails loudly instead of silently cascading into tables
 * that are not on the list, and it takes no ACCESS EXCLUSIVE lock. TRUNCATE
 * would also bypass any future append-only row trigger.
 *
 * Safety: refuses (throws) before any write unless the client targets the
 * owned TEST database (127.0.0.1:55433 / nomi_numi_shop_test, never 5433),
 * connects over TCP (postgres.js ignores host/port when `path` or `socket` is
 * set, so either one is refused), and the server reports the TEST database and
 * the validated TEST user. Note `loadValidatedCredentials` calls
 * `process.exit(1)` on a bad credential file instead of throwing; that is the
 * script's behaviour and is not changed here.
 */

import type postgres from "postgres";

import {
  PROTECTED_HOST_PORT,
  loadValidatedCredentials,
} from "../../scripts/drizzle-credentials.mjs";

/**
 * Every application table, children before parents: a table appears before
 * every table it references. Append new tables in FK order.
 */
export const TEST_DB_TABLE_ORDER = [
  // checkout / orders (reference orders, variants, products, user)
  "payment_events",
  "guest_order_access_capabilities",
  "inventory_reservations",
  "order_items",
  "orders",
  // cart (references user, variants)
  "cart_items",
  "carts",
  // customer (references user, variants)
  "wishlists",
  "customer_addresses",
  // catalog leaves (reference variants / products)
  "inventory_movements",
  "inventory_balances",
  "variant_prices",
  "product_media",
  "product_variant_option_values",
  "product_option_values",
  "product_options",
  "product_variants",
  "product_categories",
  "collection_products",
  // catalog roots
  "products",
  "categories",
  "collections",
  "store_settings",
  // rate limiting (no foreign keys)
  "rate_limit_buckets",
  // Better Auth (reference user)
  "session",
  "account",
  "verification",
  "user",
] as const;

export type TestDbTable = (typeof TEST_DB_TABLE_ORDER)[number];

/**
 * Auth tables are excluded from the default reset: no suite needs them wiped,
 * the first-admin bootstrap suite manages its own "zero admins" state, and
 * deleting users in the shared TEST database would destroy unrelated users.
 * Opt in with `{ includeAuth: true }`.
 */
export const TEST_DB_AUTH_TABLES: readonly TestDbTable[] = [
  "session",
  "account",
  "verification",
  "user",
];

/** Domain used by every user factory; the default reset removes those users. */
export const FACTORY_EMAIL_DOMAIN = "nomi-numi.test";

export const TEST_DB_TARGET = Object.freeze({
  host: "127.0.0.1",
  port: 55433,
  database: "nomi_numi_shop_test",
});

export type TestDbTarget = {
  host?: unknown;
  port?: unknown;
  database?: unknown;
  path?: unknown;
  socket?: unknown;
};

function single(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (value.length !== 1) {
      throw new Error("Refusing cleanup: connection must name exactly one host/port");
    }
    return value[0];
  }
  return value;
}

/** Pure guard. Throws unless `target` is the owned TEST database endpoint. */
export function assertTestDatabaseTarget(target: TestDbTarget): void {
  // postgres.js connects via path/socket and then ignores host and port.
  // Real TCP defaults are `path: false` and `socket: undefined`; any truthy
  // path (string, true, number, object) or a function/object socket is refused.
  if (target.path) {
    throw new Error("Refusing cleanup: unix socket path connections are not allowed");
  }
  if (
    typeof target.socket === "function" ||
    (typeof target.socket === "object" && target.socket !== null)
  ) {
    throw new Error("Refusing cleanup: custom socket connections are not allowed");
  }
  const host = single(target.host);
  const port = Number(single(target.port));
  const database = target.database;

  if (String(port) === PROTECTED_HOST_PORT) {
    throw new Error(`Refusing cleanup: protected host port ${PROTECTED_HOST_PORT}`);
  }
  if (host !== TEST_DB_TARGET.host) {
    throw new Error(`Refusing cleanup: host must be ${TEST_DB_TARGET.host}`);
  }
  if (port !== TEST_DB_TARGET.port) {
    throw new Error(`Refusing cleanup: port must be ${TEST_DB_TARGET.port}`);
  }
  if (database !== TEST_DB_TARGET.database) {
    throw new Error(`Refusing cleanup: database must be ${TEST_DB_TARGET.database}`);
  }
}

/** Tables the reset deletes, in FK order. */
export function testDbTablesToReset(includeAuth = false): TestDbTable[] {
  return TEST_DB_TABLE_ORDER.filter((name) => includeAuth || !TEST_DB_AUTH_TABLES.includes(name));
}

export type ResetTestDatabaseOptions = {
  /** Also delete session/account/verification/user. Default false. */
  includeAuth?: boolean;
};

/**
 * Delete every application row from the TEST database in FK order, atomically.
 * Without `includeAuth`, users are kept except factory users
 * (`@nomi-numi.test`), which are deleted so factory output never leaks.
 */
export async function resetTestDatabase(
  client: postgres.Sql,
  options: ResetTestDatabaseOptions = {},
): Promise<{ tables: TestDbTable[] }> {
  const includeAuth = options.includeAuth ?? false;

  // 1. Pure endpoint guard on the client's own connection options.
  assertTestDatabaseTarget(client.options as TestDbTarget);

  // 2. Established credential guard; the client must be the validated identity.
  const credentials = loadValidatedCredentials("test");
  assertTestDatabaseTarget({
    host: credentials.host,
    port: credentials.port,
    database: credentials.database,
  });
  const clientUser = (client.options as { user?: unknown }).user;
  if (clientUser !== credentials.user) {
    throw new Error("Refusing cleanup: connection user is not the TEST user");
  }

  // 3. Server-side identity.
  const identity = await client.unsafe(
    "SELECT current_database() AS database_name, current_user AS database_user",
  );
  if (identity[0]?.database_name !== TEST_DB_TARGET.database) {
    throw new Error("Refusing cleanup: server database is not the TEST database");
  }
  if (identity[0]?.database_user !== credentials.user) {
    throw new Error("Refusing cleanup: server user is not the TEST user");
  }

  const tables = testDbTablesToReset(includeAuth);
  await client.begin(async (tx) => {
    for (const name of tables) {
      if (!/^[a-z_]+$/.test(name)) throw new Error(`Invalid table name: ${name}`);
      await tx.unsafe(`DELETE FROM "${name}"`);
    }
    if (!includeAuth) {
      await tx.unsafe(`DELETE FROM "user" WHERE email LIKE '%@${FACTORY_EMAIL_DOMAIN}'`);
    }
  });
  return { tables };
}
