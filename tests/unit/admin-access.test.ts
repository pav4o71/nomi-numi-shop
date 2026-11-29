/**
 * Authorization matrix for the admin surface (docs/CRM.md D-05, 8.1).
 *
 * Every `src/app/admin/**` page and layout, and every `src/app/api/admin/**`
 * route handler, is discovered from the filesystem and exercised with a
 * customer session, an anonymous caller and an invalid-role session. The
 * database runtime is mocked to throw: a denied request must never reach it.
 */
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAuthMock, getSessionMock, getRuntimeDbMock } = vi.hoisted(() => ({
  getAuthMock: vi.fn(),
  getSessionMock: vi.fn(),
  getRuntimeDbMock: vi.fn(),
}));

vi.mock("@/auth/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/auth/server")>();
  return { ...actual, getAuth: getAuthMock };
});
vi.mock("@/db/runtime", () => ({ getRuntimeDb: getRuntimeDbMock }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Headers()),
  cookies: vi.fn(async () => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() })),
}));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`);
  }),
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  usePathname: vi.fn(() => "/admin"),
}));

import { PROTECTED_SURFACE_ROUTES } from "@/auth/routes";
import { buildLoginHref } from "@/auth/safe-navigation";
import { mutationRequest, type MutationMethod } from "../support/http";

const SRC_DIR = fileURLToPath(new URL("../../src/", import.meta.url));
const ADMIN_PAGES_DIR = path.join(SRC_DIR, "app", "admin");
const ADMIN_API_DIR = path.join(SRC_DIR, "app", "api", "admin");

const DB_SENTINEL = "TEST_SENTINEL: database must not be reached by a denied request";

function walk(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

function posix(file: string): string {
  return file.split(path.sep).join("/");
}

/** `/admin/products/[id]/variants/[variantId]` -> params and a concrete URL path. */
function routeFor(dir: string, base: string, prefix: string) {
  const segments = posix(path.relative(base, dir)).split("/").filter(Boolean);
  const params: Record<string, string> = {};
  const concrete = segments.map((segment) => {
    const dynamic = /^\[(?:\.\.\.)?([A-Za-z0-9_]+)\]$/.exec(segment);
    if (!dynamic) return segment;
    const name = dynamic[1] as string;
    params[name] = `${name}_x`;
    return params[name];
  });
  const parts = [prefix.replace(/^\/|\/$/g, ""), ...concrete].filter(Boolean);
  return { params, path: `/${parts.join("/")}` };
}

type Principal = "customer" | "anonymous" | "invalid-role" | "admin";

function setSession(principal: Principal) {
  getAuthMock.mockReturnValue({ api: { getSession: getSessionMock } });
  switch (principal) {
    case "customer":
      getSessionMock.mockResolvedValue({ user: { id: "cus_1", role: "customer" } });
      break;
    case "admin":
      getSessionMock.mockResolvedValue({ user: { id: "adm_1", role: "admin" } });
      break;
    case "invalid-role":
      getSessionMock.mockResolvedValue({ user: { id: "usr_1", role: "superuser" } });
      break;
    case "anonymous":
      getSessionMock.mockResolvedValue(null);
      break;
  }
}

beforeEach(() => {
  getAuthMock.mockReset();
  getSessionMock.mockReset();
  getRuntimeDbMock.mockReset().mockImplementation(() => {
    throw new Error(DB_SENTINEL);
  });
});

/* -------------------------------------------------------------------------- */
/* Pages and layouts                                                          */
/* -------------------------------------------------------------------------- */

type PageEntry = {
  name: string;
  kind: "page" | "layout";
  file: string;
  params: Record<string, string>;
  routePath: string;
};

const pageEntries: PageEntry[] = walk(ADMIN_PAGES_DIR)
  .filter((file) => /^(page|layout)\.tsx$/.test(path.basename(file)))
  .map((file) => {
    const route = routeFor(path.dirname(file), SRC_DIR + "app", "");
    const kind = path.basename(file) === "page.tsx" ? "page" : "layout";
    return {
      name: `${posix(path.relative(SRC_DIR, file))}`,
      kind,
      file,
      params: route.params,
      routePath: route.path,
    };
  });

type ServerComponent = (props: Record<string, unknown>) => Promise<unknown>;

async function renderEntry(entry: PageEntry): Promise<unknown> {
  const mod = (await import(/* @vite-ignore */ entry.file)) as { default: ServerComponent };
  expect(typeof mod.default).toBe("function");
  return mod.default({
    params: Promise.resolve(entry.params),
    searchParams: Promise.resolve({}),
    children: null,
  });
}

describe("admin pages and layouts deny without touching the database", () => {
  it("discovers the full admin page and layout set from the filesystem", () => {
    const names = pageEntries.map((e) => e.name);
    expect(names).toContain("app/admin/layout.tsx");
    expect(names).toContain("app/admin/page.tsx");
    expect(names).toContain("app/admin/products/[id]/layout.tsx");
    expect(names).toContain("app/admin/products/[id]/variants/[variantId]/inventory/page.tsx");
    expect(pageEntries.filter((e) => e.kind === "page").length).toBeGreaterThanOrEqual(14);
    expect(pageEntries.filter((e) => e.kind === "layout").length).toBeGreaterThanOrEqual(2);
  });

  it.each(pageEntries.map((e) => [e.name, e] as const))(
    "%s redirects a customer to /forbidden",
    async (_name, entry) => {
      setSession("customer");
      await expect(renderEntry(entry)).rejects.toThrow(
        `NEXT_REDIRECT:${PROTECTED_SURFACE_ROUTES.forbidden}`,
      );
      expect(getSessionMock).toHaveBeenCalledTimes(1);
      expect(getRuntimeDbMock).not.toHaveBeenCalled();
    },
  );

  it.each(pageEntries.map((e) => [e.name, e] as const))(
    "%s redirects a session with an invalid role to /forbidden",
    async (_name, entry) => {
      setSession("invalid-role");
      await expect(renderEntry(entry)).rejects.toThrow(
        `NEXT_REDIRECT:${PROTECTED_SURFACE_ROUTES.forbidden}`,
      );
      expect(getRuntimeDbMock).not.toHaveBeenCalled();
    },
  );

  it.each(pageEntries.map((e) => [e.name, e] as const))(
    "%s redirects an anonymous visitor to login with next=",
    async (_name, entry) => {
      setSession("anonymous");
      let thrown: unknown;
      try {
        await renderEntry(entry);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      const message = (thrown as Error).message;
      expect(message).toMatch(/^NEXT_REDIRECT:\/login\?next=%2Fadmin/);

      const next = decodeURIComponent(message.split("next=")[1] as string);
      if (entry.kind === "page") {
        // Pages send the visitor back to their own concrete path.
        expect(message).toBe(`NEXT_REDIRECT:${buildLoginHref("/login", entry.routePath)}`);
      } else {
        // Layouts guard their own segment (or an ancestor); the target stays inside it.
        expect(entry.routePath === next || entry.routePath.startsWith(`${next}/`)).toBe(true);
      }
      expect(getRuntimeDbMock).not.toHaveBeenCalled();
    },
  );

  it("the harness would notice database access: an admin reaches getRuntimeDb on a list page", async () => {
    setSession("admin");
    const entry = pageEntries.find((e) => e.name === "app/admin/categories/page.tsx");
    expect(entry).toBeDefined();
    await expect(renderEntry(entry as PageEntry)).rejects.toThrow(DB_SENTINEL);
    expect(getRuntimeDbMock).toHaveBeenCalled();
  });

  it("an admin session passes every guard (nothing redirects)", async () => {
    setSession("admin");
    for (const entry of pageEntries) {
      let thrown: unknown;
      try {
        await renderEntry(entry);
      } catch (error) {
        thrown = error;
      }
      if (thrown instanceof Error) {
        // Only the database sentinel is acceptable; any redirect means the guard misfired.
        expect(thrown.message, entry.name).not.toMatch(/NEXT_REDIRECT/);
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* API handlers                                                               */
/* -------------------------------------------------------------------------- */

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
type ApiHandler = (request: Request, ctx: { params: Promise<unknown> }) => Promise<Response>;

type ApiEntry = {
  name: string;
  method: (typeof METHODS)[number];
  file: string;
  params: Record<string, string>;
  url: string;
};

const routeFiles = walk(ADMIN_API_DIR).filter((file) => path.basename(file) === "route.ts");

async function loadHandlers(file: string): Promise<[ApiEntry["method"], ApiHandler][]> {
  const mod = (await import(/* @vite-ignore */ file)) as Record<string, unknown>;
  return METHODS.filter((m) => typeof mod[m] === "function").map(
    (m) => [m, mod[m] as ApiHandler] as [ApiEntry["method"], ApiHandler],
  );
}

// Handlers are discovered at collection time so each one is its own test case.
const apiEntries: (ApiEntry & { handler: ApiHandler })[] = [];
for (const file of routeFiles) {
  const route = routeFor(path.dirname(file), path.join(SRC_DIR, "app", "api"), "/api");
  for (const [method, handler] of await loadHandlers(file)) {
    apiEntries.push({
      name: `${method} ${route.path}`,
      method,
      file,
      params: route.params,
      url: `https://shop.example.test${route.path}`,
      handler,
    });
  }
}

function buildApiRequest(entry: ApiEntry): Request {
  if (entry.method === "GET") {
    return new Request(entry.url, { method: "GET" });
  }
  const hasBody = entry.method !== "DELETE";
  return mutationRequest(entry.method as MutationMethod, {
    url: entry.url,
    body: hasBody ? {} : undefined,
  });
}

function callApi(entry: ApiEntry & { handler: ApiHandler }) {
  return entry.handler(buildApiRequest(entry), { params: Promise.resolve(entry.params) });
}

describe("admin API handlers deny without touching the database", () => {
  it("discovers every admin route handler from the filesystem", () => {
    const names = apiEntries.map((e) => e.name);
    expect(names).toContain("GET /api/admin");
    expect(names).toContain("POST /api/admin/catalog/categories");
    expect(names).toContain("PATCH /api/admin/catalog/products/[id]".replace("[id]", "id_x"));
    expect(names).toContain("POST /api/admin/catalog/variants/id_x/inventory");
    expect(apiEntries.filter((e) => e.method !== "GET").length).toBeGreaterThanOrEqual(10);
    expect(apiEntries.filter((e) => e.method === "GET").length).toBeGreaterThanOrEqual(10);
  });

  it.each(apiEntries.map((e) => [e.name, e] as const))(
    "%s returns 403 FORBIDDEN to a customer",
    async (_name, entry) => {
      setSession("customer");
      const response = await callApi(entry);
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({ code: "FORBIDDEN" });
      expect(getSessionMock).toHaveBeenCalledTimes(1);
      expect(getRuntimeDbMock).not.toHaveBeenCalled();
    },
  );

  it.each(apiEntries.map((e) => [e.name, e] as const))(
    "%s returns 401 UNAUTHENTICATED to an anonymous caller",
    async (_name, entry) => {
      setSession("anonymous");
      const response = await callApi(entry);
      expect(response.status).toBe(401);
      await expect(response.json()).resolves.toEqual({ code: "UNAUTHENTICATED" });
      expect(getRuntimeDbMock).not.toHaveBeenCalled();
    },
  );

  it.each(apiEntries.map((e) => [e.name, e] as const))(
    "%s fails closed (403) for a session with an invalid role",
    async (_name, entry) => {
      setSession("invalid-role");
      const response = await callApi(entry);
      expect(response.status).toBe(403);
      await expect(response.json()).resolves.toEqual({ code: "INVALID_AUTHORIZATION_STATE" });
      expect(getRuntimeDbMock).not.toHaveBeenCalled();
    },
  );

  it("the harness would notice database access: an admin reaches getRuntimeDb on a list route", async () => {
    setSession("admin");
    const entry = apiEntries.find((e) => e.name === "GET /api/admin/catalog/categories");
    expect(entry).toBeDefined();
    await expect(callApi(entry as (typeof apiEntries)[number])).rejects.toThrow(DB_SENTINEL);
    expect(getRuntimeDbMock).toHaveBeenCalled();
  });

  it("a cross-origin mutation by a customer is refused as FORBIDDEN before the session is read", async () => {
    setSession("customer");
    const entry = apiEntries.find((e) => e.method === "POST");
    expect(entry).toBeDefined();
    const request = mutationRequest("POST", {
      url: (entry as ApiEntry).url,
      body: {},
      headers: { origin: "https://evil.example" },
    });
    const response = await (entry as (typeof apiEntries)[number]).handler(request, {
      params: Promise.resolve((entry as ApiEntry).params),
    });
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toMatchObject({
      message: "Cross-origin request rejected.",
    });
    expect(getSessionMock).not.toHaveBeenCalled();
  });
});
