import { getTableName, is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import postgres from "postgres";
import { describe, expect, it } from "vitest";

import * as schema from "@/db/schema";

import {
  TEST_DB_AUTH_TABLES,
  TEST_DB_TABLE_ORDER,
  TEST_DB_TARGET,
  assertTestDatabaseTarget,
  testDbTablesToReset,
} from "../support/test-db-cleanup";

/** Portable (no database): the shared cleanup list must track the schema. */

const schemaTables = Object.values(schema as Record<string, unknown>).filter(
  (value): value is PgTable => is(value, PgTable),
);
const schemaTableNames = schemaTables.map((table) => getTableName(table));

describe("shared TEST cleanup table list", () => {
  it("derives a non-empty set of tables from the schema", () => {
    expect(schemaTableNames.length).toBeGreaterThan(20);
    expect(new Set(schemaTableNames).size).toBe(schemaTableNames.length);
  });

  it("lists every schema table exactly once and nothing else", () => {
    const listed = [...TEST_DB_TABLE_ORDER];
    const duplicates = listed.filter((name, index) => listed.indexOf(name) !== index);
    expect(duplicates).toEqual([]);
    const missing = schemaTableNames.filter((name) => !listed.includes(name as never));
    expect(missing, `add to TEST_DB_TABLE_ORDER: ${missing.join(", ")}`).toEqual([]);
    const unknown = listed.filter((name) => !schemaTableNames.includes(name));
    expect(unknown, `not in schema: ${unknown.join(", ")}`).toEqual([]);
  });

  it("orders every referencing table before the table it references", () => {
    const position = new Map<string, number>(
      TEST_DB_TABLE_ORDER.map((name, index) => [name, index]),
    );
    const violations: string[] = [];
    let foreignKeyCount = 0;
    for (const table of schemaTables) {
      const child = getTableName(table);
      for (const foreignKey of getTableConfig(table).foreignKeys) {
        const parent = getTableName(foreignKey.reference().foreignTable);
        if (parent === child) continue; // self-reference cannot be ordered
        foreignKeyCount += 1;
        if (position.get(child)! >= position.get(parent)!) {
          violations.push(`${child} references ${parent} but is listed after it`);
        }
      }
    }
    expect(foreignKeyCount).toBeGreaterThan(20);
    expect(violations).toEqual([]);
  });

  it("keeps auth tables listed but out of the default reset", () => {
    for (const name of TEST_DB_AUTH_TABLES) expect(TEST_DB_TABLE_ORDER).toContain(name);
    const defaults = testDbTablesToReset();
    for (const name of TEST_DB_AUTH_TABLES) expect(defaults).not.toContain(name);
    expect(testDbTablesToReset(true)).toEqual([...TEST_DB_TABLE_ORDER]);
    expect(defaults.length).toBe(TEST_DB_TABLE_ORDER.length - TEST_DB_AUTH_TABLES.length);
  });
});

describe("TEST target guard (pure)", () => {
  it("accepts only the owned TEST endpoint", () => {
    expect(() =>
      assertTestDatabaseTarget({
        host: ["127.0.0.1"],
        port: [55433],
        database: TEST_DB_TARGET.database,
      }),
    ).not.toThrow();
    expect(() => assertTestDatabaseTarget({ ...TEST_DB_TARGET })).not.toThrow();
  });

  it("accepts the real postgres.js TCP defaults (path false, socket undefined)", () => {
    expect(() =>
      assertTestDatabaseTarget({ ...TEST_DB_TARGET, path: false, socket: undefined }),
    ).not.toThrow();
    expect(() =>
      assertTestDatabaseTarget({ ...TEST_DB_TARGET, path: "", socket: null }),
    ).not.toThrow();
    expect(() => assertTestDatabaseTarget({ ...TEST_DB_TARGET, path: undefined })).not.toThrow();
    expect(() => assertTestDatabaseTarget({ ...TEST_DB_TARGET, path: 0 })).not.toThrow();
  });

  it("accepts options of a real (lazy, never connected) postgres.js TCP client", async () => {
    const client = postgres({
      host: TEST_DB_TARGET.host,
      port: TEST_DB_TARGET.port,
      database: TEST_DB_TARGET.database,
      username: "nomi_numi_test",
      password: "unused",
      max: 1,
    });
    try {
      expect(client.options.path).toBe(false);
      expect(() => assertTestDatabaseTarget(client.options)).not.toThrow();
    } finally {
      await client.end({ timeout: 1 });
    }
  });

  it("refuses a real postgres.js client configured with a unix socket host", async () => {
    const client = postgres({
      host: "/var/run/postgresql",
      port: TEST_DB_TARGET.port,
      database: TEST_DB_TARGET.database,
      max: 1,
    });
    try {
      expect(() => assertTestDatabaseTarget(client.options)).toThrow(/Refusing cleanup/);
    } finally {
      await client.end({ timeout: 1 });
    }
  });

  it.each([
    ["protected port 5433", { ...TEST_DB_TARGET, port: 5433 }],
    ["DEV port", { ...TEST_DB_TARGET, port: 55432 }],
    ["DEV database", { ...TEST_DB_TARGET, database: "nomi_numi_shop_dev" }],
    ["unknown database", { ...TEST_DB_TARGET, database: "postgres" }],
    ["remote host", { ...TEST_DB_TARGET, host: "db.example.com" }],
    ["missing port", { host: TEST_DB_TARGET.host, database: TEST_DB_TARGET.database }],
    ["unix socket path", { ...TEST_DB_TARGET, path: "/var/run/postgresql" }],
    ["truthy boolean path", { ...TEST_DB_TARGET, path: true }],
    ["truthy numeric path", { ...TEST_DB_TARGET, path: 1 }],
    ["object path", { ...TEST_DB_TARGET, path: {} }],
    ["custom socket", { ...TEST_DB_TARGET, socket: () => undefined }],
    ["multi-host", { ...TEST_DB_TARGET, host: ["127.0.0.1", "10.0.0.1"] }],
  ])("refuses %s", (_label, target) => {
    expect(() => assertTestDatabaseTarget(target)).toThrow(/Refusing cleanup/);
  });
});
