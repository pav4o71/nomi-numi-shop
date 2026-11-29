import { createId } from "@/lib/ids";

/** Opaque catalog entity ids (text primary keys). Delegates to the shared generator. */
export function createCatalogId(prefix: string): string {
  return createId(prefix);
}
