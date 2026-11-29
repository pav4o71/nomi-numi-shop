/**
 * Path-locked / TEST-DB coverage of the CRM F2 test-support foundation:
 * commerce factories, the shared cleanup helper and the D-11 valid-order
 * predicate against real Postgres. Excluded from portable `pnpm test:ci`.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { alias } from "drizzle-orm/pg-core";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { CatalogService, DrizzleCatalogRepository } from "@/catalog";
import { validOrderCondition } from "@/checkout/valid-order";
import * as schema from "@/db/schema";
import {
  customerAddresses,
  guestOrderAccessCapabilities,
  inventoryReservations,
  orders,
  rateLimitBuckets,
  wishlists,
} from "@/db/schema";
import { createId } from "@/lib/ids";
import {
  EXPECTED_ROOT,
  PROTECTED_HOST_PORT,
  loadValidatedCredentials,
} from "../../scripts/drizzle-credentials.mjs";
import {
  assignTestCollections,
  assignTestPrimaryCategory,
  createTestActiveVariant,
  createTestCategory,
  createTestCollection,
  createTestDefaultVariantProduct,
  createTestOptionProduct,
} from "../support/catalog-factories";
import {
  ORDER_STATE_BY_PAYMENT,
  createCancelledOrder,
  createFailedOrder,
  createPaidOrder,
  createPendingOrder,
  createRefundedOrder,
  createTestAddress,
  createTestAdmin,
  createTestCart,
  createTestCustomer,
  createTestOrder,
  createTestUsAddress,
  createTestUser,
  type FactoryCurrency,
  type FactoryPaymentStatus,
} from "../support/commerce-factories";
import {
  FACTORY_EMAIL_DOMAIN,
  TEST_DB_TABLE_ORDER,
  resetTestDatabase,
} from "../support/test-db-cleanup";

const credentials = loadValidatedCredentials("test");

const CURRENCIES: FactoryCurrency[] = ["PHP", "USD"];
const PAYMENT_STATUSES: FactoryPaymentStatus[] = ["pending", "paid", "failed", "refunded"];

describe("CRM F2 test-support foundation against TEST database", () => {
  let sql: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle<typeof schema>>;
  let catalog: CatalogService;

  beforeAll(async () => {
    expect(EXPECTED_ROOT).toBe("/home/pav4o71/Projects/nomi-numi-shop");
    expect(credentials.database).toBe("nomi_numi_shop_test");
    expect(credentials.port).toBe(55433);
    expect(String(credentials.port)).not.toBe(PROTECTED_HOST_PORT);

    sql = postgres({
      host: credentials.host,
      port: credentials.port,
      database: credentials.database,
      username: credentials.user,
      password: credentials.password,
      max: 4,
      idle_timeout: 5,
      connect_timeout: 10,
      prepare: false,
      onnotice: () => {},
    });

    const identity = await sql`
      SELECT current_database() AS database_name, current_user AS database_user
    `;
    expect(identity[0]?.database_name).toBe("nomi_numi_shop_test");
    expect(identity[0]?.database_user).toBe("nomi_numi_test");

    db = drizzle(sql, { schema });
    catalog = new CatalogService(new DrizzleCatalogRepository(db));
  });

  afterAll(async () => {
    await resetTestDatabase(sql);
    await sql.end({ timeout: 5 });
  });

  beforeEach(async () => {
    await resetTestDatabase(sql);
  });

  async function countRows(table: string): Promise<number> {
    const rows = await sql.unsafe(`SELECT count(*)::int AS count FROM "${table}"`);
    return rows[0]?.count as number;
  }

  describe("users and addresses", () => {
    it("creates verified customers and admins with unique factory emails", async () => {
      const customer = await createTestCustomer(db);
      const admin = await createTestAdmin(db);
      const another = await createTestUser(db);

      expect(customer.role).toBe("customer");
      expect(customer.emailVerified).toBe(true);
      expect(admin.role).toBe("admin");
      expect(admin.emailVerified).toBe(true);
      expect(another.role).toBe("customer");
      const emails = [customer.email, admin.email, another.email];
      expect(new Set(emails).size).toBe(3);
      for (const email of emails) expect(email.endsWith(`@${FACTORY_EMAIL_DOMAIN}`)).toBe(true);
      expect(new Set([customer.id, admin.id, another.id]).size).toBe(3);
      for (const row of [customer, admin]) expect(row.id).toMatch(/^usr_[0-9a-f-]{36}$/);
    });

    it("applies overrides and still enforces the unique email constraint", async () => {
      const unverified = await createTestCustomer(db, {
        emailVerified: false,
        email: `Fixed-${randomUUID()}@${FACTORY_EMAIL_DOMAIN}`,
      });
      expect(unverified.emailVerified).toBe(false);
      await expect(createTestCustomer(db, { email: unverified.email })).rejects.toThrow();
    });

    it("creates PH and US addresses linked to a user and keeps one default per type", async () => {
      const customer = await createTestCustomer(db);
      const ph = await createTestAddress(db, customer.id, { isDefault: true });
      const us = await createTestUsAddress(db, customer.id, { type: "billing" });

      expect(ph).toMatchObject({ customerId: customer.id, country: "PH", type: "shipping" });
      expect(ph.id).toMatch(/^addr_/);
      expect(us).toMatchObject({ customerId: customer.id, country: "US", type: "billing" });

      await expect(createTestAddress(db, customer.id, { isDefault: true })).rejects.toThrow();
      await expect(createTestAddress(db, "usr_missing")).rejects.toThrow();
    });
  });

  describe("carts", () => {
    it("creates guest and customer carts with items for real variants", async () => {
      const { variant } = await createTestDefaultVariantProduct({ service: catalog });
      const customer = await createTestCustomer(db);

      const guest = await createTestCart(db, { items: [{ variantId: variant.id, quantity: 3 }] });
      expect(guest.cart.customerId).toBeNull();
      expect(guest.cart.sessionId).toMatch(/^sess-/);
      expect(guest.cart.currency).toBe("USD"); // live default
      const days = (guest.cart.expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
      expect(days).toBeGreaterThan(29.9); // 30-day TTL like CartRepository
      expect(days).toBeLessThan(30.1);
      expect(guest.items).toHaveLength(1);
      expect(guest.items[0]).toMatchObject({ variantId: variant.id, quantity: 3 });

      const mine = await createTestCart(db, {
        owner: { customerId: customer.id },
        currency: "USD",
        items: [{ variantId: variant.id }],
      });
      expect(mine.cart).toMatchObject({
        customerId: customer.id,
        sessionId: null,
        currency: "USD",
      });
      expect(mine.items[0]?.quantity).toBe(1);

      const empty = await createTestCart(db);
      expect(empty.items).toEqual([]);
    });

    it("keeps the cart ownership and item constraints", async () => {
      const { variant } = await createTestDefaultVariantProduct({ service: catalog });
      const customer = await createTestCustomer(db);
      await createTestCart(db, { owner: { customerId: customer.id } });
      await expect(createTestCart(db, { owner: { customerId: customer.id } })).rejects.toThrow();
      await expect(
        createTestCart(db, { items: [{ variantId: variant.id, quantity: 0 }] }),
      ).rejects.toThrow();
      await expect(
        createTestCart(db, {
          items: [{ variantId: variant.id }, { variantId: variant.id }],
        }),
      ).rejects.toThrow();
      expect(await countRows("carts")).toBe(1); // only the customer cart; failures are atomic
    });
  });

  describe("orders", () => {
    for (const currency of CURRENCIES) {
      for (const paymentStatus of PAYMENT_STATUSES) {
        it(`persists a consistent ${currency} ${paymentStatus} order`, async () => {
          const { order, items, paymentEvents } = await createTestOrder(db, {
            currency,
            paymentStatus,
            items: [
              { unitPrice: 1999, quantity: 3 },
              { quantity: 1 },
              { unitPrice: 5, quantity: 7 },
            ],
            shippingAmount: 150,
            taxAmount: 25,
          });

          const stored = (await db.select().from(orders).where(eq(orders.id, order.id)))[0]!;
          expect(stored.currency).toBe(currency);
          expect(stored.paymentStatus).toBe(paymentStatus);
          expect(stored.orderStatus).toBe(ORDER_STATE_BY_PAYMENT[paymentStatus].orderStatus);
          expect(stored.fulfillmentStatus).toBe(
            ORDER_STATE_BY_PAYMENT[paymentStatus].fulfillmentStatus,
          );

          expect(items).toHaveLength(3);
          for (const item of items) {
            expect(Number.isInteger(item.unitPrice)).toBe(true);
            expect(item.lineTotal).toBe(item.unitPrice * item.quantity);
            expect(item.title.length).toBeGreaterThan(0);
            expect(item.sku).toMatch(/^TEST-ORD-SKU-/);
            expect(item.selectedOptions).toEqual([]);
          }
          const subtotal = items.reduce((sum, item) => sum + item.lineTotal, 0);
          expect(subtotal).toBe(1999 * 3 + (currency === "PHP" ? 25000 : 2500) + 5 * 7);
          expect(stored.subtotalAmount).toBe(subtotal);
          expect(stored.shippingAmount).toBe(150);
          expect(stored.taxAmount).toBe(25);
          expect(stored.totalAmount).toBe(subtotal + 150 + 25);

          const expectedEvents = paymentStatus === "pending" ? 0 : 1;
          expect(paymentEvents).toHaveLength(expectedEvents);
          if (expectedEvents) {
            expect(paymentEvents[0]).toMatchObject({
              orderId: order.id,
              provider: "mock",
              status: paymentStatus === "failed" ? "failed" : "paid",
            });
          }
          const storedItems = await sql`SELECT 1 FROM order_items WHERE order_id = ${order.id}`;
          expect(storedItems).toHaveLength(3);
        });
      }
    }

    it("derives factory state defaults from the schema and docs/CHECKOUT.md section 7", () => {
      // Pending state: the schema column defaults are what checkout relies on.
      expect(ORDER_STATE_BY_PAYMENT.pending).toEqual({
        orderStatus: orders.orderStatus.default,
        fulfillmentStatus: orders.fulfillmentStatus.default,
      });
      expect(orders.paymentStatus.default).toBe("pending");

      // Terminal transitions: parsed from the documented lifecycle list.
      const doc = readFileSync(path.join(EXPECTED_ROOT, "docs/CHECKOUT.md"), "utf8");
      const documented: Record<string, { orderStatus: string; fulfillmentStatus: string }> = {};
      const pattern =
        /^- (created|paid|failed): order `(\w+)`, payment `(\w+)`, fulfillment `(\w+)`/gm;
      for (const match of doc.matchAll(pattern)) {
        documented[match[3]!] = { orderStatus: match[2]!, fulfillmentStatus: match[4]! };
      }
      expect(Object.keys(documented).sort()).toEqual(["failed", "paid", "pending"]);
      for (const status of ["pending", "paid", "failed"] as const) {
        expect(ORDER_STATE_BY_PAYMENT[status]).toEqual(documented[status]);
      }
    });

    it("rejects an empty items list unless explicitly allowed", async () => {
      await expect(createTestOrder(db, { items: [] })).rejects.toThrow(/empty items/);
      expect(await countRows("orders")).toBe(0);

      const { order, items } = await createTestOrder(db, { items: [], allowEmptyItems: true });
      expect(items).toEqual([]);
      expect(order).toMatchObject({ subtotalAmount: 0, totalAmount: 0 });
    });

    it("defaults orders and carts to USD while keeping PHP selectable", async () => {
      expect((await createPendingOrder(db)).order.currency).toBe("USD");
      expect((await createPendingOrder(db, { currency: "PHP" })).order.currency).toBe("PHP");
      expect((await createTestCart(db)).cart.currency).toBe("USD");
    });

    it("honours the cart currency override (PHP)", async () => {
      const { cart } = await createTestCart(db, { currency: "PHP" });
      expect(cart.currency).toBe("PHP");
    });

    it("gives every order a unique idempotency scope/key and a fingerprint", async () => {
      const customer = await createTestCustomer(db);
      const created = await Promise.all([
        createPendingOrder(db),
        createPendingOrder(db),
        createPaidOrder(db, { customerId: customer.id }),
        createPaidOrder(db, { customerId: customer.id }),
      ]);
      const [guestA, guestB, mineA, mineB] = created.map((entry) => entry.order);
      expect(guestA!.idempotencyScope).toMatch(/^session:/);
      expect(guestA!.customerId).toBeNull();
      expect(mineA!.idempotencyScope).toBe(`customer:${customer.id}`);
      expect(mineA!.customerId).toBe(customer.id);
      expect(mineA!.idempotencyKey).not.toBe(mineB!.idempotencyKey);
      expect(guestA!.idempotencyScope).not.toBe(guestB!.idempotencyScope);
      for (const { order } of created) expect(order.requestFingerprint).toMatch(/^[0-9a-f]{64}$/);

      await expect(
        createTestOrder(db, {
          idempotencyScope: mineA!.idempotencyScope,
          idempotencyKey: mineA!.idempotencyKey,
          customerId: customer.id,
        }),
      ).rejects.toThrow();
    });

    it("links items to real catalog rows and skips the payment event on request", async () => {
      const { product, variant } = await createTestDefaultVariantProduct({ service: catalog });
      const { order, items, paymentEvents } = await createPaidOrder(db, {
        items: [
          {
            variantId: variant.id,
            productId: product.id,
            sku: variant.sku,
            title: product.title,
            selectedOptions: [{ name: "Size", value: "M" }],
            unitPrice: 10000,
            quantity: 2,
          },
        ],
        paymentEvent: false,
      });
      expect(paymentEvents).toEqual([]);
      expect(items[0]).toMatchObject({
        orderId: order.id,
        variantId: variant.id,
        productId: product.id,
        sku: variant.sku,
        selectedOptions: [{ name: "Size", value: "M" }],
        lineTotal: 20000,
      });
    });

    it("keeps the real order constraints (nothing is bypassed)", async () => {
      await expect(createTestOrder(db, { items: [{ unitPrice: -1 }] })).rejects.toThrow();
      await expect(createTestOrder(db, { items: [{ quantity: 0 }] })).rejects.toThrow();
      await expect(createTestOrder(db, { shippingAmount: -1 })).rejects.toThrow();
      await expect(
        createTestOrder(db, { currency: "EUR" as unknown as FactoryCurrency }),
      ).rejects.toThrow();
      await expect(
        createTestOrder(db, { orderStatus: "bogus" as unknown as "pending" }),
      ).rejects.toThrow();
      expect(await countRows("orders")).toBe(0);
      expect(await countRows("order_items")).toBe(0);
    });

    it("selects exactly the valid orders with validOrderCondition (D-11)", async () => {
      const paidPhp = await createPaidOrder(db, { currency: "PHP" });
      const paidUsd = await createPaidOrder(db, { currency: "USD" });
      const completed = await createPaidOrder(db, {
        orderStatus: "completed",
        fulfillmentStatus: "delivered",
      });
      const invalid = [
        await createPendingOrder(db),
        await createFailedOrder(db),
        await createRefundedOrder(db),
        await createCancelledOrder(db),
        // Refunded but otherwise still confirmed/unfulfilled: excluded by payment_status alone.
        await createRefundedOrder(db, {
          orderStatus: "confirmed",
          fulfillmentStatus: "unfulfilled",
        }),
        await createPendingOrder(db, { currency: "USD" }),
        await createFailedOrder(db, { currency: "USD" }),
      ];
      expect(invalid[3]!.order).toMatchObject({
        paymentStatus: "paid",
        orderStatus: "cancelled",
      });
      expect(invalid[4]!.order).toMatchObject({
        paymentStatus: "refunded",
        orderStatus: "confirmed",
        fulfillmentStatus: "unfulfilled",
      });

      const validIds = [paidPhp, paidUsd, completed].map((entry) => entry.order.id).sort();

      const selected = await db.select({ id: orders.id }).from(orders).where(validOrderCondition());
      expect(selected.map((row) => row.id).sort()).toEqual(validIds);

      const aliased = alias(orders, "o");
      const viaAlias = await db
        .select({ id: aliased.id })
        .from(aliased)
        .where(validOrderCondition(aliased));
      expect(viaAlias.map((row) => row.id).sort()).toEqual(validIds);

      const selectedIds = new Set(selected.map((row) => row.id));
      for (const entry of invalid) expect(selectedIds.has(entry.order.id)).toBe(false);
      expect(await countRows("orders")).toBe(10);
    });
  });

  describe("shared cleanup helper", () => {
    async function populateEveryTable() {
      const customer = await createTestCustomer(db);
      await createTestAddress(db, customer.id);

      const category = await createTestCategory({ service: catalog });
      const collection = await createTestCollection({ service: catalog });
      const optioned = await createTestOptionProduct({ service: catalog });
      const size = optioned.options[0]!;
      const { variant } = await createTestActiveVariant({ service: catalog }, optioned.product.id, {
        sku: `CLEAN-${randomUUID()}`,
        optionSelections: [{ optionId: size.id, optionValueId: size.values[0]!.id }],
      });
      await assignTestPrimaryCategory({ service: catalog }, optioned.product.id, category.id);
      await assignTestCollections({ service: catalog }, optioned.product.id, [collection.id]);
      await catalog.adjustVariantInventory(variant.id, {
        deltaOnHand: 5,
        deltaReserved: 0,
        reason: "restock",
      });

      await createTestCart(db, {
        owner: { customerId: customer.id },
        items: [{ variantId: variant.id }],
      });
      const { order } = await createPaidOrder(db, {
        customerId: customer.id,
        items: [{ variantId: variant.id, productId: optioned.product.id }],
      });
      await db.insert(inventoryReservations).values({
        id: createId("res"),
        orderId: order.id,
        variantId: variant.id,
        quantity: 1,
        expiresAt: new Date(Date.now() + 60_000),
      });
      await db
        .insert(guestOrderAccessCapabilities)
        .values({ tokenDigest: `digest-${randomUUID()}`, orderId: order.id });
      await db.insert(rateLimitBuckets).values({
        scope: "contact_email",
        keyHash: "a".repeat(64),
        windowStart: new Date("2030-01-01T00:00:00.000Z"),
        hits: 1,
        expiresAt: new Date("2030-01-01T01:00:00.000Z"),
      });
      await db.insert(wishlists).values({
        id: createId("wish"),
        customerId: customer.id,
        variantId: variant.id,
      });
      await sql`
        INSERT INTO product_media (id, product_id, storage_key)
        VALUES (${createId("media")}, ${optioned.product.id}, ${`cleanup/${randomUUID()}.png`})
      `;
      await sql`INSERT INTO store_settings (id, store_name) VALUES (1, 'Cleanup Test Store')`;
      await sql`
        INSERT INTO session (id, expires_at, token, updated_at, user_id)
        VALUES (${createId("ses")}, now() + interval '1 hour', ${randomUUID()}, now(), ${customer.id})
      `;
      await sql`
        INSERT INTO account (id, account_id, provider_id, user_id, updated_at)
        VALUES (${createId("acc")}, ${customer.id}, 'credential', ${customer.id}, now())
      `;
      await sql`
        INSERT INTO verification (id, identifier, value, expires_at)
        VALUES (${createId("ver")}, ${customer.email}, ${randomUUID()}, now() + interval '1 hour')
      `;
      return { customer };
    }

    it("empties every listed table, auth included on request", async () => {
      await populateEveryTable();
      for (const table of TEST_DB_TABLE_ORDER) {
        expect(await countRows(table), `${table} should be populated`).toBeGreaterThan(0);
      }

      const { tables } = await resetTestDatabase(sql, { includeAuth: true });
      expect(tables).toEqual([...TEST_DB_TABLE_ORDER]);
      for (const table of TEST_DB_TABLE_ORDER) {
        expect(await countRows(table), `${table} should be empty`).toBe(0);
      }
    });

    it("default reset keeps auth tables and unrelated users, drops factory users", async () => {
      const { customer } = await populateEveryTable();
      const foreignUserId = createId("usr");
      const foreignEmail = `keep-${randomUUID()}@example.com`;
      await sql`
        INSERT INTO "user" (id, name, email, email_verified, role)
        VALUES (${foreignUserId}, 'Keep Me', ${foreignEmail}, true, 'customer')
      `;
      try {
        const { tables } = await resetTestDatabase(sql);
        expect(tables).not.toContain("user");
        for (const table of TEST_DB_TABLE_ORDER) {
          if (["session", "account", "verification", "user"].includes(table)) continue;
          expect(await countRows(table), `${table} should be empty`).toBe(0);
        }
        const kept = await sql`SELECT id FROM "user" WHERE id = ${foreignUserId}`;
        expect(kept).toHaveLength(1);
        const factoryUser = await sql`SELECT id FROM "user" WHERE id = ${customer.id}`;
        expect(factoryUser).toHaveLength(0);
        const sessions = await sql`SELECT id FROM session WHERE user_id = ${customer.id}`;
        expect(sessions).toHaveLength(0); // cascaded with the factory user
        expect(await db.select().from(customerAddresses)).toEqual([]);
      } finally {
        await sql`DELETE FROM "user" WHERE id = ${foreignUserId}`;
      }
    });

    it("is idempotent on an already empty database", async () => {
      await resetTestDatabase(sql);
      await expect(resetTestDatabase(sql)).resolves.toBeDefined();
    });

    describe("refuses any non-TEST target before writing", () => {
      function fakeClient(
        options: Record<string, unknown>,
        serverDatabase = "nomi_numi_shop_test",
        serverUser: string = credentials.user,
      ) {
        const unsafe = vi
          .fn()
          .mockResolvedValue([{ database_name: serverDatabase, database_user: serverUser }]);
        const begin = vi.fn();
        const client = { options, unsafe, begin } as unknown as postgres.Sql;
        return { client, unsafe, begin };
      }
      const testOptions = {
        host: ["127.0.0.1"],
        port: [55433],
        database: "nomi_numi_shop_test",
        user: credentials.user,
        path: false, // real postgres.js TCP defaults
        socket: undefined,
      };

      it.each([
        ["protected port 5433", { ...testOptions, port: [5433] }],
        ["DEV port", { ...testOptions, port: [55432] }],
        ["DEV database", { ...testOptions, database: "nomi_numi_shop_dev" }],
        ["unknown database", { ...testOptions, database: "postgres" }],
        ["non-loopback host", { ...testOptions, host: ["db.internal"] }],
        ["unix socket path", { ...testOptions, path: "/var/run/postgresql" }],
        ["custom socket", { ...testOptions, socket: () => undefined }],
      ])("%s", async (_label, options) => {
        const { client, unsafe, begin } = fakeClient(options);
        await expect(resetTestDatabase(client)).rejects.toThrow(/Refusing cleanup/);
        expect(unsafe).not.toHaveBeenCalled();
        expect(begin).not.toHaveBeenCalled();
      });

      it("a connection user other than the TEST user", async () => {
        const { client, unsafe, begin } = fakeClient({ ...testOptions, user: "postgres" });
        await expect(resetTestDatabase(client)).rejects.toThrow(/Refusing cleanup/);
        expect(unsafe).not.toHaveBeenCalled();
        expect(begin).not.toHaveBeenCalled();
      });

      it("a server that reports a different current_user", async () => {
        const { client, unsafe, begin } = fakeClient(
          testOptions,
          "nomi_numi_shop_test",
          "postgres",
        );
        await expect(resetTestDatabase(client)).rejects.toThrow(/Refusing cleanup/);
        expect(unsafe).toHaveBeenCalledTimes(1); // identity probe only, a read
        expect(begin).not.toHaveBeenCalled();
      });

      it("a server that reports a different database name", async () => {
        const { client, unsafe, begin } = fakeClient(testOptions, "nomi_numi_shop_dev");
        await expect(resetTestDatabase(client)).rejects.toThrow(/Refusing cleanup/);
        expect(unsafe).toHaveBeenCalledTimes(1); // identity probe only, a read
        expect(begin).not.toHaveBeenCalled();
      });
    });
  });
});
