// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { Folder } from "../lib/api";
import FolderBreadcrumbs, { FolderTiles } from "./FolderNav";

const folders: Folder[] = [
  { id: "parts", name: "Parts", tags: [], storage_path: "Parts" },
  { id: "clamps", name: "Clamps", tags: [], parent_id: "parts", storage_path: "Parts/Clamps" },
  { id: "brackets", name: "Brackets", tags: [], parent_id: "parts", storage_path: "Parts/Brackets" },
  {
    id: "corners",
    name: "Corners",
    tags: [],
    parent_id: "brackets",
    storage_path: "Parts/Brackets/Corners",
  },
  { id: "elsewhere", name: "Elsewhere", tags: [], storage_path: "Elsewhere" },
];

function currentCrumb(nav: HTMLElement): HTMLElement {
  const crumb = nav.querySelector<HTMLElement>('[aria-current="page"]');
  if (!crumb) throw new Error("current crumb not rendered");
  return crumb;
}

function folderTiles(): HTMLElement {
  const section = document.querySelector<HTMLElement>("[data-folder-tiles]");
  if (!section) throw new Error("folder tiles not rendered");
  return section;
}

afterEach(cleanup);

describe("FolderBreadcrumbs", () => {
  it("names the library root as the page, with no self-link to go nowhere", () => {
    render(<FolderBreadcrumbs folders={folders} folderId={null} />);

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(nav.textContent).toBe("Library");
    const current = currentCrumb(nav);
    expect(current.tagName).toBe("SPAN");
    expect(current.textContent).toBe("Library");
    // The index destination is the page: a link there would be a tab stop that
    // goes nowhere, so the trail offers neither a link nor a button.
    expect(within(nav).queryAllByRole("link")).toEqual([]);
    expect(within(nav).queryAllByRole("button")).toEqual([]);
  });

  it("says what each scope contains, in a note outside the nav landmark", () => {
    render(<FolderBreadcrumbs folders={folders} folderId={null} />);

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    const note = document.querySelector<HTMLElement>("[data-scope-note]");
    expect(note?.textContent).toBe("Every file in the library, in every folder.");
    // The nav is a link landmark: the prose must not live inside it.
    expect(nav.querySelector("[data-scope-note]")).toBeNull();
    expect(nav.nextElementSibling).toBe(note);
  });

  it("names Unfiled as the page and offers Library as the way back", () => {
    render(<FolderBreadcrumbs folders={folders} folderId={null} unfiled />);

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    const links = within(nav).getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["Library"]);
    expect(links[0].getAttribute("href")).toBe("/library");
    const current = currentCrumb(nav);
    expect(current.tagName).toBe("SPAN");
    expect(current.textContent).toBe("Unfiled");
    expect(current.getAttribute("href")).toBeNull();
    expect(within(nav).queryAllByRole("button")).toEqual([]);
    expect(document.querySelector("[data-scope-note]")?.textContent).toBe(
      "Files at the library root: no folder owns them.",
    );
  });

  it("hides the trail while a selected folder's path cannot be resolved", () => {
    render(<FolderBreadcrumbs folders={folders} folderId="ghost" />);
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(document.querySelector("[data-scope-note]")).toBeNull();
  });

  it("lists every ancestor in root → current order with aria-current on the page crumb", () => {
    render(<FolderBreadcrumbs folders={folders} folderId="corners" />);

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    const links = within(nav).getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["Library", "Parts", "Brackets"]);
    expect(links.map(link => link.getAttribute("href"))).toEqual([
      "/library",
      "/library/folders/parts",
      "/library/folders/brackets",
    ]);
    // Only the page names itself: an ancestor is a destination, never the
    // current one.
    for (const link of links) expect(link.getAttribute("aria-current")).toBeNull();

    const current = currentCrumb(nav);
    expect(current.tagName).toBe("SPAN");
    expect(current.textContent).toBe("Corners");
    expect(current.getAttribute("href")).toBeNull();
    expect(within(nav).queryAllByRole("button")).toEqual([]);
    expect(document.querySelector("[data-scope-note]")?.textContent).toBe(
      "Direct contents of Corners. Subfolders are tiles, not included here.",
    );
  });

  it("titles each linked crumb with the full path up to it", () => {
    render(<FolderBreadcrumbs folders={folders} folderId="corners" />);

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(nav).getByRole("link", { name: "Parts" }).getAttribute("title")).toBe("Parts");
    expect(within(nav).getByRole("link", { name: "Brackets" }).getAttribute("title")).toBe(
      "Parts / Brackets",
    );
    // The page crumb is not a link, and only links carry the tooltip, so the
    // disambiguating titles live on the ancestors.
    expect(currentCrumb(nav).hasAttribute("title")).toBe(false);
  });

  it("renders every crumb but the last as a link, and the page itself as a plain span", () => {
    render(<FolderBreadcrumbs folders={folders} folderId="corners" />);

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    // The separators are aria-hidden, so what is left is the trail itself.
    const crumbs = Array.from(nav.children).filter(child => !child.hasAttribute("aria-hidden"));
    expect(crumbs).toHaveLength(4);
    expect(crumbs.slice(0, -1).map(crumb => crumb.tagName)).toEqual(["A", "A", "A"]);
    expect(crumbs[crumbs.length - 1].tagName).toBe("SPAN");
    expect(crumbs[crumbs.length - 1].getAttribute("aria-current")).toBe("page");
  });
});

describe("FolderTiles", () => {
  it("renders nothing at the root or for a leaf folder", () => {
    const root = render(
      <FolderTiles folders={folders} folderId={null} onNavigate={vi.fn()} />,
    );
    expect(root.container.querySelector("[data-folder-tiles]")).toBeNull();
    root.unmount();

    const leaf = render(
      <FolderTiles folders={folders} folderId="clamps" onNavigate={vi.fn()} />,
    );
    expect(leaf.container.querySelector("[data-folder-tiles]")).toBeNull();
  });

  it("shows exactly the direct children of the open folder", () => {
    render(<FolderTiles folders={folders} folderId="parts" onNavigate={vi.fn()} />);

    const tiles = within(folderTiles());
    expect(tiles.getByRole("heading", { name: "Subfolders" })).toBeTruthy();
    expect(
      tiles.getAllByRole("button").map(button => button.getAttribute("data-folder-tile")),
    ).toEqual(["brackets", "clamps"]);
    expect(tiles.getByRole("button", { name: /Brackets/ })).toBeTruthy();
    // Only Brackets itself has a child in the fixture.
    expect(tiles.getByRole("button", { name: /1 subfolder/ })).toBeTruthy();
    expect(tiles.queryByRole("button", { name: /Corners/ })).toBeNull();
    expect(tiles.queryByRole("button", { name: /Elsewhere/ })).toBeNull();
  });

  it("navigates on click, Enter and Space", () => {
    const onNavigate = vi.fn();
    render(<FolderTiles folders={folders} folderId="parts" onNavigate={onNavigate} />);

    fireEvent.click(screen.getByRole("button", { name: /Brackets/ }));
    expect(onNavigate).toHaveBeenLastCalledWith("brackets");

    const clamps = screen.getByRole("button", { name: /Clamps/ });
    fireEvent.keyDown(clamps, { key: "Enter" });
    expect(onNavigate).toHaveBeenLastCalledWith("clamps");

    onNavigate.mockClear();
    fireEvent.keyDown(clamps, { key: " " });
    expect(onNavigate).toHaveBeenLastCalledWith("clamps");

    // Unrelated keys must not navigate.
    onNavigate.mockClear();
    fireEvent.keyDown(clamps, { key: "a" });
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("flags a subfolder that is not linked to a directory", () => {
    // A migrated legacy row keeps a NULL storage path - and the API may hand
    // the empty string - because its assets cannot be pinned to one directory.
    const mixed: Folder[] = [
      { id: "parts", name: "Parts", tags: [], storage_path: "Parts" },
      { id: "clamps", name: "Clamps", tags: [], parent_id: "parts", storage_path: "Parts/Clamps" },
      { id: "legacy", name: "Legacy", tags: [], parent_id: "parts", storage_path: null },
      { id: "blank", name: "Blank", tags: [], parent_id: "parts", storage_path: "" },
    ];

    render(<FolderTiles folders={mixed} folderId="parts" onNavigate={vi.fn()} />);

    const tiles = within(folderTiles());

    function expectNoDirectory(tile: HTMLElement) {
      expect(tile.getAttribute("data-folder-tile-no-directory")).toBe("true");
      expect(tile.getAttribute("title")).toBe(
        "No directory on disk - files are grouped by metadata only",
      );
      const contents = within(tile);
      expect(contents.getByText("No directory")).toBeTruthy();
      // The note is screen-reader text, not a tooltip-only hint.
      expect(contents.getByText(/files are grouped by metadata only/)).toBeTruthy();
    }

    expectNoDirectory(tiles.getByRole("button", { name: /Legacy/ }));
    expectNoDirectory(tiles.getByRole("button", { name: /Blank/ }));

    // A linked child carries neither the attribute nor the badge.
    const linked = tiles.getByRole("button", { name: /Clamps/ });
    expect(linked.hasAttribute("data-folder-tile-no-directory")).toBe(false);
    expect(linked.getAttribute("title")).toBeNull();
    expect(within(linked).queryByText("No directory")).toBeNull();
  });
});
