import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const dir = path.resolve(__dirname, "../../src/lib/api");
const files = readdirSync(dir).filter((f) => f.endsWith(".ts"));

const FORBIDDEN =
  /^(?:@\/cart\/(?:service|repository|db|public)|@\/checkout(?:\/|$)|@\/customer(?:\/|$)|@\/db(?:\/|$)|@\/auth(?:\/|$)|next\/headers)/;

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

describe("src/lib/api static checks", () => {
  it("has files to check", () => {
    expect(files).toEqual(
      expect.arrayContaining(["http.ts", "cart-api.ts", "checkout-api.ts", "account-api.ts"]),
    );
  });

  it.each(files)("%s has no runtime import from server modules", (file) => {
    const source = readFileSync(path.join(dir, file), "utf8");
    const bad = runtimeSpecifiers(source).filter((s) => FORBIDDEN.test(s));
    expect(bad).toEqual([]);
  });

  it("detector flags value imports (self-check)", () => {
    expect(runtimeSpecifiers(`import { toPublicOrder } from "@/checkout/public";`)).toEqual([
      "@/checkout/public",
    ]);
    expect(runtimeSpecifiers(`import type { PublicCart } from "@/cart/public";`)).toEqual([]);
    expect(runtimeSpecifiers(`import { type A } from "@/db/schema";`)).toEqual(["@/db/schema"]);
  });

  it("exports no promo or coupon function", async () => {
    const mod = await import("@/lib/api");
    const bad = Object.keys(mod).filter((k) => /promo|coupon|discount/i.test(k));
    expect(bad).toEqual([]);
    for (const file of files) {
      expect(readFileSync(path.join(dir, file), "utf8")).not.toMatch(/promo|coupon/i);
    }
  });
});
