// @vitest-environment jsdom
//
// The asset page's breadcrumb, its meta line and its one way off the page: the
// whole header. The history here is the REAL store (`lib/navigation`), not a
// mock: the point of the suite is that the crumb hrefs, the recorded origin and
// the browser's own Back agree.
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Folder } from "../../lib/api/folders";
import { navigate } from "../../lib/navigation";
import AssetNav from "./AssetNav";

const FOLDERS: Folder[] = [
  { id: "7", name: "Cubes", tags: [] },
  { id: "8", name: "Tiny", tags: [], parent_id: "7" },
];

beforeEach(() => {
  window.history.replaceState(null, "", "/library");
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // Same reset as `Router.test.tsx`: the next case must not inherit an entry
  // whose `mvFrom` points at a page this file never visited.
  window.history.replaceState(null, "", "/");
});

function renderNav(overrides: Partial<ComponentProps<typeof AssetNav>> = {}) {
  const props: ComponentProps<typeof AssetNav> = {
    name: "Calibration cube",
    kind: "STL model",
    size: "2.1 MB",
    folderId: null,
    folders: FOLDERS,
    ...overrides,
  };
  return render(<AssetNav {...props} />);
}

/** The breadcrumb itself, which is the only `<nav>` this component renders. */
function breadcrumb(): HTMLElement {
  return screen.getByRole("navigation", { name: "Breadcrumb" });
}

/**
 * The crumb links only: the trail's DIRECT anchors. The leading `All files`
 * control is a link too, but it lives inside the `.back` wrapper and is the way
 * off the page rather than a crumb on it.
 */
function crumbLinks(): HTMLAnchorElement[] {
  return Array.from(breadcrumb().children).filter(
    (child): child is HTMLAnchorElement => child instanceof HTMLAnchorElement,
  );
}

/**
 * Every `/` between crumbs. One fewer than the crumbs, never more.
 *
 * Read off the trail's DIRECT children: the back control is a `<span class="back">`
 * wrapper whose icon is `aria-hidden`, so a descendant query would count that
 * icon as a separator in every case.
 */
function separators(): number {
  return Array.from(breadcrumb().children).filter(
    child => child.getAttribute("aria-hidden") === "true",
  ).length;
}

/** The one quiet line under the title: kind, size and the folder it is in. */
function metaLine(): HTMLElement {
  const meta = document.querySelector(".page-meta");
  if (!(meta instanceof HTMLElement)) throw new Error("no meta line rendered");
  return meta;
}

describe("AssetNav", () => {
  it("trails Library → every ancestor → the name, with one separator between", () => {
    renderNav({ folderId: "8" });

    const links = crumbLinks();
    expect(links.map(link => link.textContent)).toEqual(["Library", "Cubes", "Tiny"]);
    expect(links.map(link => link.getAttribute("href"))).toEqual([
      "/library",
      "/library/folders/7",
      "/library/folders/8",
    ]);

    const current = breadcrumb().querySelectorAll('[aria-current="page"]');
    expect(current.length).toBe(1);
    expect(current[0].textContent).toBe("Calibration cube");
    expect(separators()).toBe(3);
  });

  it("names the library root in the meta line instead of giving it a crumb", () => {
    // The row is not IN Unfiled, it is unfiled: a crumb would say it sits in a
    // scope it is not in, so the root is stated in the quiet line below instead.
    renderNav({ folderId: null });

    const links = crumbLinks();
    expect(links.map(link => link.textContent)).toEqual(["Library"]);

    const current = breadcrumb().querySelectorAll('[aria-current="page"]');
    expect(current.length).toBe(1);
    expect(current[0].textContent).toBe("Calibration cube");
    expect(separators()).toBe(1);

    const folder = within(metaLine()).getByRole("link", { name: "Unfiled" });
    expect(folder.getAttribute("href")).toBe("/library/unfiled");
  });

  it("states the kind, the size and the folder it sits in, in that order", () => {
    renderNav({ folderId: "7", kind: "3MF model", size: "5.2 MB" });

    const meta = metaLine();
    const text = meta.textContent ?? "";
    expect(text).toContain("3MF model");
    expect(text).toContain("5.2 MB");
    expect(text.indexOf("3MF model")).toBeLessThan(text.indexOf("5.2 MB"));

    const folder = within(meta).getByRole("link", { name: "Cubes" });
    expect(folder.getAttribute("href")).toBe("/library/folders/7");
    expect(text.indexOf("5.2 MB")).toBeLessThan(text.indexOf("Cubes"));
  });

  it("stops at Library for a folder the list does not carry", () => {
    renderNav({ folderId: "404" });

    expect(crumbLinks().map(link => link.textContent)).toEqual(["Library"]);
    expect(within(breadcrumb()).queryByRole("link", { name: "Cubes" })).toBeNull();
    // Nothing links to the id the row claims: an unknown folder is not a crumb.
    expect(breadcrumb().querySelector('a[href="/library/folders/404"]')).toBeNull();
    expect(separators()).toBe(1);
  });

  it("stops at Library while the folder list has not loaded", () => {
    renderNav({ folderId: "8", folders: [] });

    expect(crumbLinks().map(link => link.textContent)).toEqual(["Library"]);
    expect(separators()).toBe(1);
  });

  // Project → asset → All files: the entry this page was pushed from is recorded
  // in its own history state, so the step is the browser's and lands there.
  it("goes back through history when the page was reached from inside the app", async () => {
    window.history.replaceState(null, "", "/projects/abc");
    act(() => navigate("/asset/a1"));
    renderNav({ folderId: null });

    fireEvent.click(screen.getByRole("link", { name: "All files" }));

    await waitFor(() => expect(window.location.pathname).toBe("/projects/abc"));
  });

  // A cold deep link records nothing, so All files falls forward to /library.
  // It is NOT the row's own folder: that fallback was ticket Mf-bx23's subject,
  // and landing on a scope that renders its own trail is what makes it moot.
  it("falls forward to the Library on a cold deep link, never to the row's folder", () => {
    window.history.replaceState(null, "", "/asset/a1");
    const back = vi.spyOn(window.history, "back");
    renderNav({ folderId: "7" });

    fireEvent.click(screen.getByRole("link", { name: "All files" }));

    expect(window.location.pathname).toBe("/library");
    expect(window.location.pathname).not.toBe("/library/folders/7");
    expect(back).not.toHaveBeenCalled();
  });

  it("falls forward to the Library for an unfiled row on a cold deep link", () => {
    window.history.replaceState(null, "", "/asset/a1");
    const back = vi.spyOn(window.history, "back");
    renderNav({ folderId: null });

    fireEvent.click(screen.getByRole("link", { name: "All files" }));

    expect(window.location.pathname).toBe("/library");
    expect(back).not.toHaveBeenCalled();
  });

  it("leaves a modified click on All files to the browser", () => {
    // A cmd/ctrl click opens a new tab and is not ours to turn into a history
    // move: an un-prevented click is the proof (jsdom cannot follow the link,
    // which is why the path and the history length are unchanged).
    window.history.replaceState(null, "", "/asset/a1");
    renderNav({ folderId: "7" });
    const link = screen.getByRole("link", { name: "All files" });
    const before = window.history.length;

    const click = createEvent.click(link, { metaKey: true });
    fireEvent(link, click);

    expect(click.defaultPrevented).toBe(false);
    expect(window.location.pathname).toBe("/asset/a1");
    expect(window.history.length).toBe(before);
  });

  it("lands focus on the page heading when it mounts, never on a back control", () => {
    renderNav({ folderId: null });

    // The route-change focus contract is the heading's (`primitives/PageHeader`).
    // Before phase 2c this component focused its own Back control, which took a
    // keyboard user straight off the title of the page they had just opened.
    const heading = document.querySelector("[data-page-heading]");
    expect(heading).not.toBeNull();
    expect(heading!.textContent).toBe("Calibration cube");
    expect(document.activeElement).toBe(heading);
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    expect(screen.getByRole("link", { name: "All files" })).toBeTruthy();
  });

  it("states the name once, as the only h1 on the page", () => {
    // Two headings for one row is how a reader loses which one the trail's last
    // crumb and the title row are; there is one, and it is the name.
    renderNav({ folderId: "8" });

    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent).toBe("Calibration cube");
  });

  it("lays the title row's commands out in .page-actions", () => {
    // The page owns the commands (`AssetHeaderActions`); this component only
    // places them, and the placement is the title row's action slot - not the
    // meta line, the trail or a second row below the preview.
    renderNav({ actions: <button type="button">Download</button> });

    const action = screen.getByRole("button", { name: "Download" });
    expect(action.closest(".page-actions")).not.toBeNull();
  });
});
