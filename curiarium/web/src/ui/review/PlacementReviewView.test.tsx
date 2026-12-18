// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// The view opens `PlaceDialog`, which mounts a real `OperationPanel`, so the
// panel's domain module is mocked here - the same seam
// `ui/projects/PlaceDialog.test.tsx` and `OperationPanel.test.tsx` install. The
// original is spread back so every other export keeps working.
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

// The dialog's maker preflight reads the vocabulary queue. An explicit path list
// (`paths`) skips it entirely, so a call here is the failure this mock catches.
const vocabularyApi = vi.hoisted(() => ({
  fetchVocabulary: vi.fn(),
  decideVocabulary: vi.fn(),
  undoVocabulary: vi.fn(),
}));
vi.mock("../../lib/api/vocabulary", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/vocabulary")>()),
  fetchVocabulary: vocabularyApi.fetchVocabulary,
  decideVocabulary: vocabularyApi.decideVocabulary,
  undoVocabulary: vocabularyApi.undoVocabulary,
}));

import {
  getOperation,
  listOperations,
  planOperation,
  submitOperation,
  type Operation,
  type OperationPlacement,
  type OperationPlan,
  type OperationReview as Review,
} from "../../lib/api/operations";
import type {
  PlacementCounts,
  PlacementQueue,
  PlacementRow,
} from "../../lib/api/projects";
import { projectHref } from "../../lib/route";
import { fetchVocabulary } from "../../lib/api/vocabulary";
// The sheet is read RAW: jsdom resolves no `var()` and evaluates no media
// query, so the only honest place to assert the table's rules is the source the
// browser parses.
import indexCss from "../../index.css?raw";
import PlacementReviewView from "./PlacementReviewView";
import type { PlacementQueueState } from "./usePlacementQueue";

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

/** Every `@layer components { ... }` body, in sheet order. */
function componentLayers(sheet: string): string[] {
  const layers: string[] = [];
  let cursor = 0;
  for (;;) {
    const start = sheet.indexOf("@layer components", cursor);
    if (start < 0) return layers;
    const open = sheet.indexOf("{", start);
    const end = blockEnd(sheet, open);
    layers.push(sheet.slice(open + 1, end));
    cursor = end + 1;
  }
}

/**
 * The whitespace-normalised value `property` declares in ANY rule inside `block`
 * whose prelude names `selector` (grouped preludes matched by their own part,
 * so a comma-joined rule and two separate rules both count).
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

const COMPONENT_LAYERS = componentLayers(SHEET);
const NARROW = mediaBlock(SHEET, 768);

/**
 * The seven component-shaped class names the table restyle retires: each was a
 * hook with no rule of its own, and the table's own grammar replaces it.
 * `review-note` is NOT here - it gets a real rule and stays on the adoptions
 * footnote.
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
const fetchVocabularyMock = vi.mocked(fetchVocabulary);

/** One queue row, defaulted to a movable row that would land under a maker. */
function makeRow(overrides: Partial<PlacementRow> = {}): PlacementRow {
  return {
    path: "Foo",
    name: "Foo",
    project_id: null,
    proposed: "Artisan Guild/Foo",
    maker: "Artisan Guild",
    rule: "maker",
    import_area: false,
    blocked: null,
    ...overrides,
  };
}

function makeCounts(overrides: Partial<PlacementCounts> = {}): PlacementCounts {
  return {
    moves: 0,
    blocked: 0,
    decided: 0,
    in_place: 0,
    never_measured: 0,
    not_candidate: 0,
    unreadable: 0,
    ...overrides,
  };
}

function makeQueue(overrides: Partial<PlacementQueue> = {}): PlacementQueue {
  return {
    rows: [],
    counts: makeCounts(),
    import_area: "Import Area",
    ...overrides,
  };
}

/** The placement half a relocate review carries. */
function makePlacement(overrides: Partial<OperationPlacement> = {}): OperationPlacement {
  return {
    moves: 2,
    stays: 0,
    refused: 0,
    folders: ["Artisan Guild"],
    sentence: "Move 2 projects under 1 folder: Artisan Guild.",
    nothing_reason: null,
    stay: [],
    unconfirmed: [],
    archive_reads: { read: 0, cached: 0 },
    ...overrides,
  };
}

/** A relocate plan whose review carries a two-project move. */
function makeRelocatePlan(overrides: Partial<OperationPlan> = {}): OperationPlan {
  const review: Review = {
    workflow: "relocate",
    target: "",
    moves: 2,
    creates: 0,
    adopts: 0,
    deletes: 0,
    members: 0,
    groups: [],
    cover: null,
    excluded: [],
    existing_project_id: null,
    existing_project_name: null,
    move_list: [],
    projects: [],
    placement: makePlacement(),
  };
  return {
    plan_id: "plan-place-1",
    workflow: "relocate",
    target: "",
    steps: [{ index: 0, op: "relocate", summary: "move 2 projects under their makers" }],
    review,
    ...overrides,
  };
}

function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-place-1",
    workflow: "relocate",
    target: "",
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
  state?: Partial<PlacementQueueState>;
  canContribute?: boolean;
  onChanged?: () => void;
};

/** Renders the view over one queue (or none) and hands back what the test reads. */
function renderView(queue: PlacementQueue | null, options: RenderOptions = {}) {
  const refresh = options.state?.refresh ?? vi.fn(async () => {});
  const onChanged = options.onChanged ?? vi.fn();
  const state: PlacementQueueState = {
    queue,
    loading: false,
    refreshing: false,
    error: null,
    lastRefreshedAt: null,
    refresh,
    ...options.state,
  };
  const view = render(
    <PlacementReviewView
      state={state}
      canContribute={options.canContribute ?? true}
      onChanged={onChanged}
    />,
  );
  return { ...view, refresh, onChanged };
}

beforeEach(() => {
  vi.resetAllMocks();
  planOperationMock.mockResolvedValue(makeRelocatePlan());
  submitOperationMock.mockResolvedValue(makeOperation());
  getOperationMock.mockResolvedValue(makeOperation({ status: "done" }));
  listOperationsMock.mockResolvedValue([]);
  vocabularyApi.fetchVocabulary.mockResolvedValue({});
});

afterEach(cleanup);

describe("PlacementReviewView", () => {
  it("labels each row with where the move would put it and links a row with a project", () => {
    // Catches a row that prints a bare path, a maker-form label for a top-level
    // move, an import-area row that names the wrong folder, or a project row
    // whose name is not a link to its page.
    const queue = makeQueue({
      rows: [
        makeRow({ path: "Foo", name: "Foo", project_id: "p1", proposed: "Artisan Guild/Foo" }),
        makeRow({ path: "Bar", name: "Bar", proposed: "Bar", maker: null }),
        makeRow({
          path: "Import/Boxed",
          name: "Boxed",
          proposed: "Boxed",
          maker: null,
          import_area: true,
        }),
      ],
      counts: makeCounts({ moves: 3, decided: 3 }),
    });
    const { container } = renderView(queue);

    expect(container.querySelector('[data-placement-door="Foo"]')?.textContent).toBe(
      "Move 'Foo' under 'Artisan Guild'",
    );
    expect(container.querySelector('[data-placement-door="Bar"]')?.textContent).toBe(
      "Move 'Bar' to the top level",
    );
    expect(container.querySelector('[data-placement-door="Import/Boxed"]')?.textContent).toBe(
      "Move 'Boxed' out of 'Import Area'",
    );

    // The queue's own row order is the list's order.
    const order = Array.from(container.querySelectorAll("[data-placement-row]")).map(node =>
      node.getAttribute("data-placement-row"),
    );
    expect(order).toEqual(["Foo", "Bar", "Import/Boxed"]);

    const link = container.querySelector('[data-placement-row="Foo"] a');
    expect(link?.getAttribute("href")).toBe(projectHref("p1"));
    expect(link?.textContent).toBe("Foo");
    // A row no project owns is a plain name, never a link to nowhere.
    expect(container.querySelector('[data-placement-row="Bar"] a')).toBeNull();
    expect(container.querySelector("[data-placement-counts]")).not.toBeNull();
  });

  it("opens one relocate plan over the ticked paths and never asks about makers", async () => {
    // AC-2: the bulk door plans `relocate` with the ticked `params.paths`, and
    // the row's own maker preflight is never asked because the ticks ARE the
    // answer to what moves.
    const queue = makeQueue({
      rows: [
        makeRow({ path: "Foo", name: "Foo", proposed: "Artisan Guild/Foo" }),
        makeRow({ path: "Bar", name: "Bar", proposed: "Bar" }),
      ],
      counts: makeCounts({ moves: 2, decided: 2 }),
    });
    const { container } = renderView(queue);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Foo" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Bar" }));

    const bulk = container.querySelector("[data-placement-bulk]") as HTMLButtonElement;
    expect(bulk).not.toBeNull();
    expect(bulk.textContent).toBe("Move 2 projects");
    fireEvent.click(bulk);

    await waitFor(() => expect(container.querySelector('[data-place-paths="2"]')).not.toBeNull());
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "relocate",
        target: "",
        params: { paths: ["Foo", "Bar"] },
      }),
    );
    expect(planOperationMock).toHaveBeenCalledTimes(1);
    expect(fetchVocabularyMock).not.toHaveBeenCalled();
  });

  it("shows a blocked row's sentence and offers the maker door instead of a move", () => {
    // AC-3: a row whose only obstacle is an unconfirmed maker gets NO move door
    // and NO checkbox - the sentence says nothing moves, and the one link goes
    // to the queue where the name is confirmed.
    const queue = makeQueue({
      rows: [
        makeRow({
          path: "Locked",
          name: "Locked",
          maker: "Arcane",
          blocked: { maker: "Arcane", href: "/review/vocabulary" },
        }),
      ],
      counts: makeCounts({ blocked: 1, decided: 1 }),
    });
    const { container } = renderView(queue);

    expect(container.querySelector('[data-placement-blocked="Locked"]')?.textContent).toBe(
      '"Locked" would be moved under "Arcane" if "Arcane" were confirmed, but it is only a suggestion, so nothing moves.',
    );
    const confirm = container.querySelector('[data-placement-confirm="Locked"]');
    expect(confirm?.textContent).toBe("Confirm 'Arcane' first");
    expect(confirm?.getAttribute("href")).toBe("/review/vocabulary");
    expect(container.querySelector('[data-placement-door="Locked"]')).toBeNull();
    expect(container.querySelector('[data-placement-select="Locked"]')).toBeNull();
  });

  it("gives a viewer the rows and sentences with no controls at all", () => {
    // AC-7: a viewer reads the queue; nothing writes, so no checkbox, no door,
    // no bulk bar and no link that would only lead to a refusal.
    const queue = makeQueue({
      rows: [
        makeRow({ path: "Foo", name: "Foo", project_id: "p1", proposed: "Artisan Guild/Foo" }),
        makeRow({
          path: "Locked",
          name: "Locked",
          maker: "Arcane",
          blocked: { maker: "Arcane", href: "/review/vocabulary" },
        }),
      ],
      counts: makeCounts({ moves: 1, blocked: 1, decided: 2 }),
    });
    const { container } = renderView(queue, { canContribute: false });

    expect(container.querySelector('[data-placement-row="Foo"]')).not.toBeNull();
    expect(container.querySelector('[data-placement-outcome="Foo"]')?.textContent).toBe(
      "Move 'Foo' under 'Artisan Guild'",
    );
    expect(container.querySelector('[data-placement-blocked="Locked"]')?.textContent).toContain(
      'would be moved under "Arcane"',
    );
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
    expect(container.querySelector("[data-placement-door]")).toBeNull();
    expect(container.querySelector("[data-placement-bulk]")).toBeNull();
    expect(container.querySelector("[data-placement-confirm]")).toBeNull();
    expect(container.querySelectorAll('[data-placement-row="Locked"] a')).toHaveLength(0);
  });

  it("offers Select all shown before the first tick, in the table header", () => {
    // Select all is reachable with nothing ticked, so an operator never has to tick
    // a row by hand to reach the bulk door; the door itself still waits for a tick.
    const queue = makeQueue({
      rows: [
        makeRow({ path: "Foo", name: "Foo", proposed: "Artisan Guild/Foo" }),
        makeRow({ path: "Bar", name: "Bar", proposed: "Bar" }),
      ],
      counts: makeCounts({ moves: 2, decided: 2 }),
    });
    const { container } = renderView(queue);

    const selectAll = screen.getByRole("checkbox", {
      name: "Select all shown",
    }) as HTMLInputElement;
    expect(selectAll.checked).toBe(false);
    expect(selectAll.indeterminate).toBe(false);
    expect(container.querySelector("[data-placement-bulk]")).toBeNull();

    // Select all is the header cell of the table, so it precedes the first row
    // in document order; the loose `.placement-select-all` div is gone.
    expect(selectAll.closest("thead")).not.toBeNull();
    const firstRow = container.querySelector("[data-placement-row]") as HTMLElement;
    expect(
      selectAll.compareDocumentPosition(firstRow) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(selectAll);

    expect(
      (container.querySelector('[data-placement-select="Foo"]') as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (container.querySelector('[data-placement-select="Bar"]') as HTMLInputElement).checked,
    ).toBe(true);
    expect(selectAll.checked).toBe(true);
    expect(container.querySelector("[data-placement-bulk]")?.textContent).toBe("Move 2 projects");

    // The bulk bar comes AFTER the table, not above it.
    const table = container.querySelector("[data-placement-table]") as HTMLElement;
    const bulk = container.querySelector("[data-placement-bulk]") as HTMLElement;
    expect(table).not.toBeNull();
    expect(
      table.compareDocumentPosition(bulk) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("ticks every row from Select all shown and shows a partial tick as indeterminate", () => {
    // The bulk bar appears with the first tick; Select all then covers the whole
    // shown list, and unticking one turns the control indeterminate rather than
    // leaving it falsely checked.
    const queue = makeQueue({
      rows: [
        makeRow({ path: "Foo", name: "Foo", proposed: "Artisan Guild/Foo" }),
        makeRow({ path: "Bar", name: "Bar", proposed: "Bar" }),
      ],
      counts: makeCounts({ moves: 2, decided: 2 }),
    });
    const { container } = renderView(queue);

    // No ticked row, no bulk bar; Select all is already there.
    expect(container.querySelector("[data-placement-bulk]")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Select all shown" })).toBeTruthy();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Foo" }));

    const selectAll = screen.getByRole("checkbox", {
      name: "Select all shown",
    }) as HTMLInputElement;
    expect(selectAll.checked).toBe(false);
    expect(selectAll.indeterminate).toBe(true);

    fireEvent.click(selectAll);

    const foo = container.querySelector('[data-placement-select="Foo"]') as HTMLInputElement;
    const bar = container.querySelector('[data-placement-select="Bar"]') as HTMLInputElement;
    expect(foo.checked).toBe(true);
    expect(bar.checked).toBe(true);
    expect(selectAll.checked).toBe(true);
    expect(selectAll.indeterminate).toBe(false);

    fireEvent.click(foo);
    expect(selectAll.checked).toBe(false);
    expect(selectAll.indeterminate).toBe(true);
    expect(bar.checked).toBe(true);
  });

  describe("empty states", () => {
    it("says nothing has been measured yet when the cache holds no decision evidence", () => {
      renderView(makeQueue({ rows: [], counts: makeCounts() }));
      expect(screen.getByText("No placement evidence yet")).toBeTruthy();
      expect(screen.getByText(/library scan/i)).toBeTruthy();
    });

    it("says nothing has been measured yet when only unmeasured roots are counted", () => {
      renderView(
        makeQueue({ rows: [], counts: makeCounts({ never_measured: 1, decided: 0 }) }),
      );
      expect(screen.getByText("No placement evidence yet")).toBeTruthy();
    });

    it("says nothing to move when the only evidence is not-candidate roots", () => {
      renderView(
        makeQueue({ rows: [], counts: makeCounts({ not_candidate: 2, decided: 0 }) }),
      );
      expect(screen.getByText("Nothing to move")).toBeTruthy();
      expect(screen.getByText(/already where it belongs/i)).toBeTruthy();
    });

    it("says nothing to move when every measured project is already in place", () => {
      renderView(
        makeQueue({ rows: [], counts: makeCounts({ decided: 2, in_place: 2 }) }),
      );
      expect(screen.getByText("Nothing to move")).toBeTruthy();
    });
  });

  it("offers Try again when the first read failed and no rows were ever shown", () => {
    const refresh = vi.fn(async () => {});
    const { container } = renderView(null, {
      state: { error: "Failed to read the projects to move", refresh },
    });

    const alert = container.querySelector(".review-error") as HTMLElement;
    expect(alert.getAttribute("role")).toBe("alert");
    expect(alert.textContent).toContain("Failed to read the projects to move");
    expect(container.querySelector("[data-placement-counts]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the rows under a stale notice when a refresh failed", () => {
    const queue = makeQueue({
      rows: [makeRow({ path: "Foo", name: "Foo", proposed: "Artisan Guild/Foo" })],
      counts: makeCounts({ moves: 1, decided: 1 }),
    });
    const { container } = renderView(queue, { state: { error: "Failed to refresh" } });

    expect(container.querySelector("[data-placement-stale]")?.textContent).toBe(
      "Could not refresh this list. The rows below are the last ones read.",
    );
    expect(container.querySelector('[data-placement-row="Foo"]')).not.toBeNull();
    expect(container.querySelector("[data-placement-counts]")).not.toBeNull();
  });

  it("lays the queue out as a real table inside its review list", () => {
    // The queue used to be a loose `<ul>`: a row was one line of text, so the
    // destination, the rule and the action had no column to sit under. It is now
    // the shared VirtualTable's native table - no `role="grid"`, rows are not
    // tab stops - with the five columns in a fixed order.
    const queue = makeQueue({
      rows: [
        makeRow({ path: "Foo", name: "Foo", proposed: "Artisan Guild/Foo" }),
        makeRow({ path: "Bar", name: "Bar", proposed: "Bar" }),
      ],
      counts: makeCounts({ moves: 2, decided: 2 }),
    });
    const { container } = renderView(queue);

    const table = container.querySelector<HTMLTableElement>(
      ".review-list table.table[data-placement-table]",
    );
    expect(table, "the queue renders no placement table").not.toBeNull();
    expect(table?.getAttribute("aria-label")).toBe("Projects to move");
    expect(table?.getAttribute("role")).toBeNull();
    expect(container.querySelector('[role="grid"]')).toBeNull();
    expect(container.querySelectorAll("ul, li")).toHaveLength(0);

    const headers = Array.from(table?.querySelectorAll("thead th") ?? []);
    expect(headers).toHaveLength(5);
    expect(headers.every(th => th.getAttribute("scope") === "col")).toBe(true);
    expect(headers[0].classList.contains("fit")).toBe(true);
    expect(
      headers[0].contains(screen.getByRole("checkbox", { name: "Select all shown" })),
    ).toBe(true);
    expect(headers[1].classList.contains("col-project")).toBe(true);
    expect(headers[1].textContent).toContain("Project");
    expect(headers[1].querySelector('button[aria-label="Sort by Project"]')).not.toBeNull();
    expect(headers[2].classList.contains("col-moves")).toBe(true);
    expect(headers[2].textContent).toContain("Moves to");
    expect(headers[3].classList.contains("fit")).toBe(true);
    expect(headers[3].classList.contains("col-rule")).toBe(true);
    expect(headers[3].textContent).toContain("Rule");
    expect(headers[4].classList.contains("col-action")).toBe(true);
    expect(headers[4].textContent).toContain("Action");

    const row = container.querySelector<HTMLTableRowElement>('[data-placement-row="Foo"]');
    expect(row?.tagName).toBe("TR");
    expect(row?.getAttribute("data-row-index")).toBe("0");
    // Native grammar: a row is a table row, not a keyboard stop.
    expect(row?.hasAttribute("tabindex")).toBe(false);
  });

  it("gives every row its own cell for its name, destination, rule and action", () => {
    // One row, one cell per column: the checkbox, the name, the destination
    // (or the blocked sentence in its place), the rule, the action. A row with
    // no destination or no rule reads an en dash rather than an empty cell.
    const queue = makeQueue({
      rows: [
        makeRow({
          path: "Foo",
          name: "Foo",
          project_id: "p1",
          proposed: "Artisan Guild/Foo",
          rule: "maker",
        }),
        makeRow({
          path: "Bar",
          name: "Bar",
          project_id: null,
          proposed: null,
          maker: null,
          rule: null,
        }),
        makeRow({
          path: "Locked",
          name: "Locked",
          maker: "Arcane",
          blocked: { maker: "Arcane", href: "/review/vocabulary" },
        }),
      ],
      counts: makeCounts({ moves: 2, blocked: 1, decided: 3 }),
    });
    const { container } = renderView(queue);

    const row = container.querySelector<HTMLTableRowElement>('[data-placement-row="Foo"]');
    const cells = Array.from(row?.querySelectorAll("td") ?? []);
    expect(cells).toHaveLength(5);
    expect(cells[0].classList.contains("fit")).toBe(true);
    expect(cells[0].querySelector('input[data-placement-select="Foo"]')).not.toBeNull();
    expect(cells[1].classList.contains("col-project")).toBe(true);
    const nameCell = cells[1].querySelector("div.namecell");
    expect(nameCell).not.toBeNull();
    const link = nameCell?.querySelector("a.n");
    expect(link?.getAttribute("href")).toBe(projectHref("p1"));
    expect(link?.getAttribute("title")).toBe("Foo");
    expect(link?.textContent).toBe("Foo");
    expect(cells[2].classList.contains("col-moves")).toBe(true);
    expect(cells[2].textContent).toBe("Artisan Guild/Foo");
    expect(cells[3].classList.contains("fit")).toBe(true);
    expect(cells[3].classList.contains("col-rule")).toBe(true);
    expect(cells[3].textContent).toBe("maker");
    expect(cells[4].classList.contains("col-action")).toBe(true);
    expect(cells[4].querySelector('button[data-placement-door="Foo"]')).not.toBeNull();

    // A row no project owns is a plain `span.n`, never a link to nowhere; the
    // missing destination and rule read as an en dash, not as an empty cell.
    const bare = Array.from(
      container.querySelector('[data-placement-row="Bar"]')?.querySelectorAll("td") ?? [],
    );
    expect(bare[1].querySelector("a")).toBeNull();
    expect(bare[1].querySelector("span.n")?.textContent).toBe("Bar");
    expect(bare[2].textContent).toBe("\u2013");
    expect(bare[3].textContent).toBe("\u2013");

    // A blocked row keeps its sentence in the Moves-to cell and offers the
    // maker link in the Action cell instead of a move door.
    const locked = Array.from(
      container.querySelector('[data-placement-row="Locked"]')?.querySelectorAll("td") ?? [],
    );
    expect(locked[0].querySelector("input")).toBeNull();
    expect(locked[2].querySelector('span[data-placement-blocked="Locked"]')?.textContent).toContain(
      'would be moved under "Arcane"',
    );
    expect(locked[4].querySelector('a[data-placement-confirm="Locked"]')).not.toBeNull();
    expect(locked[4].querySelector("[data-placement-door]")).toBeNull();

    // A ticked row is painted as selected on the row itself.
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Foo" }));
    expect(
      container.querySelector('[data-placement-row="Foo"]')?.classList.contains("is-selected"),
    ).toBe(true);
    expect(
      container.querySelector('[data-placement-row="Bar"]')?.classList.contains("is-selected"),
    ).toBe(false);
  });

  it("sorts by Project from the header while the bulk move stays in queue order", async () => {
    // The header button is the ONLY sort control: first click ascending, second
    // descending. The ticks are still the queue's rows, so the bulk move must
    // carry them in queue order however the table happens to be sorted.
    const queue = makeQueue({
      rows: [
        makeRow({ path: "Zulu", name: "Zulu", proposed: "Simple/Zulu" }),
        makeRow({ path: "Alpha", name: "Alpha", proposed: "Simple/Alpha" }),
        makeRow({ path: "Mike", name: "Mike", proposed: "Simple/Mike" }),
      ],
      counts: makeCounts({ moves: 3, decided: 3 }),
    });
    const { container } = renderView(queue);

    const shown = () =>
      Array.from(container.querySelectorAll("[data-placement-row]")).map(node =>
        node.getAttribute("data-placement-row"),
      );

    // Nothing is sorted until the header is asked to: queue order first.
    expect(shown()).toEqual(["Zulu", "Alpha", "Mike"]);

    const sort = screen.getByRole("button", { name: "Sort by Project" });
    fireEvent.click(sort);
    expect(shown()).toEqual(["Alpha", "Mike", "Zulu"]);
    fireEvent.click(sort);
    expect(shown()).toEqual(["Zulu", "Mike", "Alpha"]);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Zulu" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Alpha" }));
    const bulk = container.querySelector("[data-placement-bulk]") as HTMLButtonElement;
    expect(bulk?.textContent).toBe("Move 2 projects");
    fireEvent.click(bulk);

    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "relocate",
        target: "",
        params: { paths: ["Zulu", "Alpha"] },
      }),
    );
  });

  it("puts the bulk bar after the table and keeps the dialog as the last child", async () => {
    const queue = makeQueue({
      rows: [
        makeRow({ path: "Foo", name: "Foo", proposed: "Artisan Guild/Foo" }),
        makeRow({ path: "Bar", name: "Bar", proposed: "Bar" }),
      ],
      counts: makeCounts({ moves: 2, decided: 2 }),
    });
    const { container } = renderView(queue);

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Foo" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Bar" }));

    const bulkBar = container.querySelector(".review-bulk");
    expect(bulkBar?.getAttribute("role")).toBe("group");
    expect(bulkBar?.getAttribute("aria-label")).toBe("Move projects");
    const bulk = bulkBar?.querySelector("button[data-placement-bulk]") as HTMLButtonElement;
    expect(bulk?.textContent).toBe("Move 2 projects");
    // The count the button already says rides in a live region, so a screen
    // reader hears the selection change without the button being re-read.
    const selection = container.querySelector(".review-selection");
    expect(selection?.textContent).toBe("2 selected");
    expect(selection?.getAttribute("aria-live")).toBe("polite");

    const table = container.querySelector("[data-placement-table]") as HTMLElement;
    expect(table).not.toBeNull();
    expect(
      table.compareDocumentPosition(bulkBar as HTMLElement) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(bulk);
    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    const queueRoot = container.querySelector(".review-queue") as HTMLElement;
    expect(queueRoot.lastElementChild?.contains(screen.getByRole("dialog"))).toBe(true);
  });

  it("wears none of the seven retired class names on any element", () => {
    // The orphan hook names are gone for good: the table's own grammar and the
    // `col-*` classes replace them, and a stray one would be a class with no rule.
    const queue = makeQueue({
      rows: [
        makeRow({ path: "Foo", name: "Foo", proposed: "Artisan Guild/Foo" }),
        makeRow({ path: "Bar", name: "Bar", proposed: "Bar" }),
      ],
      counts: makeCounts({ moves: 2, decided: 2 }),
    });
    const { container } = renderView(queue);

    expect(orphanClassesIn(container)).toEqual([]);
  });
});

describe("PlacementReviewView in index.css", () => {
  it("gives the review tables the density token's row padding inside @layer components", () => {
    // Same padding the bundle and operations tables take from the density
    // token; scoped to the two queue tables so no other table inherits it.
    const declaresPadding = (selector: string): boolean =>
      COMPONENT_LAYERS.some(
        layer => valueFor(layer, selector, "padding-block") === "var(--mv-density-row-pad-y)",
      );
    expect(declaresPadding("[data-placement-table] tbody td")).toBe(true);
    expect(declaresPadding("[data-adoption-table] tbody td")).toBe(true);
  });

  it("defines a real rule for .review-note", () => {
    // The footnote class stays on the adoptions footnote, so it must have a
    // rule of its own rather than being another orphan hook.
    expect(SHEET).toMatch(/\.review-note\s*\{[^}]*[a-z-]+\s*:/);
  });

  it("drops the Rule column and hands its width to the destination at 768", () => {
    expect(valueFor(NARROW, ".col-rule", "display")).toBe("none");
    expect(valueFor(NARROW, ".col-moves", "width")).toBe("100%");
  });

  it("budgets the Project and Action columns inside the 768 block", () => {
    expect(valueFor(NARROW, ".table th.col-project", "width")).toBe("34%");
    expect(valueFor(NARROW, ".table td.col-project", "width")).toBe("34%");
    expect(valueFor(NARROW, ".table th.col-action", "width")).toBe("6.5rem");
    expect(valueFor(NARROW, ".table td.col-action", "width")).toBe("6.5rem");
  });

  it("keeps a narrow action button on one ellipsised line", () => {
    // The move door's label is a whole sentence; in a 6.5rem column it has to
    // stay one line wide rather than wrapping the row to three lines tall.
    const button = ".table td.col-action .btn";
    expect(valueFor(NARROW, button, "display")).toBe("inline-block");
    expect(valueFor(NARROW, button, "max-width")).toBe("100%");
    expect(valueFor(NARROW, button, "overflow")).toBe("hidden");
    expect(valueFor(NARROW, button, "text-overflow")).toBe("ellipsis");
    expect(valueFor(NARROW, button, "white-space")).toBe("nowrap");
    expect(valueFor(NARROW, button, "vertical-align")).toBe("middle");
  });
});
