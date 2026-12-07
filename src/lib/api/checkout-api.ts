import { apiPath, apiRequest, type ClientApiError } from "./http";

export type CheckoutInput = { email: string; idempotencyKey: string };
export type CheckoutResult = { ok: true; successPath: string } | ClientApiError;

/**
 * The caller generates `idempotencyKey` once per checkout attempt and reuses
 * the same key when retrying that attempt (e.g. after a network error), so the
 * server can return the same order instead of creating a duplicate. A new
 * attempt (changed cart) gets a new key. 409 is a generic conflict; the
 * message comes from the server.
 */
export async function submitCheckout(input: CheckoutInput): Promise<CheckoutResult> {
  const result = await apiRequest<{ successPath?: unknown }>(apiPath("checkout"), {
    method: "POST",
    body: { email: input.email, idempotencyKey: input.idempotencyKey },
  });
  if (!result.ok) return result;
  const successPath = result.data?.successPath;
  if (
    typeof successPath !== "string" ||
    !/^\/(?![/\\])/.test(successPath) ||
    /[\\\x00-\x1f]/.test(successPath)
  ) {
    return {
      ok: false,
      status: 500,
      kind: "server",
      message: "Something went wrong. Please try again.",
    };
  }
  return { ok: true, successPath };
}
