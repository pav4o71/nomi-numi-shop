/**
 * Path-locked TEST DB regression for escaped admin catalog search (docs/CRM.md
 * 6.5, D-12). Runs against the local TEST PostgreSQL instance (127.0.0.1:55433).
 *
 * LIKE wildcards in the search text must match literally: `50%` must not match
 * `500 off`, `a_b` must not match `axb`, and a backslash must not act as an
 * escape character. Rows are created with a unique slug prefix and only those
 * rows are removed, so other suites' data is neither read nor deleted.
 */

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { CatalogDb } from "@/catalog/db";
import { DrizzleCatalogRepository } from "@/catalog/repository";
import { CatalogService } from "@/catalog/service";
import * as schema from "@/db/schema";
import {
  EXPECTED_ROOT,
  PROTECTED_HOST_PORT,
  loadValidatedCredentials,
} from "../../scripts/drizzle-credentials.mjs";

const credentials = loadValidatedCredentials("test");
const SLUG_PREFIX = "srch-esc-";

type Entity = "category" | "collection";

// Names are chosen so an unescaped wildcard would also match a sibling row.
const FIXTURE_NAMES = [
  "Srch 50% off",
  "Srch 500 off",
  "Srch a_b",
  "Srch axb",
  "Srch back\\slash",
  "Srch backXslash",
  "Srch plain",
] as const;

describe.each<Entity>(["category", "collection"])(
  "escaped %s search against real Postgres (local)",
  (entity) => {
    let sql: ReturnType<typeof postgres>;
    let service: CatalogService;

    async function search(query: string) {
      const rows =
        entity === "category"
          ? await service.searchCategories(query, 100)
          : await service.searchCollections(query, 100);
      // Ignore rows owned by other suites; only this suite's fixtures are asserted.
      return rows.filter((row) => row.slug.startsWith(SLUG_PREFIX)).map((row) => row.name);
    }

    async function removeFixtures() {
      if (entity === "category") {
        await sql`DELETE FROM categories WHERE slug LIKE ${`${SLUG_PREFIX}%`}`;
      } else {
        await sql`DELETE FROM collections WHERE slug LIKE ${`${SLUG_PREFIX}%`}`;
      }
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

      const db = drizzle(sql, { schema }) as unknown as CatalogDb;
      service = new CatalogService(new DrizzleCatalogRepository(db));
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
      for (const [index, name] of FIXTURE_NAMES.entries()) {
        const input = { name, slug: `${SLUG_PREFIX}${index}`, position: index, published: true };
        if (entity === "category") await service.createCategory(input);
        else await service.createCollection(input);
      }
    });

    it("treats % literally: '50%' matches only '50% off'", async () => {
      expect(await search("50%")).toEqual(["Srch 50% off"]);
    });

    it("a lone '%' matches only names containing a literal percent sign", async () => {
      expect(await search("%")).toEqual(["Srch 50% off"]);
    });

    it("treats _ literally: 'a_b' matches only 'a_b', not 'axb'", async () => {
      expect(await search("a_b")).toEqual(["Srch a_b"]);
    });

    it("a lone '_' matches only names containing a literal underscore", async () => {
      expect(await search("_")).toEqual(["Srch a_b"]);
    });

    it("treats a backslash literally and does not let it escape the next character", async () => {
      expect(await search("\\")).toEqual(["Srch back\\slash"]);
      expect(await search("back\\s")).toEqual(["Srch back\\slash"]);
      expect(await search("backXs")).toEqual(["Srch backXslash"]);
    });

    it("a trailing backslash does not raise an error and still matches literally", async () => {
      expect(await search("slash\\")).toEqual([]);
      expect(await search("back\\")).toEqual(["Srch back\\slash"]);
    });

    it("keeps case-insensitive substring matching for ordinary text", async () => {
      const names = (await search("OFF")).sort();
      expect(names).toEqual(["Srch 50% off", "Srch 500 off"]);
      expect(await search("A_B")).toEqual(["Srch a_b"]);
      expect(await search("plain")).toEqual(["Srch plain"]);
    });

    it("returns nothing, and does not error, for an injection-looking term", async () => {
      expect(await search("'; DROP TABLE categories; --")).toEqual([]);
      expect(await search("x' OR '1'='1")).toEqual([]);
      // The schema is intact afterwards.
      expect(await search("plain")).toEqual(["Srch plain"]);
    });

    it("mixed wildcards in one term stay literal", async () => {
      expect(await search("%_")).toEqual([]);
      expect(await search("0% o")).toEqual(["Srch 50% off"]);
    });
  },
);
