// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { Folder } from "../lib/api";
import FolderBreadcrumbs from "./FolderNav";
import SubfolderRow from "./asset-grid/SubfolderRow";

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

function subfolderRow(): HTMLElement {
  const row = document.querySelector<HTMLElement>("[data-subfolder-row]");
  if (!row) throw new Error("subfolder row not rendered");
  return row;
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

  it("keeps the trail to crumbs only: the scope note belongs to the page header", () => {
    // 3b moved the one sentence about what a scope contains into the Library
    // page header's meta line, beside the count it describes. The trail is a
    // link landmark, so prose must not live inside it either - and it must not
    // be duplicated outside it.
    render(<FolderBreadcrumbs folders={folders} folderId={null} />);

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(nav.querySelector("[data-scope-note]")).toBeNull();
    expect(document.querySelector("[data-scope-note]")).toBeNull();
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
  });

  it("hides the trail while a selected folder's path cannot be resolved", () => {
    render(<FolderBreadcrumbs folders={folders} folderId="ghost" />);
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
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

describe("SubfolderRow", () => {
  it("renders nothing at the library root or for a leaf folder", () => {
    const root = render(<SubfolderRow folders={folders} folderId={null} />);
    expect(root.container.querySelector("[data-subfolder-row]")).toBeNull();
    root.unmount();

    const leaf = render(<SubfolderRow folders={folders} folderId="clamps" />);
    expect(leaf.container.querySelector("[data-subfolder-row]")).toBeNull();
  });

  it("collapses every direct child into ONE group row, with its count", () => {
    render(<SubfolderRow folders={folders} folderId="parts" />);

    const row = within(subfolderRow());
    const head = row.getByRole("button", { name: /^Subfolders/ });
    expect(head.getAttribute("aria-expanded")).toBe("false");
    // The count is announced with its noun, and the preview names the first
    // few so the row is informative while closed.
    expect(row.getByLabelText("2 subfolders")).toBeTruthy();
    expect(row.getByText(/Brackets, Clamps/)).toBeTruthy();
    // A closed row offers no folder links: that is what collapsing means.
    expect(row.queryAllByRole("link")).toEqual([]);
  });

  it("expands to exactly the direct children as links", () => {
    render(<SubfolderRow folders={folders} folderId="parts" />);

    fireEvent.click(screen.getByRole("button", { name: /^Subfolders/ }));

    const row = within(subfolderRow());
    expect(screen.getByRole("button", { name: /^Subfolders/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(row.getAllByRole("link").map(link => link.textContent)).toEqual(["Brackets", "Clamps"]);
    expect(
      within(subfolderRow())
        .getAllByRole("link")
        .map(link => link.getAttribute("href")),
    ).toEqual(["/library/folders/brackets", "/library/folders/clamps"]);
    // No grandchild and nothing from another branch.
    expect(row.queryByRole("link", { name: "Corners" })).toBeNull();
    expect(row.queryByRole("link", { name: "Elsewhere" })).toBeNull();
  });

  it("says so in text when a subfolder is not linked to a directory", () => {
    // A migrated legacy row keeps a NULL storage path - and the API may hand the
    // empty string - because its assets cannot be pinned to one directory.
    const mixed: Folder[] = [
      { id: "parts", name: "Parts", tags: [], storage_path: "Parts" },
      { id: "clamps", name: "Clamps", tags: [], parent_id: "parts", storage_path: "Parts/Clamps" },
      { id: "legacy", name: "Legacy", tags: [], parent_id: "parts", storage_path: null },
      { id: "blank", name: "Blank", tags: [], parent_id: "parts", storage_path: "" },
    ];

    render(<SubfolderRow folders={mixed} folderId="parts" />);
    fireEvent.click(screen.getByRole("button", { name: /^Subfolders/ }));

    const items = Array.from(
      subfolderRow().querySelectorAll<HTMLElement>("[data-subfolder-item]"),
    );
    const byId = new Map(items.map(item => [item.getAttribute("data-subfolder-item"), item]));

    for (const id of ["legacy", "blank"]) {
      // The note is text, not a tooltip-only hint.
      expect(byId.get(id)?.textContent).toContain("No directory on disk");
      // And it carries the class the stylesheet can colour: the rule that used
      // to style it was scoped to `.subfolder-row-head`, so the note rendered
      // at full `--mv-text` (3b shipped that).
      const note = Array.from(byId.get(id)?.querySelectorAll<HTMLElement>("span") ?? []).find(
        element => element.textContent?.includes("No directory on disk"),
      );
      expect(note?.className).toBe("text-subtle");
    }
    expect(byId.get("clamps")?.textContent).toBe("Clamps");
  });
});
