/**
 * Shared secret-shape helpers for environment validation.
 * Server-only: never import from a client component.
 */

export const PLACEHOLDER_SECRET_MARKERS = [
  "change-me",
  "changeme",
  "placeholder",
  "your-secret",
  "replace-me",
  "replace_me",
  "replace-with",
  "replace_with",
  "example",
  "todo",
] as const;

export function isPlaceholderSecret(secret: string): boolean {
  const normalized = secret.trim().toLowerCase();
  return PLACEHOLDER_SECRET_MARKERS.some((marker) => normalized.includes(marker));
}
