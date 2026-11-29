import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

import { requireAdminPage } from "@/auth/guards";
import { AUTH_UI_ROUTES, PROTECTED_SURFACE_ROUTES } from "@/auth/routes";
import { AdminMobileNav, AdminNav } from "@/components/admin/admin-nav";

export const metadata: Metadata = {
  title: {
    template: "%s · Admin · Nomi Numi",
    default: "Admin · Nomi Numi",
  },
};

/**
 * Phase 4A admin layout shell.
 *
 * All `/admin/*` pages inherit this layout. The guard here is defence in
 * depth only: every admin page (and nested layout) also calls
 * `requireAdminPage` itself (CRM D-05), because layouts can be skipped by
 * partial rendering.
 */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const headerList = await headers();
  await requireAdminPage(headerList, PROTECTED_SURFACE_ROUTES.admin);

  return (
    <div className="flex min-h-screen flex-col sm:flex-row" data-testid="admin-layout">
      <AdminMobileNav logoutHref={AUTH_UI_ROUTES.logout} />

      {/* Desktop sidebar */}
      <aside className="hidden w-56 shrink-0 flex-col border-r border-border/60 bg-muted/30 px-4 py-6 sm:flex">
        <Link
          href="/admin"
          className="font-display text-lg font-semibold tracking-tight text-primary"
        >
          Nomi Numi
          <span className="ml-1 text-xs font-normal text-muted-foreground">Admin</span>
        </Link>

        <AdminNav className="mt-8" data-testid="admin-nav" />

        <div className="mt-auto flex flex-col gap-1 pt-8 text-sm">
          <Link
            href="/"
            className="flex min-h-11 items-center rounded-lg px-3 py-2 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            ← Storefront
          </Link>
          <Link
            href={AUTH_UI_ROUTES.logout}
            className="flex min-h-11 items-center rounded-lg px-3 py-2 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            Sign out
          </Link>
        </div>
      </aside>

      {/* Main content area */}
      <main className="flex-1 overflow-y-auto p-6 sm:p-8">{children}</main>
    </div>
  );
}
