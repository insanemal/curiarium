// @vitest-environment jsdom
//
// The asset page's breadcrumb and its Back button: where the page sits in the
// library, and the one gesture that leaves it. The history here is the REAL
// store (`lib/navigation`), not a mock: the point of the suite is that the
// crumb hrefs, the recorded origin and the browser's own Back agree.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

/** The breadcrumb itself, which is the only `<nav>` this component renders. */
function breadcrumb(): HTMLElement {
  return screen.getByRole("navigation", { name: "Breadcrumb" });
}

function crumbLinks(): HTMLAnchorElement[] {
  return within(breadcrumb()).getAllByRole("link") as HTMLAnchorElement[];
}

/** Every `/` between crumbs. One fewer than the crumbs, never more. */
function separators(): number {
  return breadcrumb().querySelectorAll('[aria-hidden="true"]').length;
}

describe("AssetNav", () => {
  it("trails Library → every ancestor → the name, with one separator between", () => {
    render(<AssetNav name="Calibration cube" filename="calibration_cube.stl" size="2.1 MB" folderId="8" folders={FOLDERS} />);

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

  it("names Unfiled for a row at the library root", () => {
    render(<AssetNav name="Calibration cube" filename="calibration_cube.stl" size="2.1 MB" folderId={null} folders={FOLDERS} />);

    const links = crumbLinks();
    expect(links.map(link => link.textContent)).toEqual(["Library", "Unfiled"]);
    expect(links[1].getAttribute("href")).toBe("/library/unfiled");

    const current = breadcrumb().querySelectorAll('[aria-current="page"]');
    expect(current.length).toBe(1);
    expect(current[0].textContent).toBe("Calibration cube");
    expect(separators()).toBe(2);
  });

  it("stops at Library for a folder the list does not carry", () => {
    render(<AssetNav name="Calibration cube" filename="calibration_cube.stl" size="2.1 MB" folderId="404" folders={FOLDERS} />);

    expect(crumbLinks().map(link => link.textContent)).toEqual(["Library"]);
    expect(within(breadcrumb()).queryByRole("link", { name: "Cubes" })).toBeNull();
    // Nothing links to the id the row claims: an unknown folder is not a crumb.
    expect(breadcrumb().querySelector('a[href="/library/folders/404"]')).toBeNull();
    expect(separators()).toBe(1);
  });

  it("stops at Library while the folder list has not loaded", () => {
    render(<AssetNav name="Calibration cube" filename="calibration_cube.stl" size="2.1 MB" folderId="8" folders={[]} />);

    expect(crumbLinks().map(link => link.textContent)).toEqual(["Library"]);
    expect(separators()).toBe(1);
  });

  // Project → asset → Back: the entry this page was pushed from is recorded in
  // its own history state, so Back is the browser's step and lands there.
  it("goes back through history when the page was reached from inside the app", async () => {
    window.history.replaceState(null, "", "/projects/abc");
    act(() => navigate("/asset/a1"));
    render(<AssetNav name="Calibration cube" filename="calibration_cube.stl" size="2.1 MB" folderId={null} folders={FOLDERS} />);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    await waitFor(() => expect(window.location.pathname).toBe("/projects/abc"));
  });

  // A cold deep link records nothing, so Back falls forward to the folder.
  it("falls back to the folder on a cold deep link", () => {
    window.history.replaceState(null, "", "/asset/a1");
    const back = vi.spyOn(window.history, "back");
    render(<AssetNav name="Calibration cube" filename="calibration_cube.stl" size="2.1 MB" folderId="7" folders={FOLDERS} />);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(window.location.pathname).toBe("/library/folders/7");
    expect(back).not.toHaveBeenCalled();
  });

  it("falls back to the library for an unfiled row on a cold deep link", () => {
    window.history.replaceState(null, "", "/asset/a1");
    const back = vi.spyOn(window.history, "back");
    render(<AssetNav name="Calibration cube" filename="calibration_cube.stl" size="2.1 MB" folderId={null} folders={FOLDERS} />);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(window.location.pathname).toBe("/library");
    expect(back).not.toHaveBeenCalled();
  });

  it("lands focus on the page heading when it mounts, never on Back", () => {
    render(<AssetNav name="Calibration cube" filename="calibration_cube.stl" size="2.1 MB" folderId={null} folders={FOLDERS} />);

    // The route-change focus contract is the heading's (`primitives/PageHeader`).
    // Before phase 2c this component focused Back, which took a keyboard user
    // straight off the title of the page they had just opened.
    const heading = document.querySelector("[data-page-heading]");
    expect(heading).not.toBeNull();
    expect(heading!.textContent).toBe("Calibration cube");
    expect(document.activeElement).toBe(heading);
    expect(document.activeElement).not.toBe(screen.getByRole("button", { name: "Back" }));
  });
});
