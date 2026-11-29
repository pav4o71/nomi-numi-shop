import { authorizationErrorResponse } from "@/auth/http";
import { apiErrorResponse } from "@/lib/http/api-error";

export type DomainErrorMapper = (error: unknown) => Response | null;

/**
 * Generic route-handler error responder.
 *
 * Order: authorization errors, ApiError, then each domain mapper. Anything
 * unmapped is rethrown so Next.js returns a generic 500 and infrastructure
 * failures are never masked as domain errors.
 */
export function routeErrorResponse(
  error: unknown,
  ...domainMappers: DomainErrorMapper[]
): Response {
  const authResponse = authorizationErrorResponse(error);
  if (authResponse) return authResponse;

  const apiResponse = apiErrorResponse(error);
  if (apiResponse) return apiResponse;

  for (const mapper of domainMappers) {
    const response = mapper(error);
    if (response) return response;
  }

  throw error;
}
