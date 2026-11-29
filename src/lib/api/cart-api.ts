import type { PublicCart } from "@/cart/public";

import { apiPath, apiRequest, type ApiResult } from "./http";

export type { PublicCart };

/** SWR fetcher. Throws on non-OK so SWR surfaces `error`. */
export async function fetchCart(): Promise<PublicCart> {
  const result = await apiRequest<PublicCart>(apiPath("cart"));
  if (!result.ok) throw new Error(`Cart request failed (${result.status}): ${result.message}`);
  return result.data;
}

export function addCartItem(variantId: string, quantity: number): Promise<ApiResult<PublicCart>> {
  return apiRequest<PublicCart>(apiPath("cart"), { method: "POST", body: { variantId, quantity } });
}

/** quantity 0 removes the line on the server. */
export function updateCartItem(itemId: string, quantity: number): Promise<ApiResult<PublicCart>> {
  return apiRequest<PublicCart>(apiPath("cart", itemId), { method: "PATCH", body: { quantity } });
}

/** The server returns the updated cart. */
export function removeCartItem(itemId: string): Promise<ApiResult<PublicCart>> {
  return apiRequest<PublicCart>(apiPath("cart", itemId), { method: "DELETE" });
}
