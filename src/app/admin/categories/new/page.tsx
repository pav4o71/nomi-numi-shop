import type { Metadata } from "next";
import { headers } from "next/headers";
import { requireAdminPage } from "@/auth/guards";

import { CategoryForm } from "@/components/admin/category-form";

export const metadata: Metadata = {
  title: "New Category",
};

/**
 * Phase 4A admin category creation page.
 *
 */
export default async function AdminNewCategoryPage() {
  await requireAdminPage(await headers(), "/admin/categories/new");
  return (
    <div data-testid="admin-category-new">
      <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
        New Category
      </h1>
      <CategoryForm action="create" />
    </div>
  );
}
