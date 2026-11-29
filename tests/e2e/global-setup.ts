import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { CatalogService, DrizzleCatalogRepository } from "../../src/catalog/index";
import { installDevCatalogFixtures } from "../../src/catalog/fixtures/index";
import * as schema from "../../src/db/schema/index";
import { loadValidatedCredentials } from "../../scripts/drizzle-credentials.mjs";
import { resetTestDatabase } from "../support/test-db-cleanup";

export default async function globalSetup() {
  const credentials = loadValidatedCredentials("test");
  const sql = postgres({
    host: credentials.host,
    port: credentials.port,
    database: credentials.database,
    username: credentials.user,
    password: credentials.password,
    max: 1,
    prepare: false,
    onnotice: () => {},
  });

  try {
    const [identity] = await sql`SELECT current_database() AS database_name`;
    if (identity?.database_name !== "nomi_numi_shop_test" || credentials.port !== 55433) {
      throw new Error("E2E fixture setup refused a non-TEST database");
    }

    // Single FK-ordered list shared with the local suites; auth tables are kept.
    await resetTestDatabase(sql);

    const db = drizzle(sql, { schema });
    const repo = new DrizzleCatalogRepository(db);
    const service = new CatalogService(repo);
    await installDevCatalogFixtures({ service, repo, db });
    const variants = await db
      .select({ id: schema.productVariants.id })
      .from(schema.productVariants);
    for (const variant of variants) {
      await service.adjustVariantInventory(variant.id, {
        deltaOnHand: 100,
        deltaReserved: 0,
        reason: "restock",
        note: "Playwright TEST fixture stock",
      });
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}
