"use client";

import { Menu } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import * as React from "react";

import { ADMIN_NAV_ITEMS, isAdminNavItemActive, type AdminNavItem } from "@/app/admin/nav";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

const linkClass =
  "flex min-h-11 items-center rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

interface AdminNavProps extends Omit<React.ComponentProps<"nav">, "children"> {
  items?: readonly AdminNavItem[];
  /** Called when a nav link is followed (used to close the mobile sheet). */
  onNavigate?: () => void;
}

/** Groups items in first-appearance order; ungrouped items form an unlabelled section. */
function groupItems(items: readonly AdminNavItem[]) {
  const sections: { group: string | undefined; items: AdminNavItem[] }[] = [];
  for (const item of items) {
    let section = sections.find((s) => s.group === item.group);
    if (!section) {
      section = { group: item.group, items: [] };
      sections.push(section);
    }
    section.items.push(item);
  }
  return sections;
}

function AdminNav({
  items = ADMIN_NAV_ITEMS,
  onNavigate,
  className,
  "aria-label": ariaLabel = "Admin",
  ...props
}: AdminNavProps) {
  const pathname = usePathname();
  const sections = groupItems(items);
  const baseId = React.useId();

  return (
    <nav aria-label={ariaLabel} className={cn("space-y-4", className)} {...props}>
      {sections.map((section, index) => {
        const headingId = `${baseId}-group-${index}`;
        return (
          <div key={section.group ?? "__ungrouped"}>
            {section.group ? (
              <p
                id={headingId}
                className="px-3 pb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground"
              >
                {section.group}
              </p>
            ) : null}
            <ul className="space-y-1" aria-labelledby={section.group ? headingId : undefined}>
              {section.items.map((item) => {
                const active = isAdminNavItemActive(item, pathname);
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      onClick={onNavigate}
                      className={cn(
                        linkClass,
                        active
                          ? "bg-accent text-accent-foreground"
                          : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                      )}
                    >
                      {item.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}

/** Mobile top bar (below `sm`) with a menu button opening the nav in a left Sheet. */
function AdminMobileNav({ logoutHref }: { logoutHref: string }) {
  const [open, setOpen] = React.useState(false);
  const close = React.useCallback(() => setOpen(false), []);

  return (
    <div className="flex items-center justify-between border-b border-border/60 bg-muted/30 px-4 py-2 sm:hidden">
      <Link
        href="/admin"
        className="font-display text-lg font-semibold tracking-tight text-primary"
      >
        Nomi Numi
        <span className="ml-1 text-xs font-normal text-muted-foreground">Admin</span>
      </Link>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger
          className="inline-flex size-11 items-center justify-center rounded-full text-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          aria-label="Open admin navigation"
        >
          <Menu className="size-5" aria-hidden="true" />
        </SheetTrigger>
        <SheetContent
          side="left"
          aria-describedby={undefined}
          className="overflow-y-auto px-4 py-6"
        >
          <SheetTitle>Admin navigation</SheetTitle>
          <AdminNav onNavigate={close} data-testid="admin-mobile-nav" />
          <div className="mt-auto flex flex-col gap-1 pt-8 text-sm">
            <Link
              href="/"
              onClick={close}
              className="flex min-h-11 items-center rounded-lg px-3 py-2 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              ← Storefront
            </Link>
            <Link
              href={logoutHref}
              onClick={close}
              className="flex min-h-11 items-center rounded-lg px-3 py-2 text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              Sign out
            </Link>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

export { AdminMobileNav, AdminNav };
export type { AdminNavProps };
