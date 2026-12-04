// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";

import type { Asset } from "../../lib/api";
import type { ProjectGroupNode } from "../../lib/api/projects";
import type { ProjectGroupTree } from "../../lib/projectGroups";
import { pendingRowsOf, type PendingRow } from "./projectPageCounts";
import ProjectTreePane, { attributionOf } from "./ProjectTreePane";

/**
 * The Stagetop fixture, with the numbers the screen has to agree on.
 *
 * - 60 files are in the project, in two top-level groups: Wave One 45
 *   (Accessories 5, Core 3, Legs 5, PlayTiles 23 with five children, Rails 9)
 *   and Wave 1.5 15;
 * - the plan's pending rows are eight named groups plus twelve loose files, in
 *   the plan's own order, with the loose bucket last.
 */
const ROOT = "import/Stagetop";

function at(path: string, name: string, children: ProjectGroupNode[] = []): ProjectGroupNode {
  return {
    name,
    path,
    models: 0,
    members: 0,
    foreign: false,
    separable: false,
    truncated: false,
    children,
  };
}

const WAVE_ONE = "StageTop Wave One - Personal Use";

const STAGETOP_TREE: ProjectGroupTree = {
  root: ROOT,
  groups: [
    at(WAVE_ONE, WAVE_ONE, [
      at(`${WAVE_ONE}/Accessories`, "Accessories"),
      at(`${WAVE_ONE}/Core`, "Core"),
      at(`${WAVE_ONE}/Legs`, "Legs"),
      at(`${WAVE_ONE}/PlayTiles`, "PlayTiles", [
        at(`${WAVE_ONE}/PlayTiles/1x1`, "1x1"),
        at(`${WAVE_ONE}/PlayTiles/2x2`, "2x2"),
        at(`${WAVE_ONE}/PlayTiles/4x4`, "4x4"),
        at(`${WAVE_ONE}/PlayTiles/Blank`, "Blank"),
        at(`${WAVE_ONE}/PlayTiles/Accessory`, "Accessory"),
      ]),
      at(`${WAVE_ONE}/Rails`, "Rails"),
    ]),
    at("Wave 1.5", "Wave 1.5"),
  ],
  root_members: 0,
  truncated: false,
};

/** Own-member counts per declared node path, exactly as the attribution reports. */
const OWN: Record<string, number> = {
  [WAVE_ONE]: 0,
  [`${WAVE_ONE}/Accessories`]: 5,
  [`${WAVE_ONE}/Core`]: 3,
  [`${WAVE_ONE}/Legs`]: 5,
  [`${WAVE_ONE}/PlayTiles`]: 0,
  [`${WAVE_ONE}/PlayTiles/1x1`]: 4,
  [`${WAVE_ONE}/PlayTiles/2x2`]: 4,
  [`${WAVE_ONE}/PlayTiles/4x4`]: 3,
  [`${WAVE_ONE}/PlayTiles/Blank`]: 8,
  [`${WAVE_ONE}/PlayTiles/Accessory`]: 4,
  [`${WAVE_ONE}/Rails`]: 9,
  "Wave 1.5": 15,
};

/** The plan's 171 files: eight named groups plus the `""` loose bucket. */
const PLAN_GROUPS = [
  { name: "Community Wave", members: 20, models: 20 },
  { name: "PRUSA USERS ONLY", members: 9, models: 9 },
  { name: "StageTop 2 Ready Pack", members: 4, models: 4 },
  { name: WAVE_ONE, members: 11, models: 11 },
  { name: "Wave 2", members: 20, models: 20 },
  { name: "Wave 3", members: 32, models: 32 },
  { name: "Wave 3.5", members: 32, models: 32 },
  { name: "Wave 4", members: 31, models: 31 },
  { name: "", members: 12, models: 12 },
];

/** One member per file: a storage path under the folder is the whole input. */
function makeMembers(): Asset[] {
  const rows: Asset[] = [];
  let index = 0;
  for (const [path, count] of Object.entries(OWN)) {
    for (let n = 0; n < count; n += 1) {
      index += 1;
      rows.push({
        id: `asset-${index}`,
        name: `Part ${index}`,
        filename: `part-${index}.stl`,
        mime: "model/stl",
        size: 1024,
        tags: [],
        url: `/assets/asset-${index}/file`,
        thumb_url: null,
        supporting_file_count: 0,
        storage_path: `${ROOT}/${path}/part-${n}.stl`,
      });
    }
  }
  return rows;
}

const MEMBERS = makeMembers();
const ATTRIBUTION = attributionOf(STAGETOP_TREE, MEMBERS);
const PENDING_ROWS = pendingRowsOf(PLAN_GROUPS);

type Props = ComponentProps<typeof ProjectTreePane>;

function treeProps(overrides: Partial<Props> = {}): Props {
  return {
    tree: STAGETOP_TREE,
    attribution: ATTRIBUTION,
    pendingRows: PENDING_ROWS,
    projectAssetCount: 60,
    selected: "",
    onSelect: vi.fn(),
    ...overrides,
  };
}

function renderTree(overrides: Partial<Props> = {}) {
  return render(<ProjectTreePane {...treeProps(overrides)} />);
}

/** One row's descriptor, in the tree's own vocabulary. */
function describeRow(row: Element): string {
  if (row.hasAttribute("data-tree-divider")) return `DIVIDER ${row.textContent ?? ""}`;
  const key = row.getAttribute("data-group-row") ?? "";
  const label = row.querySelector(".trunc")?.textContent ?? "";
  if (key === "root") {
    return `ROOT ${row.querySelector("[data-group-count]")?.textContent ?? ""}`;
  }
  if (row.hasAttribute("data-group-header")) {
    return `NODE ${label} ${row.querySelector("[data-group-count]")?.textContent ?? ""}`;
  }
  return `PENDING ${label} ${row.querySelector("[data-pending-count]")?.textContent ?? ""}`;
}

function rowOrder(): string[] {
  const tree = document.querySelector("[data-group-tree]");
  if (!tree) throw new Error("no tree");
  return Array.from(tree.children).map(describeRow);
}

afterEach(() => {
  cleanup();
});

describe("ProjectTreePane rows (AC-5)", () => {
  it("renders the seven row kinds in the order the pane promises", () => {
    renderTree();

    // Every node starts collapsed: the top level is the answer to "what is in
    // this project", so the first walk states only the top-level nodes.
    expect(rowOrder()).toEqual([
      "ROOT 60",
      "DIVIDER IN THIS PROJECT",
      `NODE ${WAVE_ONE} 45`,
      "NODE Wave 1.5 15",
      "DIVIDER IN THE FOLDER, NOT IN THE PROJECT",
      "PENDING Community Wave +20",
      "PENDING PRUSA USERS ONLY +9",
      "PENDING StageTop 2 Ready Pack +4",
      `PENDING ${WAVE_ONE} +11`,
      "PENDING Wave 2 +20",
      "PENDING Wave 3 +32",
      "PENDING Wave 3.5 +32",
      "PENDING Wave 4 +31",
      "PENDING Loose files +12",
    ]);

    // Expanding a node adds its children directly under it, and moves nothing
    // else: the sections and the pending rows keep their order.
    const waveOne = document.querySelector(
      `[data-group-row="node:${WAVE_ONE}"]`,
    ) as HTMLElement;
    fireEvent.click(waveOne);

    expect(rowOrder()).toEqual([
      "ROOT 60",
      "DIVIDER IN THIS PROJECT",
      `NODE ${WAVE_ONE} 45`,
      "NODE Accessories 5",
      "NODE Core 3",
      "NODE Legs 5",
      "NODE PlayTiles 23",
      "NODE Rails 9",
      "NODE Wave 1.5 15",
      "DIVIDER IN THE FOLDER, NOT IN THE PROJECT",
      "PENDING Community Wave +20",
      "PENDING PRUSA USERS ONLY +9",
      "PENDING StageTop 2 Ready Pack +4",
      `PENDING ${WAVE_ONE} +11`,
      "PENDING Wave 2 +20",
      "PENDING Wave 3 +32",
      "PENDING Wave 3.5 +32",
      "PENDING Wave 4 +31",
      "PENDING Loose files +12",
    ]);
  });

  it("sums the in-project node counts to the project's own total", () => {
    renderTree();

    const countOf = (path: string): number => {
      const row = document.querySelector(`[data-group-header="${path}"]`);
      if (!row) throw new Error(`no row for ${path}`);
      return Number(row.querySelector("[data-group-count]")?.textContent);
    };

    // 45 + 15 = 60: the two top-level nodes account for every file, because the
    // counts come from the same attribution the file pane uses.
    expect(countOf(WAVE_ONE)).toBe(45);
    expect(countOf("Wave 1.5")).toBe(15);
    expect(countOf(WAVE_ONE) + countOf("Wave 1.5")).toBe(60);
  });

  it("renders +n for pending groups and never +0", () => {
    const withEmpty = [
      ...PLAN_GROUPS,
      { name: "Empty Wing", members: 0, models: 0 },
    ];
    renderTree({ pendingRows: pendingRowsOf(withEmpty) });

    const counts = Array.from(document.querySelectorAll("[data-pending-count]")).map(
      element => element.textContent,
    );
    expect(counts.length).toBeGreaterThan(0);
    expect(counts).not.toContain("+0");
    expect(counts.every(text => /^\+\d+$/.test(text ?? ""))).toBe(true);
    // A group with nothing pending is no row at all, not a zero row.
    expect(screen.queryByText("Empty Wing")).toBeNull();
  });

  it("selects a node's path, and the root row selects the whole project", () => {
    const onSelect = vi.fn();
    renderTree({ onSelect });

    fireEvent.click(screen.getByRole("treeitem", { name: /Wave 1\.5/ }));
    expect(onSelect).toHaveBeenCalledWith("Wave 1.5");

    fireEvent.click(screen.getByRole("treeitem", { name: /All files in project/ }));
    expect(onSelect).toHaveBeenCalledWith("");
  });

  it("states how many members the short listing actually loaded", () => {
    renderTree({
      attribution: attributionOf(STAGETOP_TREE, MEMBERS.slice(0, 40)),
      projectAssetCount: 60,
    });

    const note = document.querySelector("[data-tree-note]");
    expect(note?.textContent).toBe("40 of 60 loaded");
  });

  it("says nothing about loading when the page holds every member", () => {
    renderTree();
    expect(document.querySelector("[data-tree-note]")).toBeNull();
  });

  it("returns null for a one-group folder", () => {
    const oneGroup: ProjectGroupTree = {
      root: ROOT,
      groups: [at("Pack", "Pack")],
      root_members: 0,
      truncated: false,
    };
    const view = render(
      <ProjectTreePane
        tree={oneGroup}
        attribution={attributionOf(oneGroup, [])}
        pendingRows={[]}
        projectAssetCount={0}
        selected=""
        onSelect={vi.fn()}
      />,
    );

    expect(view.container.firstChild).toBeNull();
    expect(document.querySelector("[data-project-tree]")).toBeNull();
  });

  it("returns null for a tree the server could not measure", () => {
    const view = renderTree({ tree: null, attribution: attributionOf(null, MEMBERS) });
    expect(view.container.firstChild).toBeNull();
  });

  it("marks the pending rows disabled and keeps them out of the tab stop", () => {
    renderTree();

    const pending = document.querySelector(
      "[data-group-row^='pending:']",
    ) as HTMLElement;
    expect(pending.getAttribute("aria-disabled")).toBe("true");
    expect(pending.getAttribute("tabindex")).toBe("-1");
    // The plan's count is `+n`, in a different shape from the project's own.
    expect(
      within(pending).getByText(/^\+\d+$/).getAttribute("data-pending-count"),
    ).toBe("true");
  });

  it("does not render the pending section when the plan has no rows", () => {
    renderTree({ pendingRows: [] as PendingRow[] });

    expect(document.querySelector("[data-tree-divider]")?.textContent).toBe(
      "IN THIS PROJECT",
    );
    expect(document.querySelectorAll("[data-tree-divider]").length).toBe(1);
    expect(document.querySelectorAll("[data-pending-count]").length).toBe(0);
  });
});
