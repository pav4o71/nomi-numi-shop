import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const apiDir = path.join(root, "src/lib/api");
const clientFile = path.join(root, "src/cart/client.tsx");
const apiFiles = readdirSync(apiDir, { recursive: true, encoding: "utf8" })
  .filter((f) => /\.tsx?$/.test(f))
  .map((f) => path.join(apiDir, f));

/** Returns module specifiers of all non-type-only import/export-from statements. */
function runtimeSpecifiers(source: string): string[] {
  const out: string[] = [];
  const re =
    /(?:^|\n)\s*(import|export)\s+(type\s+)?([^;]*?)\bfrom\s+["']([^"']+)["']|(?:^|\n)\s*import\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)/g;
  for (const m of source.matchAll(re)) {
    if (m[4] !== undefined) {
      if (!m[2]) out.push(m[4]);
    } else {
      const spec = m[5] ?? m[6] ?? m[7];
      if (spec) out.push(spec);
    }
  }
  return out;
}

const hasDotDot = (s: string) => /(^|\/)\.\.(\/|$)/.test(s);
const apiAllowed = (s: string) => !hasDotDot(s) && /^\.\/[\w./-]+$/.test(s);
const clientAllowed = (s: string) =>
  !hasDotDot(s) &&
  (["react", "zustand", "swr", "@/lib/api"].includes(s) || s.startsWith("@/lib/api/"));

describe("client API static checks (runtime-import allowlist)", () => {
  it("has files to check", () => {
    const names = apiFiles.map((f) => path.basename(f));
    expect(names).toEqual(
      expect.arrayContaining(["http.ts", "cart-api.ts", "checkout-api.ts", "account-api.ts"]),
    );
  });

  it.each(apiFiles.map((f) => [path.relative(root, f), f]))(
    "%s only has relative runtime imports",
    (_name, file) => {
      const bad = runtimeSpecifiers(readFileSync(file, "utf8")).filter((s) => !apiAllowed(s));
      expect(bad).toEqual([]);
    },
  );

  it("src/cart/client.tsx only imports react, zustand, swr and @/lib/api at runtime", () => {
    const bad = runtimeSpecifiers(readFileSync(clientFile, "utf8")).filter(
      (s) => !clientAllowed(s),
    );
    expect(bad).toEqual([]);
  });

  it("detector and allowlists (self-check)", () => {
    expect(runtimeSpecifiers(`import { toPublicOrder } from "@/checkout/public";`)).toEqual([
      "@/checkout/public",
    ]);
    expect(runtimeSpecifiers(`import type { PublicCart } from "@/cart/public";`)).toEqual([]);
    expect(runtimeSpecifiers(`import { type A } from "@/db/schema";`)).toEqual(["@/db/schema"]);
    for (const bad of [
      "../x",
      "server-only",
      "node:fs",
      "@/lib/http",
      "@/db/schema",
      "./../../db/runtime",
      "@/lib/api/../../db/runtime",
    ]) {
      expect(apiAllowed(bad)).toBe(false);
      expect(clientAllowed(bad)).toBe(false);
    }
    expect(apiAllowed("./http")).toBe(true);
    expect(clientAllowed("@/lib/api/cart-api")).toBe(true);
  });

  it("exports no promo or coupon function", async () => {
    const mod = await import("@/lib/api");
    const bad = Object.keys(mod).filter((k) => /promo|coupon|discount/i.test(k));
    expect(bad).toEqual([]);
    for (const file of apiFiles) {
      expect(readFileSync(file, "utf8")).not.toMatch(/promo|coupon/i);
    }
  });
});
