/**
 * Shared HTTP foundation (docs/CRM.md D-07, D-14): request guards, ApiError
 * mapping, route error precedence, and route-level proof that cross-origin and
 * wrong-content-type mutations are refused before auth or the database.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getSessionMock, getAuthMock, getRuntimeDbMock, headersMock, cookieGetMock, cookiesMock } =
  vi.hoisted(() => {
    const getSession = vi.fn();
    return {
      getSessionMock: getSession,
      getAuthMock: vi.fn(),
      getRuntimeDbMock: vi.fn(),
      headersMock: vi.fn(),
      cookieGetMock: vi.fn(),
      cookiesMock: vi.fn(),
    };
  });

vi.mock("@/auth/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/auth/server")>();
  return { ...actual, getAuth: getAuthMock };
});
vi.mock("@/db/runtime", () => ({ getRuntimeDb: getRuntimeDbMock }));
vi.mock("next/headers", () => ({ headers: headersMock, cookies: cookiesMock }));

import { AuthorizationError } from "@/auth/authorization";
import { LOCAL_AUTH_ORIGINS } from "@/auth/env";
import { CatalogError } from "@/catalog/errors";
import {
  API_ERROR_STATUS,
  ApiError,
  apiErrorResponse,
  assertJsonContentType,
  assertSameOrigin,
  isApiError,
  routeErrorResponse,
  type ApiErrorCode,
} from "@/lib/http";
import { mutationRequest } from "../support/http";

const URL_BASE = "https://shop.example.test/api/thing";

function req(headers: Record<string, string> = {}, url = URL_BASE): Request {
  return new Request(url, { method: "POST", headers });
}

function thrownBy(fn: () => void): unknown {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
}

/* -------------------------------------------------------------------------- */
/* assertSameOrigin                                                           */
/* -------------------------------------------------------------------------- */

describe("assertSameOrigin", () => {
  it("accepts an Origin equal to the request origin", () => {
    expect(() => assertSameOrigin(req({ origin: "https://shop.example.test" }))).not.toThrow();
  });

  it.each(LOCAL_AUTH_ORIGINS)("accepts the trusted local auth origin %s", (origin) => {
    expect(() => assertSameOrigin(req({ origin }))).not.toThrow();
  });

  it("pins the trusted local origins to the documented dev and e2e ports", () => {
    expect([...LOCAL_AUTH_ORIGINS]).toEqual(["http://127.0.0.1:3100", "http://127.0.0.1:3101"]);
  });

  it.each([
    ["foreign host", "https://evil.example"],
    ["same host, other scheme", "http://shop.example.test"],
    ["same host, other port", "https://shop.example.test:8443"],
    ["subdomain", "https://a.shop.example.test"],
    ["suffix-confusable host", "https://shop.example.test.evil.example"],
    ["trailing slash", "https://shop.example.test/"],
    ["literal null", "null"],
    ["empty string", ""],
    ["localhost on an untrusted port", "http://127.0.0.1:3999"],
    ["localhost by name", "http://localhost:3100"],
  ])("rejects a mismatching Origin: %s", (_name, origin) => {
    const error = thrownBy(() => assertSameOrigin(req({ origin })));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: "FORBIDDEN",
      message: "Cross-origin request rejected.",
      issues: [],
    });
  });

  it("an Origin mismatch is not rescued by Sec-Fetch-Site: same-origin", () => {
    expect(() =>
      assertSameOrigin(req({ origin: "https://evil.example", "sec-fetch-site": "same-origin" })),
    ).toThrow(ApiError);
  });

  it("without Origin, accepts only Sec-Fetch-Site: same-origin", () => {
    expect(() => assertSameOrigin(req({ "sec-fetch-site": "same-origin" }))).not.toThrow();
    expect(() => assertSameOrigin(req({ "sec-fetch-site": " Same-Origin " }))).not.toThrow();
  });

  it.each(["same-site", "cross-site", "none", "", "bogus"])(
    "without Origin, rejects Sec-Fetch-Site: %j",
    (value) => {
      const error = thrownBy(() => assertSameOrigin(req({ "sec-fetch-site": value })));
      expect(error).toMatchObject({ code: "FORBIDDEN" });
    },
  );

  it("without Origin and without Sec-Fetch-Site, fails closed", () => {
    expect(thrownBy(() => assertSameOrigin(req()))).toMatchObject({ code: "FORBIDDEN" });
  });

  it("derives the request origin from the URL, including non-default ports", () => {
    const url = "http://localhost:4000/api/x";
    expect(() => assertSameOrigin(req({ origin: "http://localhost:4000" }, url))).not.toThrow();
    expect(() => assertSameOrigin(req({ origin: "http://localhost" }, url))).toThrow(ApiError);
  });
});

describe("assertSameOrigin loopback origins by NODE_ENV", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(LOCAL_AUTH_ORIGINS)("rejects %s when NODE_ENV=production", (origin) => {
    vi.stubEnv("NODE_ENV", "production");
    expect(thrownBy(() => assertSameOrigin(req({ origin })))).toMatchObject({
      code: "FORBIDDEN",
      message: "Cross-origin request rejected.",
    });
  });

  it.each(["development", "test"])("accepts loopback origins when NODE_ENV=%s", (env) => {
    vi.stubEnv("NODE_ENV", env);
    for (const origin of LOCAL_AUTH_ORIGINS) {
      expect(() => assertSameOrigin(req({ origin }))).not.toThrow();
    }
  });

  it("still accepts the request's own origin in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => assertSameOrigin(req({ origin: "https://shop.example.test" }))).not.toThrow();
  });

  it("a request served from a loopback origin is same-origin in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    const url = "http://127.0.0.1:3100/api/x";
    expect(() => assertSameOrigin(req({ origin: "http://127.0.0.1:3100" }, url))).not.toThrow();
  });

  it("still accepts Sec-Fetch-Site: same-origin without Origin in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    expect(() => assertSameOrigin(req({ "sec-fetch-site": "same-origin" }))).not.toThrow();
  });

  it("reads NODE_ENV at call time, not import time", () => {
    const origin = LOCAL_AUTH_ORIGINS[0];
    vi.stubEnv("NODE_ENV", "production");
    expect(() => assertSameOrigin(req({ origin }))).toThrow(ApiError);
    vi.stubEnv("NODE_ENV", "development");
    expect(() => assertSameOrigin(req({ origin }))).not.toThrow();
  });

  it("a foreign origin is rejected regardless of NODE_ENV", () => {
    for (const env of ["production", "development", "test"]) {
      vi.stubEnv("NODE_ENV", env);
      expect(() => assertSameOrigin(req({ origin: "https://evil.example" }))).toThrow(ApiError);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* assertJsonContentType                                                      */
/* -------------------------------------------------------------------------- */

describe("assertJsonContentType", () => {
  it.each([
    "application/json",
    "application/json; charset=utf-8",
    "application/json;charset=UTF-8",
    "APPLICATION/JSON",
    "Application/Json; Charset=utf-8",
    "  application/json  ",
  ])("accepts %j", (value) => {
    expect(() => assertJsonContentType(req({ "content-type": value }))).not.toThrow();
  });

  it.each([
    "text/plain",
    "text/plain; charset=utf-8",
    "multipart/form-data; boundary=x",
    "application/x-www-form-urlencoded",
    "application/jsonp",
    "application/json-patch+json",
    "application/ld+json",
    "text/json",
    "",
  ])("rejects %j as INVALID_INPUT", (value) => {
    const error = thrownBy(() => assertJsonContentType(req({ "content-type": value })));
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      code: "INVALID_INPUT",
      message: "Content-Type must be application/json.",
    });
  });

  it("rejects a missing Content-Type", () => {
    // A bodiless Request has no implicit content type.
    expect(thrownBy(() => assertJsonContentType(req()))).toMatchObject({ code: "INVALID_INPUT" });
  });

  it("rejects the default text/plain Content-Type a string body gets", () => {
    const request = new Request(URL_BASE, { method: "POST", body: "{}" });
    expect(request.headers.get("content-type")).toMatch(/^text\/plain/);
    expect(thrownBy(() => assertJsonContentType(request))).toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});

/* -------------------------------------------------------------------------- */
/* apiErrorResponse                                                           */
/* -------------------------------------------------------------------------- */

const EXPECTED_STATUS: Record<ApiErrorCode, number> = {
  INVALID_INPUT: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVALID_TRANSITION: 409,
  IDEMPOTENCY_CONFLICT: 409,
  PRECONDITION_FAILED: 409,
  GONE: 410,
  EXPORT_TOO_LARGE: 422,
  RATE_LIMITED: 429,
};

describe("apiErrorResponse", () => {
  it("covers every ApiErrorCode in the status table", () => {
    expect(Object.keys(API_ERROR_STATUS).sort()).toEqual(Object.keys(EXPECTED_STATUS).sort());
  });

  it.each(Object.entries(EXPECTED_STATUS) as [ApiErrorCode, number][])(
    "%s maps to HTTP %i with the { code, message, issues } body",
    async (code, status) => {
      const issues = [{ path: ["field", 0], message: "bad", code: "custom" }];
      const response = apiErrorResponse(new ApiError(code, "Nope.", { issues }));
      expect(response).not.toBeNull();
      expect(response!.status).toBe(status);
      expect(response!.headers.get("content-type")).toMatch(/application\/json/);
      await expect(response!.json()).resolves.toEqual({ code, message: "Nope.", issues });
    },
  );

  it("defaults issues to an empty array", async () => {
    const response = apiErrorResponse(new ApiError("NOT_FOUND", "Missing."));
    await expect(response!.json()).resolves.toEqual({
      code: "NOT_FOUND",
      message: "Missing.",
      issues: [],
    });
  });

  it("sets Retry-After on RATE_LIMITED (default 1, rounded up, at least 1)", () => {
    const header = (error: ApiError) => apiErrorResponse(error)!.headers.get("retry-after");
    expect(header(new ApiError("RATE_LIMITED", "Slow down."))).toBe("1");
    expect(header(new ApiError("RATE_LIMITED", "x", { retryAfterSeconds: 30 }))).toBe("30");
    expect(header(new ApiError("RATE_LIMITED", "x", { retryAfterSeconds: 2.2 }))).toBe("3");
    expect(header(new ApiError("RATE_LIMITED", "x", { retryAfterSeconds: 0 }))).toBe("1");
    expect(header(new ApiError("RATE_LIMITED", "x", { retryAfterSeconds: -5 }))).toBe("1");
  });

  it("does not set Retry-After for other codes, even when given retryAfterSeconds", () => {
    const response = apiErrorResponse(new ApiError("CONFLICT", "x", { retryAfterSeconds: 30 }));
    expect(response!.headers.get("retry-after")).toBeNull();
  });

  it("returns null for anything that is not an ApiError", () => {
    expect(apiErrorResponse(new Error("boom"))).toBeNull();
    expect(apiErrorResponse(new CatalogError("NOT_FOUND", "x"))).toBeNull();
    expect(apiErrorResponse(new AuthorizationError("FORBIDDEN", "x"))).toBeNull();
    expect(apiErrorResponse({ code: "FORBIDDEN", message: "x", issues: [] })).toBeNull();
    expect(apiErrorResponse(null)).toBeNull();
    expect(apiErrorResponse("FORBIDDEN")).toBeNull();
  });

  it("isApiError narrows only real ApiError instances", () => {
    expect(isApiError(new ApiError("GONE", "x"))).toBe(true);
    expect(isApiError(new Error("x"))).toBe(false);
    expect(isApiError({ name: "ApiError", code: "GONE" })).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* routeErrorResponse                                                         */
/* -------------------------------------------------------------------------- */

describe("routeErrorResponse precedence", () => {
  it("maps authorization errors first, never consulting domain mappers", async () => {
    const mapper = vi.fn(() => Response.json({ mapped: true }, { status: 418 }));
    const unauth = routeErrorResponse(
      new AuthorizationError("UNAUTHENTICATED", "Authentication required"),
      mapper,
    );
    expect(unauth.status).toBe(401);
    await expect(unauth.json()).resolves.toEqual({ code: "UNAUTHENTICATED" });

    const forbidden = routeErrorResponse(new AuthorizationError("FORBIDDEN", "x"), mapper);
    expect(forbidden.status).toBe(403);
    expect(mapper).not.toHaveBeenCalled();
  });

  it("maps ApiError before domain mappers", async () => {
    const mapper = vi.fn(() => Response.json({ mapped: true }, { status: 418 }));
    const response = routeErrorResponse(new ApiError("FORBIDDEN", "Cross-origin."), mapper);
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({ code: "FORBIDDEN" });
    expect(mapper).not.toHaveBeenCalled();
  });

  it("falls through mappers in order; the first non-null response wins", () => {
    const first = vi.fn(() => null);
    const second = vi.fn(() => new Response(null, { status: 418 }));
    const third = vi.fn(() => new Response(null, { status: 500 }));
    const response = routeErrorResponse(new Error("domain"), first, second, third);
    expect(response.status).toBe(418);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(third).not.toHaveBeenCalled();
  });

  it("rethrows the identical unknown error instead of building a 500", () => {
    const boom = new Error("TEST_SENTINEL_INFRA_FAILURE");
    const mapper = vi.fn(() => null);
    let thrown: unknown;
    try {
      routeErrorResponse(boom, mapper);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(boom);
    expect(mapper).toHaveBeenCalledWith(boom);
  });

  it("rethrows unknown non-Error values and works with no mappers", () => {
    expect(() => routeErrorResponse("raw string")).toThrow("raw string");
    const sentinel = { tag: "obj" };
    let thrown: unknown;
    try {
      routeErrorResponse(sentinel);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBe(sentinel);
  });
});

/* -------------------------------------------------------------------------- */
/* Route-level D-14 regression                                                */
/* -------------------------------------------------------------------------- */

type RouteHandler = (request: Request, ctx: { params: Promise<never> }) => Promise<Response>;

type RouteCase = {
  name: string;
  load: () => Promise<RouteHandler>;
  url: string;
  /** Route params, when the handler takes them. */
  params?: Record<string, string>;
  /** Handlers whose method requires `Content-Type: application/json`. */
  jsonBody: boolean;
  method: "POST" | "PUT" | "PATCH" | "DELETE";
  /** Expected status once guards pass and the (unauthenticated) auth layer answers. */
  guardsPassedStatus?: number;
};

function asHandler(fn: unknown): RouteHandler {
  return fn as RouteHandler;
}

const ROUTE_CASES: RouteCase[] = [
  {
    name: "admin catalog: POST /api/admin/catalog/categories",
    load: async () => asHandler((await import("@/app/api/admin/catalog/categories/route")).POST),
    url: "https://shop.example.test/api/admin/catalog/categories",
    method: "POST",
    jsonBody: true,
    guardsPassedStatus: 401,
  },
  {
    name: "admin catalog: PATCH /api/admin/catalog/products/[id]",
    load: async () =>
      asHandler((await import("@/app/api/admin/catalog/products/[id]/route")).PATCH),
    url: "https://shop.example.test/api/admin/catalog/products/prod_1",
    params: { id: "prod_1" },
    method: "PATCH",
    jsonBody: true,
    guardsPassedStatus: 401,
  },
  {
    name: "admin catalog: PUT /api/admin/catalog/products/[id]/options",
    load: async () =>
      asHandler((await import("@/app/api/admin/catalog/products/[id]/options/route")).PUT),
    url: "https://shop.example.test/api/admin/catalog/products/prod_1/options",
    params: { id: "prod_1" },
    method: "PUT",
    jsonBody: true,
    guardsPassedStatus: 401,
  },
  {
    name: "admin inventory: POST /api/admin/catalog/variants/[id]/inventory",
    load: async () =>
      asHandler((await import("@/app/api/admin/catalog/variants/[id]/inventory/route")).POST),
    url: "https://shop.example.test/api/admin/catalog/variants/var_1/inventory",
    params: { id: "var_1" },
    method: "POST",
    jsonBody: true,
    guardsPassedStatus: 401,
  },
  {
    name: "cart: POST /api/cart",
    load: async () => asHandler((await import("@/app/api/cart/route")).POST),
    url: "https://shop.example.test/api/cart",
    method: "POST",
    jsonBody: true,
  },
  {
    name: "cart: PATCH /api/cart/[itemId]",
    load: async () => asHandler((await import("@/app/api/cart/[itemId]/route")).PATCH),
    url: "https://shop.example.test/api/cart/item_1",
    params: { itemId: "item_1" },
    method: "PATCH",
    jsonBody: true,
  },
  {
    name: "cart: DELETE /api/cart/[itemId]",
    load: async () => asHandler((await import("@/app/api/cart/[itemId]/route")).DELETE),
    url: "https://shop.example.test/api/cart/item_1",
    params: { itemId: "item_1" },
    method: "DELETE",
    jsonBody: false,
  },
  {
    name: "checkout: POST /api/checkout",
    load: async () => asHandler((await import("@/app/api/checkout/route")).POST),
    url: "https://shop.example.test/api/checkout",
    method: "POST",
    jsonBody: true,
  },
  {
    name: "account: POST /api/account/addresses",
    load: async () => asHandler((await import("@/app/api/account/addresses/route")).POST),
    url: "https://shop.example.test/api/account/addresses",
    method: "POST",
    jsonBody: true,
    guardsPassedStatus: 401,
  },
  {
    name: "account: PATCH /api/account/addresses/[addressId]",
    load: async () =>
      asHandler((await import("@/app/api/account/addresses/[addressId]/route")).PATCH),
    url: "https://shop.example.test/api/account/addresses/addr_1",
    params: { addressId: "addr_1" },
    method: "PATCH",
    jsonBody: true,
    guardsPassedStatus: 401,
  },
  {
    name: "account: DELETE /api/account/addresses/[addressId]",
    load: async () =>
      asHandler((await import("@/app/api/account/addresses/[addressId]/route")).DELETE),
    url: "https://shop.example.test/api/account/addresses/addr_1",
    params: { addressId: "addr_1" },
    method: "DELETE",
    jsonBody: false,
    guardsPassedStatus: 401,
  },
  {
    name: "account: POST /api/account/wishlist",
    load: async () => asHandler((await import("@/app/api/account/wishlist/route")).POST),
    url: "https://shop.example.test/api/account/wishlist",
    method: "POST",
    jsonBody: true,
    guardsPassedStatus: 401,
  },
];

function callHandler(testCase: RouteCase, handler: RouteHandler, request: Request) {
  return handler(request, {
    params: Promise.resolve(testCase.params ?? {}) as Promise<never>,
  });
}

function expectNothingTouched() {
  expect(getAuthMock).not.toHaveBeenCalled();
  expect(getSessionMock).not.toHaveBeenCalled();
  expect(getRuntimeDbMock).not.toHaveBeenCalled();
  expect(headersMock).not.toHaveBeenCalled();
  expect(cookiesMock).not.toHaveBeenCalled();
}

describe("D-14 route-level same-origin and content-type guards", () => {
  beforeEach(() => {
    getSessionMock.mockReset().mockResolvedValue(null);
    getAuthMock.mockReset().mockReturnValue({ api: { getSession: getSessionMock } });
    getRuntimeDbMock.mockReset().mockImplementation(() => {
      throw new Error("TEST_SENTINEL: database must not be reached");
    });
    headersMock.mockReset().mockImplementation(() => new Headers());
    cookieGetMock.mockReset().mockReturnValue(undefined);
    cookiesMock.mockReset().mockImplementation(() => ({ get: cookieGetMock }));
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe.each(ROUTE_CASES)("$name", (testCase) => {
    const body = testCase.method === "DELETE" ? undefined : {};

    it.each([
      ["a foreign Origin", { origin: "https://evil.example" }],
      ["the literal null Origin", { origin: "null" }],
      ["no Origin and no Sec-Fetch-Site", { origin: undefined }],
      [
        "no Origin and Sec-Fetch-Site: cross-site",
        { origin: undefined, "sec-fetch-site": "cross-site" },
      ],
    ])("returns 403 before auth or DB for %s", async (_label, headers) => {
      const handler = await testCase.load();
      const request = mutationRequest(testCase.method, { url: testCase.url, body, headers });
      const response = await callHandler(testCase, handler, request);

      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({
        code: "FORBIDDEN",
        message: "Cross-origin request rejected.",
        issues: [],
      });
      expectNothingTouched();
    });

    it("checks origin before content type (cross-origin plus text/plain is 403)", async () => {
      const handler = await testCase.load();
      const request = mutationRequest(testCase.method, {
        url: testCase.url,
        body: "x",
        headers: { origin: "https://evil.example", "content-type": "text/plain" },
      });
      const response = await callHandler(testCase, handler, request);
      expect(response.status).toBe(403);
      expectNothingTouched();
    });

    if (testCase.jsonBody) {
      it.each(["text/plain", "multipart/form-data; boundary=x", undefined])(
        "returns 400 INVALID_INPUT before auth or DB for Content-Type %j",
        async (contentType) => {
          const handler = await testCase.load();
          // No body means no implicit Content-Type, which models a missing header.
          const request = mutationRequest(testCase.method, {
            url: testCase.url,
            body: contentType === undefined ? undefined : "{}",
            headers: { "content-type": contentType },
          });
          expect(request.headers.get("content-type")?.split(";")[0] ?? undefined).toBe(
            contentType?.split(";")[0],
          );
          const response = await callHandler(testCase, handler, request);

          expect(response.status).toBe(400);
          await expect(response.json()).resolves.toMatchObject({ code: "INVALID_INPUT" });
          expectNothingTouched();
        },
      );
    }

    it("lets a same-origin request through to the auth layer (positive control)", async () => {
      const handler = await testCase.load();
      const request = mutationRequest(testCase.method, { url: testCase.url, body });
      const response = await callHandler(testCase, handler, request);

      expect(getAuthMock).toHaveBeenCalled();
      if (testCase.guardsPassedStatus !== undefined) {
        expect(response.status).toBe(testCase.guardsPassedStatus);
      } else {
        expect(response.status).not.toBe(403);
      }
    });

    it("accepts Sec-Fetch-Site: same-origin when Origin is absent", async () => {
      const handler = await testCase.load();
      const request = mutationRequest(testCase.method, {
        url: testCase.url,
        body,
        headers: { origin: undefined, "sec-fetch-site": "same-origin" },
      });
      await callHandler(testCase, handler, request);
      expect(getAuthMock).toHaveBeenCalled();
    });

    it("accepts a trusted local auth Origin", async () => {
      const handler = await testCase.load();
      const request = mutationRequest(testCase.method, {
        url: testCase.url,
        body,
        headers: { origin: LOCAL_AUTH_ORIGINS[0] },
      });
      await callHandler(testCase, handler, request);
      expect(getAuthMock).toHaveBeenCalled();
    });
  });
});
