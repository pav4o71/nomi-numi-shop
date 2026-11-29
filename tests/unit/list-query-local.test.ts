/**
 * Path-locked TEST DB regression for `dateRangeCondition` (docs/CRM.md D-22).
 * Runs against the local TEST PostgreSQL instance (127.0.0.1:55433).
 *
 * The helper must execute against real Postgres through the postgres.js driver
 * (raw `Date` params throw ERR_INVALID_ARG_TYPE there) and select rows by the
 * Asia/Manila day. Rows are created with a unique slug prefix and only those
 * rows are removed.
 */

import { and, like } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { CatalogDb } from "@/catalog/db";
import { DrizzleCatalogRepository } from "@/catalog/repository";
import { CatalogService } from "@/catalog/service";
import * as schema from "@/db/schema";
import {
  createOffsetListQuery,
  dateRangeCondition,
  dateRangeFilters,
  type RawQuery,
} from "@/lib/list-query";
import {
  EXPECTED_ROOT,
  PROTECTED_HOST_PORT,
  loadValidatedCredentials,
} from "../../scripts/drizzle-credentials.mjs";

const credentials = loadValidatedCredentials("test");
const SLUG_PREFIX = "srch-date-";

// Straddle the Manila day 2026-11-01 (2026-10-31T16:00Z .. 2026-11-01T16:00Z, end exclusive).
const FIXTURES: [label: string, createdAt: string][] = [
  ["before-day", "2026-10-31T15:59:59.000Z"],
  ["day-start", "2026-10-31T16:00:00.000Z"],
  ["mid-day", "2026-11-01T04:00:00.000Z"],
  ["day-last-ms", "2026-11-01T15:59:59.999Z"],
  ["next-day-start", "2026-11-01T16:00:00.000Z"],
];

describe("dateRangeCondition against real Postgres (local)", () => {
  let sql: ReturnType<typeof postgres>;
  let db: CatalogDb;

  const parser = createOffsetListQuery({
    sortFields: ["created_at"],
    filters: dateRangeFilters(),
  });

  async function labelsFor(raw: RawQuery): Promise<string[]> {
    const range = parser.parse(raw).filters;
    const rows = await db
      .select({ slug: schema.categories.slug, createdAt: schema.categories.createdAt })
      .from(schema.categories)
      .where(
        and(
          like(schema.categories.slug, `${SLUG_PREFIX}%`),
          dateRangeCondition(schema.categories.createdAt, range),
        ),
      )
      .orderBy(schema.categories.createdAt);
    return rows.map((row) => row.slug.slice(SLUG_PREFIX.length));
  }

  async function removeFixtures() {
    await sql`DELETE FROM categories WHERE slug LIKE ${`${SLUG_PREFIX}%`}`;
  }

  beforeAll(async () => {
    expect(EXPECTED_ROOT).toBe("/home/pav4o71/Projects/nomi-numi-shop");
    expect(credentials.database).toBe("nomi_numi_shop_test");
    expect(credentials.port).toBe(55433);
    expect(String(credentials.port)).not.toBe(PROTECTED_HOST_PORT);

    sql = postgres({
      host: credentials.host,
      port: credentials.port,
      user: credentials.user,
      password: credentials.password,
      database: credentials.database,
      max: 1,
      idle_timeout: 20,
      connect_timeout: 10,
    });
    const [{ current_database: database }] = await sql<
      { current_database: string }[]
    >`SELECT current_database()`;
    expect(database).toBe("nomi_numi_shop_test");

    db = drizzle(sql, { schema }) as unknown as CatalogDb;
  });

  afterAll(async () => {
    try {
      await removeFixtures();
    } finally {
      await sql.end({ timeout: 5 });
    }
  });

  beforeEach(async () => {
    await removeFixtures();
    const service = new CatalogService(new DrizzleCatalogRepository(db));
    for (const [index, [label, createdAt]] of FIXTURES.entries()) {
      const slug = `${SLUG_PREFIX}${label}`;
      await service.createCategory({
        name: `Date ${label}`,
        slug,
        position: index,
        published: true,
      });
      // The repository cannot set created_at; fix it on this fixture row only.
      await sql`UPDATE categories SET created_at = ${createdAt}::timestamptz WHERE slug = ${slug}`;
    }
  });

  it("a date-only day returns exactly the rows inside the Manila day [16:00Z, next 16:00Z)", async () => {
    const labels = await labelsFor({ from: "2026-11-01", to: "2026-11-01" });
    expect(labels).toEqual(["day-start", "mid-day", "day-last-ms"]);
    expect(labels).not.toContain("before-day"); // 2026-10-31T15:59:59Z
    expect(labels).not.toContain("next-day-start"); // 2026-11-01T16:00:00Z, exclusive
  });

  it("works through URLSearchParams input as well", async () => {
    expect(await labelsFor(new URLSearchParams("from=2026-11-01&to=2026-11-01"))).toEqual([
      "day-start",
      "mid-day",
      "day-last-ms",
    ]);
  });

  it("from only is an inclusive lower bound", async () => {
    expect(await labelsFor({ from: "2026-11-01" })).toEqual([
      "day-start",
      "mid-day",
      "day-last-ms",
      "next-day-start",
    ]);
  });

  it("to only is an exclusive upper bound at the next Manila midnight", async () => {
    expect(await labelsFor({ to: "2026-11-01" })).toEqual([
      "before-day",
      "day-start",
      "mid-day",
      "day-last-ms",
    ]);
  });

  it("datetime bounds are taken as given, with an exclusive to", async () => {
    const labels = await labelsFor({
      from: "2026-10-31T16:00:00Z",
      to: "2026-11-01T04:00:00Z",
    });
    expect(labels).toEqual(["day-start"]);
  });

  it("offset datetimes select the same instants", async () => {
    const labels = await labelsFor({
      from: "2026-11-01T00:00:00+08:00",
      to: "2026-11-02T00:00:00+08:00",
    });
    expect(labels).toEqual(["day-start", "mid-day", "day-last-ms"]);
  });

  it("no bounds applies no date predicate", async () => {
    expect(await labelsFor({})).toHaveLength(FIXTURES.length);
  });

  it("an empty range (no rows in the window) returns nothing without error", async () => {
    expect(await labelsFor({ from: "2027-01-01", to: "2027-01-01" })).toEqual([]);
  });
});
