"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";

/**
 * Props per Next 16.4.5 `error.js` convention: `error` is `unknown`, `retry`
 * re-fetches and re-renders the segment. `error.message` is never rendered.
 */
export default function AdminError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    if (process.env.NODE_ENV === "development") {
      console.error(error);
    }
  }, [error]);

  const digest =
    typeof error === "object" &&
    error !== null &&
    "digest" in error &&
    typeof (error as { digest?: unknown }).digest === "string"
      ? (error as { digest: string }).digest
      : undefined;

  return (
    <div role="alert" data-testid="admin-error">
      <h1 className="font-display text-2xl font-semibold tracking-tight text-foreground">
        Something went wrong
      </h1>
      <p className="mt-2 text-sm text-muted-foreground">
        We could not load this page. Please try again.
      </p>
      {digest ? (
        <p className="mt-2 text-xs text-muted-foreground">
          Reference: <code className="rounded bg-muted px-1.5 py-0.5">{digest}</code>
        </p>
      ) : null}
      <Button className="mt-6" onClick={() => retry()}>
        Try again
      </Button>
    </div>
  );
}
