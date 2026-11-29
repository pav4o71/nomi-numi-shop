// @vitest-environment jsdom
/**
 * Admin shell (docs/CRM.md 8.1): navigation config and active state, the
 * desktop and mobile nav components, and the admin error and loading
 * boundaries. jsdom per file; `next/navigation` and `next/link` are stubbed
 * because there is no App Router in a unit test.
 */
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const { pathnameMock } = vi.hoisted(() => ({ pathnameMock: vi.fn(() => "/admin") }));

vi.mock("next/navigation", () => ({ usePathname: pathnameMock }));
vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({ href, onClick, children, ...rest }: React.ComponentProps<"a"> & { href: string }) =>
      React.createElement(
        "a",
        {
          href,
          ...rest,
          onClick: (event: React.MouseEvent<HTMLAnchorElement>) => {
            onClick?.(event);
            // jsdom cannot navigate; the app router would handle this client-side.
            event.preventDefault();
          },
        },
        children,
      ),
  };
});

import AdminError from "@/app/admin/error";
import AdminLoading from "@/app/admin/loading";
import { ADMIN_NAV_ITEMS, isAdminNavItemActive, type AdminNavItem } from "@/app/admin/nav";
import { AdminMobileNav, AdminNav } from "@/components/admin/admin-nav";

// jsdom lacks matchMedia; some primitives probe it. Minimal stub, test-local.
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
  vi.unstubAllEnvs();
});

beforeEach(() => {
  pathnameMock.mockReset().mockReturnValue("/admin");
});

/* -------------------------------------------------------------------------- */
/* isAdminNavItemActive                                                       */
/* -------------------------------------------------------------------------- */

const exact: AdminNavItem = { href: "/admin", label: "Dashboard", match: "exact" };
const prefix: AdminNavItem = {
  href: "/admin/products",
  label: "Products",
  match: "prefix",
  group: "Catalog",
};

describe("isAdminNavItemActive", () => {
  it("exact: matches only the href itself", () => {
    expect(isAdminNavItemActive(exact, "/admin")).toBe(true);
    expect(isAdminNavItemActive(exact, "/admin/products")).toBe(false);
    expect(isAdminNavItemActive(exact, "/admin/categories/new")).toBe(false);
    expect(isAdminNavItemActive(exact, "/")).toBe(false);
  });

  it("exact: tolerates trailing slashes", () => {
    expect(isAdminNavItemActive(exact, "/admin/")).toBe(true);
    expect(isAdminNavItemActive(exact, "/admin///")).toBe(true);
  });

  it("prefix: matches the href and nested paths", () => {
    expect(isAdminNavItemActive(prefix, "/admin/products")).toBe(true);
    expect(isAdminNavItemActive(prefix, "/admin/products/new")).toBe(true);
    expect(isAdminNavItemActive(prefix, "/admin/products/prod_1/variants/var_1/inventory")).toBe(
      true,
    );
  });

  it("prefix: is segment-aware, so /admin/products-x does not match", () => {
    expect(isAdminNavItemActive(prefix, "/admin/products-x")).toBe(false);
    expect(isAdminNavItemActive(prefix, "/admin/productsarchive/1")).toBe(false);
    expect(isAdminNavItemActive(prefix, "/admin/product")).toBe(false);
  });

  it("prefix: tolerates a trailing slash", () => {
    expect(isAdminNavItemActive(prefix, "/admin/products/")).toBe(true);
    expect(isAdminNavItemActive(prefix, "/admin/products/new/")).toBe(true);
  });

  it("prefix: does not match siblings or the parent", () => {
    expect(isAdminNavItemActive(prefix, "/admin")).toBe(false);
    expect(isAdminNavItemActive(prefix, "/admin/categories")).toBe(false);
  });

  it("is case-sensitive, as routes are", () => {
    expect(isAdminNavItemActive(prefix, "/admin/Products")).toBe(false);
  });

  it("the shipped config marks exactly one item active for each admin area", () => {
    const activeFor = (pathname: string) =>
      ADMIN_NAV_ITEMS.filter((item) => isAdminNavItemActive(item, pathname)).map((i) => i.label);
    expect(activeFor("/admin")).toEqual(["Dashboard"]);
    expect(activeFor("/admin/categories/cat_1")).toEqual(["Categories"]);
    expect(activeFor("/admin/collections/new")).toEqual(["Collections"]);
    expect(activeFor("/admin/products/prod_1/options")).toEqual(["Products"]);
    expect(activeFor("/admin/unknown")).toEqual([]);
  });

  it("the shipped config has unique hrefs", () => {
    const hrefs = ADMIN_NAV_ITEMS.map((i) => i.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });
});

/* -------------------------------------------------------------------------- */
/* AdminNav                                                                   */
/* -------------------------------------------------------------------------- */

describe("AdminNav", () => {
  it("renders a labelled nav landmark with a link per item", () => {
    render(<AdminNav />);
    const nav = screen.getByRole("navigation", { name: "Admin" });
    const links = within(nav).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual(ADMIN_NAV_ITEMS.map((i) => i.label));
    expect(links.map((l) => l.getAttribute("href"))).toEqual(ADMIN_NAV_ITEMS.map((i) => i.href));
  });

  it("accepts a custom aria-label and forwards props such as data-testid", () => {
    render(<AdminNav aria-label="Primary" data-testid="admin-nav" className="mt-8" />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav.getAttribute("data-testid")).toBe("admin-nav");
    expect(nav.classList.contains("mt-8")).toBe(true);
  });

  it("sets aria-current=page only on the active item", () => {
    pathnameMock.mockReturnValue("/admin/products/prod_1/variants");
    render(<AdminNav />);
    const current = screen
      .getAllByRole("link")
      .filter((l) => l.getAttribute("aria-current") === "page");
    expect(current.map((l) => l.textContent)).toEqual(["Products"]);
    expect(screen.getByRole("link", { name: "Dashboard" }).hasAttribute("aria-current")).toBe(
      false,
    );
  });

  it("marks the Dashboard active on /admin and nothing active on look-alike paths", () => {
    render(<AdminNav />);
    expect(screen.getByRole("link", { name: "Dashboard" }).getAttribute("aria-current")).toBe(
      "page",
    );
    cleanup();

    pathnameMock.mockReturnValue("/admin/products-x");
    render(<AdminNav />);
    expect(screen.getAllByRole("link").some((l) => l.hasAttribute("aria-current"))).toBe(false);
  });

  it("renders a group heading once for grouped items and none for ungrouped ones", () => {
    render(<AdminNav />);
    expect(screen.getAllByText("Catalog")).toHaveLength(1);
    expect(
      screen.queryByText("Dashboard")?.closest("ul")?.getAttribute("aria-labelledby"),
    ).toBeNull();
    const catalogList = screen.getByRole("link", { name: "Products" }).closest("ul")!;
    const headingId = catalogList.getAttribute("aria-labelledby");
    expect(headingId).toBeTruthy();
    expect(document.getElementById(headingId!)?.textContent).toBe("Catalog");
  });

  it("groups items in first-appearance order across multiple groups", () => {
    const items: AdminNavItem[] = [
      { href: "/admin", label: "Home", match: "exact" },
      { href: "/admin/a", label: "A", match: "prefix", group: "One" },
      { href: "/admin/b", label: "B", match: "prefix", group: "Two" },
      { href: "/admin/c", label: "C", match: "prefix", group: "One" },
    ];
    render(<AdminNav items={items} />);
    const headings = ["One", "Two"].map((g) => screen.getByText(g));
    expect(headings).toHaveLength(2);
    const oneList = screen.getByText("One").parentElement!.querySelector("ul")!;
    expect(
      within(oneList)
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual(["A", "C"]);
    const all = screen.getAllByRole("link").map((l) => l.textContent);
    expect(all).toEqual(["Home", "A", "C", "B"]);
  });

  it("gives every nav link a 44px minimum touch height", () => {
    render(<AdminNav />);
    for (const link of screen.getAllByRole("link")) {
      expect(link.classList.contains("min-h-11"), link.textContent ?? "").toBe(true);
    }
  });

  it("calls onNavigate when a link is followed", async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    render(<AdminNav onNavigate={onNavigate} />);
    await user.click(screen.getByRole("link", { name: "Categories" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
  });
});

/* -------------------------------------------------------------------------- */
/* AdminMobileNav                                                             */
/* -------------------------------------------------------------------------- */

describe("AdminMobileNav", () => {
  it("renders a 44px trigger with an accessible name", () => {
    render(<AdminMobileNav logoutHref="/logout" />);
    const trigger = screen.getByRole("button", { name: "Open admin navigation" });
    expect(trigger.classList.contains("size-11")).toBe(true);
    expect(trigger.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("is hidden from sm and up (mobile-only top bar)", () => {
    const { container } = render(<AdminMobileNav logoutHref="/logout" />);
    expect((container.firstElementChild as HTMLElement).classList.contains("sm:hidden")).toBe(true);
  });

  it("opens a sheet titled 'Admin navigation' containing the nav", async () => {
    const user = userEvent.setup();
    pathnameMock.mockReturnValue("/admin/categories");
    render(<AdminMobileNav logoutHref="/logout" />);
    await user.click(screen.getByRole("button", { name: "Open admin navigation" }));

    const dialog = await screen.findByRole("dialog", { name: "Admin navigation" });
    const nav = within(dialog).getByTestId("admin-mobile-nav");
    expect(nav.tagName).toBe("NAV");
    expect(
      within(nav)
        .getAllByRole("link")
        .map((l) => l.textContent),
    ).toEqual(ADMIN_NAV_ITEMS.map((i) => i.label));
    expect(within(nav).getByRole("link", { name: "Categories" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("offers storefront and sign-out links using the given logout href", async () => {
    const user = userEvent.setup();
    render(<AdminMobileNav logoutHref="/custom-logout" />);
    await user.click(screen.getByRole("button", { name: "Open admin navigation" }));
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog)
        .getByRole("link", { name: /Storefront/ })
        .getAttribute("href"),
    ).toBe("/");
    expect(within(dialog).getByRole("link", { name: "Sign out" }).getAttribute("href")).toBe(
      "/custom-logout",
    );
  });

  it.each(["Dashboard", "Products", "Sign out"])(
    "closes the sheet when the %s link is clicked",
    async (label) => {
      const user = userEvent.setup();
      render(<AdminMobileNav logoutHref="/logout" />);
      await user.click(screen.getByRole("button", { name: "Open admin navigation" }));
      const dialog = await screen.findByRole("dialog");
      await user.click(within(dialog).getByRole("link", { name: label }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    },
  );

  it("closes the sheet from the storefront link", async () => {
    const user = userEvent.setup();
    render(<AdminMobileNav logoutHref="/logout" />);
    await user.click(screen.getByRole("button", { name: "Open admin navigation" }));
    const dialog = await screen.findByRole("dialog");
    await user.click(within(dialog).getByRole("link", { name: /Storefront/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    render(<AdminMobileNav logoutHref="/logout" />);
    const trigger = screen.getByRole("button", { name: "Open admin navigation" });
    await user.click(trigger);
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("gives every link in the sheet a 44px minimum touch height", async () => {
    const user = userEvent.setup();
    render(<AdminMobileNav logoutHref="/logout" />);
    await user.click(screen.getByRole("button", { name: "Open admin navigation" }));
    const dialog = await screen.findByRole("dialog");
    const links = within(dialog).getAllByRole("link");
    expect(links.length).toBe(ADMIN_NAV_ITEMS.length + 2);
    for (const link of links) {
      expect(link.classList.contains("min-h-11"), link.textContent ?? "").toBe(true);
    }
    expect(
      within(dialog)
        .getByRole("link", { name: /Storefront/ })
        .classList.contains("min-h-11"),
    ).toBe(true);
    expect(
      within(dialog).getByRole("link", { name: "Sign out" }).classList.contains("min-h-11"),
    ).toBe(true);
  });

  it("is not a banner landmark, before or after opening (only the site header is)", async () => {
    const user = userEvent.setup();
    const { container } = render(<AdminMobileNav logoutHref="/logout" />);
    expect(screen.queryByRole("banner")).toBeNull();
    expect(container.querySelector("header")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open admin navigation" }));
    await screen.findByRole("dialog");
    expect(screen.queryByRole("banner")).toBeNull();
  });

  it("can be reopened after a link closed it", async () => {
    const user = userEvent.setup();
    render(<AdminMobileNav logoutHref="/logout" />);
    const trigger = screen.getByRole("button", { name: "Open admin navigation" });
    await user.click(trigger);
    await user.click(
      within(await screen.findByRole("dialog")).getByRole("link", { name: "Products" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(trigger);
    expect(await screen.findByRole("dialog", { name: "Admin navigation" })).toBeTruthy();
  });
});

/* -------------------------------------------------------------------------- */
/* error.tsx                                                                  */
/* -------------------------------------------------------------------------- */

describe("admin error boundary", () => {
  const SECRET = "connection to db.internal:5432 failed password=hunter2";

  it("shows a generic message and never error.message", () => {
    render(<AdminError error={new Error(SECRET)} retry={() => {}} />);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeTruthy();
    expect(screen.getByText(/could not load this page/i)).toBeTruthy();
    expect(document.body.textContent).not.toContain("hunter2");
    expect(document.body.textContent).not.toContain("db.internal");
  });

  it("shows the digest as a reference when present", () => {
    const error = Object.assign(new Error(SECRET), { digest: "dg_12345" });
    render(<AdminError error={error} retry={() => {}} />);
    expect(screen.getByText("dg_12345").tagName).toBe("CODE");
    expect(screen.getByText(/Reference:/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("hunter2");
  });

  it.each([
    ["no digest", new Error("x")],
    ["a non-string digest", Object.assign(new Error("x"), { digest: 42 })],
    ["a string error", "boom"],
    ["null", null],
    ["undefined", undefined],
    ["a plain object", { message: SECRET }],
  ])("omits the reference for %s and still renders generically", (_name, error) => {
    render(<AdminError error={error} retry={() => {}} />);
    expect(screen.queryByText(/Reference:/)).toBeNull();
    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeTruthy();
    expect(document.body.textContent).not.toContain("hunter2");
  });

  it("Try again calls retry exactly once per click", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    render(<AdminError error={new Error("x")} retry={retry} />);
    expect(retry).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(2);
  });

  it("does not log the error outside development", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<AdminError error={new Error(SECRET)} retry={() => {}} />);
    expect(spy).not.toHaveBeenCalled();
  });

  it("logs the error to the console in development only", () => {
    vi.stubEnv("NODE_ENV", "development");
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const error = new Error("dev detail");
    render(<AdminError error={error} retry={() => {}} />);
    expect(spy).toHaveBeenCalledWith(error);
  });
});

/* -------------------------------------------------------------------------- */
/* loading.tsx                                                                */
/* -------------------------------------------------------------------------- */

describe("admin loading boundary", () => {
  it("is a polite busy status region with an sr-only label", () => {
    render(<AdminLoading />);
    const status = screen.getByRole("status");
    expect(status.getAttribute("aria-busy")).toBe("true");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(within(status).getByText("Loading…").classList.contains("sr-only")).toBe(true);
  });

  it("renders decorative skeletons hidden from assistive technology", () => {
    render(<AdminLoading />);
    const skeletons = screen.getByRole("status").querySelectorAll("[aria-hidden='true']");
    expect(skeletons.length).toBeGreaterThanOrEqual(3);
  });
});
