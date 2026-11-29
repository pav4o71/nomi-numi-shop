"use client";

import type { CSSProperties } from "react";
import { Toaster as SonnerToaster } from "sonner";

/*
 * Theming goes through Sonner's own CSS variables and inline styles on purpose.
 * Sonner injects its CSS unlayered, and unlayered CSS always beats Tailwind v4
 * utilities (which live in @layer utilities), so utility classes such as
 * `bg-surface` or `text-foreground` in `classNames` silently have no effect.
 * Do not add colour/shape utility classes back; set a variable or a style instead.
 */
const toasterStyle = {
  "--normal-bg": "var(--surface)",
  "--normal-text": "var(--foreground)",
  "--normal-border": "var(--border)",
  // --radius-xl lives in `@theme inline`, so it is not a runtime property.
  "--border-radius": "calc(var(--radius) + 0.35rem)",
} as CSSProperties;

/**
 * Project-themed Sonner toaster (light theme; no next-themes dependency).
 * Mounted once in the root layout.
 */
export function Toaster() {
  return (
    <SonnerToaster
      theme="light"
      position="bottom-right"
      style={toasterStyle}
      toastOptions={{
        style: {
          fontFamily: "var(--font-family-sans)",
          fontSize: "0.875rem",
          boxShadow: "var(--shadow-card)",
        },
        // Re-declaring the variables on the toast element itself beats the value
        // inherited from the toaster, regardless of cascade layer.
        classNames: {
          error:
            "[--normal-bg:color-mix(in_srgb,var(--destructive)_10%,var(--surface))] [--normal-border:color-mix(in_srgb,var(--destructive)_35%,var(--surface))] [--normal-text:var(--destructive)]",
          success: "[--normal-border:color-mix(in_srgb,var(--primary)_30%,var(--surface))]",
        },
        actionButtonStyle: {
          background: "var(--primary)",
          color: "var(--primary-foreground)",
        },
        cancelButtonStyle: {
          background: "var(--muted)",
          color: "var(--muted-foreground)",
        },
      }}
    />
  );
}
