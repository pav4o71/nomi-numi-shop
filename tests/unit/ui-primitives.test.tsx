// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { toast } from "sonner";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster } from "@/components/ui/sonner";

// jsdom lacks matchMedia (used by sonner for theme/system detection). Minimal stub, test-local.
beforeAll(() => {
  if (typeof window.matchMedia !== "function") {
    window.matchMedia = ((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
});

// Vitest globals are off, so Testing Library's auto-cleanup is not registered.
afterEach(() => {
  cleanup();
});

describe("Badge", () => {
  it("renders children", () => {
    render(<Badge>New</Badge>);
    expect(screen.getByText("New")).toBeTruthy();
  });

  it("renders a span element (inline content, valid inside p/button)", () => {
    render(<Badge>Inline</Badge>);
    expect(screen.getByText("Inline").tagName).toBe("SPAN");
  });

  it("applies a distinct class set per variant", () => {
    const variants = ["default", "secondary", "destructive", "outline", "brown"] as const;
    const classes = variants.map((variant) => {
      const { unmount } = render(<Badge variant={variant}>{variant}</Badge>);
      const cls = screen.getByText(variant).className;
      unmount();
      return cls;
    });
    expect(new Set(classes).size).toBe(variants.length);
  });

  it("merges extra className", () => {
    render(<Badge className="custom-x">Tag</Badge>);
    const el = screen.getByText("Tag");
    expect(el.classList.contains("custom-x")).toBe(true);
    expect(el.classList.contains("rounded-full")).toBe(true);
  });
});

describe("Input", () => {
  it("forwards type, placeholder and aria-invalid", () => {
    render(<Input type="email" placeholder="you@example.com" aria-invalid="true" />);
    const el = screen.getByPlaceholderText("you@example.com");
    expect(el.getAttribute("type")).toBe("email");
    expect(el.getAttribute("aria-invalid")).toBe("true");
  });

  it("supports ref as a prop (React 19)", () => {
    const ref = React.createRef<HTMLInputElement>();
    render(<Input ref={ref} aria-label="name" />);
    expect(ref.current).toBeInstanceOf(HTMLInputElement);
    expect(ref.current).toBe(screen.getByLabelText("name"));
  });

  it("updates value via user typing and merges className", async () => {
    const user = userEvent.setup();
    render(<Input aria-label="name" className="extra-y" />);
    const el = screen.getByLabelText("name") as HTMLInputElement;
    await user.type(el, "Nomi");
    expect(el.value).toBe("Nomi");
    expect(el.classList.contains("extra-y")).toBe(true);
  });
});

describe("Separator", () => {
  it("is decorative by default (role none, no separator semantics)", () => {
    const { container } = render(<Separator />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.getAttribute("role")).toBe("none");
    expect(el.getAttribute("data-orientation")).toBe("horizontal");
    expect(el.classList.contains("h-px")).toBe(true);
  });

  it("exposes role=separator when decorative=false", () => {
    render(<Separator decorative={false} />);
    expect(screen.getByRole("separator")).toBeTruthy();
  });

  it("applies vertical orientation classes", () => {
    const { container } = render(<Separator orientation="vertical" className="mx-2" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.getAttribute("data-orientation")).toBe("vertical");
    expect(el.classList.contains("w-px")).toBe(true);
    expect(el.classList.contains("h-full")).toBe(true);
    expect(el.classList.contains("mx-2")).toBe(true);
  });
});

describe("Skeleton", () => {
  it("is aria-hidden and merges className", () => {
    const { container } = render(<Skeleton className="h-4 w-10" />);
    const el = container.firstElementChild as HTMLElement;
    expect(el.getAttribute("aria-hidden")).toBe("true");
    expect(el.classList.contains("h-4")).toBe(true);
    expect(el.classList.contains("bg-muted")).toBe(true);
  });

  it("keeps the pulse behind motion-safe (reduced-motion guard)", () => {
    const { container } = render(<Skeleton />);
    const cls = (container.firstElementChild as HTMLElement).classList;
    expect(cls.contains("motion-safe:animate-pulse")).toBe(true);
    expect(cls.contains("animate-pulse")).toBe(false);
  });
});

function SheetFixture({ side }: { side?: "top" | "right" | "bottom" | "left" }) {
  return (
    <Sheet>
      <SheetTrigger>Open menu</SheetTrigger>
      <SheetContent side={side}>
        <SheetTitle>Menu title</SheetTitle>
        <SheetDescription>Menu description</SheetDescription>
      </SheetContent>
    </Sheet>
  );
}

describe("Sheet", () => {
  it("opens from the trigger, labelled and described by title/description", async () => {
    const user = userEvent.setup();
    render(<SheetFixture />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    const dialog = await screen.findByRole("dialog");
    const titleId = dialog.getAttribute("aria-labelledby");
    const descId = dialog.getAttribute("aria-describedby");
    expect(titleId).toBeTruthy();
    expect(descId).toBeTruthy();
    expect(document.getElementById(titleId!)?.textContent).toBe("Menu title");
    expect(document.getElementById(descId!)?.textContent).toBe("Menu description");
    expect(screen.getByRole("dialog", { name: "Menu title" })).toBe(dialog);
  });

  it("closes via the Close button (accessible name 'Close')", async () => {
    const user = userEvent.setup();
    render(<SheetFixture />);
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("returns focus to the trigger after closing with the Close button", async () => {
    const user = userEvent.setup();
    render(<SheetFixture />);
    const trigger = screen.getByRole("button", { name: "Open menu" });
    await user.click(trigger);
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("returns focus to the trigger after closing with Escape", async () => {
    const user = userEvent.setup();
    render(<SheetFixture />);
    const trigger = screen.getByRole("button", { name: "Open menu" });
    await user.click(trigger);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("gives the Close button a 44px touch target (size-11)", async () => {
    const user = userEvent.setup();
    render(<SheetFixture />);
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await screen.findByRole("dialog");
    expect(screen.getByRole("button", { name: "Close" }).classList.contains("size-11")).toBe(true);
  });

  it("gates overlay and content motion behind motion-safe", async () => {
    const user = userEvent.setup();
    render(<SheetFixture />);
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    const dialog = await screen.findByRole("dialog");
    const motion = (el: Element) =>
      Array.from(el.classList).filter((c) => /transition|duration|ease|starting:/.test(c));
    const contentMotion = motion(dialog);
    expect(contentMotion.length).toBeGreaterThan(0);
    expect(contentMotion.every((c) => c.startsWith("motion-safe:"))).toBe(true);
    const overlay = document.querySelector("[data-state='open'].fixed.inset-0");
    expect(overlay).not.toBeNull();
    const overlayMotion = motion(overlay!);
    expect(overlayMotion.length).toBeGreaterThan(0);
    expect(overlayMotion.every((c) => c.startsWith("motion-safe:"))).toBe(true);
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    render(<SheetFixture />);
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("changes positioning class by side (default right)", async () => {
    const user = userEvent.setup();
    const expected: Record<string, string> = {
      top: "top-0",
      bottom: "bottom-0",
      left: "left-0",
      right: "right-0",
    };
    for (const side of ["top", "bottom", "left", "right"] as const) {
      const { unmount } = render(<SheetFixture side={side} />);
      await user.click(screen.getByRole("button", { name: "Open menu" }));
      const dialog = await screen.findByRole("dialog");
      expect(dialog.classList.contains(expected[side]!)).toBe(true);
      unmount();
    }
    render(<SheetFixture />);
    await user.click(screen.getByRole("button", { name: "Open menu" }));
    expect((await screen.findByRole("dialog")).classList.contains("right-0")).toBe(true);
  });
});

describe("Toaster", () => {
  it("renders without throwing and shows a toast message", async () => {
    render(<Toaster />);
    toast("Saved to wishlist");
    expect(await screen.findByText("Saved to wishlist")).toBeTruthy();
  });

  it("exposes themed CSS variables and renders error toasts with data-type=error", async () => {
    render(<Toaster />);
    toast.error("Payment failed");
    const msg = await screen.findByText("Payment failed");
    expect(msg.closest("[data-sonner-toast]")?.getAttribute("data-type")).toBe("error");
    const list = document.querySelector("[data-sonner-toaster]") as HTMLElement;
    expect(list.style.getPropertyValue("--normal-bg")).toBe("var(--surface)");
  });
});
