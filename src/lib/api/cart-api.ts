import type { PublicCart } from "@/cart/public";

import { apiPath, apiRequest, type ApiResult, type RequestOptions } from "./http";

export type { PublicCart };

/** SWR fetcher. Throws on non-OK or a non-object body so SWR records an error. */
export async function fetchCart(): Promise<PublicCart> {
  const result = await apiRequest<PublicCart>(apiPath("cart"));
  if (!result.ok) throw new Error(`Cart request failed (${result.status}): ${result.message}`);
  if (typeof result.data !== "object" || result.data === null) {
    throw new Error("Cart request returned an invalid body");
  }
  return result.data;
}

function cartMutation(path: string, options: RequestOptions): Promise<ApiResult<PublicCart>> {
  // expectObject: never resolves ok with a non-object body, so `undefined` is never cached.
  return apiRequest<PublicCart>(path, { ...options, expectObject: true });
}

export function addCartItem(variantId: string, quantity: number): Promise<ApiResult<PublicCart>> {
  return cartMutation(apiPath("cart"), { method: "POST", body: { variantId, quantity } });
}

/** quantity 0 removes the line on the server. */
export function updateCartItem(itemId: string, quantity: number): Promise<ApiResult<PublicCart>> {
  return cartMutation(apiPath("cart", itemId), { method: "PATCH", body: { quantity } });
}

/** The server returns the updated cart. */
export function removeCartItem(itemId: string): Promise<ApiResult<PublicCart>> {
  return cartMutation(apiPath("cart", itemId), { method: "DELETE" });
}
