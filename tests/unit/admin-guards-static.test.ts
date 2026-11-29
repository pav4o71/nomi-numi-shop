/**
 * Static guard coverage (docs/CRM.md D-04, D-05, D-14).
 *
 * Source scans, derived from the filesystem so a new page, layout or route
 * handler added without its guard fails this suite. Portable: paths come from
 * `import.meta.url`, nothing touches a database.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC_DIR = fileURLToPath(new URL("../../src/", import.meta.url));
const ADMIN_DIR = path.join(SRC_DIR, "app", "admin");
const APP_DIR = path.join(SRC_DIR, "app");

/** Route files are `route.{ts,tsx,js,jsx}`; page-like files use the same extensions. */
const ROUTE_FILE = /(?:^|\/)route\.(?:ts|tsx|js|jsx)$/;
const PAGE_LIKE_FILE = /(?:^|\/)(?:page|layout|template|default)\.(?:ts|tsx|js|jsx)$/;

/**
 * D-14 exemptions, relative to `src/`. Provider webhooks use their own authentication
 * (shared secret / signature) and the Better Auth handler owns its own CSRF and origin checks.
 * Nothing else may be added here without a documented decision.
 */
const D14_EXEMPT_PREFIXES = ["app/api/webhooks/", "app/api/auth/"] as const;

function isD14Exempt(relPath: string): boolean {
  return D14_EXEMPT_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function walk(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

function posix(file: string): string {
  return file.split(path.sep).join("/");
}

function rel(file: string): string {
  return path.relative(SRC_DIR, file).split(path.sep).join("/");
}

/** Drops block and line comments so prose mentioning a guard cannot satisfy a scan. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/.*$/gm, "$1");
}

function firstIndexOf(source: string, patterns: RegExp[]): number {
  const hits = patterns.map((p) => source.search(p)).filter((i) => i >= 0);
  return hits.length === 0 ? -1 : Math.min(...hits);
}

/* -------------------------------------------------------------------------- */
/* Page and layout guard analysis                                             */
/* -------------------------------------------------------------------------- */

const DATA_ACCESS_PATTERNS = [
  /\bgetRuntimeDb\s*\(/,
  /\bnew\s+\w*Service\s*\(/,
  /\bnew\s+\w*Repository\s*\(/,
];

/** Returns a list of problems; empty means the file is guarded correctly. */
function analyzePageGuard(source: string): string[] {
  const code = stripComments(source);
  const problems: string[] = [];
  const guard = code.search(/\bawait\s+requireAdminPage\s*\(/);
  if (guard < 0) {
    problems.push("missing `await requireAdminPage(` call");
    return problems;
  }
  const access = firstIndexOf(code, DATA_ACCESS_PATTERNS);
  if (access >= 0 && access < guard) {
    problems.push("data access (getRuntimeDb / new Service / new Repository) precedes the guard");
  }
  return problems;
}

describe("analyzePageGuard (scanner self-check)", () => {
  it("accepts guard before data access", () => {
    const source = `
      export default async function P() {
        await requireAdminPage(await headers(), "/admin/x");
        const s = new CatalogService(new DrizzleCatalogRepository(getRuntimeDb()));
      }`;
    expect(analyzePageGuard(source)).toEqual([]);
  });

  it("accepts a page with a guard and no data access", () => {
    expect(analyzePageGuard('await requireAdminPage(await headers(), "/admin");')).toEqual([]);
  });

  it("rejects a page with no guard", () => {
    const source = `export default async function P() { const db = getRuntimeDb(); }`;
    expect(analyzePageGuard(source)).toEqual(["missing `await requireAdminPage(` call"]);
  });

  it("rejects an unguarded page with no data access either", () => {
    expect(analyzePageGuard("export default function P() { return null; }")).toHaveLength(1);
  });

  it.each([
    ["getRuntimeDb", "const db = getRuntimeDb(); await requireAdminPage(h);"],
    ["new Service", "const s = new CatalogService(x); await requireAdminPage(h);"],
    ["new Repository", "const r = new DrizzleCatalogRepository(x); await requireAdminPage(h);"],
  ])("rejects %s before the guard", (_name, source) => {
    expect(analyzePageGuard(source)).toHaveLength(1);
  });

  it("rejects a guard that is only mentioned in a comment or not awaited", () => {
    expect(
      analyzePageGuard("// await requireAdminPage(h)\nexport default function P(){}"),
    ).toHaveLength(1);
    expect(
      analyzePageGuard("/* await requireAdminPage(h) */ export default function P(){}"),
    ).toHaveLength(1);
    expect(analyzePageGuard("requireAdminPage(h); const db = getRuntimeDb();")).toHaveLength(1);
  });

  it("rejects an import-only reference", () => {
    expect(
      analyzePageGuard(
        'import { requireAdminPage } from "@/auth/guards";\nexport default function P(){}',
      ),
    ).toHaveLength(1);
  });
});

describe("admin pages and layouts (D-05)", () => {
  const files = walk(ADMIN_DIR).filter((file) => PAGE_LIKE_FILE.test(posix(file)));

  it("discovers the admin shell, dashboard and product edit layout", () => {
    const found = files.map(rel);
    expect(found).toEqual(expect.arrayContaining(["app/admin/layout.tsx", "app/admin/page.tsx"]));
    expect(found).toContain("app/admin/products/[id]/layout.tsx");
    expect(found.length).toBeGreaterThanOrEqual(15);
  });

  it.each(files.map((file) => [rel(file), file] as const))(
    "%s awaits requireAdminPage before any data access",
    (_name, file) => {
      expect(analyzePageGuard(readFileSync(file, "utf8"))).toEqual([]);
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Route handler analysis                                                     */
/* -------------------------------------------------------------------------- */

const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const AUTH_OR_DATA_PATTERNS = [
  /\brequireAdmin\s*\(/,
  /\brequireCustomer\s*\(/,
  /\brequireAuthenticated\s*\(/,
  /\bgetAuthorizationPrincipal\s*\(/,
  /\bgetRuntimeDb\s*\(/,
  /\bgetCartIdentity\s*\(/,
  /\bgetAuth\s*\(/,
  /\bheaders\s*\(/,
  /\bcookies\s*\(/,
  /\brequest\.json\s*\(/,
  /\bparseJsonBody\s*\(/,
];

type HandlerSlice = { method: string; body: string };

/** Exported mutating handlers with their source up to the next top-level export. */
function extractMutatingHandlers(
  source: string,
  methods: readonly string[] = MUTATING_METHODS,
): { handlers: HandlerSlice[]; problems: string[] } {
  const code = stripComments(source);
  const problems: string[] = [];
  const handlers: HandlerSlice[] = [];

  const declaration = new RegExp(
    `export\\s+(?:async\\s+function|function|const)\\s+(${methods.join("|")})\\b`,
    "g",
  );
  for (const match of code.matchAll(declaration)) {
    const start = match.index ?? 0;
    const next = code.slice(start + match[0].length).search(/\n[ \t]*export\s/);
    const end = next < 0 ? code.length : start + match[0].length + next;
    handlers.push({ method: match[1] as string, body: code.slice(start, end) });
  }

  const reExport = new RegExp(`export\\s*\\{[^}]*\\b(${methods.join("|")})\\b[^}]*\\}`);
  if (reExport.test(code)) {
    problems.push("mutating handler exported via `export { ... }`; cannot be verified statically");
  }
  return { handlers, problems };
}

function analyzeHandler({ method, body }: HandlerSlice): string[] {
  const problems: string[] = [];
  const origin = body.search(/\bassertSameOrigin\s*\(/);
  if (origin < 0) {
    return [`${method}: missing assertSameOrigin(request)`];
  }
  const firstOther = firstIndexOf(body, AUTH_OR_DATA_PATTERNS);
  if (firstOther >= 0 && firstOther < origin) {
    problems.push(`${method}: assertSameOrigin must precede auth, DB, cookies and body reads`);
  }
  if (BODY_METHODS.has(method)) {
    const json = body.search(/\bassertJsonContentType\s*\(/);
    if (json < 0) problems.push(`${method}: missing assertJsonContentType(request)`);
    else if (firstOther >= 0 && firstOther < json) {
      problems.push(
        `${method}: assertJsonContentType must precede auth, DB, cookies and body reads`,
      );
    }
  }
  return problems;
}

describe("analyzeHandler (scanner self-check)", () => {
  const run = (source: string) => {
    const { handlers, problems } = extractMutatingHandlers(source);
    return [...problems, ...handlers.flatMap(analyzeHandler)];
  };

  it("accepts guards ahead of auth and DB", () => {
    expect(
      run(`
        export async function POST(request: Request) {
          assertSameOrigin(request);
          assertJsonContentType(request);
          await requireAdmin(await headers());
        }`),
    ).toEqual([]);
    expect(
      run(
        `export async function DELETE(request: Request) { assertSameOrigin(request); getRuntimeDb(); }`,
      ),
    ).toEqual([]);
  });

  it("does not require a JSON content type on DELETE", () => {
    expect(run(`export async function DELETE(r: Request) { assertSameOrigin(r); }`)).toEqual([]);
  });

  it("flags a handler without the origin guard", () => {
    expect(run(`export async function PATCH(r: Request) { await requireAdmin(h); }`)).toEqual([
      "PATCH: missing assertSameOrigin(request)",
    ]);
  });

  it.each([
    ["requireAdmin", "await requireAdmin(h);"],
    ["requireCustomer", "await requireCustomer(h);"],
    ["getRuntimeDb", "getRuntimeDb();"],
    ["getCartIdentity", "await getCartIdentity();"],
    ["request.json", "await request.json();"],
  ])("flags %s before assertSameOrigin", (_name, call) => {
    const problems = run(
      `export async function POST(request: Request) { ${call} assertSameOrigin(request); assertJsonContentType(request); }`,
    );
    expect(problems.some((p) => p.includes("assertSameOrigin must precede"))).toBe(true);
  });

  it("flags a body method with no content-type guard", () => {
    expect(run(`export async function PUT(r: Request) { assertSameOrigin(r); }`)).toEqual([
      "PUT: missing assertJsonContentType(request)",
    ]);
  });

  it("flags auth that runs before the content-type guard", () => {
    const problems = run(
      `export async function POST(r: Request) { assertSameOrigin(r); await requireAdmin(h); assertJsonContentType(r); }`,
    );
    expect(problems).toEqual([
      "POST: assertJsonContentType must precede auth, DB, cookies and body reads",
    ]);
  });

  it("checks each handler independently", () => {
    const problems = run(`
      export async function POST(r: Request) { assertSameOrigin(r); assertJsonContentType(r); }
      export async function PATCH(r: Request) { await requireAdmin(h); }
    `);
    expect(problems).toEqual(["PATCH: missing assertSameOrigin(request)"]);
  });

  it("ignores guard names that only appear in comments", () => {
    expect(
      run(`export async function POST(r: Request) {
        // assertSameOrigin(r)
        /* assertJsonContentType(r) */
        await requireAdmin(h);
      }`),
    ).toEqual(["POST: missing assertSameOrigin(request)"]);
  });

  it("does not let a later handler's guard satisfy an earlier one", () => {
    const problems = run(`
      export async function POST(r: Request) { await requireAdmin(h); }
      export async function PATCH(r: Request) { assertSameOrigin(r); assertJsonContentType(r); }
    `);
    expect(problems).toEqual(["POST: missing assertSameOrigin(request)"]);
  });

  it("rejects handlers re-exported through an export list", () => {
    expect(run(`async function POST() {}\nexport { POST };`)).toHaveLength(1);
  });

  it("ignores GET handlers", () => {
    expect(run(`export async function GET() { await requireAdmin(h); }`)).toEqual([]);
  });

  it("also covers `export const` arrow handlers", () => {
    expect(run(`export const POST = async (r: Request) => { await requireAdmin(h); };`)).toEqual([
      "POST: missing assertSameOrigin(request)",
    ]);
  });
});

describe("state-changing route handlers (D-14)", () => {
  const allRouteFiles = walk(APP_DIR).filter((file) => ROUTE_FILE.test(posix(file)));
  const routeFiles = allRouteFiles.filter((file) => !isD14Exempt(rel(file)));

  it("scans every route.{ts,tsx,js,jsx} under src/app, not only src/app/api", () => {
    expect(allRouteFiles.length).toBeGreaterThan(routeFiles.length);
    expect(ROUTE_FILE.test("app/x/route.ts")).toBe(true);
    expect(ROUTE_FILE.test("app/x/route.tsx")).toBe(true);
    expect(ROUTE_FILE.test("app/x/route.js")).toBe(true);
    expect(ROUTE_FILE.test("app/x/route.jsx")).toBe(true);
    expect(ROUTE_FILE.test("app/x/page.ts")).toBe(false);
    expect(ROUTE_FILE.test("app/x/myroute.ts")).toBe(false);
  });

  it("discovers the admin, cart, checkout and account routes", () => {
    const found = routeFiles.map(rel);
    expect(found).toContain("app/api/cart/route.ts");
    expect(found).toContain("app/api/checkout/route.ts");
    expect(found).toContain("app/api/account/addresses/[addressId]/route.ts");
    expect(found).toContain("app/api/admin/catalog/categories/route.ts");
    expect(found.filter((f) => f.startsWith("app/api/admin/")).length).toBeGreaterThanOrEqual(10);
  });

  it("exempts only the documented webhook and auth prefixes", () => {
    expect([...D14_EXEMPT_PREFIXES]).toEqual(["app/api/webhooks/", "app/api/auth/"]);
    const excluded = allRouteFiles.map(rel).filter(isD14Exempt);
    expect(excluded.length).toBeGreaterThan(0);
    expect(isD14Exempt("app/api/cart/route.ts")).toBe(false);
    expect(isD14Exempt("app/webhooks/route.ts")).toBe(false);
    expect(isD14Exempt("app/api/authx/route.ts")).toBe(false);
  });

  it.each(routeFiles.map((file) => [rel(file), file] as const))(
    "%s guards every exported mutating handler",
    (_name, file) => {
      const { handlers, problems } = extractMutatingHandlers(readFileSync(file, "utf8"));
      expect([...problems, ...handlers.flatMap(analyzeHandler)]).toEqual([]);
    },
  );

  it("finds at least one mutating handler across the scanned routes (scanner is live)", () => {
    const total = routeFiles
      .map((file) => extractMutatingHandlers(readFileSync(file, "utf8")).handlers.length)
      .reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThanOrEqual(15);
  });
});

/* -------------------------------------------------------------------------- */
/* Admin route handlers must authorize themselves (layouts do not protect them) */
/* -------------------------------------------------------------------------- */

const ALL_HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"] as const;

/** Every exported handler must call `requireAdmin(`; `requireAdminPage(` does not count. */
function analyzeAdminRoute(source: string): string[] {
  const { handlers, problems } = extractMutatingHandlers(source, ALL_HTTP_METHODS);
  const issues = [...problems];
  for (const { method, body } of handlers) {
    if (!/\brequireAdmin\s*\(/.test(body)) issues.push(`${method}: missing requireAdmin(`);
  }
  return issues;
}

describe("analyzeAdminRoute (scanner self-check)", () => {
  it("accepts handlers that call requireAdmin", () => {
    expect(
      analyzeAdminRoute(`
        export async function GET(r: Request) { await requireAdmin(r.headers); }
        export async function POST(r: Request) { assertSameOrigin(r); await requireAdmin(h); }
      `),
    ).toEqual([]);
  });

  it("flags a GET handler with no requireAdmin", () => {
    expect(analyzeAdminRoute(`export async function GET() { return Response.json({}); }`)).toEqual([
      "GET: missing requireAdmin(",
    ]);
  });

  it("flags only the unguarded handler of several", () => {
    expect(
      analyzeAdminRoute(`
        export async function GET(r: Request) { await requireAdmin(r.headers); }
        export async function DELETE(r: Request) { assertSameOrigin(r); }
      `),
    ).toEqual(["DELETE: missing requireAdmin("]);
  });

  it("does not accept requireAdminPage or comments as the guard", () => {
    expect(
      analyzeAdminRoute(`export async function GET() { await requireAdminPage(h); }`),
    ).toHaveLength(1);
    expect(
      analyzeAdminRoute(`export async function GET() { /* requireAdmin(h) */ return null; }`),
    ).toHaveLength(1);
  });

  it("flags export-list and const-arrow handlers it cannot verify or that are unguarded", () => {
    expect(analyzeAdminRoute(`async function GET() {}\nexport { GET };`)).toHaveLength(1);
    expect(analyzeAdminRoute(`export const PUT = async () => null;`)).toEqual([
      "PUT: missing requireAdmin(",
    ]);
  });
});

describe("route handlers under src/app/admin (layouts do not protect them)", () => {
  const adminRoutes = walk(ADMIN_DIR).filter((file) => ROUTE_FILE.test(posix(file)));

  it("none exist today; any added later is checked below", () => {
    // If this starts failing because a route was added, the per-file test below covers it.
    expect(adminRoutes.map(rel)).toEqual([]);
  });

  it.each(adminRoutes.map((file) => [rel(file), file] as const))(
    "%s calls requireAdmin in every exported handler",
    (_name, file) => {
      expect(analyzeAdminRoute(readFileSync(file, "utf8"))).toEqual([]);
    },
  );
});

/* -------------------------------------------------------------------------- */
/* generateMetadata must not read data before authorizing                      */
/* -------------------------------------------------------------------------- */

/** Problems for a `generateMetadata` export that touches data without a prior guard. */
function analyzeMetadataGuard(source: string): string[] {
  const code = stripComments(source);
  const match = /export\s+(?:async\s+function|function|const)\s+generateMetadata\b/.exec(code);
  if (!match) return [];
  const start = match.index;
  const next = code.slice(start + match[0].length).search(/\n[ \t]*export\s/);
  const body = code.slice(start, next < 0 ? code.length : start + match[0].length + next);
  const access = firstIndexOf(body, DATA_ACCESS_PATTERNS);
  if (access < 0) return [];
  const guard = body.search(/\bawait\s+requireAdmin(?:Page)?\s*\(/);
  return guard < 0 || guard > access
    ? ["generateMetadata reads data without an awaited admin guard before it"]
    : [];
}

describe("analyzeMetadataGuard (scanner self-check)", () => {
  it("ignores files without generateMetadata and static metadata", () => {
    expect(analyzeMetadataGuard("export const metadata = { title: 'x' };")).toEqual([]);
    expect(analyzeMetadataGuard("export default function P() { getRuntimeDb(); }")).toEqual([]);
  });

  it("accepts generateMetadata that reads no data", () => {
    expect(
      analyzeMetadataGuard(
        "export async function generateMetadata({ params }) { return { title: (await params).id }; }",
      ),
    ).toEqual([]);
  });

  it.each([
    ["getRuntimeDb", "const db = getRuntimeDb();"],
    ["a Service", "const s = new CatalogService(x);"],
    ["a Repository", "const r = new DrizzleCatalogRepository(x);"],
  ])("flags generateMetadata that reads data via %s with no guard", (_name, read) => {
    const source = `export async function generateMetadata() { ${read} return {}; }`;
    expect(analyzeMetadataGuard(source)).toHaveLength(1);
  });

  it("flags a guard that comes after the data read", () => {
    const source = `export async function generateMetadata() { getRuntimeDb(); await requireAdminPage(h); }`;
    expect(analyzeMetadataGuard(source)).toHaveLength(1);
  });

  it("accepts a guard before the data read", () => {
    const source = `export async function generateMetadata() { await requireAdminPage(h, "/admin"); getRuntimeDb(); }`;
    expect(analyzeMetadataGuard(source)).toEqual([]);
  });

  it("flags the const arrow form", () => {
    expect(
      analyzeMetadataGuard(`export const generateMetadata = async () => { getRuntimeDb(); };`),
    ).toHaveLength(1);
  });

  it("does not let a guard in the default export satisfy generateMetadata", () => {
    const source = `
      export async function generateMetadata() { getRuntimeDb(); }
      export default async function P() { await requireAdminPage(h); }
    `;
    expect(analyzeMetadataGuard(source)).toHaveLength(1);
  });
});

describe("generateMetadata in admin segments", () => {
  const files = walk(ADMIN_DIR).filter((file) => PAGE_LIKE_FILE.test(posix(file)));

  it("scans page, layout, template and default files in .ts/.tsx/.js/.jsx", () => {
    for (const name of ["page", "layout", "template", "default"]) {
      for (const ext of ["ts", "tsx", "js", "jsx"]) {
        expect(PAGE_LIKE_FILE.test(`app/admin/x/${name}.${ext}`), `${name}.${ext}`).toBe(true);
      }
    }
    expect(PAGE_LIKE_FILE.test("app/admin/x/error.tsx")).toBe(false);
    expect(PAGE_LIKE_FILE.test("app/admin/x/mypage.tsx")).toBe(false);
  });

  it.each(files.map((file) => [rel(file), file] as const))(
    "%s authorizes before generateMetadata reads data",
    (_name, file) => {
      expect(analyzeMetadataGuard(readFileSync(file, "utf8"))).toEqual([]);
    },
  );
});

/* -------------------------------------------------------------------------- */
/* No Server Actions (D-04)                                                   */
/* -------------------------------------------------------------------------- */

describe("no Server Actions (D-04)", () => {
  const sourceFiles = walk(SRC_DIR).filter((file) => /\.(?:[cm]?[jt]sx?)$/.test(file));

  it("scans a meaningful number of source files", () => {
    expect(sourceFiles.length).toBeGreaterThan(50);
  });

  it('no file under src/ contains a "use server" directive', () => {
    const offenders = sourceFiles
      .filter((file) => /^\s*["']use server["']/m.test(readFileSync(file, "utf8")))
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("the directive pattern matches file-level and inline forms (scanner self-check)", () => {
    const pattern = /^\s*["']use server["']/m;
    expect(pattern.test('"use server";\nexport async function a() {}')).toBe(true);
    expect(pattern.test("'use server'\n")).toBe(true);
    expect(pattern.test('export async function a() {\n  "use server";\n}')).toBe(true);
    expect(pattern.test('// "use server"\n')).toBe(false);
  });
});
