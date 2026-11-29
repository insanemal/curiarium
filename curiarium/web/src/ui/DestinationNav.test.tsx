// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";

import type { Role } from "../lib/auth";
import { parseRoute, type ReviewQueueKey } from "../lib/route";
import DestinationNav from "./DestinationNav";

type NavProps = ComponentProps<typeof DestinationNav>;

function renderNav(overrides: Partial<NavProps> = {}) {
  const props: NavProps = {
    role: "admin",
    route: { name: "library", scope: "all" },
    resolvedQueue: "missing",
    ...overrides,
  };
  return render(<DestinationNav {...props} />);
}

function hrefs(): (string | null)[] {
  return screen.getAllByRole("link").map(link => link.getAttribute("href"));
}

afterEach(cleanup);

describe("DestinationNav", () => {
  it("lists the five destinations in IA order as real links", () => {
    renderNav();

    expect(screen.getByRole("navigation", { name: "Destinations" })).toBeTruthy();
    expect(hrefs()).toEqual([
      "/library",
      "/projects",
      "/review/missing",
      "/settings",
      "/audit",
    ]);
    expect(screen.getAllByRole("link").map(link => link.textContent)).toEqual([
      "Library",
      "Projects",
      "Review",
      "Settings",
      "Audit",
    ]);
  });

  it("marks exactly one current destination, and it follows the route", () => {
    // Catches `aria-current` left on the previous destination, or worn by a
    // destination the sub-view does not belong to.
    const cases: { pathname: string; href: string; queue: ReviewQueueKey | null }[] = [
      { pathname: "/library", href: "/library", queue: "missing" },
      { pathname: "/library/folders/12", href: "/library", queue: "missing" },
      { pathname: "/library/unfiled", href: "/library", queue: "missing" },
      { pathname: "/projects/abc", href: "/projects", queue: "missing" },
      { pathname: "/review/trash", href: "/review/trash", queue: "trash" },
      { pathname: "/settings/users", href: "/settings", queue: "missing" },
      { pathname: "/audit", href: "/audit", queue: "missing" },
    ];

    for (const { pathname, href, queue } of cases) {
      cleanup();
      renderNav({ route: parseRoute(pathname), resolvedQueue: queue });

      const current = document.querySelectorAll('[aria-current="page"]');
      expect(current).toHaveLength(1);
      expect(current[0].getAttribute("href")).toBe(href);
    }
  });

  it("gates Audit to admin and above only", () => {
    // Catches a viewer offered a destination their role cannot read.
    const roles: Role[] = ["viewer", "contributor", "editor"];
    for (const role of roles) {
      cleanup();
      renderNav({ role });
      expect(hrefs()).toEqual(["/library", "/projects", "/review/missing", "/settings"]);
    }

    cleanup();
    renderNav({ role: "admin" });
    expect(hrefs()).toContain("/audit");
  });

  it("offers Review only when a queue resolved for the role", () => {
    renderNav({ route: parseRoute("/review"), resolvedQueue: null });

    expect(hrefs()).toEqual(["/library", "/projects", "/settings", "/audit"]);
    // No Review destination means nothing claims the Review route as current.
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
  });

  it("offers only Library to an unknown role", () => {
    // Fail closed: a null role is below every threshold, so Projects and Review
    // are absent rather than disabled or guessed.
    renderNav({ role: null, resolvedQueue: null, route: parseRoute("/projects") });

    expect(hrefs()).toEqual(["/library"]);
    expect(document.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
  });

  it("gives every destination exactly one tab stop", () => {
    // Catches roving-focus leftovers: a rail of five links needs five tab stops
    // and no `tabindex="-1"` on any of them.
    renderNav();

    for (const link of screen.getAllByRole("link")) {
      expect(link.hasAttribute("tabindex")).toBe(false);
    }
  });

  it("keeps Review free of a count badge", () => {
    // `ReviewQueueTabs` owns per-queue counts; a second badge vocabulary for the
    // same number was rejected, so the rail names the destination and nothing
    // else.
    renderNav();

    const review = screen.getAllByRole("link").find(link => link.textContent === "Review");
    expect(review).toBeTruthy();
    expect(review?.textContent).not.toMatch(/\d/);
  });

  it("selects its links and marks only the current one", () => {
    // Catches `is-selected` drifting from `aria-current`: the styling hook and
    // the accessibility marker must describe the same single link.
    renderNav({ route: parseRoute("/settings/users") });

    const selected = screen
      .getAllByRole("link")
      .filter(link => link.classList.contains("is-selected"));

    expect(selected).toHaveLength(1);
    expect(selected[0].getAttribute("href")).toBe("/settings");
    for (const link of screen.getAllByRole("link")) {
      expect(link.classList.contains("destination-link")).toBe(true);
    }
  });
});
