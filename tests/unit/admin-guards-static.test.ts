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
const API_DIR = path.join(SRC_DIR, "app", "api");

function walk(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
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
  const files = walk(ADMIN_DIR).filter((file) =>
    /\/(page|layout)\.tsx$/.test(file.split(path.sep).join("/")),
  );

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
function extractMutatingHandlers(source: string): { handlers: HandlerSlice[]; problems: string[] } {
  const code = stripComments(source);
  const problems: string[] = [];
  const handlers: HandlerSlice[] = [];

  const declaration = new RegExp(
    `export\\s+(?:async\\s+function|function|const)\\s+(${MUTATING_METHODS.join("|")})\\b`,
    "g",
  );
  for (const match of code.matchAll(declaration)) {
    const start = match.index ?? 0;
    const next = code.slice(start + match[0].length).search(/\n[ \t]*export\s/);
    const end = next < 0 ? code.length : start + match[0].length + next;
    handlers.push({ method: match[1] as string, body: code.slice(start, end) });
  }

  const reExport = new RegExp(`export\\s*\\{[^}]*\\b(${MUTATING_METHODS.join("|")})\\b[^}]*\\}`);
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

describe("state-changing API route handlers (D-14)", () => {
  const routeFiles = walk(API_DIR).filter((file) => {
    const r = rel(file);
    return (
      r.endsWith("/route.ts") &&
      !r.startsWith("app/api/webhooks/") &&
      !r.startsWith("app/api/auth/")
    );
  });

  it("discovers the admin, cart, checkout and account routes", () => {
    const found = routeFiles.map(rel);
    expect(found).toContain("app/api/cart/route.ts");
    expect(found).toContain("app/api/checkout/route.ts");
    expect(found).toContain("app/api/account/addresses/[addressId]/route.ts");
    expect(found).toContain("app/api/admin/catalog/categories/route.ts");
    expect(found.filter((f) => f.startsWith("app/api/admin/")).length).toBeGreaterThanOrEqual(10);
  });

  it("excludes only webhooks and auth", () => {
    const all = walk(API_DIR)
      .filter((f) => f.endsWith("route.ts"))
      .map(rel);
    const excluded = all.filter((f) => !routeFiles.map(rel).includes(f));
    expect(
      excluded.every((f) => f.startsWith("app/api/webhooks/") || f.startsWith("app/api/auth/")),
    ).toBe(true);
    expect(excluded.length).toBeGreaterThan(0);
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
