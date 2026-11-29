// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { Asset } from "../../lib/api";
import type { ProjectGroupNode } from "../../lib/api/projects";
import type { ProjectGroupTree as GroupTree } from "../../lib/projectGroups";
import ProjectGroupTree from "./ProjectGroupTree";

let assetCounter = 0;

function makeAsset(filename: string): Asset {
  assetCounter += 1;
  const id = `asset-${assetCounter}`;
  return {
    id,
    name: filename,
    filename,
    mime: "model/stl",
    size: 1000,
    tags: [],
    url: `/api/assets/${id}/file`,
    thumb_url: `/api/assets/${id}/thumb`,
    supporting_file_count: 0,
  };
}

function node(
  seed: {
    name: string;
    path: string;
    members: Asset[];
    /** The served subtree count; defaults to this node's own bucket size. */
    servedMembers?: number;
    children?: ProjectGroupNode[];
    foreign?: boolean;
    separable?: boolean;
  },
): ProjectGroupNode {
  const served = seed.servedMembers ?? seed.members.length;
  return {
    name: seed.name,
    path: seed.path,
    models: served,
    members: served,
    foreign: seed.foreign ?? false,
    separable: seed.separable ?? false,
    truncated: false,
    children: seed.children ?? [],
  };
}

/**
 * Two waves: Wave One carries Core (which carries Bolts) and Accessories, Wave
 * Two is a leaf. Attribution is the caller's job, so the buckets are hand-built
 * here exactly as `attributeMembers` would return them. The served `members` is
 * a SUBTREE count: Wave One's own bucket holds one card while its header reads
 * its four (one own + Core's two + Bolts' one + Accessories' none).
 */
function treeFixture(): { tree: GroupTree; byNode: Map<string, Asset[]> } {
  const coreMembers = [makeAsset("core-a.stl"), makeAsset("core-b.stl")];
  const boltsMembers = [makeAsset("bolt-a.stl")];
  const waveOneMembers = [makeAsset("wave-one-a.stl")];
  const waveTwoMembers = [makeAsset("wave-two-a.stl"), makeAsset("wave-two-b.stl")];

  const groups: ProjectGroupNode[] = [
    node({
      name: "Wave One",
      path: "Wave One",
      members: waveOneMembers,
      servedMembers: 4,
      foreign: true,
      children: [
        node({
          name: "Core",
          path: "Wave One/Core",
          members: coreMembers,
          servedMembers: 3,
          children: [node({ name: "Bolts", path: "Wave One/Core/Bolts", members: boltsMembers })],
        }),
        node({ name: "Accessories", path: "Wave One/Accessories", members: [] }),
      ],
    }),
    node({
      name: "Wave Two",
      path: "Wave Two",
      members: waveTwoMembers,
      separable: true,
    }),
  ];

  const byNode = new Map<string, Asset[]>([
    ["Wave One", waveOneMembers],
    ["Wave One/Core", coreMembers],
    ["Wave One/Core/Bolts", boltsMembers],
    ["Wave One/Accessories", []],
    ["Wave Two", waveTwoMembers],
  ]);
  return { tree: { root: "/library/Stagetop", groups, root_members: 0, truncated: false }, byNode };
}

function renderTree() {
  const { tree, byNode } = treeFixture();
  const view = render(
    <ProjectGroupTree
      tree={tree}
      byNode={byNode}
      renderCard={item => <div data-asset-id={item.id}>{item.filename}</div>}
    />,
  );
  return view;
}

/** Every rendered header, in DOM (= served) order. */
function headers(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>("[data-group-header]"));
}

function headerFor(name: string): HTMLButtonElement {
  const header = headers().find(element => element.querySelector("span")?.textContent === name);
  if (!header) throw new Error(`header ${name} is not rendered`);
  return header;
}

afterEach(cleanup);

describe("ProjectGroupTree structure", () => {
  it("renders the served node order with the served subtree count and the foreign and separable chips", () => {
    renderTree();

    const listed = headers().map(header => ({
      name: header.querySelector("span")?.textContent,
      count: header.querySelector("[data-group-count]")?.textContent,
    }));
    // Wave One reports 4 (its own card plus everything under it), which is more
    // than the one card its own bucket holds: the header count is the served
    // subtree count, not `byNode.get(path).length`.
    expect(listed).toEqual([
      { name: "Wave One", count: "4" },
      { name: "Wave Two", count: "2" },
    ]);

    // The chips are text in the header, not controls of their own.
    expect(headerFor("Wave One").querySelector("[data-group-foreign]")?.textContent).toBe("foreign");
    expect(headerFor("Wave One").querySelector("[data-group-separable]")).toBeNull();
    expect(headerFor("Wave Two").querySelector("[data-group-separable]")?.textContent).toBe(
      "separable",
    );
    expect(headerFor("Wave Two").querySelector("[data-group-foreign]")).toBeNull();
  });

  it("renders the members of an expanded node through the one card renderer", () => {
    renderTree();

    // Wave One's header says 4 but its panel renders only its OWN card: the
    // children's cards live in their own panels, so nothing is rendered twice.
    fireEvent.click(headerFor("Wave One"));
    const wavePanel = document.getElementById(
      headerFor("Wave One").getAttribute("aria-controls") as string,
    );
    if (!wavePanel) throw new Error("Wave One panel is not rendered");
    expect(
      Array.from(wavePanel.querySelectorAll<HTMLElement>("[data-asset-id]")).map(
        element => element.textContent,
      ),
    ).toEqual(["wave-one-a.stl"]);

    fireEvent.click(headerFor("Core"));

    const corePanel = document.getElementById(
      headerFor("Core").getAttribute("aria-controls") as string,
    );
    if (!corePanel) throw new Error("Core panel is not rendered");
    expect(corePanel.hasAttribute("data-group-members")).toBe(true);
    expect(
      Array.from(corePanel.querySelectorAll<HTMLElement>("[data-asset-id]")).map(
        element => element.textContent,
      ),
    ).toEqual(["core-a.stl", "core-b.stl"]);

    // The empty node still renders its panel (and its children), and prints no
    // count of its own anywhere but the header.
    fireEvent.click(headerFor("Accessories"));
    const accessoriesPanel = document.getElementById(
      headerFor("Accessories").getAttribute("aria-controls") as string,
    );
    expect(accessoriesPanel?.textContent).toBe("");
  });

  it("a collapsed node renders no member card and no panel", () => {
    renderTree();

    expect(document.querySelectorAll("[data-asset-id]")).toHaveLength(0);
    expect(document.querySelectorAll("[data-group-members]")).toHaveLength(0);
    for (const header of headers()) expect(header.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("ProjectGroupTree keyboard", () => {
  it("the header list is one tab stop", () => {
    renderTree();

    const stops = headers().map(header => header.tabIndex);
    expect(stops.filter(value => value === 0)).toHaveLength(1);
    expect(stops.filter(value => value === -1)).toHaveLength(stops.length - 1);
    // The tab stop starts on the first header.
    expect(headers()[0].tabIndex).toBe(0);
  });

  it("ArrowDown and ArrowUp move between headers and clamp at the ends", () => {
    renderTree();
    const [first, last] = headers();
    first.focus();

    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(last);
    // Clamped: the last header stays put instead of wrapping to the first.
    fireEvent.keyDown(last, { key: "ArrowDown" });
    expect(document.activeElement).toBe(last);

    fireEvent.keyDown(last, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(document.activeElement).toBe(first);
  });

  it("ArrowRight expands then moves to the first child, ArrowLeft collapses then moves to the parent", () => {
    renderTree();
    const waveOne = headerFor("Wave One");
    waveOne.focus();

    fireEvent.keyDown(waveOne, { key: "ArrowRight" });
    // Expanding reveals the children, and focus lands on the first of them.
    expect(headerFor("Wave One").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(headerFor("Core"));
    expect(headers().map(header => header.querySelector("span")?.textContent)).toEqual([
      "Wave One",
      "Core",
      "Accessories",
      "Wave Two",
    ]);

    // On an already-open node the arrow just moves in.
    fireEvent.keyDown(headerFor("Wave One"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(headerFor("Core"));
    // Into a nested node: Core expands and focuses its own first child.
    fireEvent.keyDown(headerFor("Core"), { key: "ArrowRight" });
    expect(headerFor("Core").getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(headerFor("Bolts"));

    // ArrowLeft on a closed leaf moves to its parent...
    fireEvent.keyDown(headerFor("Bolts"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(headerFor("Core"));
    // ...and on an open node it collapses that node, then moves to its parent.
    fireEvent.keyDown(headerFor("Core"), { key: "ArrowLeft" });
    expect(headerFor("Core").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(headerFor("Wave One"));
  });

  it("Home and End jump to the first and last header", () => {
    renderTree();

    fireEvent.keyDown(headerFor("Wave Two"), { key: "Home" });
    expect(document.activeElement).toBe(headerFor("Wave One"));
    fireEvent.keyDown(headerFor("Wave One"), { key: "End" });
    expect(document.activeElement).toBe(headerFor("Wave Two"));
  });

  it("the tab stop falls back to a visible header when its node is collapsed away", () => {
    renderTree();

    fireEvent.keyDown(headerFor("Wave One"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(headerFor("Core"));
    expect(headerFor("Core").tabIndex).toBe(0);

    // Collapsing the parent removes Core from the list entirely, so the stored
    // stop cannot be left on an element that no longer exists.
    fireEvent.click(headerFor("Wave One"));
    expect(
      headers().some(header => header.querySelector("span")?.textContent === "Core"),
    ).toBe(false);
    const stops = headers().filter(header => header.tabIndex === 0);
    expect(stops).toHaveLength(1);
    expect(stops[0]).toBe(headerFor("Wave One"));
  });

  it("Enter and Space toggle the header they are on", () => {
    renderTree();

    fireEvent.keyDown(headerFor("Wave One"), { key: "Enter" });
    expect(headerFor("Wave One").getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(headerFor("Wave One"), { key: "Enter" });
    expect(headerFor("Wave One").getAttribute("aria-expanded")).toBe("false");

    fireEvent.keyDown(headerFor("Wave Two"), { key: " " });
    expect(headerFor("Wave Two").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("wave-two-a.stl")).toBeTruthy();
  });
});
