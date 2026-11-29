/**
 * Only the `@/lib/rate-limit` index may be imported outside `src/lib/rate-limit/`;
 * the service (test-only `*At` hooks), scopes and ip modules stay internal.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../../src", import.meta.url));
const INTERNAL = /["']@\/lib\/rate-limit\/(service|scopes|ip)["']/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

describe("rate-limit module boundary", () => {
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
