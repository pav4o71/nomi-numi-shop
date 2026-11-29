export interface AdminNavItem {
  href: string;
  label: string;
  /** `exact` matches only `href`; `prefix` also matches nested paths. */
  match: "exact" | "prefix";
  /** Optional group heading. Items sharing a group render under one heading. */
  group?: string;
}

export const ADMIN_NAV_ITEMS: readonly AdminNavItem[] = [
  { href: "/admin", label: "Dashboard", match: "exact" },
  { href: "/admin/categories", label: "Categories", match: "prefix", group: "Catalog" },
  { href: "/admin/collections", label: "Collections", match: "prefix", group: "Catalog" },
  { href: "/admin/products", label: "Products", match: "prefix", group: "Catalog" },
];

/** Pure active-state check; segment-aware so `/admin/products-x` does not match `/admin/products`. */
export function isAdminNavItemActive(item: AdminNavItem, pathname: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (item.match === "exact") return path === item.href;
  return path === item.href || path.startsWith(`${item.href}/`);
}
