// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as React from "react";
import { toast } from "sonner";
import { afterEach, beforeAll, describe, expect, it } from "vitest";

import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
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
import {
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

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

describe("Label", () => {
  it("associates with a control through htmlFor", () => {
    render(
      <>
        <Label htmlFor="sku">SKU</Label>
        <Input id="sku" />
      </>,
    );
    const input = screen.getByLabelText("SKU");
    expect(input).toBeInstanceOf(HTMLInputElement);
    expect(input.id).toBe("sku");
    expect(screen.getByText("SKU").tagName).toBe("LABEL");
    expect(screen.getByText("SKU").getAttribute("for")).toBe("sku");
  });

  it("focuses the associated control when the label is clicked", async () => {
    const user = userEvent.setup();
    render(
      <>
        <Label htmlFor="title">Title</Label>
        <Input id="title" />
      </>,
    );
    await user.click(screen.getByText("Title"));
    expect(document.activeElement).toBe(screen.getByLabelText("Title"));
  });

  it("merges className and forwards other props", () => {
    render(
      <Label htmlFor="x" className="extra-label" data-testid="lbl">
        X
      </Label>,
    );
    const el = screen.getByTestId("lbl");
    expect(el.classList.contains("extra-label")).toBe(true);
    expect(el.classList.contains("text-sm")).toBe(true);
  });
});

describe("Textarea", () => {
  it("renders a textarea that forwards aria-invalid and placeholder", () => {
    render(<Textarea placeholder="Notes" aria-invalid="true" />);
    const el = screen.getByPlaceholderText("Notes");
    expect(el).toBeInstanceOf(HTMLTextAreaElement);
    expect(el.getAttribute("aria-invalid")).toBe("true");
  });

  it("supports ref as a prop (React 19)", () => {
    const ref = React.createRef<HTMLTextAreaElement>();
    render(<Textarea ref={ref} aria-label="notes" />);
    expect(ref.current).toBeInstanceOf(HTMLTextAreaElement);
    expect(ref.current).toBe(screen.getByLabelText("notes"));
  });

  it("accepts typed input and merges className", async () => {
    const user = userEvent.setup();
    render(<Textarea aria-label="notes" className="extra-ta" />);
    const el = screen.getByLabelText("notes") as HTMLTextAreaElement;
    await user.type(el, "line one");
    expect(el.value).toBe("line one");
    expect(el.classList.contains("extra-ta")).toBe(true);
    expect(el.classList.contains("min-h-24")).toBe(true);
  });

  it("is labelled through Label htmlFor", () => {
    render(
      <>
        <Label htmlFor="desc">Description</Label>
        <Textarea id="desc" />
      </>,
    );
    expect(screen.getByLabelText("Description")).toBeInstanceOf(HTMLTextAreaElement);
  });
});

describe("Select", () => {
  function SelectFixture(props: React.ComponentProps<typeof Select>) {
    return (
      <Select aria-label="Status" {...props}>
        <option value="">All</option>
        <option value="draft">Draft</option>
        <option value="active">Active</option>
      </Select>
    );
  }

  it("renders a native select with its options", () => {
    render(<SelectFixture />);
    const select = screen.getByRole("combobox", { name: "Status" });
    expect(select).toBeInstanceOf(HTMLSelectElement);
    expect(Array.from((select as HTMLSelectElement).options).map((o) => o.value)).toEqual([
      "",
      "draft",
      "active",
    ]);
  });

  it("changes value through the native control", async () => {
    const user = userEvent.setup();
    render(<SelectFixture />);
    const select = screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement;
    await user.selectOptions(select, "active");
    expect(select.value).toBe("active");
  });

  it("forwards aria-invalid, name, defaultValue and disabled to the select", () => {
    render(<SelectFixture aria-invalid="true" name="status" defaultValue="draft" disabled />);
    const select = screen.getByRole("combobox", { name: "Status" }) as HTMLSelectElement;
    expect(select.getAttribute("aria-invalid")).toBe("true");
    expect(select.name).toBe("status");
    expect(select.value).toBe("draft");
    expect(select.disabled).toBe(true);
  });

  it("hides the decorative chevron from assistive technology", () => {
    const { container } = render(<SelectFixture />);
    const chevron = container.querySelector("svg");
    expect(chevron).not.toBeNull();
    expect(chevron!.getAttribute("aria-hidden")).toBe("true");
    expect(chevron!.classList.contains("pointer-events-none")).toBe(true);
    // The chevron must not be inside the select (keeps options valid HTML).
    expect(chevron!.closest("select")).toBeNull();
  });

  it("applies className to the select itself, not the wrapper", () => {
    const { container } = render(<SelectFixture className="extra-select" />);
    const select = screen.getByRole("combobox", { name: "Status" });
    expect(select.classList.contains("extra-select")).toBe(true);
    expect((container.firstElementChild as HTMLElement).classList.contains("extra-select")).toBe(
      false,
    );
  });

  it("keeps a 44px minimum touch height (h-11)", () => {
    render(<SelectFixture />);
    expect(screen.getByRole("combobox", { name: "Status" }).classList.contains("h-11")).toBe(true);
  });

  it("supports ref as a prop (React 19)", () => {
    const ref = React.createRef<HTMLSelectElement>();
    render(<SelectFixture ref={ref} />);
    expect(ref.current).toBe(screen.getByRole("combobox", { name: "Status" }));
  });
});

describe("Table", () => {
  function TableFixture({ headScope }: { headScope?: "row" | "col" | "colgroup" | "rowgroup" }) {
    return (
      <Table>
        <TableCaption>Product list</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead>Name</TableHead>
            <TableHead scope={headScope}>Price</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <TableRow>
            <TableHead scope="row">Mug</TableHead>
            <TableCell>12.00</TableCell>
          </TableRow>
        </TableBody>
      </Table>
    );
  }

  it("wraps the table in a horizontally scrollable container", () => {
    const { container } = render(<TableFixture />);
    const wrapper = container.firstElementChild as HTMLElement;
    expect(wrapper.tagName).toBe("DIV");
    expect(wrapper.classList.contains("overflow-x-auto")).toBe(true);
    expect(wrapper.firstElementChild?.tagName).toBe("TABLE");
  });

  it("names the table through its caption", () => {
    render(<TableFixture />);
    expect(screen.getByRole("table", { name: "Product list" })).toBeTruthy();
    expect(screen.getByText("Product list").tagName).toBe("CAPTION");
  });

  it("defaults TableHead to scope=col", () => {
    render(<TableFixture />);
    expect(screen.getByRole("columnheader", { name: "Name" }).getAttribute("scope")).toBe("col");
    expect(screen.getByRole("columnheader", { name: "Price" }).getAttribute("scope")).toBe("col");
  });

  it("lets a TableHead override scope", () => {
    render(<TableFixture headScope="colgroup" />);
    expect(screen.getByRole("columnheader", { name: "Price" }).getAttribute("scope")).toBe(
      "colgroup",
    );
    expect(screen.getByRole("rowheader", { name: "Mug" }).getAttribute("scope")).toBe("row");
  });

  it("renders header, body rows and cells semantics", () => {
    render(<TableFixture />);
    expect(screen.getAllByRole("row")).toHaveLength(2);
    expect(screen.getByRole("cell", { name: "12.00" })).toBeTruthy();
  });

  it("merges className onto the table element", () => {
    const { container } = render(
      <Table className="extra-table">
        <TableBody>
          <TableRow>
            <TableCell>x</TableCell>
          </TableRow>
        </TableBody>
      </Table>,
    );
    expect(container.querySelector("table")!.classList.contains("extra-table")).toBe(true);
  });
});

function DialogFixture() {
  return (
    <Dialog>
      <DialogTrigger>Open dialog</DialogTrigger>
      <DialogContent>
        <DialogTitle>Delete product</DialogTitle>
        <DialogDescription>This cannot be undone.</DialogDescription>
      </DialogContent>
    </Dialog>
  );
}

describe("Dialog", () => {
  it("opens from the trigger with an accessible title and description", async () => {
    const user = userEvent.setup();
    render(<DialogFixture />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    const dialog = await screen.findByRole("dialog", { name: "Delete product" });
    const descId = dialog.getAttribute("aria-describedby");
    expect(descId).toBeTruthy();
    expect(document.getElementById(descId!)?.textContent).toBe("This cannot be undone.");
  });

  it("returns focus to the trigger after closing with the Close button", async () => {
    const user = userEvent.setup();
    render(<DialogFixture />);
    const trigger = screen.getByRole("button", { name: "Open dialog" });
    await user.click(trigger);
    await screen.findByRole("dialog");
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("returns focus to the trigger after closing with Escape", async () => {
    const user = userEvent.setup();
    render(<DialogFixture />);
    const trigger = screen.getByRole("button", { name: "Open dialog" });
    await user.click(trigger);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("gives the Close button a 44px touch target (size-11)", async () => {
    const user = userEvent.setup();
    render(<DialogFixture />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    await screen.findByRole("dialog");
    expect(screen.getByRole("button", { name: "Close" }).classList.contains("size-11")).toBe(true);
  });

  it("gates overlay and content motion behind motion-safe", async () => {
    const user = userEvent.setup();
    render(<DialogFixture />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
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

  it("hides the Close icon from assistive technology and keeps the sr-only label", async () => {
    const user = userEvent.setup();
    render(<DialogFixture />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    await screen.findByRole("dialog");
    const close = screen.getByRole("button", { name: "Close" });
    expect(close.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(close.querySelector(".sr-only")!.textContent).toBe("Close");
  });

  it("moves focus into the dialog when it opens", async () => {
    const user = userEvent.setup();
    render(<DialogFixture />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });
});
