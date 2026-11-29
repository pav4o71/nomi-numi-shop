// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import * as React from "react";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useCartApi, useCartData } from "@/cart/client";

const fetchMock = vi.fn();

const emptyCart = { id: "c1", currency: "USD", items: [], totalAmount: 0 };
const fullCart = { ...emptyCart, totalAmount: 500 };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
  );
}

function useBoth() {
  return { data: useCartData(), api: useCartApi() };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function gets() {
  return fetchMock.mock.calls.filter(([, init]) => (init as RequestInit).method === "GET").length;
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useCartApi", () => {
  it("success sets the cache without a second GET", async () => {
    fetchMock.mockResolvedValueOnce(json(emptyCart));
    const { result } = renderHook(useBoth, { wrapper });
    await waitFor(() => expect(result.current.data.cart).toEqual(emptyCart));
    expect(gets()).toBe(1);

    fetchMock.mockResolvedValueOnce(json(fullCart));
    let res: Awaited<ReturnType<typeof result.current.api.addItem>> | undefined;
    await act(async () => {
      res = await result.current.api.addItem("v1", 1);
    });

    expect(res).toEqual({ ok: true, data: fullCart });
    await waitFor(() => expect(result.current.data.cart).toEqual(fullCart));
    expect(gets()).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("failure revalidates with a GET and returns the error", async () => {
    fetchMock.mockResolvedValueOnce(json(emptyCart));
    const { result } = renderHook(useBoth, { wrapper });
    await waitFor(() => expect(result.current.data.cart).toEqual(emptyCart));

    fetchMock.mockResolvedValueOnce(json({ error: "Not enough stock" }, 409));
    fetchMock.mockResolvedValueOnce(json(fullCart));
    let res: Awaited<ReturnType<typeof result.current.api.updateItem>> | undefined;
    await act(async () => {
      res = await result.current.api.updateItem("i1", 99);
    });

    expect(res).toMatchObject({ ok: false, kind: "conflict", message: "Not enough stock" });
    await waitFor(() => expect(gets()).toBe(2));
    await waitFor(() => expect(result.current.data.cart).toEqual(fullCart));
  });

  it("removeItem updates the cache from the returned cart", async () => {
    fetchMock.mockResolvedValueOnce(json(fullCart));
    const { result } = renderHook(useBoth, { wrapper });
    await waitFor(() => expect(result.current.data.cart).toEqual(fullCart));

    fetchMock.mockResolvedValueOnce(json(emptyCart));
    await act(async () => {
      await result.current.api.removeItem("i1");
    });
    await waitFor(() => expect(result.current.data.cart).toEqual(emptyCart));
    expect(gets()).toBe(1);
  });

  it("network failure revalidates and rethrows", async () => {
    fetchMock.mockResolvedValueOnce(json(emptyCart));
    const { result } = renderHook(useBoth, { wrapper });
    await waitFor(() => expect(result.current.data.cart).toEqual(emptyCart));

    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    fetchMock.mockResolvedValueOnce(json(fullCart));
    await act(async () => {
      await expect(result.current.api.addItem("v1", 1)).rejects.toThrow("offline");
    });
    await waitFor(() => expect(gets()).toBe(2));
    await waitFor(() => expect(result.current.data.cart).toEqual(fullCart));
  });

  it("out-of-order responses: the later request wins", async () => {
    fetchMock.mockResolvedValueOnce(json(emptyCart));
    const { result } = renderHook(useBoth, { wrapper });
    await waitFor(() => expect(result.current.data.cart).toEqual(emptyCart));

    const slow = deferred<Response>();
    const fast = deferred<Response>();
    fetchMock.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);

    let pA!: Promise<unknown>;
    let pB!: Promise<unknown>;
    act(() => {
      pA = result.current.api.updateItem("i1", 1);
      pB = result.current.api.updateItem("i1", 2);
    });
    await act(async () => {
      fast.resolve(json({ ...emptyCart, totalAmount: 200 }));
      await pB;
    });
    await act(async () => {
      slow.resolve(json({ ...emptyCart, totalAmount: 100 }));
      await pA;
    });

    expect(result.current.data.cart?.totalAmount).toBe(200);
    expect(gets()).toBe(1);
  });

  it("useCartData exposes isError after a non-OK GET", async () => {
    fetchMock.mockResolvedValue(json({ error: "x" }, 500));
    const { result } = renderHook(() => useCartData(), { wrapper });
    await waitFor(() => expect(result.current.isError).toBeTruthy());
    expect(result.current.cart).toBeUndefined();
  });
});
