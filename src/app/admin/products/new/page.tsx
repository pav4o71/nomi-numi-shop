import type { Metadata } from "next";
import { headers } from "next/headers";
import { requireAdminPage } from "@/auth/guards";

import { ProductForm } from "@/components/admin/product-form";

export const metadata: Metadata = {
  title: "New Product",
};

/**
 * Phase 4C admin product creation page.
 *
 */
export default async function AdminNewProductPage() {
  await requireAdminPage(await headers(), "/admin/products/new");
  return (
    <div data-testid="admin-product-new">
      <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
        New Product
      </h1>
      <ProductForm action="create" />
    </div>
  );
}
