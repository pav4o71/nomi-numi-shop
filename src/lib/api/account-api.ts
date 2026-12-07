import type { toPublicOrder } from "@/checkout/public";
import type { customerAddresses, wishlists } from "@/db/schema";

import { apiPath, apiRequest, type ApiResult, type Serialized } from "./http";

export type AccountOrder = Serialized<ReturnType<typeof toPublicOrder>>;
export type AccountAddress = Serialized<typeof customerAddresses.$inferSelect>;
export type AccountWishlistItem = Serialized<typeof wishlists.$inferSelect>;
export type AddressType = AccountAddress["type"];

export type AccountSummary = { ok: true; role: string; userId: string };

export type AddressInput = {
  type: AddressType;
  name: string;
  street: string;
  city: string;
  postalCode: string;
  country: string;
  isDefault?: boolean;
};
export type AddressUpdate = Partial<AddressInput>;

export function fetchAccount(): Promise<ApiResult<AccountSummary>> {
  return apiRequest<AccountSummary>(apiPath("account"));
}

export function fetchOrders(): Promise<ApiResult<AccountOrder[]>> {
  return apiRequest<AccountOrder[]>(apiPath("account", "orders"));
}

export function fetchAddresses(): Promise<ApiResult<AccountAddress[]>> {
  return apiRequest<AccountAddress[]>(apiPath("account", "addresses"));
}

/** Server responds 201 with the created address. */
export function createAddress(input: AddressInput): Promise<ApiResult<AccountAddress>> {
  return apiRequest<AccountAddress>(apiPath("account", "addresses"), {
    method: "POST",
    body: input,
  });
}

export function updateAddress(
  addressId: string,
  input: AddressUpdate,
): Promise<ApiResult<AccountAddress>> {
  return apiRequest<AccountAddress>(apiPath("account", "addresses", addressId), {
    method: "PATCH",
    body: input,
  });
}

/** Server responds 204; `data` is undefined. */
export function deleteAddress(addressId: string): Promise<ApiResult<void>> {
  return apiRequest<void>(apiPath("account", "addresses", addressId), { method: "DELETE" });
}

export function fetchWishlist(): Promise<ApiResult<AccountWishlistItem[]>> {
  return apiRequest<AccountWishlistItem[]>(apiPath("account", "wishlist"));
}

export function toggleWishlistItem(
  variantId: string,
  isAdded: boolean,
): Promise<ApiResult<{ success: true }>> {
  return apiRequest<{ success: true }>(apiPath("account", "wishlist"), {
    method: "POST",
    body: { variantId, isAdded },
  });
}
