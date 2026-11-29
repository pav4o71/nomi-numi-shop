/**
 * Admin list contract (docs/CRM.md §6.5, D-07, D-12).
 *
 * One parser serves page `searchParams` and GET API query strings. Offset
 * lists back admin tables; keyset lists back timelines and audit. Search terms
 * reach SQL only as bound parameters, with LIKE wildcards escaped.
 */

import { and, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { z } from "zod";

import { ApiError, type ApiErrorIssue } from "@/lib/http/api-error";

/* -------------------------------------------------------------------------- */
/* Raw query normalization                                                    */
/* -------------------------------------------------------------------------- */

/** `URLSearchParams` or Next's page `searchParams` record. */
export type RawQuery = URLSearchParams | Record<string, string | string[] | undefined>;

const RESERVED_OFFSET_KEYS = ["page", "pageSize", "sort", "q"] as const;
const RESERVED_KEYSET_KEYS = ["cursor", "limit"] as const;

export const DEFAULT_PAGE_SIZE = 25;
export const MAX_PAGE_SIZE = 100;
export const MAX_PAGE = 1_000_000;
export const MAX_QUERY_LENGTH = 100;
export const DEFAULT_SORT = "-created_at";
export const DEFAULT_KEYSET_LIMIT = 50;
export const MAX_KEYSET_LIMIT = 100;
export const MAX_FILTER_LIST_ITEMS = 50;
const MAX_CURSOR_LENGTH = 512;

function collectValues(raw: RawQuery): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (raw instanceof URLSearchParams) {
    for (const [key, value] of raw.entries()) {
      out.set(key, [...(out.get(key) ?? []), value]);
    }
    return out;
  }
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    out.set(key, Array.isArray(value) ? [...value] : [value]);
  }
  return out;
}

/**
 * Strict: a repeated parameter stays an array and fails string validation.
 * Lenient: the first value wins. Empty strings count as absent.
 */
function toInput(values: Map<string, string[]>, strict: boolean): Record<string, unknown> {
  // Null prototype: `__proto__`, `constructor` and `prototype` become ordinary own keys,
  // so strict mode reports them as unknown instead of silently dropping them.
  const input: Record<string, unknown> = Object.create(null);
  for (const [key, list] of values) {
    if (list.length > 1 && strict) {
      input[key] = list;
      continue;
    }
    const first = list[0];
    input[key] = first === undefined || first === "" ? undefined : first;
  }
  return input;
}

function toApiError(error: z.ZodError): ApiError {
  const issues: ApiErrorIssue[] = error.issues.map((issue) => ({
    path: issue.path.filter((p): p is string | number => typeof p !== "symbol"),
    message: issue.message,
    code: issue.code,
  }));
  return new ApiError("INVALID_INPUT", "Invalid query parameters.", { issues });
}

export type ListParseResult<T> = { success: true; data: T } | { success: false; error: ApiError };

/* -------------------------------------------------------------------------- */
/* LIKE search                                                                */
/* -------------------------------------------------------------------------- */

/** Escapes `\`, `%` and `_` so user text matches literally in LIKE/ILIKE. */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

/**
 * `column ILIKE '%' || <escaped> || '%' ESCAPE '\'`. The escaped term is
 * always a bound parameter, never interpolated into SQL text.
 */
export function ilikeContains(column: SQLWrapper, q: string): SQL {
  return sql`${column} ILIKE '%' || ${escapeLike(q)}::text || '%' ESCAPE '\\'`;
}

/** `ilikeContains` OR-ed over an allowlisted column set. */
export function ilikeContainsAny(columns: readonly SQLWrapper[], q: string): SQL {
  if (columns.length === 0) throw new Error("ilikeContainsAny requires at least one column");
  const parts = columns.map((column) => ilikeContains(column, q));
  return (parts.length === 1 ? parts[0] : or(...parts)) as SQL;
}

/* -------------------------------------------------------------------------- */
/* Field and filter building blocks                                           */
/* -------------------------------------------------------------------------- */

function intParam(min: number, max: number) {
  return z
    .string()
    .regex(/^[0-9]{1,9}$/, "Must be a whole number.")
    .transform(Number)
    .refine((n) => n >= min && n <= max, `Must be between ${min} and ${max}.`);
}

const qParam = z
  .string()
  .transform((value) => value.trim())
  .refine(
    (value) => value.length <= MAX_QUERY_LENGTH,
    `Must be at most ${MAX_QUERY_LENGTH} characters.`,
  )
  .refine((value) => !value.includes("\u0000"), "Must not contain NUL characters.");

/** Comma-separated list (`status=a,b`), trimmed, de-duplicated, max 50 items. */
export function csvListFilter<T extends z.ZodType<unknown, string>>(item: T) {
  return z
    .string()
    .transform((value) =>
      Array.from(
        new Set(
          value
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part.length > 0),
        ),
      ),
    )
    .pipe(z.array(item).min(1).max(MAX_FILTER_LIST_ITEMS));
}

/** Comma-separated enum values (`status=paid,pending`). */
export function enumListFilter<const V extends readonly [string, ...string[]]>(values: V) {
  return csvListFilter(z.enum(values));
}

/** Opaque text id (`prefix_<uuid>` or any non-empty id up to 200 chars, no control chars). */
export function idFilter() {
  return z
    .string()
    .min(1)
    .max(200)
    .regex(/^[^\u0000-\u001f\u007f]+$/, "Must not contain control characters.");
}

/** Comma-separated ids. */
export function idListFilter() {
  return csvListFilter(idFilter());
}

/** Reporting time zone is Asia/Manila (D-22): UTC+8, no DST. Single source for the offset. */
export const REPORTING_TZ_UTC_OFFSET_HOURS = 8;
const REPORTING_TZ_OFFSET_MS = REPORTING_TZ_UTC_OFFSET_HOURS * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Instants Postgres timestamptz can take as ISO text without error (years 0001-9999). */
const MIN_INSTANT_MS = Date.parse("0001-01-01T00:00:00Z");
const MAX_INSTANT_MS = Date.parse("9999-12-31T23:59:59.999Z");
const MAX_OFFSET_HOURS = 15;

/**
 * Parses an ISO 8601 datetime with `Z` or an offset up to +/-15:59, to an
 * instant within years 0001-9999. Returns null for anything else.
 */
function parseBoundedDatetime(value: string): Date | null {
  if (!z.iso.datetime({ offset: true }).safeParse(value).success) return null;
  const offset = /([+-])(\d{2})(?::?(\d{2}))?$/.exec(value);
  if (offset && !value.endsWith("Z") && Number(offset[2]) > MAX_OFFSET_HOURS) return null;
  const date = new Date(value);
  return isBoundedInstant(date) ? date : null;
}

function isBoundedInstant(date: Date): boolean {
  const ms = date.getTime();
  return !Number.isNaN(ms) && ms >= MIN_INSTANT_MS && ms <= MAX_INSTANT_MS;
}

/** `YYYY-MM-DD` as 00:00 in the reporting time zone. Null when invalid or out of range. */
function parseReportingDay(value: string): Date | null {
  if (!z.iso.date().safeParse(value).success) return null;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  // setUTCFullYear: Date.UTC maps years 0-99 to 1900-1999.
  const midnightUtc = new Date(0);
  midnightUtc.setUTCFullYear(y, m - 1, d);
  const date = new Date(midnightUtc.getTime() - REPORTING_TZ_OFFSET_MS);
  return isBoundedInstant(date) ? date : null;
}

/**
 * Whether `value` is an ISO 8601 datetime (`Z` or offset up to +/-15:59) that
 * Postgres accepts: year >= 1 and within 0001-9999 after conversion to UTC.
 */
export function isBoundedIsoDatetime(value: string): boolean {
  return parseBoundedDatetime(value) !== null;
}

/**
 * ISO 8601 date-only value (`2026-11-01`, 00:00 Asia/Manila) or a datetime with
 * `Z` or an offset up to +/-15:59 (taken as given). Years 0001-9999 only.
 * `role: "from"` (default) yields the start instant. `role: "to"` yields an
 * EXCLUSIVE upper bound: a date-only value becomes 00:00 Manila of the next day.
 */
export function isoDateFilter(role: "from" | "to" = "from") {
  return z.string().transform((value, ctx) => {
    const datetime = parseBoundedDatetime(value);
    if (datetime) return datetime;
    const day = parseReportingDay(value);
    if (day) {
      if (role === "from") return day;
      const end = new Date(day.getTime() + DAY_MS);
      if (!isBoundedInstant(end)) {
        ctx.addIssue({ code: "custom", message: "Date is out of range." });
        return z.NEVER;
      }
      return end;
    }
    ctx.addIssue({
      code: "custom",
      message: "Must be an ISO 8601 date or datetime within years 0001-9999.",
    });
    return z.NEVER;
  });
}

/**
 * `from` / `to` filters. Output: `from` is an inclusive lower bound and `to` is
 * an EXCLUSIVE upper bound, so callers write `col >= from AND col < to`.
 * Date-only values are Asia/Manila days (a date-only `to` includes that whole day).
 */
export function dateRangeFilters() {
  return { from: isoDateFilter("from").optional(), to: isoDateFilter("to").optional() };
}

export type DateRange = { from?: Date; to?: Date };

/**
 * `column >= from AND column < to` for whichever bounds are present; undefined when neither.
 * Bounds are bound as ISO text with an explicit `::timestamptz` cast: drizzle's postgres-js
 * driver passes Dates through unserialised, which postgres.js cannot encode. Columns of type
 * `timestamp` (no time zone) compare correctly only when the session TimeZone is UTC (D-22).
 */
export function dateRangeCondition(column: SQLWrapper, range: DateRange): SQL | undefined {
  const parts: SQL[] = [];
  if (range.from) parts.push(sql`${column} >= ${range.from.toISOString()}::timestamptz`);
  if (range.to) parts.push(sql`${column} < ${range.to.toISOString()}::timestamptz`);
  return parts.length === 0 ? undefined : (and(...parts) as SQL);
}

type FilterShape = Record<string, z.ZodType>;
type FilterOutput<F extends FilterShape> = { [K in keyof F]: z.output<F[K]> };

function assertNoReservedKeys(filters: FilterShape, reserved: readonly string[]) {
  for (const key of Object.keys(filters)) {
    if (reserved.includes(key)) {
      throw new Error(`Filter key "${key}" collides with a reserved list parameter.`);
    }
  }
}

function checkDateRange(filters: Record<string, unknown>, ctx: z.RefinementCtx) {
  const { from, to } = filters;
  if (!(from instanceof Date) || !(to instanceof Date)) return;
  // `to` is an exclusive upper bound in both forms, so the resolved range must be non-empty.
  if (from.getTime() >= to.getTime()) {
    ctx.addIssue({ code: "custom", message: "`from` must be before `to`.", path: ["from"] });
  }
}

export type SearchQueryParser = {
  parse(raw: RawQuery): { q: string };
  safeParse(raw: RawQuery): ListParseResult<{ q: string }>;
};

/** Parser for search-only endpoints: just `q` (same rule as list `q`). Strict by default. */
export function createSearchQueryParser(
  config: { mode?: "strict" | "lenient" } = {},
): SearchQueryParser {
  const strict = (config.mode ?? "strict") === "strict";
  const shape = { q: qParam.optional() };
  const schema = strict ? z.strictObject(shape) : z.object(shape);

  function safeParse(raw: RawQuery): ListParseResult<{ q: string }> {
    const result = schema.safeParse(toInput(collectValues(raw), strict));
    if (!result.success) return { success: false, error: toApiError(result.error) };
    return { success: true, data: { q: result.data.q ?? "" } };
  }

  return {
    safeParse,
    parse(raw) {
      const result = safeParse(raw);
      if (!result.success) throw result.error;
      return result.data;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* Offset lists                                                               */
/* -------------------------------------------------------------------------- */

export type SortDirection = "asc" | "desc";
export type ListSort<S extends string = string> = { field: S; direction: SortDirection };

export type OffsetListConfig<S extends string, F extends FilterShape> = {
  /** Allowlisted sort fields (API names, e.g. `created_at`). `id` is always allowed. */
  sortFields: readonly S[];
  /** `field` or `-field`; must be allowlisted. Default `-created_at`. */
  defaultSort?: string;
  /** Typed filters; each value is validated from its raw string. Keys must not be reserved. */
  filters?: F;
  /** strict (APIs): unknown params are INVALID_INPUT. lenient (pages): ignored. Default strict. */
  mode?: "strict" | "lenient";
};

export type OffsetListQuery<S extends string, F extends FilterShape> = {
  page: number;
  pageSize: number;
  /** `(page - 1) * pageSize` */
  offset: number;
  /** Alias of `pageSize` for query builders. */
  limit: number;
  /** Trimmed search text; empty string when absent. */
  q: string;
  /** Primary sort followed by the `id` tiebreaker (same direction). */
  sort: ListSort<S | "id">[];
  filters: FilterOutput<F>;
};

export type OffsetListParser<S extends string, F extends FilterShape> = {
  /** Throws ApiError INVALID_INPUT. */
  parse(raw: RawQuery): OffsetListQuery<S, F>;
  safeParse(raw: RawQuery): ListParseResult<OffsetListQuery<S, F>>;
};

function parseSortToken(token: string): ListSort {
  return token.startsWith("-")
    ? { field: token.slice(1), direction: "desc" }
    : { field: token, direction: "asc" };
}

export function createOffsetListQuery<
  S extends string,
  F extends FilterShape = Record<never, never>,
>(config: OffsetListConfig<S, F>): OffsetListParser<S, F> {
  const filters = (config.filters ?? {}) as F;
  const strict = (config.mode ?? "strict") === "strict";
  const defaultSort = config.defaultSort ?? DEFAULT_SORT;
  assertNoReservedKeys(filters, RESERVED_OFFSET_KEYS);

  const allowed = new Set<string>([...config.sortFields, "id"]);
  if (!allowed.has(parseSortToken(defaultSort).field)) {
    throw new Error(`Default sort "${defaultSort}" is not in the sort allowlist.`);
  }

  const sortParam = z
    .string()
    .refine(
      (value) => allowed.has(parseSortToken(value).field),
      `Unsupported sort. Allowed: ${[...allowed].join(", ")} (prefix with - for descending).`,
    );

  const shape = {
    page: intParam(1, MAX_PAGE).optional(),
    pageSize: intParam(1, MAX_PAGE_SIZE).optional(),
    sort: sortParam.optional(),
    q: qParam.optional(),
    ...filters,
  };
  const schema = (strict ? z.strictObject(shape) : z.object(shape)).superRefine((value, ctx) =>
    checkDateRange(value, ctx),
  );

  function safeParse(raw: RawQuery): ListParseResult<OffsetListQuery<S, F>> {
    const result = schema.safeParse(toInput(collectValues(raw), strict));
    if (!result.success) return { success: false, error: toApiError(result.error) };

    const { page: p, pageSize: ps, sort: s, q, ...rest } = result.data as Record<string, unknown>;
    const page = (p as number | undefined) ?? 1;
    const pageSize = (ps as number | undefined) ?? DEFAULT_PAGE_SIZE;
    const primary = parseSortToken((s as string | undefined) ?? defaultSort);
    const sort: ListSort[] =
      primary.field === "id" ? [primary] : [primary, { field: "id", direction: primary.direction }];

    return {
      success: true,
      data: {
        page,
        pageSize,
        offset: (page - 1) * pageSize,
        limit: pageSize,
        q: (q as string | undefined) ?? "",
        sort: sort as ListSort<S | "id">[],
        filters: rest as FilterOutput<F>,
      },
    };
  }

  return {
    safeParse,
    parse(raw) {
      const result = safeParse(raw);
      if (!result.success) throw result.error;
      return result.data;
    },
  };
}

/**
 * Maps parsed sort tokens to drizzle ORDER BY fragments through a column map
 * (API field name to column). Fields missing from the map throw.
 */
export function orderByFromSort<S extends string>(
  sort: readonly ListSort<S>[],
  columns: Record<S, SQLWrapper>,
): SQL[] {
  return sort.map(({ field, direction }) => {
    const column = columns[field];
    if (!column) throw new Error(`No column mapped for sort field "${field}".`);
    return direction === "asc" ? sql`${column} asc` : sql`${column} desc`;
  });
}

export type OffsetPage<T> = {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
};

/** `totalPages` is 0 when `total` is 0. */
export function buildOffsetPage<T>(
  items: T[],
  total: number,
  page: number,
  pageSize: number,
): OffsetPage<T> {
  return { items, page, pageSize, total, totalPages: total <= 0 ? 0 : Math.ceil(total / pageSize) };
}

/* -------------------------------------------------------------------------- */
/* Keyset lists                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Keyset cursors carry `t` (ISO 8601 timestamp) and `id` (row id tiebreaker).
 *
 * Timestamp columns used for keyset ordering MUST have millisecond precision
 * (`timestamp({ withTimezone: true, precision: 3 })`) so a JS `Date` round trip
 * is exact. With microsecond columns, rows within the same millisecond as a page
 * boundary can be skipped or repeated.
 */
export type Cursor = { t: string; id: string };

/** Cursor input: a `Date` is serialised with `toISOString()`. */
export type CursorInput = { t: Date | string; id: string };

const cursorPayloadSchema = z.strictObject({
  t: z
    .string()
    .max(64)
    .refine(isBoundedIsoDatetime, "Must be an ISO 8601 datetime (years 0001-9999)."),
  id: idFilter(),
});

function invalidCursor(): ApiError {
  return new ApiError("INVALID_INPUT", "Invalid cursor.", {
    issues: [{ path: ["cursor"], message: "Invalid cursor." }],
  });
}

export function encodeCursor(cursor: CursorInput): string {
  const { t } = cursor;
  if (t instanceof Date && !isBoundedInstant(t))
    throw new Error("Cannot encode an invalid cursor.");
  const parsed = cursorPayloadSchema.safeParse({
    t: t instanceof Date ? t.toISOString() : t,
    id: cursor.id,
  });
  if (!parsed.success) throw new Error("Cannot encode an invalid cursor.");
  return Buffer.from(JSON.stringify({ t: parsed.data.t, id: parsed.data.id }), "utf8").toString(
    "base64url",
  );
}

/** Strictly validates base64url JSON `{t, id}`. Any defect is INVALID_INPUT. */
export function decodeCursor(value: string): Cursor {
  if (value.length === 0 || value.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw invalidCursor();
  }
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw invalidCursor();
  }
  const parsed = cursorPayloadSchema.safeParse(json);
  if (!parsed.success) throw invalidCursor();
  // Normalise to UTC `Z` with millisecond precision; the bounds check already ran on the instant.
  return { t: new Date(parsed.data.t).toISOString(), id: parsed.data.id };
}

export type KeysetListConfig<F extends FilterShape> = {
  filters?: F;
  mode?: "strict" | "lenient";
};

export type KeysetListQuery<F extends FilterShape> = {
  limit: number;
  /** Rows to fetch: `limit + 1` (the extra row signals another page). */
  fetchLimit: number;
  cursor: Cursor | null;
  filters: FilterOutput<F>;
};

export type KeysetListParser<F extends FilterShape> = {
  parse(raw: RawQuery): KeysetListQuery<F>;
  safeParse(raw: RawQuery): ListParseResult<KeysetListQuery<F>>;
};

export function createKeysetListQuery<F extends FilterShape = Record<never, never>>(
  config: KeysetListConfig<F> = {},
): KeysetListParser<F> {
  const filters = (config.filters ?? {}) as F;
  const strict = (config.mode ?? "strict") === "strict";
  assertNoReservedKeys(filters, RESERVED_KEYSET_KEYS);

  const shape = {
    cursor: z
      .string()
      .transform((value, ctx) => {
        try {
          return decodeCursor(value);
        } catch {
          ctx.addIssue({ code: "custom", message: "Invalid cursor." });
          return z.NEVER;
        }
      })
      .optional(),
    limit: intParam(1, MAX_KEYSET_LIMIT).optional(),
    ...filters,
  };
  const schema = (strict ? z.strictObject(shape) : z.object(shape)).superRefine((value, ctx) =>
    checkDateRange(value, ctx),
  );

  function safeParse(raw: RawQuery): ListParseResult<KeysetListQuery<F>> {
    const result = schema.safeParse(toInput(collectValues(raw), strict));
    if (!result.success) return { success: false, error: toApiError(result.error) };

    const { cursor, limit: l, ...rest } = result.data as Record<string, unknown>;
    const limit = (l as number | undefined) ?? DEFAULT_KEYSET_LIMIT;
    return {
      success: true,
      data: {
        limit,
        fetchLimit: limit + 1,
        cursor: (cursor as Cursor | undefined) ?? null,
        filters: rest as FilterOutput<F>,
      },
    };
  }

  return {
    safeParse,
    parse(raw) {
      const result = safeParse(raw);
      if (!result.success) throw result.error;
      return result.data;
    },
  };
}

export type KeysetPage<T> = { items: T[]; nextCursor: string | null };

/**
 * Fetch-limit+1 pattern: pass the rows fetched with `fetchLimit`. If more than
 * `limit` came back, the page is trimmed and `nextCursor` points after its last row.
 */
export function buildKeysetPage<T>(
  rows: readonly T[],
  limit: number,
  cursorOf: (item: T) => CursorInput,
): KeysetPage<T> {
  if (rows.length <= limit) return { items: [...rows], nextCursor: null };
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return {
    items,
    nextCursor: last === undefined ? null : encodeCursor(cursorOf(last)),
  };
}
