// @vitest-environment jsdom
/**
 * The page header: the trail, the title, the count, the meta line, the
 * commands - and the ONE route-change focus contract, which is the reason this
 * component exists rather than a class string on each screen.
 *
 * These are component-level claims: the header is mounted on its own here, with
 * the real `lib/navigation` store so `useRoute()` moves the way the app's does.
 * `App.drawer.test.tsx` and `App.routes.test.tsx` carry the shell-level claim.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";

import { navigate } from "../../lib/navigation";
import PageHeader from "./PageHeader";

beforeEach(() => {
  window.history.replaceState(null, "", "/library");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});

/** The marked page heading, found the way the contract finds it. */
function heading(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-page-heading]");
}

describe("PageHeader markup", () => {
  it("renders the trail, the title, the count, the meta line and the commands", () => {
    render(
      <PageHeader
        crumbs={[{ label: "Library", to: "/library" }, { label: "Calibration" }]}
        title="Calibration cubes"
        count="12 items"
        meta={<span>Scanned 2 minutes ago</span>}
        actions={<button type="button">Add files</button>}
      />,
    );

    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(trail.className).toBe("crumbs");
    expect(trail.querySelectorAll('a[href="/library"]')).toHaveLength(1);
    expect(trail.querySelector('[aria-current="page"]')?.textContent).toBe("Calibration");

    const h1 = screen.getByRole("heading", { level: 1, name: /Calibration cubes/ });
    expect(h1.className).toBe("page-title");
    expect(h1.textContent).toBe("Calibration cubes12 items");
    expect(h1.querySelector(".count")?.textContent).toBe("12 items");
    expect(document.querySelector(".page-meta")?.textContent).toBe("Scanned 2 minutes ago");
    expect(screen.getByRole("button", { name: "Add files" })).toBeTruthy();
  });

  it("is always a focusable heading: tabindex -1, a marker, and no ring class", () => {
    render(<PageHeader title="Audit log" />);

    const h1 = heading();
    expect(h1).not.toBeNull();
    expect(h1!.tagName).toBe("H1");
    expect(h1!.getAttribute("tabindex")).toBe("-1");
    // The one ring belongs to the stylesheet's single :focus-visible rule; a
    // header that painted its own would be the second ring
    // `lib/noPrivateFocusRing.test.ts` exists to prevent.
    expect(h1!.className).not.toMatch(/outline|focus/);
  });

  it("sizes an object page above a destination page", () => {
    const { rerender } = render(<PageHeader title="Calibration cube" titleSize="object" />);
    expect(heading()!.className).toBe("object-title");

    rerender(<PageHeader title="Calibration cube" />);
    expect(heading()!.className).toBe("page-title");
  });

  it("renders the back control ahead of the trail, and no trail at all when it has neither", () => {
    const { container, rerender } = render(
      <PageHeader
        crumbs={[{ label: "Projects", to: "/projects" }, { label: "Hydra" }]}
        back={<button type="button" aria-label="Back to projects">← All projects</button>}
      />,
    );

    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    const back = trail.querySelector(".back");
    expect(back).not.toBeNull();
    expect(back!.querySelector("button")?.getAttribute("aria-label")).toBe("Back to projects");
    // The divider is the back slot's own border; the crumbs keep one separator
    // each, so nothing is added to the trail's own punctuation.
    expect(trail.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);

    // A header with no trail, no back and no title is just the empty slots.
    rerender(<PageHeader />);
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(container.querySelector(".page-head")).not.toBeNull();
    expect(heading()).toBeNull();
  });

  it("renders the leading face between the trail and the titles", () => {
    // The project page's 56px cover is a property of the row the page is about,
    // so it sits on the title row - after the trail and BEFORE the titles, never
    // in a second header block of its own (CRITIQUE F18).
    render(
      <PageHeader
        crumbs={[{ label: "Projects", to: "/projects" }, { label: "Hydra" }]}
        leading={<span data-cover />}
        title="Hydra"
      />,
    );

    const slots = Array.from((document.querySelector(".page-head") as HTMLElement).children);
    expect(slots).toHaveLength(3);
    expect(slots[0].className).toBe("page-trail");
    expect(slots[1].hasAttribute("data-cover")).toBe(true);
    expect(slots[2].className).toBe("titles");
  });

  it("wraps the trail in .page-trail inside .page-head, and renders no trail when there is none", () => {
    // The trail sits on its own line inside the wrap-able header row: a trail
    // loose in `.page-head` would share the title's line and squeeze the cover.
    const { container, rerender } = render(
      <PageHeader
        crumbs={[{ label: "Projects", to: "/projects" }, { label: "Hydra" }]}
        title="Hydra"
      />,
    );

    const head = container.querySelector(".page-head") as HTMLElement;
    const trail = Array.from(head.children).find(child => child.className === "page-trail");
    expect(trail).toBeTruthy();
    expect(trail?.querySelector('[aria-label="Breadcrumb"]')).not.toBeNull();

    rerender(<PageHeader title="Hydra" />);
    expect(container.querySelector(".page-trail")).toBeNull();
  });

  it("appends className to the .page-head row, and leaves it alone when omitted", () => {
    // The object header centres; that is the caller's layout, not a second
    // header component.
    const { container, rerender } = render(<PageHeader title="Hydra" className="is-object" />);

    const head = container.querySelector(".page-head") as HTMLElement;
    expect(head.classList.contains("page-head")).toBe(true);
    expect(head.classList.contains("is-object")).toBe(true);
    expect(head.className).toBe("page-head is-object");

    rerender(<PageHeader title="Hydra" />);
    expect((container.querySelector(".page-head") as HTMLElement).className).toBe("page-head");
  });
});

describe("PageHeader focus contract", () => {
  it("lands focus on the heading once it mounts", () => {
    render(<PageHeader title="Projects" />);

    expect(document.activeElement).toBe(heading());
  });

  it("lands focus on the heading again when the route changes", () => {
    render(<PageHeader title="All files" />);
    expect(document.activeElement).toBe(heading());

    act(() => navigate("/library/folders/7"));

    expect(document.activeElement).toBe(heading());
  });

  it("moves focus once per route, not on every render", () => {
    // Counting `focus()` calls on the heading is the only honest way to say
    // "once": the element is already `activeElement`, so a second call is
    // invisible on screen and costs a scroll and a live-region announcement.
    const focusSpy = vi.spyOn(HTMLElement.prototype, "focus");
    const { rerender } = render(<PageHeader title="All files" />);
    const h1 = heading();
    const calls = (): number => focusSpy.mock.instances.filter(instance => instance === h1).length;

    expect(calls()).toBe(1);

    // Same route, a new render: nothing.
    rerender(<PageHeader title="All files" count="12 items" />);
    expect(calls()).toBe(1);

    // A move inside the destination is a new screen and announces once.
    act(() => navigate("/library/folders/7"));
    expect(calls()).toBe(2);

    // The same destination again: nothing.
    rerender(<PageHeader title="Cubes" count="3 items" />);
    expect(calls()).toBe(2);
  });

  it("focuses the screen's own marked heading when the header renders no title", () => {
    // Project detail keeps its title inside the two-column cover header that
    // phase 3d rebuilds, so it marks that h1 and renders the header's trail row
    // only. The contract follows the marker, not this component's own ref.
    render(
      <>
        <h1 tabIndex={-1} data-page-heading>
          Hydra
        </h1>
        <PageHeader
          crumbs={[{ label: "Projects", to: "/projects" }, { label: "Hydra" }]}
          back={<button type="button" aria-label="Back to projects">← All projects</button>}
        />
      </>,
    );

    const owned = screen.getByRole("heading", { level: 1, name: "Hydra" });
    expect(document.activeElement).toBe(owned);
  });
});
