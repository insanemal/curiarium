// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { ProjectGroupNode } from "../../lib/api/projects";
import type { ProjectGroupTree as GroupTree } from "../../lib/projectGroups";
import type { PendingRow } from "../project-page/projectPageCounts";
import ProjectGroupTree, { ROOT_SELECTION, visibleRows } from "./ProjectGroupTree";

function node(seed: {
  name: string;
  path: string;
  /** The served subtree count: this node's own files plus everything under it. */
  members: number;
  children?: ProjectGroupNode[];
  foreign?: boolean;
  separable?: boolean;
}): ProjectGroupNode {
  return {
    name: seed.name,
    path: seed.path,
    models: seed.members,
    members: seed.members,
    foreign: seed.foreign ?? false,
    separable: seed.separable ?? false,
    truncated: false,
    children: seed.children ?? [],
  };
}

/**
 * Two waves: Wave One carries Core (which carries Bolts) and Accessories, Wave
 * Two is a leaf. The counts are SUBTREE counts, hand-built here exactly as
 * `subtreeCounts` would return them: Wave One reads 4 (its own 1 + Core's 2 +
 * Bolts' 1 + Accessories' 0) while its own declared bucket holds one.
 */
function treeFixture(): { tree: GroupTree; counts: Map<string, number> } {
  const groups: ProjectGroupNode[] = [
    node({
      name: "Wave One",
      path: "Wave One",
      members: 4,
      foreign: true,
      children: [
        node({
          name: "Core",
          path: "Wave One/Core",
          members: 3,
          children: [node({ name: "Bolts", path: "Wave One/Core/Bolts", members: 1 })],
        }),
        node({ name: "Accessories", path: "Wave One/Accessories", members: 0 }),
      ],
    }),
    node({
      name: "Wave Two",
      path: "Wave Two",
      members: 2,
      separable: true,
    }),
  ];

  const counts = new Map<string, number>([
    ["Wave One", 4],
    ["Wave One/Core", 3],
    ["Wave One/Core/Bolts", 1],
    ["Wave One/Accessories", 0],
    ["Wave Two", 2],
  ]);
  return { tree: { root: "/library/Stagetop", groups, root_members: 0, truncated: false }, counts };
}

const PENDING: readonly PendingRow[] = [
  { name: "Wave Three", members: 11, loose: false },
  { name: "Loose files", members: 3, loose: true },
];

type TreeProps = {
  tree: GroupTree;
  counts: ReadonlyMap<string, number>;
  projectAssetCount: number;
  loadedMembers: number;
  pendingRows: readonly PendingRow[];
  selected: string;
  onSelect: (selection: string) => void;
};

function renderTree(overrides: Partial<TreeProps> = {}) {
  const { tree, counts } = treeFixture();
  const onSelect = vi.fn();
  const view = render(
    <ProjectGroupTree
      tree={tree}
      counts={counts}
      projectAssetCount={60}
      loadedMembers={40}
      pendingRows={[]}
      selected={ROOT_SELECTION}
      onSelect={onSelect}
      {...overrides}
    />,
  );
  return { ...view, onSelect, tree, counts };
}

/** Every rendered tree row, in DOM (= keyboard) order. */
function rows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-group-row]"));
}

function rowFor(label: string): HTMLElement {
  const row = rows().find(element => element.querySelector("span.trunc")?.textContent === label);
  if (!row) throw new Error(`row ${label} is not rendered`);
  return row;
}

afterEach(cleanup);

describe("ProjectGroupTree structure", () => {
  it("renders the served node order under the root, with the served subtree count and the foreign and separable chips", () => {
    const { tree, counts } = renderTree();

    // One flat walk feeds the DOM and the keyboard, so the order is asserted
    // against the exported rows rather than against the markup alone.
    expect(
      visibleRows(tree, counts, new Set(), []).map(row => {
        if (row.kind === "root") return "root";
        if (row.kind === "divider") return row.label;
        if (row.kind === "node") return row.node.name;
        return `pending:${row.row.name}`;
      }),
    ).toEqual(["root", "IN THIS PROJECT", "Wave One", "Wave Two"]);

    const listed = rows().map(row => ({
      name: row.querySelector("span.trunc")?.textContent,
      count: row.querySelector("[data-group-count]")?.textContent,
    }));
    expect(listed).toEqual([
      { name: "All files in project", count: "60" },
      // Wave One reports 4 (everything under it), not the one file its own
      // bucket holds: the row count is the SUBTREE count.
      { name: "Wave One", count: "4" },
      { name: "Wave Two", count: "2" },
    ]);

    // Node rows carry their declared path; the root row carries none.
    expect(rowFor("Wave One").dataset.groupHeader).toBe("Wave One");
    expect(rowFor("All files in project").dataset.groupHeader).toBeUndefined();

    // The chips are text in the row, not controls of their own.
    expect(rowFor("Wave One").querySelector("[data-group-foreign]")?.textContent).toBe("foreign");
    expect(rowFor("Wave One").querySelector("[data-group-separable]")).toBeNull();
    expect(rowFor("Wave Two").querySelector("[data-group-separable]")?.textContent).toBe(
      "separable",
    );
    expect(rowFor("Wave Two").querySelector("[data-group-foreign]")).toBeNull();
  });

  it("starts collapsed: no child row is rendered and only parents claim aria-expanded", () => {
    renderTree();

    // Root, Wave One, Wave Two: Core and everything under it are hidden.
    expect(rows()).toHaveLength(3);
    expect(screen.queryByText("Core")).toBeNull();
    expect(document.querySelectorAll("[data-group-members]")).toHaveLength(0);

    expect(rowFor("Wave One").getAttribute("aria-expanded")).toBe("false");
    // A leaf has nothing to expand, so it does not claim the attribute at all.
    expect(rowFor("Wave Two").hasAttribute("aria-expanded")).toBe(false);
  });
});

describe("ProjectGroupTree selection", () => {
  it("clicking a row selects that node's path", () => {
    const { onSelect } = renderTree();

    fireEvent.click(rowFor("Wave Two"));

    expect(onSelect).toHaveBeenCalledWith("Wave Two");
  });

  it("clicking a node with children selects it and toggles aria-expanded", () => {
    const { onSelect } = renderTree();

    fireEvent.click(rowFor("Wave One"));
    expect(onSelect).toHaveBeenCalledWith("Wave One");
    expect(rowFor("Wave One").getAttribute("aria-expanded")).toBe("true");
    expect(rowFor("Core")).toBeTruthy();

    fireEvent.click(rowFor("Wave One"));
    expect(rowFor("Wave One").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Core")).toBeNull();
  });

  it("arrowing moves the roving tab stop but does not call onSelect", () => {
    const { onSelect } = renderTree();

    rowFor("All files in project").focus();
    fireEvent.keyDown(rowFor("All files in project"), { key: "ArrowDown" });

    expect(document.activeElement).toBe(rowFor("Wave One"));
    expect(rowFor("Wave One").tabIndex).toBe(0);
    expect(rowFor("All files in project").tabIndex).toBe(-1);
    // The selection is the table's scope: arrowing around must not refilter it.
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("the selected node carries aria-selected and is-current", () => {
    renderTree({ selected: "Wave Two" });

    expect(rowFor("Wave Two").getAttribute("aria-selected")).toBe("true");
    expect(rowFor("Wave Two").classList.contains("is-current")).toBe(true);
    expect(rowFor("Wave One").getAttribute("aria-selected")).toBe("false");
    expect(rowFor("Wave One").classList.contains("is-current")).toBe(false);
  });

  it("ROOT_SELECTION is the empty path and marks the whole-project row current", () => {
    expect(ROOT_SELECTION).toBe("");
    renderTree({ selected: ROOT_SELECTION });

    const root = rowFor("All files in project");
    expect(root.getAttribute("aria-selected")).toBe("true");
    expect(root.classList.contains("is-current")).toBe(true);
  });

  it("the root row states the project total and selects ROOT_SELECTION", () => {
    const { onSelect } = renderTree({ projectAssetCount: 60, loadedMembers: 40 });

    const root = rowFor("All files in project");
    expect(root.querySelector("[data-group-count]")?.textContent).toBe("60");
    // The listing is one page: the root names what it holds against the total.
    expect(root.querySelector("[data-tree-loaded-of]")?.textContent).toBe("40 loaded");

    fireEvent.click(root);
    expect(onSelect).toHaveBeenCalledWith(ROOT_SELECTION);
  });

  it("pending rows render +n, are aria-disabled and are skipped by the roving tab stop", () => {
    const { onSelect } = renderTree({ pendingRows: PENDING });

    const pendingRows = rows().filter(row => row.querySelector("[data-pending-count]") !== null);
    expect(pendingRows.map(row => row.querySelector("[data-pending-count]")?.textContent)).toEqual([
      "+11",
      "+3",
    ]);
    expect(screen.getByText("IN THE FOLDER, NOT IN THE PROJECT")).toBeTruthy();

    for (const row of pendingRows) {
      expect(row.getAttribute("aria-disabled")).toBe("true");
      expect(row.tabIndex).toBe(-1);
    }

    // A pending row is not a selection target.
    fireEvent.click(rowFor("Wave Three"));
    expect(onSelect).not.toHaveBeenCalled();

    // Arrowing never lands on one: End goes to the last SELECTABLE row...
    rowFor("All files in project").focus();
    fireEvent.keyDown(rowFor("All files in project"), { key: "End" });
    expect(document.activeElement).toBe(rowFor("Wave Two"));
    // ...and a downward move at the bottom clamps there instead of entering the
    // pending section.
    fireEvent.keyDown(rowFor("Wave Two"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(rowFor("Wave Two"));

    // No pending row ever holds the tab stop.
    for (const row of pendingRows) expect(row.tabIndex).not.toBe(0);
  });
});

describe("ProjectGroupTree keyboard", () => {
  it("the tree is one tab stop", () => {
    renderTree();

    const stops = rows().map(row => row.tabIndex);
    expect(stops.filter(value => value === 0)).toHaveLength(1);
    expect(stops.filter(value => value === -1)).toHaveLength(stops.length - 1);
    // The tab stop starts on the whole-project row.
    expect(rowFor("All files in project").tabIndex).toBe(0);
  });

  it("ArrowDown and ArrowUp move between rows and clamp at the ends", () => {
    renderTree();
    const first = rowFor("All files in project");
    const last = rowFor("Wave Two");
    first.focus();

    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rowFor("Wave One"));
    fireEvent.keyDown(rowFor("Wave One"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(last);
    // Clamped: the last row stays put instead of wrapping to the first.
    fireEvent.keyDown(last, { key: "ArrowDown" });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(last, { key: "ArrowUp" });
    expect(document.activeElement).toBe(rowFor("Wave One"));
    fireEvent.keyDown(rowFor("Wave One"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
  });

  it("ArrowRight expands then descends, ArrowLeft collapses then ascends", () => {
    renderTree();
    const waveOne = rowFor("Wave One");
    waveOne.focus();

    // First press expands in place; the second descends into the children.
    fireEvent.keyDown(waveOne, { key: "ArrowRight" });
    expect(rowFor("Wave One").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(rowFor("Wave One"));

    fireEvent.keyDown(rowFor("Wave One"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(rowFor("Core"));

    // Into a nested node: Core expands and then focuses its own first child.
    fireEvent.keyDown(rowFor("Core"), { key: "ArrowRight" });
    expect(rowFor("Core").getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(rowFor("Core"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(rowFor("Bolts"));

    // ArrowLeft on a closed leaf moves to its parent...
    fireEvent.keyDown(rowFor("Bolts"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(rowFor("Core"));
    // ...on an open node it collapses that node and stays...
    fireEvent.keyDown(rowFor("Core"), { key: "ArrowLeft" });
    expect(rowFor("Core").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(rowFor("Core"));
    // ...and once closed again, ascends to the parent.
    fireEvent.keyDown(rowFor("Core"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(rowFor("Wave One"));

    // The visible order is still the served order - and `Accessories`, which the
    // project holds nothing in, is ABSENT: a declared group with no members is a
    // group the pending section offers to fill, never a `0` here (F3).
    expect(rows().map(row => row.querySelector("span.trunc")?.textContent)).toEqual([
      "All files in project",
      "Wave One",
      "Core",
      "Wave Two",
    ]);
    expect(screen.queryByText("Accessories")).toBeNull();
  });

  it("Home and End jump to the first and last selectable row", () => {
    renderTree();

    fireEvent.keyDown(rowFor("Wave Two"), { key: "Home" });
    expect(document.activeElement).toBe(rowFor("All files in project"));
    fireEvent.keyDown(rowFor("All files in project"), { key: "End" });
    expect(document.activeElement).toBe(rowFor("Wave Two"));
  });

  it("the tab stop falls back to the root row when its node is collapsed away", () => {
    renderTree();

    fireEvent.keyDown(rowFor("Wave One"), { key: "ArrowRight" });
    fireEvent.keyDown(rowFor("Wave One"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(rowFor("Core"));
    expect(rowFor("Core").tabIndex).toBe(0);

    // Collapsing the parent removes Core from the list entirely, so the stored
    // stop cannot be left on an element that no longer exists: it falls back to
    // the root row rather than to a hidden key.
    fireEvent.click(rowFor("Wave One"));
    expect(screen.queryByText("Core")).toBeNull();
    const stops = rows().filter(row => row.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(rowFor("All files in project"));
  });

  it("Enter and Space select the row they are on", () => {
    const { onSelect } = renderTree();

    fireEvent.keyDown(rowFor("Wave One"), { key: "Enter" });
    expect(onSelect).toHaveBeenCalledWith("Wave One");

    fireEvent.keyDown(rowFor("Wave Two"), { key: " " });
    expect(onSelect).toHaveBeenCalledWith("Wave Two");
    expect(onSelect).toHaveBeenCalledTimes(2);
  });
});
