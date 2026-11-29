/**
 * F1 foundations: opaque id generator (docs/CRM.md §6.3), the D-11 valid-order
 * predicate, and the shared `AppDb` boundary type. Portable and database-free.
 */
import { alias, PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, expectTypeOf, it } from "vitest";

import { createCatalogId } from "@/catalog/ids";
import { orders } from "@/db/schema";
import type { getRuntimeDb } from "@/db/runtime";
import type { AppDb, AppExecutor, AppTx } from "@/db/types";
import { createId } from "@/lib/ids";
import {
  EXCLUDED_ORDER_STATUS,
  VALID_ORDER_PAYMENT_STATUS,
  isValidOrder,
  validOrderCondition,
} from "@/checkout/valid-order";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";

/* -------------------------------------------------------------------------- */
/* createId                                                                   */
/* -------------------------------------------------------------------------- */

const CURRENT_PREFIXES = [
  "cat",
  "col",
  "crt",
  "crt_itm",
  "cus",
  "ivm",
  "oi",
  "opt",
  "ord",
  "oval",
  "pay_evt",
  "price",
  "prod",
  "res",
  "var",
  "vov",
];

// docs/CRM.md §6.3
const CRM_PREFIXES = [
  "aud",
  "act",
  "note",
  "tag",
  "lead",
  "lmsg",
  "mcon",
  "mcc",
  "tcmp",
  "oatt",
  "prq",
  "sup",
  "supv",
  "po",
  "pol",
  "porc",
  "porl",
  "shp",
  "shpi",
  "dsf",
  "dsfl",
  "seg",
];

describe("createId", () => {
  it("produces prefix_<uuid>", () => {
    expect(createId("prod")).toMatch(new RegExp(`^prod_${UUID}$`));
    expect(createId("crt_itm")).toMatch(new RegExp(`^crt_itm_${UUID}$`));
  });

  it("is unique across calls", () => {
    const ids = new Set(Array.from({ length: 500 }, () => createId("ord")));
    expect(ids.size).toBe(500);
  });

  it.each(CURRENT_PREFIXES)("accepts the current prefix %s", (prefix) => {
    expect(createId(prefix).startsWith(`${prefix}_`)).toBe(true);
  });

  it.each(CRM_PREFIXES)("accepts the CRM prefix %s", (prefix) => {
    expect(createId(prefix)).toMatch(new RegExp(`^${prefix}_${UUID}$`));
  });

  it("has no duplicate prefixes across current and CRM sets", () => {
    const all = [...CURRENT_PREFIXES, ...CRM_PREFIXES];
    expect(new Set(all).size).toBe(all.length);
  });

  it("accepts digits after the first character and exactly 24 characters", () => {
    expect(() => createId("a1")).not.toThrow();
    expect(() => createId("a_1")).not.toThrow();
    expect(() => createId("a".repeat(24))).not.toThrow();
  });

  it.each([
    ["empty", ""],
    ["uppercase", "Prod"],
    ["starts with a digit", "1prod"],
    ["leading underscore", "_prod"],
    ["trailing underscore", "prod_"],
    ["double underscore", "pro__d"],
    ["hyphen", "pro-d"],
    ["space", "prod id"],
    ["dot", "prod."],
    ["path traversal", "../prod"],
    ["slash", "a/b"],
    ["non-ASCII", "prodé"],
    ["newline", "prod\n"],
    ["25 characters", "a".repeat(25)],
  ])("rejects an invalid prefix: %s", (_name, prefix) => {
    expect(() => createId(prefix)).toThrow(/Invalid id prefix/);
  });

  it.each([[null], [undefined], [42], [{}], [["prod"]]])(
    "rejects a non-string prefix %j",
    (prefix) => {
      expect(() => createId(prefix as unknown as string)).toThrow(/Invalid id prefix/);
    },
  );
});

describe("createCatalogId", () => {
  it("keeps the shared prefix_<uuid> format", () => {
    expect(createCatalogId("prod")).toMatch(new RegExp(`^prod_${UUID}$`));
    expect(createCatalogId("vov")).toMatch(new RegExp(`^vov_${UUID}$`));
  });

  it("enforces the same prefix grammar as createId", () => {
    expect(() => createCatalogId("Bad Prefix")).toThrow(/Invalid id prefix/);
    expect(() => createCatalogId("")).toThrow(/Invalid id prefix/);
  });
});

/* -------------------------------------------------------------------------- */
/* isValidOrder / validOrderCondition (D-11)                                  */
/* -------------------------------------------------------------------------- */

const PAYMENT_STATUSES = ["pending", "paid", "failed", "refunded"] as const;
const ORDER_STATUSES = ["pending", "confirmed", "cancelled", "completed"] as const;

describe("isValidOrder", () => {
  it("covers every status the schema defines (a new status needs a D-11 decision)", () => {
    expect([...orders.paymentStatus.enumValues]).toEqual([...PAYMENT_STATUSES]);
    expect([...orders.orderStatus.enumValues]).toEqual([...ORDER_STATUSES]);
  });

  const table = PAYMENT_STATUSES.flatMap((paymentStatus) =>
    ORDER_STATUSES.map(
      (orderStatus) =>
        [
          paymentStatus,
          orderStatus,
          paymentStatus === "paid" && orderStatus !== "cancelled",
        ] as const,
    ),
  );

  it.each(table)("payment=%s order=%s is valid: %s", (paymentStatus, orderStatus, expected) => {
    expect(isValidOrder({ paymentStatus, orderStatus })).toBe(expected);
  });

  it("has exactly the three valid combinations (paid x pending|confirmed|completed)", () => {
    const valid = table.filter(([, , ok]) => ok).map(([p, o]) => `${p}/${o}`);
    expect(valid).toEqual(["paid/pending", "paid/confirmed", "paid/completed"]);
  });

  it("is case-sensitive and rejects unknown statuses", () => {
    expect(isValidOrder({ paymentStatus: "PAID", orderStatus: "confirmed" })).toBe(false);
    expect(isValidOrder({ paymentStatus: "paid", orderStatus: "CANCELLED" })).toBe(true);
    expect(isValidOrder({ paymentStatus: "", orderStatus: "" })).toBe(false);
  });

  it("exports the constants the predicate is built from", () => {
    expect(VALID_ORDER_PAYMENT_STATUS).toBe("paid");
    expect(EXCLUDED_ORDER_STATUS).toBe("cancelled");
  });
});

describe("validOrderCondition", () => {
  const dialect = new PgDialect();

  it("renders payment_status = paid AND order_status <> cancelled with bound params", () => {
    const query = dialect.sqlToQuery(validOrderCondition());
    expect(query.sql).toBe('("orders"."payment_status" = $1 and "orders"."order_status" <> $2)');
    expect(query.params).toEqual(["paid", "cancelled"]);
  });

  it("targets an aliased orders table", () => {
    const o = alias(orders, "o");
    const query = dialect.sqlToQuery(validOrderCondition(o));
    expect(query.sql).toBe('("o"."payment_status" = $1 and "o"."order_status" <> $2)');
    expect(query.params).toEqual(["paid", "cancelled"]);
  });

  it("never inlines status literals into the SQL text", () => {
    const { sql } = dialect.sqlToQuery(validOrderCondition());
    expect(sql).not.toContain("paid");
    expect(sql).not.toContain("cancelled");
  });
});

/* -------------------------------------------------------------------------- */
/* AppDb boundary types (compile-time; checked by `pnpm typecheck`)           */
/* -------------------------------------------------------------------------- */

describe("AppDb / AppTx / AppExecutor types", () => {
  it("getRuntimeDb() is assignable to AppDb without a cast", () => {
    // Types only: `getRuntimeDb` is a type import, so no DB env or client loads.
    const assign = (runtimeDb: ReturnType<typeof getRuntimeDb>): AppDb => runtimeDb;
    expectTypeOf<ReturnType<typeof getRuntimeDb>>().toExtend<AppDb>();
    expect(typeof assign).toBe("function");
  });

  it("AppDb and AppTx are both accepted as an AppExecutor", () => {
    expectTypeOf<AppDb>().toExtend<AppExecutor>();
    expectTypeOf<AppTx>().toExtend<AppExecutor>();
  });

  it("AppDb exposes the schema tables to the relational query API", () => {
    expectTypeOf<AppDb["query"]>().toHaveProperty("orders");
  });
});
