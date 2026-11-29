import { describe, expect, it, vi, beforeEach } from "vitest";
import { AuthorizationError } from "@/auth/authorization";
import { GET as getAddresses, POST as postAddresses } from "@/app/api/account/addresses/route";
import {
  DELETE as deleteAddress,
  PATCH as patchAddress,
} from "@/app/api/account/addresses/[addressId]/route";
import { GET as getWishlist, POST as postWishlist } from "@/app/api/account/wishlist/route";
import * as auth from "@/auth/authorization";
import { mutationRequest } from "../support/http";

vi.mock("@/auth/authorization", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/auth/authorization")>();
  return {
    ...actual,
    requireCustomer: vi.fn(),
  };
});

vi.mock("next/headers", () => ({
  headers: vi.fn(() => new Headers()),
}));

describe("Account API route error handling", () => {
  beforeEach(() => {
    // mockReset (not just clear) drops unconsumed `...Once` queues, so a test that
    // exits before the auth layer (for example on the D-14 origin check) cannot
    // leak its mock into the next test.
    vi.mocked(auth.requireCustomer).mockReset();
    vi.clearAllMocks();
  });

  /** Asserts the request reached the auth layer rather than failing an earlier guard. */
  function expectAuthReached() {
    expect(auth.requireCustomer).toHaveBeenCalledTimes(1);
  }

  const unauthenticatedError = new AuthorizationError("UNAUTHENTICATED", "Authentication required");
  const forbiddenError = new AuthorizationError(
    "FORBIDDEN",
    "Required application role not granted",
  );

  it("GET addresses returns 401 on unauthenticated", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(unauthenticatedError);
    const res = await getAddresses();
    expect(res.status).toBe(401);
  });

  it("POST addresses returns 401 on unauthenticated", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(unauthenticatedError);
    const res = await postAddresses(mutationRequest("POST", { body: {} }));
    expect(res.status).toBe(401);
    expectAuthReached();
  });

  it("GET addresses returns 403 on forbidden", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(forbiddenError);
    const res = await getAddresses();
    expect(res.status).toBe(403);
  });

  it("POST addresses returns 400 on malformed JSON", async () => {
    vi.mocked(auth.requireCustomer).mockResolvedValueOnce({ userId: "u_1", role: "customer" });
    const res = await postAddresses(mutationRequest("POST", { body: "invalid json" }));
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe("Invalid JSON");
  });

  it("PATCH address returns 401 on unauthenticated", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(unauthenticatedError);
    const res = await patchAddress(mutationRequest("PATCH", { body: {} }), {
      params: Promise.resolve({ addressId: "addr_1" }),
    });
    expect(res.status).toBe(401);
    expectAuthReached();
  });

  it("PATCH address returns 403 on forbidden", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(forbiddenError);
    const res = await patchAddress(mutationRequest("PATCH", { body: {} }), {
      params: Promise.resolve({ addressId: "addr_1" }),
    });
    expect(res.status).toBe(403);
    // Role check, not the D-14 origin guard: the principal lookup must have run.
    expectAuthReached();
    await expect(res.json()).resolves.toEqual({ code: "FORBIDDEN" });
  });

  it("PATCH address returns 400 on malformed JSON", async () => {
    vi.mocked(auth.requireCustomer).mockResolvedValueOnce({ userId: "u_1", role: "customer" });
    const res = await patchAddress(mutationRequest("PATCH", { body: "invalid json" }), {
      params: Promise.resolve({ addressId: "addr_1" }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ error: "Invalid JSON" });
  });

  it("DELETE address returns 401 on unauthenticated", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(unauthenticatedError);
    const res = await deleteAddress(mutationRequest("DELETE"), {
      params: Promise.resolve({ addressId: "addr_1" }),
    });
    expect(res.status).toBe(401);
    expectAuthReached();
  });

  it("DELETE address returns 403 on forbidden", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(forbiddenError);
    const res = await deleteAddress(mutationRequest("DELETE"), {
      params: Promise.resolve({ addressId: "addr_1" }),
    });
    expect(res.status).toBe(403);
    // Role check, not the D-14 origin guard: the principal lookup must have run.
    expectAuthReached();
    await expect(res.json()).resolves.toEqual({ code: "FORBIDDEN" });
  });

  it("GET wishlist returns 401 on unauthenticated", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(unauthenticatedError);
    const res = await getWishlist();
    expect(res.status).toBe(401);
  });

  it("POST wishlist returns 401 on unauthenticated", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(unauthenticatedError);
    const res = await postWishlist(mutationRequest("POST", { body: {} }));
    expect(res.status).toBe(401);
    expectAuthReached();
  });

  it("GET wishlist returns 403 on forbidden", async () => {
    vi.mocked(auth.requireCustomer).mockRejectedValueOnce(forbiddenError);
    const res = await getWishlist();
    expect(res.status).toBe(403);
  });

  it("POST wishlist returns 400 on malformed JSON", async () => {
    vi.mocked(auth.requireCustomer).mockResolvedValueOnce({ userId: "u_1", role: "customer" });
    const res = await postWishlist(mutationRequest("POST", { body: "invalid json" }));
    expect(res.status).toBe(400);
    const data = await res.json();
    expect(data.error).toBe("Invalid JSON");
  });
});
