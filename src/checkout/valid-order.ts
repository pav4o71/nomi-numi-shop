/**
 * D-11 valid-order predicate (docs/CRM.md). A valid order is
 * `payment_status = 'paid' AND order_status <> 'cancelled'`.
 * Reviews, CRM and reports must use this single definition.
 */

import { eq, ne, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";

import { orders } from "@/db/schema";

export const VALID_ORDER_PAYMENT_STATUS = "paid" as const;
export const EXCLUDED_ORDER_STATUS = "cancelled" as const;

export type ValidOrderStatusFields = {
  paymentStatus: string;
  orderStatus: string;
};

export function isValidOrder(order: ValidOrderStatusFields): boolean {
  return (
    order.paymentStatus === VALID_ORDER_PAYMENT_STATUS &&
    order.orderStatus !== EXCLUDED_ORDER_STATUS
  );
}

/** Status columns of the orders table or of an alias of it (`alias(orders, "o")`). */
export type ValidOrderColumns = {
  paymentStatus: AnyPgColumn;
  orderStatus: AnyPgColumn;
};

/** SQL fragment for WHERE / FILTER clauses. `table` may be an aliased orders table. */
export function validOrderCondition(table: ValidOrderColumns = orders): SQL {
  return sql`(${eq(table.paymentStatus, VALID_ORDER_PAYMENT_STATUS)} and ${ne(table.orderStatus, EXCLUDED_ORDER_STATUS)})`;
}
