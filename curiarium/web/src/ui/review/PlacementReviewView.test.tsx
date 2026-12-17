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
import PlacementReviewView from "./PlacementReviewView";
import type { PlacementQueueState } from "./usePlacementQueue";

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

  it("offers Select all shown before the first tick, above the list", () => {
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

    const controlRow = container.querySelector(".placement-select-all") as HTMLElement;
    const list = container.querySelector(".placement-rows") as HTMLElement;
    expect(
      controlRow.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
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
});
