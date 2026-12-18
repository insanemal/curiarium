// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// The view opens `AdoptBatchDialog`, whose per-project runners plan, submit and
// poll through the operations domain module, so that module is mocked here - the
// same seam `OperationPanel.test.tsx` installs. The original is spread back so
// every other export keeps working.
const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
  getOperation: vi.fn(),
  undoOperation: vi.fn(),
  listOperations: vi.fn(),
}));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  planOperation: operationsApi.planOperation,
  submitOperation: operationsApi.submitOperation,
  getOperation: operationsApi.getOperation,
  undoOperation: operationsApi.undoOperation,
  listOperations: operationsApi.listOperations,
}));

import {
  getOperation,
  listOperations,
  planOperation,
  submitOperation,
  type Operation,
  type OperationPlan,
  type OperationReview as Review,
} from "../../lib/api/operations";
import type { AdoptionCounts, AdoptionQueue, AdoptionRow } from "../../lib/api/projects";
import { projectHref } from "../../lib/route";
// The sheet is read RAW: jsdom resolves no `var()` and evaluates no media
// query, so the only honest place to assert the table's rules is the source the
// browser parses.
import indexCss from "../../index.css?raw";
import AdoptionsReviewView from "./AdoptionsReviewView";
import type { AdoptionQueueState } from "./useAdoptionQueue";

const SHEET = indexCss.replace(/\/\*[\s\S]*?\*\//g, "");

/** Index of the `}` matching the `{` at `open`, by brace depth. */
function blockEnd(sheet: string, open: number): number {
  let depth = 0;
  for (let index = open; index < sheet.length; index += 1) {
    if (sheet[index] === "{") depth += 1;
    else if (sheet[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error(`unterminated block at ${open}`);
}

/**
 * The text inside the `@media (max-width: <width>px)` block, by brace match: a
 * slice of that block only, so a rule in a differently-numbered block cannot
 * satisfy an assertion aimed at this one. The same idiom as
 * `BundleQueueList.test.tsx` / `AssetListBody.test.tsx`.
 */
function mediaBlock(sheet: string, width: number): string {
  const match = Array.from(sheet.matchAll(/@media\s*\(max-width:\s*(\d+)px\)/g)).find(
    candidate => Number(candidate[1]) === width,
  );
  if (match === undefined || match.index === undefined) {
    throw new Error(`no @media (max-width: ${width}px) block`);
  }
  const open = sheet.indexOf("{", match.index);
  return sheet.slice(open + 1, blockEnd(sheet, open));
}

/**
 * The whitespace-normalised value `property` declares in ANY rule inside `block`
 * whose prelude names `selector` (grouped preludes matched by their own part).
 */
function valueFor(block: string, selector: string, property: string): string | null {
  for (const match of block.matchAll(/([^{};]+)\{([^}]*)\}/g)) {
    const prelude = match[1].replace(/\s+/g, " ").trim();
    if (!prelude.split(",").some(part => part.trim() === selector)) continue;
    for (const declaration of match[2].split(";")) {
      const cut = declaration.indexOf(":");
      if (cut < 0) continue;
      if (declaration.slice(0, cut).trim() !== property) continue;
      return declaration.slice(cut + 1).trim().replace(/\s+/g, " ");
    }
  }
  return null;
}

const NARROW = mediaBlock(SHEET, 768);

/**
 * The seven component-shaped class names the table restyle retires: each was a
 * hook with no rule of its own, and the table's own grammar replaces it.
 * `review-note` is NOT here - it gets a real rule and stays on the footnote.
 */
const ORPHAN_CLASSES = [
  "placement-rows",
  "adoption-rows",
  "placement-bulk",
  "adoption-bulk",
  "placement-select-all",
  "adoption-select-all",
  "review-select-all",
];

/** Every element under `root` still wearing one of the retired class names. */
function orphanClassesIn(root: HTMLElement): string[] {
  const hits: string[] = [];
  for (const element of Array.from(root.querySelectorAll("*"))) {
    for (const name of ORPHAN_CLASSES) {
      if (element.classList.contains(name)) {
        hits.push(`${name} on <${element.tagName.toLowerCase()}>`);
      }
    }
  }
  return hits;
}

const planOperationMock = vi.mocked(planOperation);
const submitOperationMock = vi.mocked(submitOperation);
const getOperationMock = vi.mocked(getOperation);
const listOperationsMock = vi.mocked(listOperations);

/** One project whose own folder holds files that are not part of it. */
function makeRow(overrides: Partial<AdoptionRow> = {}): AdoptionRow {
  return {
    project_id: "p1",
    name: "Alpha",
    root: "Alpha",
    count: 3,
    sample: ["Alpha/a.stl", "Alpha/b.stl", "Alpha/c.stl"],
    ...overrides,
  };
}

function makeCounts(overrides: Partial<AdoptionCounts> = {}): AdoptionCounts {
  return { projects: 0, files: 0, unreadable: 0, ...overrides };
}

function makeQueue(overrides: Partial<AdoptionQueue> = {}): AdoptionQueue {
  return { rows: [], counts: makeCounts(), ...overrides };
}

/** Each row's own file count, so a plan's `members` is the count the row shows. */
const ROW_MEMBERS: Record<string, number> = { p1: 3, p2: 2, p3: 1 };

/** An adopt plan for one target, with the row's own file count in it. */
function makeAdoptPlan(target: string): OperationPlan {
  const members = ROW_MEMBERS[target] ?? 2;
  const review: Review = {
    workflow: "adopt",
    target,
    moves: 0,
    creates: 0,
    adopts: members,
    deletes: 0,
    members,
    groups: [{ name: "Core", members, models: members }],
    cover: null,
    excluded: [],
    existing_project_id: null,
    existing_project_name: null,
    move_list: [],
    projects: [],
  };
  return {
    plan_id: `plan-${target}`,
    workflow: "adopt",
    target,
    steps: [{ index: 0, op: "adopt", summary: `add ${members} files` }],
    review,
  };
}

function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-adopt-1",
    workflow: "adopt",
    target: "p1",
    status: "queued",
    submitted_by: "u1",
    created_at: "2026-01-01T00:00:00Z",
    started_at: null,
    finished_at: null,
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [],
    ...overrides,
  };
}

type RenderOptions = {
  state?: Partial<AdoptionQueueState>;
  canContribute?: boolean;
  onChanged?: () => void;
};

/** Renders the view over one queue (or none) and hands back what the test reads. */
function renderView(queue: AdoptionQueue | null, options: RenderOptions = {}) {
  const refresh = options.state?.refresh ?? vi.fn(async () => {});
  const onChanged = options.onChanged ?? vi.fn();
  const state: AdoptionQueueState = {
    queue,
    loading: false,
    refreshing: false,
    error: null,
    lastRefreshedAt: null,
    refresh,
    ...options.state,
  };
  const view = render(
    <AdoptionsReviewView
      state={state}
      canContribute={options.canContribute ?? true}
      onChanged={onChanged}
    />,
  );
  return { ...view, refresh, onChanged };
}

beforeEach(() => {
  vi.resetAllMocks();
  planOperationMock.mockImplementation(async request => makeAdoptPlan(request.target));
  submitOperationMock.mockResolvedValue(makeOperation());
  getOperationMock.mockResolvedValue(makeOperation({ status: "done" }));
  listOperationsMock.mockResolvedValue([]);
});

afterEach(cleanup);

describe("AdoptionsReviewView", () => {
  it("labels a row's door with its own count and lists the sample files", () => {
    // Catches a count that is the project total rather than the adopt census,
    // a door label that disagrees with the number beside it, or a row whose
    // name is not the link to the project page.
    const queue = makeQueue({
      rows: [
        makeRow({
          project_id: "p1",
          name: "Alpha",
          count: 3,
          sample: ["Alpha/a.stl", "Alpha/b.stl", "Alpha/c.stl"],
        }),
        makeRow({
          project_id: "p2",
          name: "Beta",
          root: "Beta",
          count: 1,
          sample: ["Beta/only.stl"],
        }),
      ],
      counts: makeCounts({ projects: 2, files: 4, unreadable: 0 }),
    });
    const { container } = renderView(queue);

    expect(container.querySelector('[data-adoption-door="p1"]')?.textContent).toBe("Add 3 files");
    expect(container.querySelector('[data-adoption-door="p2"]')?.textContent).toBe("Add 1 file");
    expect(container.querySelector('[data-adoption-count="p1"]')?.textContent).toBe("3");
    expect(container.querySelector('[data-adoption-count="p2"]')?.textContent).toBe("1");

    const link = container.querySelector('[data-adoption-row="p1"] a');
    expect(link?.getAttribute("href")).toBe(projectHref("p1"));
    expect(link?.textContent).toBe("Alpha");

    const samples = Array.from(container.querySelectorAll('[data-adoption-row="p1"] code')).map(
      node => node.textContent,
    );
    expect(samples).toEqual(["Alpha/a.stl", "Alpha/b.stl", "Alpha/c.stl"]);
    expect(container.querySelector("[data-adoption-counts]")?.textContent).toBe(
      "4 files waiting to be adopted",
    );
  });

  it("ticks three projects into one batch dialog that lists all three and confirms once", async () => {
    // The bulk dialog is ONE review over the whole selection: every ticked
    // project is listed with its own counts, and one confirm would add them all.
    const queue = makeQueue({
      rows: [
        makeRow({ project_id: "p1", name: "Alpha", count: 3 }),
        makeRow({ project_id: "p2", name: "Beta", count: 2, sample: ["Beta/x.stl"] }),
        makeRow({ project_id: "p3", name: "Gamma", count: 1, sample: ["Gamma/y.stl"] }),
      ],
      counts: makeCounts({ projects: 3, files: 6 }),
    });
    const { container } = renderView(queue);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Alpha" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Beta" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Gamma" }));

    const bulk = container.querySelector("[data-adoption-bulk]") as HTMLButtonElement;
    expect(bulk).not.toBeNull();
    expect(bulk.textContent).toBe("Add files in 3 projects");
    fireEvent.click(bulk);

    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    const dialog = screen.getByRole("dialog");
    await waitFor(() =>
      expect(dialog.querySelectorAll("[data-adopt-batch-project]")).toHaveLength(3),
    );
    const items = Array.from(dialog.querySelectorAll("[data-adopt-batch-project]"));
    expect(items.map(item => item.getAttribute("data-adopt-batch-project"))).toEqual([
      "p1",
      "p2",
      "p3",
    ]);
    expect(items.map(item => item.querySelector("h3")?.textContent)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);
    expect(items[0].querySelector("[data-adopt-batch-project-facts]")?.textContent).toBe(
      "Add 3 files in 1 group - Core 3",
    );

    await waitFor(() =>
      expect(dialog.querySelector("[data-adopt-batch-total]")?.textContent).toBe(
        "Adding 6 files to 3 projects",
      ),
    );
    const submits = dialog.querySelectorAll("[data-adopt-batch-submit]");
    expect(submits).toHaveLength(1);
    expect(submits[0].textContent).toBe("Add all 6 files to 3 projects");
    // No per-project wizard controls survive in the batch dialog.
    expect(dialog.querySelector("[data-adopt-batch-next]")).toBeNull();
    expect(dialog.querySelector("[data-adopt-batch-skip]")).toBeNull();
  });

  it("offers Select all shown before the first tick, in the table header", () => {
    // Select all is reachable with nothing ticked, so an operator never has to tick
    // a project by hand to reach the bulk door; the door still waits for a tick.
    const queue = makeQueue({
      rows: [
        makeRow({ project_id: "p1", name: "Alpha", count: 3 }),
        makeRow({ project_id: "p2", name: "Beta", count: 2, sample: ["Beta/x.stl"] }),
      ],
      counts: makeCounts({ projects: 2, files: 5 }),
    });
    const { container } = renderView(queue);

    const selectAll = screen.getByRole("checkbox", {
      name: "Select all shown",
    }) as HTMLInputElement;
    expect(selectAll.checked).toBe(false);
    expect(selectAll.indeterminate).toBe(false);
    expect(container.querySelector("[data-adoption-bulk]")).toBeNull();

    // Select all is the header cell of the table, so it precedes the first row
    // in document order; the loose `.adoption-select-all` div is gone.
    expect(selectAll.closest("thead")).not.toBeNull();
    const firstRow = container.querySelector("[data-adoption-row]") as HTMLElement;
    expect(
      selectAll.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(selectAll);

    expect(
      (container.querySelector('[data-adoption-select="p1"]') as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (container.querySelector('[data-adoption-select="p2"]') as HTMLInputElement).checked,
    ).toBe(true);
    expect(selectAll.checked).toBe(true);
    expect(container.querySelector("[data-adoption-bulk]")?.textContent).toBe(
      "Add files in 2 projects",
    );

    // The bulk bar comes AFTER the table, not above it.
    const table = container.querySelector("[data-adoption-table]") as HTMLElement;
    const bulk = container.querySelector("[data-adoption-bulk]") as HTMLElement;
    expect(table).not.toBeNull();
    expect(
      table.compareDocumentPosition(bulk) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("gives a viewer the rows with no controls at all", () => {
    // AC-7: reading the queue costs nothing and writes nothing, so a viewer gets
    // no checkbox, no door and no bulk bar.
    const queue = makeQueue({
      rows: [makeRow({ project_id: "p1", name: "Alpha", count: 3 })],
      counts: makeCounts({ projects: 1, files: 3 }),
    });
    const { container } = renderView(queue, { canContribute: false });

    expect(container.querySelector('[data-adoption-row="p1"]')).not.toBeNull();
    expect(container.querySelector('[data-adoption-count="p1"]')?.textContent).toBe("3");
    expect(container.querySelectorAll('[data-adoption-row="p1"] code')).toHaveLength(3);
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(container.querySelector("[data-adoption-door]")).toBeNull();
    expect(container.querySelector("[data-adoption-bulk]")).toBeNull();
  });

  it("says no files are waiting to be adopted when the queue holds no rows", () => {
    renderView(makeQueue({ rows: [], counts: makeCounts() }));
    expect(screen.getByText("No files waiting to be adopted")).toBeTruthy();
  });

  it("footnotes the projects whose folders cannot be measured, and only then", () => {
    const { container, unmount } = renderView(
      makeQueue({
        rows: [makeRow({ project_id: "p1", name: "Alpha", count: 3 })],
        counts: makeCounts({ projects: 1, files: 3, unreadable: 2 }),
      }),
    );
    expect(container.querySelector("[data-adoption-unreadable]")?.textContent).toBe(
      "2 projects' folders cannot be measured",
    );

    unmount();
    const clean = renderView(
      makeQueue({
        rows: [makeRow({ project_id: "p1", name: "Alpha", count: 3 })],
        counts: makeCounts({ projects: 1, files: 3, unreadable: 0 }),
      }),
    );
    expect(clean.container.querySelector("[data-adoption-unreadable]")).toBeNull();
  });

  it("offers Try again when the first read failed and no rows were ever shown", () => {
    const refresh = vi.fn(async () => {});
    const { container } = renderView(null, {
      state: { error: "Failed to read the files waiting to be adopted", refresh },
    });

    const alert = container.querySelector(".review-error") as HTMLElement;
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("Failed to read the files waiting to be adopted");
    expect(container.querySelector("[data-adoption-counts]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the rows under a stale notice when a refresh failed", () => {
    const queue = makeQueue({
      rows: [makeRow({ project_id: "p1", name: "Alpha", count: 3 })],
      counts: makeCounts({ projects: 1, files: 3 }),
    });
    const { container } = renderView(queue, { state: { error: "Failed to refresh" } });

    expect(container.querySelector("[data-adoption-stale]")?.textContent).toBe(
      "Could not refresh this list. The rows below are the last ones read.",
    );
    expect(container.querySelector('[data-adoption-row="p1"]')).not.toBeNull();
  });

  it("lays the queue out as a real table inside its review list", () => {
    // The queue used to be a loose `<ul>` with a nested `<ul>` of sample files.
    // It is now the shared VirtualTable's native table - no `role="grid"`, rows
    // are not tab stops - with its four columns in a fixed order.
    const queue = makeQueue({
      rows: [makeRow({ project_id: "p1", name: "Alpha", count: 3 })],
      counts: makeCounts({ projects: 1, files: 3 }),
    });
    const { container } = renderView(queue);

    const table = container.querySelector<HTMLTableElement>(
      ".review-list table.table[data-adoption-table]",
    );
    expect(table, "the queue renders no adoption table").not.toBeNull();
    expect(table?.getAttribute("aria-label")).toBe("Files not in their project");
    expect(table?.getAttribute("role")).toBeNull();
    expect(container.querySelector('[role="grid"]')).toBeNull();
    expect(container.querySelectorAll("ul, li")).toHaveLength(0);

    const headers = Array.from(table?.querySelectorAll("thead th") ?? []);
    expect(headers).toHaveLength(4);
    expect(headers.every(th => th.getAttribute("scope") === "col")).toBe(true);
    expect(headers[0].classList.contains("fit")).toBe(true);
    expect(
      headers[0].contains(screen.getByRole("checkbox", { name: "Select all shown" })),
    ).toBe(true);
    expect(headers[1].classList.contains("col-project")).toBe(true);
    expect(headers[1].textContent).toContain("Project");
    expect(headers[1].querySelector('button[aria-label="Sort by Project"]')).not.toBeNull();
    expect(headers[2].classList.contains("col-files")).toBe(true);
    expect(headers[2].textContent).toContain("Files");
    expect(headers[3].classList.contains("col-action")).toBe(true);
    expect(headers[3].textContent).toContain("Action");

    const row = container.querySelector<HTMLTableRowElement>('[data-adoption-row="p1"]');
    expect(row?.tagName).toBe("TR");
    expect(row?.getAttribute("data-row-index")).toBe("0");
    expect(row?.hasAttribute("tabindex")).toBe(false);
  });

  it("puts the count and the sample files in the Files cell, one code node per sample", () => {
    // The sample list was a nested `<ul>`: three lines of `<code>` that made the
    // row three lines tall. It is one cell now - the count, then the samples
    // joined by a middle dot as three SEPARATE `<code>` nodes, with the whole
    // line's text in the cell's `title` so a clipped narrow cell still reads.
    const queue = makeQueue({
      rows: [
        makeRow({
          project_id: "p1",
          name: "Alpha",
          count: 3,
          sample: ["Alpha/a.stl", "Alpha/b.stl", "Alpha/c.stl"],
        }),
      ],
      counts: makeCounts({ projects: 1, files: 3 }),
    });
    const { container } = renderView(queue);

    const cells = Array.from(
      container.querySelector('[data-adoption-row="p1"]')?.querySelectorAll("td") ?? [],
    );
    expect(cells).toHaveLength(4);
    expect(cells[2].classList.contains("col-files")).toBe(true);
    // The cell and the line inside it carry the SAME sentence, so the tooltip
    // is never a shorter claim than the samples it sits over.
    const sampleTitle = cells[2].getAttribute("title") ?? "";
    expect(sampleTitle).not.toBe("");
    expect(cells[2].querySelector("div.namecell")).not.toBeNull();
    expect(cells[2].querySelector('span.num[data-adoption-count="p1"]')?.textContent).toBe("3");

    const line = cells[2].querySelector("span.n");
    expect(line?.getAttribute("title")).toBe(sampleTitle);
    const samples = Array.from(line?.querySelectorAll("code") ?? []).map(node => node.textContent);
    expect(samples).toEqual(["Alpha/a.stl", "Alpha/b.stl", "Alpha/c.stl"]);
    // The paths are separated by the middle dot, and by nothing else.
    expect((line?.textContent ?? "").split("\u00b7").map(part => part.trim())).toEqual([
      "Alpha/a.stl",
      "Alpha/b.stl",
      "Alpha/c.stl",
    ]);

    // The project's own name is the link in the Project cell.
    const link = cells[1].querySelector("a");
    expect(link?.getAttribute("href")).toBe(projectHref("p1"));
    expect(link?.textContent).toBe("Alpha");
    expect(cells[3].querySelector('button[data-adoption-door="p1"]')?.textContent).toBe(
      "Add 3 files",
    );

    // A ticked row is painted as selected on the row itself.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Alpha" }));
    expect(
      container.querySelector('[data-adoption-row="p1"]')?.classList.contains("is-selected"),
    ).toBe(true);
  });

  it("leaves the Action cell empty for a viewer", () => {
    const queue = makeQueue({
      rows: [makeRow({ project_id: "p1", name: "Alpha", count: 3 })],
      counts: makeCounts({ projects: 1, files: 3 }),
    });
    const { container } = renderView(queue, { canContribute: false });

    const cells = Array.from(
      container.querySelector('[data-adoption-row="p1"]')?.querySelectorAll("td") ?? [],
    );
    expect(cells).toHaveLength(4);
    expect(cells[3].classList.contains("col-action")).toBe(true);
    expect(cells[3].querySelector("button, a")).toBeNull();
  });

  it("sorts by Project from the header button while the batch stays in queue order", async () => {
    // The header button is the ONLY sort control: first click ascending, second
    // descending. The batch lists and plans the projects in the queue's own
    // order, whatever the table is currently sorted by.
    const queue = makeQueue({
      rows: [
        makeRow({ project_id: "p3", name: "Zulu", root: "Zulu" }),
        makeRow({ project_id: "p1", name: "Alpha", root: "Alpha" }),
        makeRow({ project_id: "p2", name: "Mike", root: "Mike" }),
      ],
      counts: makeCounts({ projects: 3, files: 9 }),
    });
    const { container } = renderView(queue);

    const shown = () =>
      Array.from(container.querySelectorAll("[data-adoption-row]")).map(node =>
        node.getAttribute("data-adoption-row"),
      );

    // Nothing is sorted until the header is asked to: queue order first.
    expect(shown()).toEqual(["p3", "p1", "p2"]);

    const sort = screen.getByRole("button", { name: "Sort by Project" });
    fireEvent.click(sort);
    expect(shown()).toEqual(["p1", "p2", "p3"]);
    fireEvent.click(sort);
    expect(shown()).toEqual(["p3", "p2", "p1"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Zulu" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Alpha" }));
    const bulk = container.querySelector("[data-adoption-bulk]") as HTMLButtonElement;
    expect(bulk?.textContent).toBe("Add files in 2 projects");
    fireEvent.click(bulk);

    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    const dialog = screen.getByRole("dialog");
    // The batch lists them in the queue's order: Zulu is first, not Alpha.
    await waitFor(() =>
      expect(
        Array.from(dialog.querySelectorAll("[data-adopt-batch-project]")).map(node =>
          node.getAttribute("data-adopt-batch-project"),
        ),
      ).toEqual(["p3", "p1"]),
    );
    // Both are planned, in that same order.
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "adopt",
        target: "p3",
        params: {},
      }),
    );
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "adopt",
        target: "p1",
        params: {},
      }),
    );
    expect(planOperationMock).toHaveBeenCalledTimes(2);
  });

  it("puts the bulk bar after the table and keeps the dialog as the last child", async () => {
    const queue = makeQueue({
      rows: [
        makeRow({ project_id: "p1", name: "Alpha", count: 3 }),
        makeRow({ project_id: "p2", name: "Beta", count: 2, sample: ["Beta/x.stl"] }),
      ],
      counts: makeCounts({ projects: 2, files: 5 }),
    });
    const { container } = renderView(queue);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Alpha" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Beta" }));

    const bulkBar = container.querySelector(".review-bulk");
    expect(bulkBar?.getAttribute("role")).toBe("group");
    expect(bulkBar?.getAttribute("aria-label")).toBe("Add files");
    const bulk = bulkBar?.querySelector("button[data-adoption-bulk]") as HTMLButtonElement;
    expect(bulk?.textContent).toBe("Add files in 2 projects");
    // The count the button already says rides in a live region, so a screen
    // reader hears the selection change without the button being re-read.
    const selection = container.querySelector(".review-selection");
    expect(selection?.textContent).toBe("2 selected");
    expect(selection?.getAttribute("aria-live")).toBe("polite");

    const table = container.querySelector("[data-adoption-table]") as HTMLElement;
    expect(table).not.toBeNull();
    expect(
      table.compareDocumentPosition(bulkBar as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(bulk);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    const queueRoot = container.querySelector(".review-queue") as HTMLElement;
    expect(queueRoot.lastElementChild?.contains(screen.getByRole("dialog"))).toBe(true);
  });

  it("keeps the unreadable footnote above the table under a real class", () => {
    const { container } = renderView(
      makeQueue({
        rows: [makeRow({ project_id: "p1", name: "Alpha", count: 3 })],
        counts: makeCounts({ projects: 1, files: 3, unreadable: 2 }),
      }),
    );

    const footnote = container.querySelector("p.review-note[data-adoption-unreadable]");
    expect(footnote?.textContent).toBe("2 projects' folders cannot be measured");
    const table = container.querySelector("[data-adoption-table]") as HTMLElement;
    expect(table).not.toBeNull();
    expect(
      (footnote as HTMLElement).compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("wears none of the seven retired class names on any element", () => {
    // The orphan hook names are gone for good: the table's own grammar and the
    // `col-*` classes replace them, and a stray one would be a class with no rule.
    const queue = makeQueue({
      rows: [makeRow({ project_id: "p1", name: "Alpha", count: 3 })],
      counts: makeCounts({ projects: 1, files: 3 }),
    });
    const { container } = renderView(queue);

    expect(orphanClassesIn(container)).toEqual([]);
  });
});

describe("AdoptionsReviewView in index.css", () => {
  it("hands the Files column the whole table width at 768", () => {
    // Same single-absorber rule the bundle queue's Name column carries: the
    // Files column is the only one that can absorb the remainder, so hiding the
    // others without stretching it leaves a dead band at the table's right edge.
    expect(valueFor(NARROW, ".col-files", "width")).toBe("100%");
  });
});
