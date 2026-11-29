/**
 * Persisted TEST commerce factories (CRM F2): users, addresses, carts, orders.
 *
 * Every factory takes the drizzle db (or a transaction) used by the local
 * suites plus optional overrides and returns the created row(s). Rows satisfy
 * the real DB constraints (CHECKs, FKs, uniques); nothing bypasses them, so an
 * invalid override fails in Postgres. Money is integer minor units, currency
 * is PHP or USD. TEST only; pair with `resetTestDatabase`.
 *
 * Users have no `account` (credential) row: service-level tests never log in.
 * Flows that need a real session go through Better Auth sign-up instead.
 */

import { createHash, randomUUID } from "node:crypto";

import type { ExtractTablesWithRelations } from "drizzle-orm";
import type { PgTransaction } from "drizzle-orm/pg-core";
import type { PostgresJsDatabase, PostgresJsQueryResultHKT } from "drizzle-orm/postgres-js";

import * as schema from "@/db/schema";
import {
  carts,
  cartItems,
  customerAddresses,
  orderItems,
  orders,
  paymentEvents,
  user,
} from "@/db/schema";
import { createId } from "@/lib/ids";

import { FACTORY_EMAIL_DOMAIN } from "./test-db-cleanup";

type Schema = typeof schema;
export type FactoryExecutor =
  | PostgresJsDatabase<Schema>
  | PgTransaction<PostgresJsQueryResultHKT, Schema, ExtractTablesWithRelations<Schema>>;

export type FactoryCurrency = "PHP" | "USD";
export type FactoryPaymentStatus = "pending" | "paid" | "failed" | "refunded";

export type UserRow = typeof user.$inferSelect;
export type AddressRow = typeof customerAddresses.$inferSelect;
export type CartRow = typeof carts.$inferSelect;
export type CartItemRow = typeof cartItems.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;
export type OrderItemRow = typeof orderItems.$inferSelect;
export type PaymentEventRow = typeof paymentEvents.$inferSelect;

/** Live storefront default (src/app/api/checkout/route.ts). PHP stays selectable. */
const DEFAULT_CURRENCY: FactoryCurrency = "USD";

/** Same 30-day TTL as src/cart/repository.ts createCart. */
function thirtyDaysFromNow(): Date {
  const expiresAt = new Date();
  expiresAt.setDate(expiresAt.getDate() + 30);
  return expiresAt;
}

function uniqueToken(): string {
  return randomUUID();
}

// ---------------------------------------------------------------- users

export type UserOverrides = Partial<typeof user.$inferInsert>;

/** Verified customer by default. Unique `@nomi-numi.test` email per call. */
export async function createTestUser(
  db: FactoryExecutor,
  overrides: UserOverrides = {},
): Promise<UserRow> {
  const [row] = await db
    .insert(user)
    .values({
      id: createId("usr"),
      name: "Test Customer",
      email: `user-${uniqueToken()}@${FACTORY_EMAIL_DOMAIN}`,
      emailVerified: true,
      role: "customer",
      ...overrides,
    })
    .returning();
  return row!;
}

export function createTestCustomer(
  db: FactoryExecutor,
  overrides: Omit<UserOverrides, "role"> = {},
): Promise<UserRow> {
  return createTestUser(db, { ...overrides, role: "customer" });
}

export function createTestAdmin(
  db: FactoryExecutor,
  overrides: Omit<UserOverrides, "role"> = {},
): Promise<UserRow> {
  return createTestUser(db, { name: "Test Admin", ...overrides, role: "admin" });
}

// ------------------------------------------------------------ addresses

export type AddressOverrides = Partial<typeof customerAddresses.$inferInsert>;

/** Address for `customerId`. Defaults to a PH shipping address, not default. */
export async function createTestAddress(
  db: FactoryExecutor,
  customerId: string,
  overrides: AddressOverrides = {},
): Promise<AddressRow> {
  const [row] = await db
    .insert(customerAddresses)
    .values({
      id: createId("addr"),
      customerId,
      type: "shipping",
      name: "Test Recipient",
      street: "1 Test Street",
      city: "Makati",
      postalCode: "1200",
      country: "PH",
      isDefault: false,
      ...overrides,
    })
    .returning();
  return row!;
}

/** Same as `createTestAddress` with a US address. */
export function createTestUsAddress(
  db: FactoryExecutor,
  customerId: string,
  overrides: AddressOverrides = {},
): Promise<AddressRow> {
  return createTestAddress(db, customerId, {
    city: "Portland",
    postalCode: "97201",
    country: "US",
    ...overrides,
  });
}

// ---------------------------------------------------------------- carts

export type CartOwner = { customerId: string } | { sessionId: string };

export type CartItemSpec = { variantId: string; quantity?: number };

export type CartOverrides = {
  /** Exactly one owner; default is a fresh guest session. */
  owner?: CartOwner;
  currency?: FactoryCurrency;
  expiresAt?: Date;
  items?: CartItemSpec[];
};

/**
 * Guest (session) or customer cart with optional items. Item variants must
 * already exist (see catalog-factories); the unique (cart, variant) rule holds.
 * Atomic: a rejected item leaves no cart behind.
 */
export async function createTestCart(
  db: FactoryExecutor,
  overrides: CartOverrides = {},
): Promise<{ cart: CartRow; items: CartItemRow[] }> {
  return db.transaction((tx) => insertCart(tx, overrides));
}

async function insertCart(
  db: FactoryExecutor,
  overrides: CartOverrides,
): Promise<{ cart: CartRow; items: CartItemRow[] }> {
  const owner: CartOwner = overrides.owner ?? { sessionId: `sess-${uniqueToken()}` };
  const [cart] = await db
    .insert(carts)
    .values({
      id: createId("crt"),
      customerId: "customerId" in owner ? owner.customerId : null,
      sessionId: "sessionId" in owner ? owner.sessionId : null,
      currency: overrides.currency ?? DEFAULT_CURRENCY,
      expiresAt: overrides.expiresAt ?? thirtyDaysFromNow(),
    })
    .returning();

  const specs = overrides.items ?? [];
  const items =
    specs.length === 0
      ? []
      : await db
          .insert(cartItems)
          .values(
            specs.map((spec) => ({
              id: createId("crt_itm"),
              cartId: cart!.id,
              variantId: spec.variantId,
              quantity: spec.quantity ?? 1,
            })),
          )
          .returning();
  return { cart: cart!, items };
}

// --------------------------------------------------------------- orders

export type OrderItemSpec = {
  /** Optional links to real catalog rows; null snapshots survive deletion. */
  variantId?: string | null;
  productId?: string | null;
  sku?: string | null;
  title?: string;
  selectedOptions?: Array<{ name: string; value: string }>;
  unitPrice?: number;
  quantity?: number;
};

export type OrderOverrides = {
  currency?: FactoryCurrency;
  paymentStatus?: FactoryPaymentStatus;
  orderStatus?: OrderRow["orderStatus"];
  fulfillmentStatus?: OrderRow["fulfillmentStatus"];
  /** Customer order when set; otherwise a guest order (customer_id NULL). */
  customerId?: string | null;
  email?: string;
  items?: OrderItemSpec[];
  shippingAmount?: number;
  taxAmount?: number;
  /** Persist a payment_events row for paid/failed/refunded. Default true. */
  paymentEvent?: boolean;
  /** Allow a zero-item, zero-total order. Checkout never produces one. Default false. */
  allowEmptyItems?: boolean;
  createdAt?: Date;
  idempotencyKey?: string;
  idempotencyScope?: string;
};

/**
 * Default statuses per docs/CHECKOUT.md section 7. The `refunded` mapping is a
 * PLACEHOLDER: refund rules do not exist yet (COMMERCE_RULES section 15), so
 * override it freely and revisit when they are designed.
 */
export const ORDER_STATE_BY_PAYMENT: Record<
  FactoryPaymentStatus,
  {
    orderStatus: OrderRow["orderStatus"];
    fulfillmentStatus: OrderRow["fulfillmentStatus"];
  }
> = {
  pending: { orderStatus: "pending", fulfillmentStatus: "unfulfilled" },
  paid: { orderStatus: "confirmed", fulfillmentStatus: "unfulfilled" },
  failed: { orderStatus: "cancelled", fulfillmentStatus: "cancelled" },
  refunded: { orderStatus: "cancelled", fulfillmentStatus: "cancelled" },
};

const DEFAULT_UNIT_PRICE: Record<FactoryCurrency, number> = { PHP: 25000, USD: 2500 };

export type CreatedOrder = {
  order: OrderRow;
  items: OrderItemRow[];
  paymentEvents: PaymentEventRow[];
};

/**
 * Order with snapshot items and consistent totals:
 * subtotal = sum(unit_price * quantity), total = subtotal + shipping + tax.
 * Atomic: a rejected item or event row leaves no order behind. Currency
 * defaults to USD (live default); an empty `items` list is rejected unless
 * `allowEmptyItems` is set.
 *
 * Does NOT reproduce everything checkout writes:
 * - no `inventory_reservations` and no inventory ledger movements;
 * - no `guest_order_access_capabilities` row for guest orders.
 * So `processPaymentWebhook` on a factory pending order fails (no reservations
 * to commit); use `CheckoutService` for payment/reservation flows.
 * - the request fingerprint is shape-compatible with checkout's, not
 *   byte-identical.
 *
 * Idempotency scope/key/fingerprint are unique per call (guest orders use a
 * `session:` scope, customer orders a `customer:` scope, like checkout).
 */
export async function createTestOrder(
  db: FactoryExecutor,
  overrides: OrderOverrides = {},
): Promise<CreatedOrder> {
  return db.transaction((tx) => insertOrder(tx, overrides));
}

async function insertOrder(db: FactoryExecutor, overrides: OrderOverrides): Promise<CreatedOrder> {
  const currency = overrides.currency ?? DEFAULT_CURRENCY;
  const paymentStatus = overrides.paymentStatus ?? "pending";
  const state = ORDER_STATE_BY_PAYMENT[paymentStatus];
  const customerId = overrides.customerId ?? null;
  const email = (overrides.email ?? `buyer-${uniqueToken()}@${FACTORY_EMAIL_DOMAIN}`).toLowerCase();
  const orderId = createId("ord");

  const specs: OrderItemSpec[] = overrides.items ?? [{}];
  if (specs.length === 0 && !overrides.allowEmptyItems) {
    throw new Error("createTestOrder: empty items rejected (pass allowEmptyItems: true to opt in)");
  }
  const itemRows = specs.map((spec, index) => {
    const unitPrice = spec.unitPrice ?? DEFAULT_UNIT_PRICE[currency];
    const quantity = spec.quantity ?? 2;
    return {
      id: createId("oi"),
      orderId,
      variantId: spec.variantId ?? null,
      productId: spec.productId ?? null,
      sku: spec.sku === undefined ? `TEST-ORD-SKU-${index + 1}-${uniqueToken()}` : spec.sku,
      title: spec.title ?? `Test Order Item ${index + 1}`,
      selectedOptions: spec.selectedOptions ?? [],
      unitPrice,
      quantity,
      lineTotal: unitPrice * quantity,
    };
  });

  const subtotalAmount = itemRows.reduce((sum, item) => sum + item.lineTotal, 0);
  const shippingAmount = overrides.shippingAmount ?? 0;
  const taxAmount = overrides.taxAmount ?? 0;

  const scope =
    overrides.idempotencyScope ??
    (customerId ? `customer:${customerId}` : `session:sess-${uniqueToken()}`);
  const fingerprint = createHash("sha256")
    .update(
      JSON.stringify({
        email,
        currency,
        lines: itemRows.map((item) => `${item.variantId ?? item.sku}:${item.quantity}`).sort(),
      }),
    )
    .digest("hex");

  const [order] = await db
    .insert(orders)
    .values({
      id: orderId,
      customerId,
      email,
      currency,
      orderStatus: overrides.orderStatus ?? state.orderStatus,
      paymentStatus,
      fulfillmentStatus: overrides.fulfillmentStatus ?? state.fulfillmentStatus,
      subtotalAmount,
      shippingAmount,
      taxAmount,
      totalAmount: subtotalAmount + shippingAmount + taxAmount,
      idempotencyScope: scope,
      idempotencyKey: overrides.idempotencyKey ?? `idem-${uniqueToken()}`,
      requestFingerprint: fingerprint,
      ...(overrides.createdAt ? { createdAt: overrides.createdAt } : {}),
    })
    .returning();

  // drizzle rejects values([]); an opted-in empty order simply has no item rows.
  const items =
    itemRows.length === 0 ? [] : await db.insert(orderItems).values(itemRows).returning();

  const eventStatus =
    paymentStatus === "failed" ? "failed" : paymentStatus === "pending" ? null : "paid";
  const events =
    eventStatus && (overrides.paymentEvent ?? true)
      ? await db
          .insert(paymentEvents)
          .values({
            id: createId("pay_evt"),
            orderId,
            provider: "mock",
            providerEventId: `mock-evt-${uniqueToken()}`,
            status: eventStatus,
          })
          .returning()
      : [];

  return { order: order!, items, paymentEvents: events };
}

type PresetOverrides = Omit<OrderOverrides, "paymentStatus">;

export function createPendingOrder(db: FactoryExecutor, overrides: PresetOverrides = {}) {
  return createTestOrder(db, { ...overrides, paymentStatus: "pending" });
}

/** Paid: order confirmed, fulfillment unfulfilled, `paid` mock event. A valid order (D-11). */
export function createPaidOrder(db: FactoryExecutor, overrides: PresetOverrides = {}) {
  return createTestOrder(db, { ...overrides, paymentStatus: "paid" });
}

/** Failed payment: order cancelled, fulfillment cancelled, `failed` mock event. */
export function createFailedOrder(db: FactoryExecutor, overrides: PresetOverrides = {}) {
  return createTestOrder(db, { ...overrides, paymentStatus: "failed" });
}

/** Refunded: factory convention is order and fulfillment cancelled. */
export function createRefundedOrder(db: FactoryExecutor, overrides: PresetOverrides = {}) {
  return createTestOrder(db, { ...overrides, paymentStatus: "refunded" });
}

/**
 * Cancelled after payment: payment stays `paid` while order_status is
 * `cancelled`. Not a valid order (D-11) despite the paid payment status.
 */
export function createCancelledOrder(db: FactoryExecutor, overrides: PresetOverrides = {}) {
  return createTestOrder(db, {
    orderStatus: "cancelled",
    fulfillmentStatus: "cancelled",
    ...overrides,
    paymentStatus: "paid",
  });
}
