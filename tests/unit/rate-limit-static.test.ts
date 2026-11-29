/**
 * Only the `@/lib/rate-limit` index may be imported outside `src/lib/rate-limit/`;
 * the service (test-only `*At` hooks), scopes and ip modules stay internal.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
// Any quoted or backticked specifier ending in rate-limit/(service|scopes|ip),
// with an optional .js/.ts suffix: alias, relative and dynamic import() forms.
const INTERNAL = /["'`][^"'`\n]*rate-limit\/(service|scopes|ip)(\.[jt]s)?["'`]/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe("rate-limit module boundary", () => {
  it("the index exposes exactly the public runtime exports", async () => {
    const exported = Object.keys(await import("@/lib/rate-limit")).sort();
    expect(exported).toEqual(
      [
        "MAX_WINDOW_SECONDS",
        "RATE_LIMIT_POLICIES",
        "RATE_LIMIT_SCOPES",
        "deleteExpiredRateLimitBuckets",
        "enforceRateLimits",
      ].sort(),
    );
  });

  it("the internal-specifier pattern matches every import form", () => {
    for (const spec of [
      'from "@/lib/rate-limit/service"',
      "from '@/lib/rate-limit/ip'",
      'from "../rate-limit/scopes"',
      "import(`@/lib/rate-limit/service`)",
      'import("@/lib/rate-limit/service.js")',
      'from "../lib/rate-limit/scopes.ts"',
    ]) {
      expect(INTERNAL.test(spec), spec).toBe(true);
    }
    expect(INTERNAL.test('from "@/lib/rate-limit"')).toBe(false);
  });

  it("no file outside src/lib/rate-limit imports internal modules", () => {
    const files = walk(SRC);
    expect(files.length).toBeGreaterThan(0);
    const insideDir = join(SRC, "lib", "rate-limit") + sep;
    const offenders = files
      .filter((file) => !file.startsWith(insideDir))
      .filter((file) => INTERNAL.test(readFileSync(file, "utf8")))
      .map((file) => file.slice(SRC.length + 1));
    expect(offenders).toEqual([]);
  });
});
