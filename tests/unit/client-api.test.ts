import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addCartItem,
  apiPath,
  createAddress,
  deleteAddress,
  fetchAccount,
  fetchAddresses,
  fetchCart,
  fetchOrders,
  fetchWishlist,
  removeCartItem,
  submitCheckout,
  toggleWishlistItem,
  updateAddress,
  updateCartItem,
} from "@/lib/api";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

const cart = { id: "c1", currency: "USD", items: [], totalAmount: 0 };
const ID = "a/b?c#d";
const ENC = "a%2Fb%3Fc%23d";

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, init, headers: (init.headers ?? {}) as Record<string, string> };
}

describe("apiPath", () => {
  it("encodes every segment", () => {
    expect(apiPath("cart", ID)).toBe(`/api/cart/${ENC}`);
  });
});

describe("cart api", () => {
  it("fetchCart GETs and returns the cart", async () => {
    fetchMock.mockResolvedValue(json(cart));
    await expect(fetchCart()).resolves.toEqual(cart);
    const { url, init } = lastCall();
    expect(url).toBe("/api/cart");
    expect(init.method).toBe("GET");
    expect(init.body).toBeUndefined();
  });

  it("fetchCart throws on non-OK", async () => {
    fetchMock.mockResolvedValue(json({ error: "boom" }, 500));
    await expect(fetchCart()).rejects.toThrow(/500/);
  });

  it("addCartItem POSTs JSON", async () => {
    fetchMock.mockResolvedValue(json(cart));
    await expect(addCartItem("v1", 2)).resolves.toEqual({ ok: true, data: cart });
    const { url, init, headers } = lastCall();
    expect(url).toBe("/api/cart");
    expect(init.method).toBe("POST");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({ variantId: "v1", quantity: 2 });
  });

  it("updateCartItem PATCHes with encoded id", async () => {
    fetchMock.mockResolvedValue(json(cart));
    await expect(updateCartItem(ID, 3)).resolves.toEqual({ ok: true, data: cart });
    const { url, init, headers } = lastCall();
    expect(url).toBe(`/api/cart/${ENC}`);
    expect(init.method).toBe("PATCH");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({ quantity: 3 });
  });

  it("removeCartItem DELETEs without Content-Type and returns the cart", async () => {
    fetchMock.mockResolvedValue(json(cart));
    await expect(removeCartItem(ID)).resolves.toEqual({ ok: true, data: cart });
    const { url, init, headers } = lastCall();
    expect(url).toBe(`/api/cart/${ENC}`);
    expect(init.method).toBe("DELETE");
    expect(init.body).toBeUndefined();
    expect(headers["Content-Type"]).toBeUndefined();
  });

  it("re-throws network failures", async () => {
    fetchMock.mockRejectedValue(new TypeError("network down"));
    await expect(addCartItem("v1", 1)).rejects.toThrow("network down");
    await expect(fetchCart()).rejects.toThrow("network down");
  });
});

describe("error mapping", () => {
  it("route-local { error }", async () => {
    fetchMock.mockResolvedValue(json({ error: "Not enough stock" }, 409));
    expect(await addCartItem("v1", 1)).toEqual({
      ok: false,
      status: 409,
      kind: "conflict",
      message: "Not enough stock",
    });
  });

  it("route-local { error, details }", async () => {
    const details = { formErrors: [], fieldErrors: { quantity: ["Too small"] } };
    fetchMock.mockResolvedValue(json({ error: "Invalid input", details }, 400));
    expect(await addCartItem("v1", 0)).toEqual({
      ok: false,
      status: 400,
      kind: "invalid_input",
      message: "Invalid input",
      issues: details,
    });
  });

  it("D-07 { code, message, issues }", async () => {
    const issues = [{ path: ["email"], message: "Bad" }];
    fetchMock.mockResolvedValue(json({ code: "INVALID_INPUT", message: "Nope", issues }, 400));
    const r = await submitCheckout({ email: "x", idempotencyKey: "k" });
    expect(r).toEqual({ ok: false, status: 400, kind: "invalid_input", message: "Nope", issues });
  });

  it("D-07 FORBIDDEN (cross-origin)", async () => {
    fetchMock.mockResolvedValue(
      json({ code: "FORBIDDEN", message: "Cross-origin request rejected.", issues: [] }, 403),
    );
    const r = await addCartItem("v1", 1);
    expect(r).toMatchObject({
      ok: false,
      kind: "forbidden",
      message: "Cross-origin request rejected.",
    });
  });

  it("auth { code } 401 and 403 use generic messages", async () => {
    fetchMock.mockResolvedValueOnce(json({ code: "UNAUTHENTICATED" }, 401));
    const a = await fetchAccount();
    expect(a).toMatchObject({ ok: false, status: 401, kind: "unauthenticated" });
    expect(a.ok === false && a.message).toBeTruthy();
    expect(a.ok === false && "issues" in a).toBe(false);
    fetchMock.mockResolvedValueOnce(json({ code: "FORBIDDEN" }, 403));
    expect(await fetchAccount()).toMatchObject({ ok: false, status: 403, kind: "forbidden" });
  });

  it("404 maps to not_found", async () => {
    fetchMock.mockResolvedValue(json({ error: "Cart not found" }, 404));
    expect(await updateCartItem("i", 1)).toMatchObject({
      kind: "not_found",
      message: "Cart not found",
    });
  });

  it("empty body", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    const r = await addCartItem("v1", 1);
    expect(r).toMatchObject({ ok: false, status: 500, kind: "server" });
    expect(r.ok === false && r.message.length).toBeGreaterThan(0);
  });

  it("HTML body", async () => {
    fetchMock.mockResolvedValue(new Response("<html>Bad Gateway</html>", { status: 502 }));
    const r = await addCartItem("v1", 1);
    expect(r).toMatchObject({ ok: false, status: 502, kind: "server" });
    expect(r.ok === false && r.message).not.toContain("<html>");
  });

  it("5xx never passes server text through", async () => {
    fetchMock.mockResolvedValue(json({ error: "Internal Server Error", details: { x: 1 } }, 500));
    const r = await addCartItem("v1", 1);
    expect(r).toMatchObject({ ok: false, status: 500, kind: "server" });
    expect(r.ok === false && r.message).not.toContain("Internal Server Error");
    expect(r.ok === false && "issues" in r).toBe(false);
  });

  it("2xx with an empty or non-JSON body", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 200 }));
    await expect(fetchCart()).rejects.toThrow();
    fetchMock.mockResolvedValueOnce(new Response("[]", { status: 200 }));
    await expect(fetchCart()).rejects.toThrow();
    for (const body of [null, "<html></html>", "[]"]) {
      fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));
      expect(await addCartItem("v1", 1)).toMatchObject({ ok: false, status: 200, kind: "server" });
    }
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }));
    expect(await removeCartItem("i")).toMatchObject({ ok: false, kind: "server" });
  });

  it("429 with Retry-After", async () => {
    fetchMock.mockResolvedValue(
      json({ code: "RATE_LIMITED", message: "Slow down", issues: [] }, 429, {
        "Retry-After": "30",
      }),
    );
    expect(await addCartItem("v1", 1)).toMatchObject({
      ok: false,
      kind: "rate_limited",
      retryAfterSeconds: 30,
      message: "Slow down",
    });
  });

  it("ignores a non-numeric Retry-After", async () => {
    fetchMock.mockResolvedValue(json({}, 429, { "Retry-After": "Wed, 21 Oct" }));
    const r = await addCartItem("v1", 1);
    expect(r.ok === false && r.retryAfterSeconds).toBeUndefined();
  });
});

describe("checkout api", () => {
  it("POSTs email and idempotency key, returns successPath", async () => {
    fetchMock.mockResolvedValue(json({ order: { id: "o1" }, successPath: "/checkout/o1/success" }));
    const r = await submitCheckout({ email: "a@b.co", idempotencyKey: "key-1" });
    expect(r).toEqual({ ok: true, successPath: "/checkout/o1/success" });
    const { url, init, headers } = lastCall();
    expect(url).toBe("/api/checkout");
    expect(init.method).toBe("POST");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual({ email: "a@b.co", idempotencyKey: "key-1" });
  });

  it("409 is a generic conflict", async () => {
    fetchMock.mockResolvedValue(json({ error: "Cart changed" }, 409));
    expect(await submitCheckout({ email: "a@b.co", idempotencyKey: "k" })).toMatchObject({
      ok: false,
      kind: "conflict",
      message: "Cart changed",
    });
  });

  it("rejects a missing or off-site successPath", async () => {
    for (const successPath of [
      undefined,
      "https://evil.com",
      "//evil.com",
      "/\\evil.com",
      "/checkout/o1\n/success",
    ]) {
      fetchMock.mockResolvedValueOnce(json({ successPath }));
      expect(await submitCheckout({ email: "a@b.co", idempotencyKey: "k" })).toMatchObject({
        ok: false,
        kind: "server",
      });
    }
  });

  it("accepts a same-site relative successPath", async () => {
    fetchMock.mockResolvedValue(json({ successPath: "/checkout/ord_1/success" }));
    expect(await submitCheckout({ email: "a@b.co", idempotencyKey: "k" })).toEqual({
      ok: true,
      successPath: "/checkout/ord_1/success",
    });
  });

  it("re-throws network failures", async () => {
    fetchMock.mockRejectedValue(new TypeError("offline"));
    await expect(submitCheckout({ email: "a@b.co", idempotencyKey: "k" })).rejects.toThrow(
      "offline",
    );
  });
});

describe("account api", () => {
  const address = {
    id: "addr_1",
    customerId: "u1",
    type: "shipping",
    name: "N",
    street: "S",
    city: "C",
    postalCode: "1",
    country: "PH",
    isDefault: false,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const input = {
    type: "shipping" as const,
    name: "N",
    street: "S",
    city: "C",
    postalCode: "1",
    country: "PH",
  };

  it("fetchAccount / fetchOrders / fetchAddresses / fetchWishlist GET", async () => {
    fetchMock.mockResolvedValueOnce(json({ ok: true, role: "customer", userId: "u1" }));
    expect(await fetchAccount()).toEqual({
      ok: true,
      data: { ok: true, role: "customer", userId: "u1" },
    });
    expect(lastCall().url).toBe("/api/account");

    fetchMock.mockResolvedValueOnce(json([]));
    expect(await fetchOrders()).toEqual({ ok: true, data: [] });
    expect(lastCall().url).toBe("/api/account/orders");

    fetchMock.mockResolvedValueOnce(json([address]));
    expect(await fetchAddresses()).toEqual({ ok: true, data: [address] });
    expect(lastCall().url).toBe("/api/account/addresses");

    fetchMock.mockResolvedValueOnce(json([]));
    expect(await fetchWishlist()).toEqual({ ok: true, data: [] });
    expect(lastCall().url).toBe("/api/account/wishlist");
    expect(lastCall().init.method).toBe("GET");
  });

  it("createAddress handles 201", async () => {
    fetchMock.mockResolvedValue(json(address, 201));
    expect(await createAddress(input)).toEqual({ ok: true, data: address });
    const { url, init, headers } = lastCall();
    expect(url).toBe("/api/account/addresses");
    expect(init.method).toBe("POST");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(init.body as string)).toEqual(input);
  });

  it("updateAddress PATCHes with encoded id", async () => {
    fetchMock.mockResolvedValue(json(address));
    expect(await updateAddress(ID, { city: "X" })).toEqual({ ok: true, data: address });
    const { url, init } = lastCall();
    expect(url).toBe(`/api/account/addresses/${ENC}`);
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ city: "X" });
  });

  it("deleteAddress handles 204 with no Content-Type", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    expect(await deleteAddress(ID)).toEqual({ ok: true, data: undefined });
    const { url, init, headers } = lastCall();
    expect(url).toBe(`/api/account/addresses/${ENC}`);
    expect(init.method).toBe("DELETE");
    expect(headers["Content-Type"]).toBeUndefined();
  });

  it("deleteAddress maps 404", async () => {
    fetchMock.mockResolvedValue(json({ error: "Address not found" }, 404));
    expect(await deleteAddress("x")).toMatchObject({ ok: false, kind: "not_found" });
  });

  it("toggleWishlistItem POSTs variantId and isAdded", async () => {
    fetchMock.mockResolvedValue(json({ success: true }));
    expect(await toggleWishlistItem("v1", true)).toEqual({ ok: true, data: { success: true } });
    const { url, init } = lastCall();
    expect(url).toBe("/api/account/wishlist");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({ variantId: "v1", isAdded: true });
  });

  it("maps 401 for account reads", async () => {
    fetchMock.mockResolvedValue(json({ code: "UNAUTHENTICATED" }, 401));
    expect(await fetchOrders()).toMatchObject({ ok: false, kind: "unauthenticated" });
  });
});
