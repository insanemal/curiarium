// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { Project } from "../../lib/api";
import { formatBytes, formatDate } from "../../lib/format";
import indexCss from "../../index.css?raw";
import type { VirtualRowsResult } from "../useVirtualRows";
import ProjectsTable from "./ProjectsTable";
import type { ProjectSort, ProjectSortKey } from "./projectsIndex";

/**
 * The text inside the `@media (max-width: <width>px)` block, by brace match: a
 * slice of that block only, so a rule in a differently-numbered block cannot
 * satisfy an assertion aimed at this one.
 */
function mediaBlock(css: string, width: number): string {
  const match = Array.from(css.matchAll(/@media\s*\(max-width:\s*(\d+)px\)/g)).find(
    candidate => Number(candidate[1]) === width,
  );
  if (match === undefined || match.index === undefined) {
    throw new Error(`no @media (max-width: ${width}px) block`);
  }
  const open = css.indexOf("{", match.index);
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === "{") depth += 1;
    else if (css[i] === "}") {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  throw new Error(`unterminated @media (max-width: ${width}px) block`);
}

// The grant minter is installed by importing the real `lib/api` barrel; this
// suite has no transport, so the one function the covers read is stubbed and a
// cover's `<img>` paints without a request.
vi.mock("../../lib/api", () => ({
  fileUrl: (rel: string) => rel,
}));

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: "A multi-part print",
    creator: "Ada",
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "local",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 3,
    metadata_json: {},
    total_size: 2048,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

/** The window the real virtualiser hands the table, flattened for a fixture. */
function windowFor(count: number): VirtualRowsResult {
  return {
    cols: 1,
    rowCount: count,
    startRow: 0,
    endRow: count - 1,
    gap: 0,
    topSpacer: 0,
    bottomSpacer: 0,
    setGridWrapRef: () => undefined,
    setRowRef: () => () => undefined,
  };
}

const projects: Project[] = [
  makeProject({ id: "p1", name: "Hydra" }),
  makeProject({ id: "p2", name: "Solo", creator: null, asset_count: 1, total_size: 0 }),
];

function renderTable({
  rows = projects,
  sort = { key: "name", dir: "asc" } as ProjectSort,
  onSortKey = vi.fn(),
  onOpenProject = vi.fn(),
  selected,
  onToggleSelect,
  selectable,
}: {
  rows?: Project[];
  sort?: ProjectSort;
  onSortKey?: (key: ProjectSortKey) => void;
  onOpenProject?: (id: string) => void;
  selected?: ReadonlySet<string>;
  onToggleSelect?: (id: string) => void;
  selectable?: ReadonlySet<string>;
} = {}) {
  render(
    <ProjectsTable
      virtual={windowFor(rows.length)}
      rows={rows}
      sort={sort}
      onSortKey={onSortKey}
      onOpenProject={onOpenProject}
      selected={selected}
      onToggleSelect={onToggleSelect}
      selectable={selectable}
    />,
  );
  return { onSortKey, onOpenProject };
}

afterEach(() => cleanup());

describe("ProjectsTable", () => {
  it("renders the shared table shell with the eight columns in order", () => {
    renderTable();

    expect(document.querySelector("[data-projects-table]")).not.toBeNull();
    const headers = screen
      .getAllByRole("columnheader")
      .map(header => (header.textContent ?? "").replace(/\s[↑↓]$/, ""));
    expect(headers).toEqual([
      "Name",
      "Files",
      "Size",
      "Creator",
      "Licence",
      "Systems",
      "Source",
      "Updated",
    ]);
  });

  it("makes Name, Files, Size and Updated sortable, and Licence and Source not", () => {
    renderTable();

    for (const label of ["Name", "Files", "Size", "Updated"]) {
      expect(screen.getByRole("button", { name: `Sort by ${label}` })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "Sort by Licence" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sort by Source" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sort by Creator" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Sort by Systems" })).toBeNull();
  });

  it("routes a header click through the one sort callback", () => {
    const { onSortKey } = renderTable();

    fireEvent.click(screen.getByRole("button", { name: "Sort by Size" }));
    expect(onSortKey).toHaveBeenCalledTimes(1);
    expect(onSortKey).toHaveBeenCalledWith("size" satisfies ProjectSortKey);
  });

  it("makes the name cell a real button carrying the row's contract", () => {
    const { onOpenProject } = renderTable();

    const name = screen.getByRole("button", { name: "Open project Hydra" });
    expect(name.getAttribute("data-project-card")).toBe("p1");
    expect(name.getAttribute("title")).toBe("Hydra");
    // The control IS the cell, so the thumb is inside it rather than beside it:
    // one thing to click, and the cover is part of what opens the project.
    expect(name.className).toBe("namecell");
    expect(name.querySelector(".rowthumb")).not.toBeNull();
    expect(name.querySelector(".n")?.textContent).toBe("Hydra");

    fireEvent.click(name);
    // The row's own click handler must not double-fire for a control's click.
    expect(onOpenProject).toHaveBeenCalledTimes(1);
    expect(onOpenProject).toHaveBeenCalledWith("p1");
  });

  it("puts the cover image inside the row's open control", () => {
    renderTable({ rows: [makeProject({ cover_thumb_url: "/thumb/p1.jpg" })] });

    const open = screen.getByRole("button", { name: "Open project Hydra" });
    expect(open.querySelector("img")).not.toBeNull();
  });

  it("opens the project when a non-control cell is clicked", () => {
    const { onOpenProject } = renderTable();

    const row = document.querySelector('[data-project-row="p2"]');
    if (!row) throw new Error("expected the Solo row");
    const creatorCell = within(row as HTMLElement).getAllByRole("cell")[3];
    fireEvent.click(creatorCell);

    expect(onOpenProject).toHaveBeenCalledTimes(1);
    expect(onOpenProject).toHaveBeenCalledWith("p2");
  });

  it("prints a known licence as a plain tag, never as the dashed unknown pill", () => {
    renderTable({ rows: [makeProject({ licence: "cc-sa" })] });

    const cell = document.querySelector('[data-project-row="p1"] td.fit:nth-of-type(5)');
    const tag = document.querySelector('[data-project-row="p1"] .tag');
    expect(tag?.textContent).toBe("CC BY-SA");
    expect(cell).not.toBeNull();
    // No chip, no dashed pill, and above all no "no licence recorded" mark.
    expect(document.querySelector("[data-project-row] [data-licence-unknown]")).toBeNull();
    expect(document.querySelector("[data-project-row] [data-licence-chip]")).toBeNull();
  });

  it("says Unknown in the muted tone when nothing is recorded", () => {
    renderTable({ rows: [makeProject({ licence: "n/a" })] });

    const unknown = document.querySelector('[data-project-row="p1"] .text-subtle');
    expect(unknown?.textContent).toBe("Unknown");
    expect(document.querySelector("[data-project-row] [data-licence-unknown]")).toBeNull();
    expect(document.querySelector("[data-project-row] .tag")).toBeNull();
  });

  it("puts one tag per system in the Systems cell, or the en dash for none", () => {
    renderTable({
      rows: [
        makeProject({ id: "p1", name: "Hydra", systems: ["DragonLock", "OpenForge"] }),
        makeProject({ id: "p2", name: "Solo", systems: [] }),
      ],
    });

    const row = document.querySelector('[data-project-row="p1"]') as HTMLElement;
    const cells = within(row).getAllByRole("cell");
    // Systems sits between Licence and Source, in the stored order.
    expect(cells[5].querySelectorAll(".tag").length).toBe(2);
    expect(Array.from(cells[5].querySelectorAll(".tag")).map(tag => tag.textContent)).toEqual([
      "DragonLock",
      "OpenForge",
    ]);
    expect(cells[6].textContent).toBe("–"); // source, absent
    expect(row.getAttribute("title")).toContain("DragonLock, OpenForge");

    const bare = document.querySelector('[data-project-row="p2"]') as HTMLElement;
    const bareCells = within(bare).getAllByRole("cell");
    // The ONE "holds none" string, by codepoint: never "", never "0".
    expect(bareCells[5].textContent).toBe("\u2013");
    expect(bareCells[5].textContent).not.toBe("");
    expect(bareCells[5].textContent).not.toBe("0");
    expect(bareCells[5].querySelector(".tag")).toBeNull();
    expect(bare.getAttribute("title")).toContain("\u2013");
  });

  it("states file count, size, creator, source and date in their own cells", () => {
    renderTable({
      rows: [
        makeProject({
          asset_count: 3,
          total_size: 2048,
          creator: "Ada",
          source_url: "https://www.printables.com/model/1",
        }),
      ],
    });

    const row = document.querySelector('[data-project-row="p1"]') as HTMLElement;
    const cells = within(row).getAllByRole("cell");
    expect(cells[1].textContent).toBe("3");
    expect(cells[2].textContent).toBe(formatBytes(2048));
    expect(cells[3].textContent).toBe("Ada");
    expect(cells[5].textContent).toBe("\u2013");
    expect(cells[6].textContent).toBe("Printables");
    expect(cells[7].textContent).toBe(formatDate("2026-01-02T00:00:00Z"));
  });

  it("uses an en dash where a fact is absent", () => {
    renderTable({ rows: [makeProject({ creator: null, source_url: null, updated_at: "" })] });

    const row = document.querySelector('[data-project-row="p1"]') as HTMLElement;
    const cells = within(row).getAllByRole("cell");
    expect(cells[3].textContent).toBe("–");
    expect(cells[5].textContent).toBe("–");
    expect(cells[6].textContent).toBe("–");
    expect(cells[7].textContent).toBe("–");
  });

  it("drops Creator and Source at 1024px and Licence at 768px", () => {
    const tablet = mediaBlock(indexCss, 1024);
    // jsdom never evaluates a media query, so the stylesheet's own blocks are the
    // only evidence these narrow hooks are live. Each class is asserted
    // individually because Creator and Source may share one grouped rule.
    expect(tablet).toMatch(/\.col-creator[^{}]*\{[^}]*display:\s*none/);
    expect(tablet).toMatch(/\.col-source[^{}]*\{[^}]*display:\s*none/);

    const phone = mediaBlock(indexCss, 768);
    expect(phone).toMatch(/\.col-licence[^{}]*\{[^}]*display:\s*none/);
    // Creator belongs to the 1024 block, so its absence here proves the pins
    // above landed in the right blocks rather than in any block at all.
    expect(phone).not.toMatch(/\.col-creator/);
  });

  it("offers one tick per row inside the Name cell when the host asks for selection", () => {
    const onToggleSelect = vi.fn();
    renderTable({ onToggleSelect });

    const boxes = screen.getAllByRole("checkbox");
    expect(boxes.map(box => box.getAttribute("aria-label"))).toEqual([
      "Select Hydra",
      "Select Solo",
    ]);
    // The tick sits BESIDE the name control, not inside it: the card's open
    // button stays one named control, and the tick is its own sibling.
    const row = document.querySelector('[data-project-row="p2"]') as HTMLElement;
    const nameCell = within(row).getAllByRole("cell")[0];
    const soloBox = within(row).getByRole("checkbox", { name: "Select Solo" });
    expect(nameCell.contains(soloBox)).toBe(true);
    expect(soloBox.getAttribute("data-project-select")).toBe("p2");
    expect(
      within(row).getByRole("button", { name: "Open project Solo" }).contains(soloBox),
    ).toBe(false);

    fireEvent.click(soloBox);
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
    expect(onToggleSelect).toHaveBeenCalledWith("p2");
  });

  it("offers no tick at all when the host gives no selection callback", () => {
    renderTable();

    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    expect(document.querySelector("[data-project-select]")).toBeNull();
  });

  it("withholds the tick from a project the host does not offer for selection", () => {
    renderTable({ onToggleSelect: vi.fn(), selectable: new Set(["p1"]) });

    expect(screen.getAllByRole("checkbox")).toHaveLength(1);
    expect(screen.getByRole("checkbox", { name: "Select Hydra" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Select Solo" })).toBeNull();
  });

  it("keeps the eight headers when a row is ticked", () => {
    const onToggleSelect = vi.fn();
    renderTable({ onToggleSelect });

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Hydra" }));

    const headers = screen
      .getAllByRole("columnheader")
      .map(header => (header.textContent ?? "").replace(/\s[↑↓]$/, ""));
    expect(headers).toHaveLength(8);
    expect(headers[0]).toBe("Name");
  });
});
