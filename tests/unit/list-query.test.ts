/**
 * Admin list contract (docs/CRM.md §6.5, D-07, D-12): LIKE escaping, the offset
 * and keyset parsers, and page builders. Portable and database-free.
 */
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it } from "vitest";

import { categories, collections } from "@/db/schema";
import { ApiError } from "@/lib/http/api-error";
import {
  DEFAULT_KEYSET_LIMIT,
  DEFAULT_PAGE_SIZE,
  MAX_KEYSET_LIMIT,
  MAX_PAGE,
  MAX_PAGE_SIZE,
  MAX_QUERY_LENGTH,
  buildKeysetPage,
  buildOffsetPage,
  createKeysetListQuery,
  createOffsetListQuery,
  createSearchQueryParser,
  dateRangeFilters,
  decodeCursor,
  encodeCursor,
  enumListFilter,
  escapeLike,
  idFilter,
  idListFilter,
  ilikeContains,
  ilikeContainsAny,
  dateRangeCondition,
  isBoundedIsoDatetime,
  isoDateFilter,
  orderByFromSort,
  REPORTING_TZ_UTC_OFFSET_HOURS,
  type Cursor,
} from "@/lib/list-query";

const dialect = new PgDialect();

function toQuery(fragment: ReturnType<typeof ilikeContains>) {
  return dialect.sqlToQuery(fragment);
}

function errorOf(result: { success: boolean; error?: ApiError }): ApiError {
  expect(result.success).toBe(false);
  expect(result.error).toBeInstanceOf(ApiError);
  return result.error as ApiError;
}

/* -------------------------------------------------------------------------- */
/* escapeLike / ilike SQL                                                     */
/* -------------------------------------------------------------------------- */

describe("escapeLike", () => {
  it.each([
    ["", ""],
    ["plain", "plain"],
    ["50%", "50\\%"],
    ["a_b", "a\\_b"],
    ["back\\slash", "back\\\\slash"],
    ["%_\\", "\\%\\_\\\\"],
    ["%%", "\\%\\%"],
    ["100% of a_b\\c", "100\\% of a\\_b\\\\c"],
    ['it\'s "quoted"', 'it\'s "quoted"'],
    ["ünï 日本 😀", "ünï 日本 😀"],
  ])("escapes %j to %j", (input, expected) => {
    expect(escapeLike(input)).toBe(expected);
  });

  it("escapes the backslash first so existing escapes are not double-consumed", () => {
    // A literal backslash followed by a percent must yield `\\` then `\%`.
    expect(escapeLike("\\%")).toBe("\\\\\\%");
  });
});

describe("ilikeContains / ilikeContainsAny SQL", () => {
  it("binds the escaped term as a parameter and declares ESCAPE '\\'", () => {
    const query = toQuery(ilikeContains(categories.name, "50%"));
    expect(query.sql).toContain("ILIKE '%' || $1::text || '%' ESCAPE '\\'");
    expect(query.sql).toContain('"categories"."name"');
    expect(query.params).toEqual(["50\\%"]);
  });

  it("escapes _ and \\ in the bound parameter", () => {
    expect(toQuery(ilikeContains(collections.name, "a_b")).params).toEqual(["a\\_b"]);
    expect(toQuery(ilikeContains(collections.name, "a\\b")).params).toEqual(["a\\\\b"]);
  });

  it("keeps an injection-looking string in params and out of the SQL text", () => {
    const hostile = "x'; DROP TABLE categories; --";
    const query = toQuery(ilikeContains(categories.name, hostile));
    expect(query.params).toEqual([hostile]);
    expect(query.sql).not.toContain("DROP");
    expect(query.sql).not.toContain(hostile);
    expect(query.sql).not.toContain("--");
  });

  it("combines columns with OR, one bound parameter per column, in order", () => {
    const query = toQuery(ilikeContainsAny([categories.name, categories.slug], "a%"));
    expect(query.params).toEqual(["a\\%", "a\\%"]);
    expect(query.sql).toContain('"categories"."name" ILIKE');
    expect(query.sql).toContain('"categories"."slug" ILIKE');
    expect(query.sql).toMatch(/ or /i);
    expect(query.sql.match(/ESCAPE '\\'/g)).toHaveLength(2);
    expect(query.sql.indexOf('"categories"."name"')).toBeLessThan(
      query.sql.indexOf('"categories"."slug"'),
    );
  });

  it("does not wrap a single column in OR", () => {
    const query = toQuery(ilikeContainsAny([categories.name], "q"));
    expect(query.sql).not.toMatch(/ or /i);
    expect(query.params).toEqual(["q"]);
  });

  it("requires at least one column", () => {
    expect(() => ilikeContainsAny([], "q")).toThrow(/at least one column/);
  });
});

/* -------------------------------------------------------------------------- */
/* Offset parser                                                              */
/* -------------------------------------------------------------------------- */

const STATUSES = ["pending", "paid", "refunded"] as const;

function makeParser(mode?: "strict" | "lenient") {
  return createOffsetListQuery({
    sortFields: ["created_at", "name", "total"] as const,
    mode,
    filters: {
      status: enumListFilter(STATUSES).optional(),
      customerId: idFilter().optional(),
      ids: idListFilter().optional(),
      ...dateRangeFilters(),
    },
  });
}

describe("createOffsetListQuery defaults and paging bounds", () => {
  const parser = makeParser();

  it("applies defaults for an empty query (URLSearchParams and record)", () => {
    for (const raw of [new URLSearchParams(), {}]) {
      const q = parser.parse(raw);
      expect(q.page).toBe(1);
      expect(q.pageSize).toBe(DEFAULT_PAGE_SIZE);
      expect(q.offset).toBe(0);
      expect(q.limit).toBe(DEFAULT_PAGE_SIZE);
      expect(q.q).toBe("");
      expect(q.sort).toEqual([
        { field: "created_at", direction: "desc" },
        { field: "id", direction: "desc" },
      ]);
      expect(q.filters).toEqual({});
    }
  });

  it("computes offset and limit from page and pageSize", () => {
    const q = parser.parse(new URLSearchParams("page=3&pageSize=10"));
    expect(q).toMatchObject({ page: 3, pageSize: 10, offset: 20, limit: 10 });
  });

  it.each([["1"], ["2"], [String(MAX_PAGE)]])("accepts page=%s", (page) => {
    expect(parser.parse({ page }).page).toBe(Number(page));
  });

  it.each([
    ["0"],
    ["-1"],
    ["1.5"],
    ["abc"],
    [String(MAX_PAGE + 1)],
    ["1234567890"],
    [" 1"],
    ["1e3"],
  ])("rejects page=%j", (page) => {
    const error = errorOf(parser.safeParse({ page }));
    expect(error.code).toBe("INVALID_INPUT");
    expect(error.issues[0]?.path).toEqual(["page"]);
  });

  it.each([["1"], ["25"], [String(MAX_PAGE_SIZE)]])("accepts pageSize=%s", (pageSize) => {
    expect(parser.parse({ pageSize }).pageSize).toBe(Number(pageSize));
  });

  it.each([["0"], ["-5"], [String(MAX_PAGE_SIZE + 1)], ["1000"], ["x"], ["2.5"]])(
    "rejects pageSize=%j",
    (pageSize) => {
      const error = errorOf(parser.safeParse({ pageSize }));
      expect(error.code).toBe("INVALID_INPUT");
      expect(error.issues[0]?.path).toEqual(["pageSize"]);
    },
  );

  it("treats empty strings as absent", () => {
    const q = parser.parse(new URLSearchParams("page=&pageSize=&sort=&q=&status="));
    expect(q.page).toBe(1);
    expect(q.pageSize).toBe(DEFAULT_PAGE_SIZE);
    expect(q.q).toBe("");
    expect(q.filters).toEqual({});
  });

  it("throws (parse) and returns (safeParse) an ApiError with the structured body shape", () => {
    expect(() => parser.parse({ page: "0" })).toThrow(ApiError);
    const error = errorOf(parser.safeParse({ page: "0" }));
    expect(error.message).toBe("Invalid query parameters.");
    expect(error.issues[0]).toMatchObject({ path: ["page"] });
    expect(typeof error.issues[0]?.message).toBe("string");
  });
});

describe("createOffsetListQuery sort", () => {
  const parser = makeParser();

  it("sorts ascending by an allowlisted field and appends the id tiebreaker", () => {
    expect(parser.parse({ sort: "name" }).sort).toEqual([
      { field: "name", direction: "asc" },
      { field: "id", direction: "asc" },
    ]);
  });

  it("-field means descending and the tiebreaker follows the same direction", () => {
    expect(parser.parse({ sort: "-total" }).sort).toEqual([
      { field: "total", direction: "desc" },
      { field: "id", direction: "desc" },
    ]);
  });

  it("allows sorting by id without duplicating the tiebreaker", () => {
    expect(parser.parse({ sort: "id" }).sort).toEqual([{ field: "id", direction: "asc" }]);
    expect(parser.parse({ sort: "-id" }).sort).toEqual([{ field: "id", direction: "desc" }]);
  });

  it.each([
    ["bogus"],
    ["-bogus"],
    ["-"],
    ["--name"],
    ["name,total"],
    ["NAME"],
    ["name "],
    ["; drop"],
  ])("rejects sort=%j outside the allowlist", (sort) => {
    const error = errorOf(parser.safeParse({ sort }));
    expect(error.code).toBe("INVALID_INPUT");
    expect(error.issues[0]?.path).toEqual(["sort"]);
    expect(error.issues[0]?.message).toContain("Unsupported sort");
  });

  it("honours a custom allowlisted defaultSort", () => {
    const custom = createOffsetListQuery({ sortFields: ["name"], defaultSort: "name" });
    expect(custom.parse({}).sort).toEqual([
      { field: "name", direction: "asc" },
      { field: "id", direction: "asc" },
    ]);
  });
});

describe("createOffsetListQuery search text", () => {
  const parser = makeParser();

  it("trims q", () => {
    expect(parser.parse({ q: "  hello world  " }).q).toBe("hello world");
  });

  it("collapses whitespace-only q to an empty string", () => {
    expect(parser.parse({ q: "   " }).q).toBe("");
  });

  it("accepts exactly MAX_QUERY_LENGTH characters and measures after trimming", () => {
    const max = "a".repeat(MAX_QUERY_LENGTH);
    expect(parser.parse({ q: max }).q).toBe(max);
    expect(parser.parse({ q: `   ${max}   ` }).q).toBe(max);
  });

  it("rejects q longer than MAX_QUERY_LENGTH", () => {
    const error = errorOf(parser.safeParse({ q: "a".repeat(MAX_QUERY_LENGTH + 1) }));
    expect(error.issues[0]?.path).toEqual(["q"]);
  });

  it("rejects NUL characters", () => {
    const error = errorOf(parser.safeParse({ q: "a\u0000b" }));
    expect(error.issues[0]?.path).toEqual(["q"]);
    expect(error.issues[0]?.message).toMatch(/NUL/);
  });

  it("does not alter LIKE wildcards (escaping happens at the SQL boundary)", () => {
    expect(parser.parse({ q: "50%_\\" }).q).toBe("50%_\\");
  });
});

describe("createOffsetListQuery strict vs lenient", () => {
  it("strict mode rejects unknown params", () => {
    const error = errorOf(makeParser("strict").safeParse(new URLSearchParams("evil=1")));
    expect(error.code).toBe("INVALID_INPUT");
  });

  it("is strict by default", () => {
    const parser = createOffsetListQuery({ sortFields: ["name"], defaultSort: "name" });
    expect(parser.safeParse({ nope: "1" }).success).toBe(false);
  });

  it("strict mode rejects repeated params", () => {
    const result = makeParser("strict").safeParse(new URLSearchParams("page=1&page=2"));
    expect(errorOf(result).issues[0]?.path).toEqual(["page"]);
    expect(makeParser("strict").safeParse({ q: ["a", "b"] }).success).toBe(false);
  });

  it("strict mode rejects a repeated unknown param", () => {
    expect(makeParser("strict").safeParse(new URLSearchParams("x=1&x=2")).success).toBe(false);
  });

  it("lenient mode ignores unknown params", () => {
    const q = makeParser("lenient").parse(new URLSearchParams("evil=1&page=2"));
    expect(q.page).toBe(2);
    expect(q).not.toHaveProperty("evil");
    expect(q.filters).toEqual({});
  });

  it("lenient mode takes the first repeated value", () => {
    const parser = makeParser("lenient");
    expect(parser.parse(new URLSearchParams("page=2&page=9")).page).toBe(2);
    expect(parser.parse({ page: ["3", "9"] }).page).toBe(3);
  });

  it("lenient mode still validates known params", () => {
    expect(makeParser("lenient").safeParse({ page: "0" }).success).toBe(false);
    expect(makeParser("lenient").safeParse({ sort: "bogus" }).success).toBe(false);
  });

  it("accepts a record input with undefined values and skips them", () => {
    const q = makeParser().parse({ page: "2", pageSize: undefined, q: undefined });
    expect(q.page).toBe(2);
    expect(q.pageSize).toBe(DEFAULT_PAGE_SIZE);
  });

  it("yields identical results for URLSearchParams and equivalent records", () => {
    const a = makeParser().parse(new URLSearchParams("page=2&pageSize=5&sort=-name&q=hi"));
    const b = makeParser().parse({ page: "2", pageSize: "5", sort: "-name", q: "hi" });
    expect(a).toEqual(b);
  });
});

describe("createOffsetListQuery filters", () => {
  const parser = makeParser();

  it("parses csv enum filters, trimming and de-duplicating", () => {
    expect(parser.parse({ status: "paid, pending ,paid" }).filters.status).toEqual([
      "paid",
      "pending",
    ]);
  });

  it("rejects an enum value outside the set", () => {
    // The path includes the offending list index.
    expect(errorOf(parser.safeParse({ status: "paid,shipped" })).issues[0]?.path).toEqual([
      "status",
      1,
    ]);
  });

  it("rejects a csv that collapses to nothing", () => {
    expect(parser.safeParse({ status: " , ," }).success).toBe(false);
  });

  it("rejects csv lists over 50 items", () => {
    const ids = Array.from({ length: 51 }, (_, i) => `id_${i}`).join(",");
    expect(parser.safeParse({ ids }).success).toBe(false);
    const fifty = Array.from({ length: 50 }, (_, i) => `id_${i}`).join(",");
    expect(parser.parse({ ids: fifty }).filters.ids).toHaveLength(50);
  });

  it("parses id and id list filters", () => {
    const q = parser.parse({ customerId: "cus_123", ids: "a,b,a" });
    expect(q.filters.customerId).toBe("cus_123");
    expect(q.filters.ids).toEqual(["a", "b"]);
  });

  it("rejects ids with control characters and over-long ids", () => {
    expect(parser.safeParse({ customerId: "cus_\u0001" }).success).toBe(false);
    expect(parser.safeParse({ customerId: "x".repeat(201) }).success).toBe(false);
    expect(parser.parse({ customerId: "x".repeat(200) }).filters.customerId).toHaveLength(200);
  });

  it("parses date-only values as Asia/Manila days and datetimes as given", () => {
    // D-22 changed the semantics on purpose: date-only is no longer UTC midnight.
    //  - from "2026-11-01": was 2026-11-01T00:00Z, now 00:00 Manila = 2026-10-31T16:00Z.
    //  - to "2026-11-02T10:30:00+08:00" is a datetime, taken as given = 02:30Z (unchanged).
    const q = parser.parse({
      from: "2026-11-01",
      to: "2026-11-02T10:30:00+08:00",
    });
    expect(q.filters.from).toEqual(new Date("2026-10-31T16:00:00.000Z"));
    expect(q.filters.to).toEqual(new Date("2026-11-02T02:30:00.000Z"));
    expect(parser.parse({ from: "2026-11-01T00:00:00Z" }).filters.from).toEqual(
      new Date("2026-11-01T00:00:00.000Z"),
    );
  });

  it.each([
    ["yesterday"],
    ["2026-13-01"],
    ["2026-02-30"],
    ["2026-11-01T10:00"],
    ["11/01/2026"],
    ["1"],
  ])("rejects from=%j", (from) => {
    expect(errorOf(parser.safeParse({ from })).issues[0]?.path).toEqual(["from"]);
  });

  it("rejects from after to, accepts equal and single-ended ranges", () => {
    const error = errorOf(parser.safeParse({ from: "2026-11-02", to: "2026-11-01" }));
    expect(error.issues[0]?.message).toMatch(/from/);
    expect(parser.safeParse({ from: "2026-11-01", to: "2026-11-01" }).success).toBe(true);
    expect(parser.safeParse({ from: "2026-11-01" }).success).toBe(true);
    expect(parser.safeParse({ to: "2026-11-01" }).success).toBe(true);
  });

  it("isoDateFilter is reusable on its own", () => {
    const schema = isoDateFilter();
    expect(schema.safeParse("2026-01-01").success).toBe(true);
    expect(schema.safeParse("nope").success).toBe(false);
  });
});

describe("createOffsetListQuery factory-time validation", () => {
  it.each(["page", "pageSize", "sort", "q"])("throws on reserved filter key %s", (key) => {
    expect(() =>
      createOffsetListQuery({
        sortFields: ["created_at"],
        filters: { [key]: idFilter().optional() },
      }),
    ).toThrow(/reserved/);
  });

  it("throws when defaultSort is not allowlisted", () => {
    expect(() => createOffsetListQuery({ sortFields: ["name"] })).toThrow(/Default sort/);
    expect(() => createOffsetListQuery({ sortFields: ["name"], defaultSort: "-bogus" })).toThrow(
      /Default sort/,
    );
  });

  it("accepts id as a default sort without listing it", () => {
    expect(() => createOffsetListQuery({ sortFields: ["name"], defaultSort: "-id" })).not.toThrow();
  });
});

describe("createSearchQueryParser", () => {
  const parser = createSearchQueryParser();

  it("returns an empty q when absent or blank", () => {
    expect(parser.parse({})).toEqual({ q: "" });
    expect(parser.parse({ q: "" })).toEqual({ q: "" });
    expect(parser.parse({ q: "   " })).toEqual({ q: "" });
  });

  it("trims and enforces length and NUL rules", () => {
    expect(parser.parse({ q: " a " }).q).toBe("a");
    expect(parser.parse({ q: "a".repeat(100) }).q).toHaveLength(100);
    expect(parser.safeParse({ q: "a".repeat(101) }).success).toBe(false);
    expect(parser.safeParse({ q: "a\u0000" }).success).toBe(false);
  });

  it("is strict by default: unknown and repeated params are INVALID_INPUT", () => {
    expect(errorOf(parser.safeParse(new URLSearchParams("q=a&limit=5"))).code).toBe(
      "INVALID_INPUT",
    );
    expect(parser.safeParse(new URLSearchParams("q=a&q=b")).success).toBe(false);
  });

  it("lenient mode ignores unknown params and takes the first repeated q", () => {
    const lenient = createSearchQueryParser({ mode: "lenient" });
    expect(lenient.parse(new URLSearchParams("q=a&q=b&limit=5"))).toEqual({ q: "a" });
  });

  it("throws ApiError from parse", () => {
    expect(() => parser.parse({ q: "a".repeat(101) })).toThrow(ApiError);
  });
});

describe("orderByFromSort", () => {
  it("maps sort tokens to ORDER BY fragments in order", () => {
    const fragments = orderByFromSort(
      [
        { field: "name", direction: "asc" },
        { field: "id", direction: "desc" },
      ],
      { name: categories.name, id: categories.id },
    );
    const rendered = fragments.map((f) => dialect.sqlToQuery(f).sql);
    expect(rendered).toEqual(['"categories"."name" asc', '"categories"."id" desc']);
  });

  it("throws for a field without a mapped column", () => {
    expect(() =>
      orderByFromSort([{ field: "missing", direction: "asc" }], {
        missing: undefined as unknown as ReturnType<typeof sql>,
      }),
    ).toThrow(/No column mapped/);
  });
});

describe("buildOffsetPage", () => {
  it("builds the response envelope", () => {
    expect(buildOffsetPage(["a", "b"], 52, 2, 25)).toEqual({
      items: ["a", "b"],
      page: 2,
      pageSize: 25,
      total: 52,
      totalPages: 3,
    });
  });

  it.each([
    [0, 25, 0],
    [-3, 25, 0],
    [1, 25, 1],
    [25, 25, 1],
    [26, 25, 2],
    [100, 100, 1],
    [101, 100, 2],
  ])("total=%i pageSize=%i gives totalPages=%i", (total, pageSize, totalPages) => {
    expect(buildOffsetPage([], total, 1, pageSize).totalPages).toBe(totalPages);
  });
});

/* -------------------------------------------------------------------------- */
/* Cursors and keyset lists                                                   */
/* -------------------------------------------------------------------------- */

function rawCursor(payload: unknown): string {
  return Buffer.from(typeof payload === "string" ? payload : JSON.stringify(payload)).toString(
    "base64url",
  );
}

describe("cursor encode/decode", () => {
  it("round-trips, normalising t to UTC Z with millisecond precision", () => {
    // Changed: decode used to return the text as encoded (microseconds kept). It now returns
    // new Date(t).toISOString(), so ".123456Z" becomes ".123Z".
    const cursor: Cursor = { t: "2026-11-01T10:20:30.123456Z", id: "ord_abc" };
    const encoded = encodeCursor(cursor);
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(decodeCursor(encoded)).toEqual({ t: "2026-11-01T10:20:30.123Z", id: "ord_abc" });
  });

  it("accepts offset timestamps and returns them as UTC", () => {
    // Changed: "+08:00" used to come back verbatim; it is now the equivalent UTC instant.
    const cursor: Cursor = { t: "2026-11-01T10:20:30+08:00", id: "x" };
    expect(decodeCursor(encodeCursor(cursor))).toEqual({ t: "2026-11-01T02:20:30.000Z", id: "x" });
  });

  it("encodes the documented base64url {t, id} payload", () => {
    const encoded = encodeCursor({ t: "2026-11-01T00:00:00Z", id: "a" });
    expect(JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"))).toEqual({
      t: "2026-11-01T00:00:00Z",
      id: "a",
    });
  });

  it("refuses to encode an invalid cursor", () => {
    expect(() => encodeCursor({ t: "yesterday", id: "a" })).toThrow();
    expect(() => encodeCursor({ t: "2026-11-01T00:00:00Z", id: "" })).toThrow();
  });

  const invalid: [string, string][] = [
    ["empty", ""],
    ["non-base64url characters", "not base64!!"],
    ["padding characters", `${rawCursor({ t: "2026-11-01T00:00:00Z", id: "a" })}=`],
    ["standard base64 alphabet", "ab+/"],
    ["too short to be JSON", "a"],
    ["valid base64 but not JSON", rawCursor("not json at all")],
    ["JSON string", rawCursor('"hello"')],
    ["JSON array", rawCursor("[1,2]")],
    ["JSON null", rawCursor("null")],
    ["missing id", rawCursor({ t: "2026-11-01T00:00:00Z" })],
    ["missing t", rawCursor({ id: "a" })],
    ["non-ISO t", rawCursor({ t: "yesterday", id: "a" })],
    ["date-only t", rawCursor({ t: "2026-11-01", id: "a" })],
    ["t without timezone", rawCursor({ t: "2026-11-01T00:00:00", id: "a" })],
    ["numeric t", rawCursor({ t: 1730000000000, id: "a" })],
    ["empty id", rawCursor({ t: "2026-11-01T00:00:00Z", id: "" })],
    ["control character id", rawCursor({ t: "2026-11-01T00:00:00Z", id: "a\u0001b" })],
    ["unknown extra key", rawCursor({ t: "2026-11-01T00:00:00Z", id: "a", extra: 1 })],
    ["over-long cursor", "A".repeat(513)],
  ];

  it.each(invalid)("rejects %s as INVALID_INPUT", (_name, value) => {
    let thrown: unknown;
    try {
      decodeCursor(value);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ApiError);
    expect(thrown).toMatchObject({ code: "INVALID_INPUT", message: "Invalid cursor." });
    expect((thrown as ApiError).issues).toEqual([{ path: ["cursor"], message: "Invalid cursor." }]);
  });
});

describe("createKeysetListQuery", () => {
  const parser = createKeysetListQuery({
    filters: { kind: enumListFilter(["a", "b"]).optional() },
  });
  const validCursor = encodeCursor({ t: "2026-11-01T00:00:00Z", id: "evt_1" });

  it("applies defaults and fetchLimit = limit + 1", () => {
    const q = parser.parse({});
    expect(q).toEqual({
      limit: DEFAULT_KEYSET_LIMIT,
      fetchLimit: DEFAULT_KEYSET_LIMIT + 1,
      cursor: null,
      filters: {},
    });
  });

  it.each([["1"], ["50"], [String(MAX_KEYSET_LIMIT)]])("accepts limit=%s", (limit) => {
    const q = parser.parse({ limit });
    expect(q.limit).toBe(Number(limit));
    expect(q.fetchLimit).toBe(Number(limit) + 1);
  });

  it.each([["0"], ["-1"], [String(MAX_KEYSET_LIMIT + 1)], ["abc"], ["1.5"]])(
    "rejects limit=%j",
    (limit) => {
      expect(errorOf(parser.safeParse({ limit })).issues[0]?.path).toEqual(["limit"]);
    },
  );

  it("decodes a valid cursor", () => {
    // Changed: t is normalised to millisecond-precision UTC ("...00:00:00.000Z").
    expect(parser.parse({ cursor: validCursor }).cursor).toEqual({
      t: "2026-11-01T00:00:00.000Z",
      id: "evt_1",
    });
  });

  it("rejects an invalid cursor with INVALID_INPUT on the cursor path", () => {
    const error = errorOf(parser.safeParse({ cursor: "garbage!!" }));
    expect(error.code).toBe("INVALID_INPUT");
    expect(error.issues[0]?.path).toEqual(["cursor"]);
  });

  it("treats an empty cursor as absent", () => {
    expect(parser.parse(new URLSearchParams("cursor=&limit=")).cursor).toBeNull();
  });

  it("parses filters and rejects unknown/repeated params when strict", () => {
    expect(parser.parse({ kind: "a,b" }).filters.kind).toEqual(["a", "b"]);
    expect(parser.safeParse({ nope: "1" }).success).toBe(false);
    expect(parser.safeParse(new URLSearchParams("limit=5&limit=6")).success).toBe(false);
  });

  it("lenient mode ignores unknown params and takes the first repeated value", () => {
    const lenient = createKeysetListQuery({ mode: "lenient" });
    expect(lenient.parse(new URLSearchParams("limit=5&limit=6&nope=1")).limit).toBe(5);
  });

  it("applies the date-range rule to keyset filters", () => {
    const ranged = createKeysetListQuery({ filters: dateRangeFilters() });
    expect(ranged.safeParse({ from: "2026-11-02", to: "2026-11-01" }).success).toBe(false);
    expect(ranged.safeParse({ from: "2026-11-01", to: "2026-11-02" }).success).toBe(true);
  });

  it.each(["cursor", "limit"])("throws on reserved filter key %s", (key) => {
    expect(() => createKeysetListQuery({ filters: { [key]: idFilter().optional() } })).toThrow(
      /reserved/,
    );
  });

  it("does not reserve the offset keys (page, q)", () => {
    expect(() => createKeysetListQuery({ filters: { page: idFilter().optional() } })).not.toThrow();
  });
});

describe("buildKeysetPage", () => {
  type Row = { id: string; at: string };
  const cursorOf = (row: Row): Cursor => ({ t: row.at, id: row.id });
  const rows: Row[] = [
    { id: "e3", at: "2026-11-03T00:00:00.000Z" },
    { id: "e2", at: "2026-11-02T00:00:00.000Z" },
    { id: "e1", at: "2026-11-01T00:00:00.000Z" },
  ];

  it("has no nextCursor when rows <= limit", () => {
    expect(buildKeysetPage(rows, 3, cursorOf)).toEqual({ items: rows, nextCursor: null });
    expect(buildKeysetPage(rows, 10, cursorOf).nextCursor).toBeNull();
    expect(buildKeysetPage([], 5, cursorOf)).toEqual({ items: [], nextCursor: null });
  });

  it("trims the extra row and points nextCursor after the last kept row", () => {
    const page = buildKeysetPage(rows, 2, cursorOf);
    expect(page.items).toEqual(rows.slice(0, 2));
    expect(page.nextCursor).not.toBeNull();
    expect(decodeCursor(page.nextCursor as string)).toEqual({
      t: "2026-11-02T00:00:00.000Z",
      id: "e2",
    });
  });

  it("does not mutate or alias the input rows", () => {
    const input = [...rows];
    const page = buildKeysetPage(input, 5, cursorOf);
    expect(page.items).not.toBe(input);
    expect(input).toEqual(rows);
  });

  it("round-trips through the keyset parser", () => {
    const page = buildKeysetPage(rows, 1, cursorOf);
    const parsed = createKeysetListQuery().parse({ cursor: page.nextCursor as string });
    expect(parsed.cursor).toEqual({ t: "2026-11-03T00:00:00.000Z", id: "e3" });
  });
});

/* -------------------------------------------------------------------------- */
/* D-22 Asia/Manila date ranges                                               */
/* -------------------------------------------------------------------------- */

describe("date filters follow Asia/Manila (D-22)", () => {
  const parser = makeParser();
  const iso = (d: unknown) => (d as Date).toISOString();

  it("uses a fixed UTC+8 offset", () => {
    expect(REPORTING_TZ_UTC_OFFSET_HOURS).toBe(8);
  });

  it("date-only from is 00:00 Manila (previous day 16:00Z)", () => {
    expect(iso(parser.parse({ from: "2026-11-01" }).filters.from)).toBe("2026-10-31T16:00:00.000Z");
  });

  it("date-only to is the exclusive 00:00 Manila of the next day", () => {
    expect(iso(parser.parse({ to: "2026-11-30" }).filters.to)).toBe("2026-11-30T16:00:00.000Z");
  });

  it("the same date-only day is valid and covers exactly 24 hours", () => {
    const q = parser.parse({ from: "2026-11-01", to: "2026-11-01" });
    expect(iso(q.filters.from)).toBe("2026-10-31T16:00:00.000Z");
    expect(iso(q.filters.to)).toBe("2026-11-01T16:00:00.000Z");
    expect((q.filters.to as Date).getTime() - (q.filters.from as Date).getTime()).toBe(86_400_000);
  });

  it("rejects a date-only from after to", () => {
    const error = errorOf(parser.safeParse({ from: "2026-11-02", to: "2026-11-01" }));
    expect(error.issues[0]?.path).toEqual(["from"]);
  });

  it("accepts a date-only from one day before to", () => {
    expect(parser.safeParse({ from: "2026-11-01", to: "2026-11-02" }).success).toBe(true);
  });

  it("rejects a datetime from equal to to (to is exclusive)", () => {
    expect(
      parser.safeParse({ from: "2026-11-01T00:00:00Z", to: "2026-11-01T00:00:00Z" }).success,
    ).toBe(false);
    // The same instant written with a different offset is still equal.
    expect(
      parser.safeParse({ from: "2026-11-01T08:00:00+08:00", to: "2026-11-01T00:00:00Z" }).success,
    ).toBe(false);
  });

  it("accepts a datetime from one millisecond before to", () => {
    expect(
      parser.safeParse({ from: "2026-11-01T00:00:00.000Z", to: "2026-11-01T00:00:00.001Z" })
        .success,
    ).toBe(true);
  });

  it("takes datetime values as given, whatever the offset", () => {
    const q = parser.parse({ from: "2026-11-01T10:00:00Z", to: "2026-11-01T20:00:00-05:00" });
    expect(iso(q.filters.from)).toBe("2026-11-01T10:00:00.000Z");
    expect(iso(q.filters.to)).toBe("2026-11-02T01:00:00.000Z");
  });

  it("a datetime to is not extended by a day", () => {
    expect(iso(parser.parse({ to: "2026-11-30T00:00:00Z" }).filters.to)).toBe(
      "2026-11-30T00:00:00.000Z",
    );
  });

  it("mixes a date-only bound with a datetime bound", () => {
    const q = parser.parse({ from: "2026-11-01", to: "2026-11-01T12:00:00Z" });
    expect(iso(q.filters.from)).toBe("2026-10-31T16:00:00.000Z");
    expect(iso(q.filters.to)).toBe("2026-11-01T12:00:00.000Z");
  });

  it.each([
    ["month rollover", "2026-11-30", "2026-11-30T16:00:00.000Z"],
    ["year rollover", "2026-12-31", "2026-12-31T16:00:00.000Z"],
    ["non-leap February end", "2026-02-28", "2026-02-28T16:00:00.000Z"],
    ["leap February 28", "2028-02-28", "2028-02-28T16:00:00.000Z"],
    ["leap February 29", "2028-02-29", "2028-02-29T16:00:00.000Z"],
    ["first of month", "2026-03-01", "2026-03-01T16:00:00.000Z"],
  ])("date-only to resolves correctly across %s", (_name, day, expected) => {
    expect(iso(parser.parse({ to: day }).filters.to)).toBe(expected);
  });

  it("from and to resolve consistently across a year boundary", () => {
    const q = parser.parse({ from: "2026-12-31", to: "2027-01-01" });
    expect(iso(q.filters.from)).toBe("2026-12-30T16:00:00.000Z");
    expect(iso(q.filters.to)).toBe("2027-01-01T16:00:00.000Z");
  });

  it("applies to keyset filters too", () => {
    const keyset = createKeysetListQuery({ filters: dateRangeFilters() });
    const q = keyset.parse({ from: "2026-11-01", to: "2026-11-01" });
    expect(iso(q.filters.from)).toBe("2026-10-31T16:00:00.000Z");
    expect(iso(q.filters.to)).toBe("2026-11-01T16:00:00.000Z");
  });

  it("isoDateFilter role only changes date-only input", () => {
    expect(iso(isoDateFilter("to").parse("2026-11-01"))).toBe("2026-11-01T16:00:00.000Z");
    expect(iso(isoDateFilter("from").parse("2026-11-01"))).toBe("2026-10-31T16:00:00.000Z");
    expect(iso(isoDateFilter().parse("2026-11-01"))).toBe("2026-10-31T16:00:00.000Z");
    expect(iso(isoDateFilter("to").parse("2026-11-01T00:00:00Z"))).toBe("2026-11-01T00:00:00.000Z");
  });
});

describe("dateRangeCondition", () => {
  const column = categories.createdAt;
  const from = new Date("2026-10-31T16:00:00.000Z");
  const to = new Date("2026-11-01T16:00:00.000Z");
  const render = (range: { from?: Date; to?: Date }) =>
    dialect.sqlToQuery(
      dateRangeCondition(column, range) as NonNullable<ReturnType<typeof ilikeContains>>,
    );

  it("emits >= from AND < to with bound parameters", () => {
    const query = render({ from, to });
    // Changed: bounds are bound as ISO strings with an explicit ::timestamptz cast. Raw Date
    // params make postgres.js throw ERR_INVALID_ARG_TYPE (drizzle's pass-through serializers).
    expect(query.sql).toBe(
      '("categories"."created_at" >= $1::timestamptz and "categories"."created_at" < $2::timestamptz)',
    );
    expect(query.params).toEqual(["2026-10-31T16:00:00.000Z", "2026-11-01T16:00:00.000Z"]);
  });

  it("emits only the lower bound for a from-only range", () => {
    const query = render({ from });
    expect(query.sql).toBe('"categories"."created_at" >= $1::timestamptz');
    expect(query.params).toEqual(["2026-10-31T16:00:00.000Z"]);
  });

  it("emits only an exclusive upper bound for a to-only range", () => {
    const query = render({ to });
    expect(query.sql).toBe('"categories"."created_at" < $1::timestamptz');
    expect(query.params).toEqual(["2026-11-01T16:00:00.000Z"]);
  });

  it("returns undefined when neither bound is present", () => {
    expect(dateRangeCondition(column, {})).toBeUndefined();
    expect(dateRangeCondition(column, { from: undefined, to: undefined })).toBeUndefined();
  });

  it("never inlines dates into the SQL text", () => {
    expect(render({ from, to }).sql).not.toContain("2026");
  });

  it("binds only strings ending in Z, never Date objects (postgres.js cannot serialise them)", () => {
    for (const range of [{ from, to }, { from }, { to }]) {
      const { params } = render(range);
      expect(params.length).toBeGreaterThan(0);
      for (const param of params) {
        expect(param).not.toBeInstanceOf(Date);
        expect(typeof param).toBe("string");
        expect(param as string).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      }
    }
  });

  it("casts every bound to timestamptz", () => {
    const query = render({ from, to });
    expect(query.sql.match(/::timestamptz/g)).toHaveLength(2);
  });

  it("binds the UTC instant for a range produced by the real parser", () => {
    const parsed = createKeysetListQuery({ filters: dateRangeFilters() }).parse({
      from: "2026-11-01",
      to: "2026-11-01",
    });
    const query = render(parsed.filters);
    expect(query.params).toEqual(["2026-10-31T16:00:00.000Z", "2026-11-01T16:00:00.000Z"]);
  });
});

describe("bounded ISO instants (filters and cursor t)", () => {
  const parser = makeParser();
  const cursorWith = (t: string) => () => decodeCursor(rawCursor({ t, id: "a" }));

  const rejected: [string, string][] = [
    ["year 0000 datetime", "0000-01-01T00:00:00Z"],
    ["offset +16:00", "2026-01-01T00:00:00+16:00"],
    ["offset -16:00", "2026-01-01T00:00:00-16:00"],
    ["offset +99:00", "2026-01-01T00:00:00+99:00"],
    ["overflow past 9999 after conversion", "9999-12-31T23:59:59-01:00"],
    ["underflow before 0001 after conversion", "0001-01-01T00:00:00+01:00"],
    ["impossible date 2026-02-30", "2026-02-30T00:00:00Z"],
  ];
  const accepted: [string, string][] = [
    ["offset +15:59", "2026-01-01T00:00:00+15:59"],
    ["offset -15:59", "2026-01-01T00:00:00-15:59"],
    ["0001-01-02", "0001-01-02T00:00:00Z"],
    ["9999-12-31 end", "9999-12-31T23:59:59Z"],
  ];

  it.each(rejected)("isoDateFilter rejects %s", (_name, value) => {
    expect(isoDateFilter().safeParse(value).success).toBe(false);
    expect(isoDateFilter("to").safeParse(value).success).toBe(false);
    expect(errorOf(parser.safeParse({ from: value })).code).toBe("INVALID_INPUT");
    expect(isBoundedIsoDatetime(value)).toBe(false);
  });

  it.each(accepted)("isoDateFilter accepts %s", (_name, value) => {
    expect(isoDateFilter().safeParse(value).success).toBe(true);
    expect(isBoundedIsoDatetime(value)).toBe(true);
  });

  it.each(rejected)("cursor t rejects %s as INVALID_INPUT", (_name, value) => {
    expect(cursorWith(value)).toThrow(ApiError);
    expect(cursorWith(value)).toThrow("Invalid cursor.");
  });

  it.each(accepted)("cursor t accepts %s", (_name, value) => {
    // Changed: t is returned normalised (new Date(value).toISOString()), not verbatim.
    expect(cursorWith(value)()).toEqual({ t: new Date(value).toISOString(), id: "a" });
  });

  it("rejects date-only values outside the range and impossible days", () => {
    for (const day of ["0000-01-01", "0001-01-01", "2026-02-30", "2026-13-01", "10000-01-01"]) {
      expect(isoDateFilter().safeParse(day).success, day).toBe(false);
    }
    // 0001-01-01 at Manila midnight is before year 0001 UTC; the next day is fine.
    expect(isoDateFilter().safeParse("0001-01-02").success).toBe(true);
    expect(isoDateFilter("to").safeParse("0001-01-02").success).toBe(true);
  });

  it("accepts the last representable date-only day", () => {
    expect(isoDateFilter("to").safeParse("9999-12-31").success).toBe(true);
    expect(isoDateFilter("from").safeParse("9999-12-31").success).toBe(true);
  });

  it("isBoundedIsoDatetime rejects non-datetimes", () => {
    for (const v of ["", "2026-11-01", "yesterday", "2026-11-01T00:00:00"]) {
      expect(isBoundedIsoDatetime(v), v).toBe(false);
    }
  });

  it("encodeCursor refuses out-of-range string timestamps", () => {
    expect(() => encodeCursor({ t: "0000-01-01T00:00:00Z", id: "a" })).toThrow();
    expect(() => encodeCursor({ t: "2026-01-01T00:00:00+16:00", id: "a" })).toThrow();
  });
});

describe("prototype-key parameters", () => {
  const offset = createOffsetListQuery({ sortFields: ["created_at"] });
  const offsetLenient = createOffsetListQuery({ sortFields: ["created_at"], mode: "lenient" });
  const keyset = createKeysetListQuery();
  const keysetLenient = createKeysetListQuery({ mode: "lenient" });
  const search = createSearchQueryParser();
  const searchLenient = createSearchQueryParser({ mode: "lenient" });

  /** A record with an own `__proto__` property, as JSON.parse produces. */
  const ownProto = () => JSON.parse('{"__proto__":"x"}') as Record<string, string>;

  const inputs: [string, () => URLSearchParams | Record<string, string>][] = [
    ["URLSearchParams __proto__", () => new URLSearchParams("__proto__=x")],
    ["URLSearchParams constructor", () => new URLSearchParams("constructor=x")],
    ["URLSearchParams prototype", () => new URLSearchParams("prototype=x")],
    ["record own __proto__", ownProto],
    ["record constructor", () => ({ constructor: "x" })],
    ["record prototype", () => ({ prototype: "x" })],
  ];

  afterEach(() => {
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it.each(inputs)("strict offset parser answers INVALID_INPUT for %s", (_name, make) => {
    expect(errorOf(offset.safeParse(make())).code).toBe("INVALID_INPUT");
  });

  it.each(inputs)("strict keyset parser answers INVALID_INPUT for %s", (_name, make) => {
    expect(errorOf(keyset.safeParse(make())).code).toBe("INVALID_INPUT");
  });

  it.each(inputs)("strict search parser answers INVALID_INPUT for %s", (_name, make) => {
    expect(errorOf(search.safeParse(make())).code).toBe("INVALID_INPUT");
  });

  it.each(inputs)("lenient parsers ignore %s", (_name, make) => {
    const q = offsetLenient.parse(make());
    expect(q.page).toBe(1);
    expect(q.filters).toEqual({});
    expect(keysetLenient.parse(make()).filters).toEqual({});
    expect(searchLenient.parse(make())).toEqual({ q: "" });
  });

  it("a __proto__ value never replaces the result prototype", () => {
    const q = offsetLenient.parse(ownProto());
    expect(Object.getPrototypeOf(q.filters)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(q)).toBe(Object.prototype);
  });

  it("still parses legitimate params alongside an ignored prototype key (lenient)", () => {
    expect(offsetLenient.parse(new URLSearchParams("__proto__=x&page=3")).page).toBe(3);
  });
});

describe("Date cursors", () => {
  it("encodeCursor with a Date round-trips through decodeCursor as an ISO string", () => {
    const at = new Date("2026-11-01T10:20:30.123Z");
    expect(decodeCursor(encodeCursor({ t: at, id: "ord_1" }))).toEqual({
      t: "2026-11-01T10:20:30.123Z",
      id: "ord_1",
    });
  });

  it("matches the encoding of the equivalent ISO string", () => {
    const at = new Date("2026-11-01T10:20:30.123Z");
    expect(encodeCursor({ t: at, id: "a" })).toBe(
      encodeCursor({ t: "2026-11-01T10:20:30.123Z", id: "a" }),
    );
  });

  it.each([
    ["an invalid Date", new Date("nope")],
    ["a Date before year 0001", new Date("0000-06-01T00:00:00Z")],
  ])("throws for %s", (_name, t) => {
    expect(() => encodeCursor({ t, id: "a" })).toThrow("Cannot encode an invalid cursor.");
  });

  it("still validates id when t is a Date", () => {
    expect(() => encodeCursor({ t: new Date(), id: "" })).toThrow();
  });

  it("buildKeysetPage accepts a cursorOf that returns a Date", () => {
    type Row = { id: string; createdAt: Date };
    const rows: Row[] = [
      { id: "e3", createdAt: new Date("2026-11-03T00:00:00.000Z") },
      { id: "e2", createdAt: new Date("2026-11-02T00:00:00.000Z") },
      { id: "e1", createdAt: new Date("2026-11-01T00:00:00.000Z") },
    ];
    const cursorOf = (r: Row) => ({ t: r.createdAt, id: r.id });
    const page = buildKeysetPage(rows, 2, cursorOf);
    expect(page.items).toHaveLength(2);
    expect(decodeCursor(page.nextCursor as string)).toEqual({
      t: "2026-11-02T00:00:00.000Z",
      id: "e2",
    });
    expect(buildKeysetPage(rows, 3, cursorOf).nextCursor).toBeNull();
  });
});

describe("cursor t normalisation", () => {
  const decodeT = (t: string) => decodeCursor(rawCursor({ t, id: "a" })).t;

  it("decodes an offset t to the equivalent UTC instant with Z", () => {
    expect(decodeT("2026-11-29T12:00:00.123+08:00")).toBe("2026-11-29T04:00:00.123Z");
    expect(decodeT("2026-11-29T12:00:00-05:00")).toBe("2026-11-29T17:00:00.000Z");
  });

  it("pads missing milliseconds and truncates extra precision", () => {
    expect(decodeT("2026-11-29T12:00:00Z")).toBe("2026-11-29T12:00:00.000Z");
    expect(decodeT("2026-11-29T12:00:00.1Z")).toBe("2026-11-29T12:00:00.100Z");
    expect(decodeT("2026-11-29T12:00:00.123456Z")).toBe("2026-11-29T12:00:00.123Z");
  });

  it("always returns exactly new Date(t).toISOString()", () => {
    for (const t of [
      "2026-01-01T00:00:00+15:59",
      "2026-06-15T23:59:59.999-12:00",
      "0001-01-02T00:00:00Z",
      "9999-12-31T23:59:59Z",
    ]) {
      expect(decodeT(t)).toBe(new Date(t).toISOString());
      expect(decodeT(t)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
  });

  it("checks the bounds on the converted instant: a year-0000 literal that lands in 0001 is normalised", () => {
    // 0000-12-31T23:00:00-02:00 is 0001-01-01T01:00:00Z, inside the supported range.
    expect(decodeT("0000-12-31T23:00:00-02:00")).toBe("0001-01-01T01:00:00.000Z");
  });

  it("still rejects a year-0000 literal whose instant stays before year 0001", () => {
    expect(() => decodeT("0000-12-31T23:00:00Z")).toThrow(ApiError);
    expect(() => decodeT("0000-12-31T23:00:00+01:00")).toThrow(ApiError);
  });

  it("encodes a Date and decodes the same instant as normalised UTC", () => {
    const at = new Date("2026-11-29T12:00:00.123+08:00");
    const decoded = decodeCursor(encodeCursor({ t: at, id: "ord_1" }));
    expect(decoded).toEqual({ t: "2026-11-29T04:00:00.123Z", id: "ord_1" });
    expect(new Date(decoded.t).getTime()).toBe(at.getTime());
  });

  it("normalised cursors are stable under re-encoding", () => {
    const first = decodeCursor(encodeCursor({ t: "2026-11-29T12:00:00.123+08:00", id: "a" }));
    const second = decodeCursor(encodeCursor(first));
    expect(second).toEqual(first);
    expect(encodeCursor(second)).toBe(encodeCursor(first));
  });

  it("the keyset parser returns the normalised cursor", () => {
    const cursor = encodeCursor({ t: "2026-11-29T12:00:00.123+08:00", id: "evt_9" });
    expect(createKeysetListQuery().parse({ cursor }).cursor).toEqual({
      t: "2026-11-29T04:00:00.123Z",
      id: "evt_9",
    });
  });
});
