"use client";

import React, { createContext, useContext } from "react";
import { createStore, useStore } from "zustand";
import useSWR, { useSWRConfig } from "swr";
import { addCartItem, fetchCart, removeCartItem, updateCartItem } from "@/lib/api/cart-api";
import type { ApiResult } from "@/lib/api/http";
import type { PublicCart } from "./public";

const CART_KEY = "/api/cart";

interface CartState {
  isCartOpen: boolean;
  openCart: () => void;
  closeCart: () => void;
  toggleCart: () => void;
}

type CartStore = ReturnType<typeof createCartStore>;

const createCartStore = () =>
  createStore<CartState>()((set) => ({
    isCartOpen: false,
    openCart: () => set({ isCartOpen: true }),
    closeCart: () => set({ isCartOpen: false }),
    toggleCart: () => set((state) => ({ isCartOpen: !state.isCartOpen })),
  }));

const CartContext = createContext<CartStore | null>(null);

export function CartProvider({ children }: { children: React.ReactNode }) {
  const [store] = React.useState(() => createCartStore());

  return <CartContext.Provider value={store}>{children}</CartContext.Provider>;
}

export function useCartUI() {
  const store = useContext(CartContext);
  if (!store) throw new Error("Missing CartContext.Provider in the tree");
  return useStore(store);
}

export function useCartData() {
  const { data, error, mutate, isLoading } = useSWR<PublicCart>(CART_KEY, fetchCart);

  return {
    cart: data,
    isLoading,
    isError: error,
    mutateCart: mutate,
  };
}

/**
 * Cart mutations. On success the SWR cache is set to the server's returned cart
 * (no refetch). On failure the cart is revalidated so the UI reflects server
 * state, and the `ClientApiError` is returned. Network failures revalidate and
 * rethrow. Callers must check `ok`.
 */
export function useCartApi() {
  const { mutate } = useSWRConfig();

  const run = React.useCallback(
    async (call: () => Promise<ApiResult<PublicCart>>): Promise<ApiResult<PublicCart>> => {
      // Promise-form mutate so SWR discards results that resolve out of order.
      let result: ApiResult<PublicCart> | undefined;
      try {
        await mutate(
          CART_KEY,
          call().then((r) => {
            result = r;
            if (!r.ok) throw r;
            return r.data;
          }),
          { revalidate: false },
        );
        return result!;
      } catch (error) {
        // The request may have reached the server: reflect server state.
        await mutate(CART_KEY);
        if (result && !result.ok) return result;
        throw error; // network failure: rethrown after revalidating
      }
    },
    [mutate],
  );

  return React.useMemo(
    () => ({
      addItem: (variantId: string, quantity: number) => run(() => addCartItem(variantId, quantity)),
      updateItem: (itemId: string, quantity: number) => run(() => updateCartItem(itemId, quantity)),
      removeItem: (itemId: string) => run(() => removeCartItem(itemId)),
    }),
    [run],
  );
}
