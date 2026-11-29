/**
 * Request builders for route-handler tests (docs/CRM.md D-14).
 *
 * Every POST/PUT/PATCH/DELETE handler under `src/app/api/{admin,cart,checkout,
 * account}` calls `assertSameOrigin` first, and POST/PUT/PATCH also call
 * `assertJsonContentType`. These helpers build requests that pass both guards
 * so a test reaches the layer it intends to exercise (auth, validation, ...).
 */

export const TEST_ORIGIN = "http://localhost";

export type MutationMethod = "POST" | "PUT" | "PATCH" | "DELETE";

export type MutationRequestOptions = {
  /** Request URL; its origin is what `assertSameOrigin` compares against. */
  url?: string;
  /** Plain values are JSON-encoded; strings are sent verbatim (e.g. malformed JSON). */
  body?: unknown;
  /** Extra headers; `undefined` values remove a default header. */
  headers?: Record<string, string | undefined>;
};

/** A state-changing request with a valid same-origin `Origin` and JSON content type. */
export function mutationRequest(
  method: MutationMethod,
  options: MutationRequestOptions = {},
): Request {
  const url = options.url ?? `${TEST_ORIGIN}/api/test`;
  const headers = new Headers({ origin: new URL(url).origin });
  const hasBody = options.body !== undefined;
  if (hasBody) headers.set("content-type", "application/json");
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === undefined) headers.delete(name);
    else headers.set(name, value);
  }
  return new Request(url, {
    method,
    headers,
    ...(hasBody
      ? { body: typeof options.body === "string" ? options.body : JSON.stringify(options.body) }
      : {}),
  });
}
