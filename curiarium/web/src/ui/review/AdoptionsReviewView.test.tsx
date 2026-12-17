// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// The view opens `AdoptBatchDialog`, which mounts a real `OperationPanel`, so
// the panel's domain module is mocked here - the same seam
// `OperationPanel.test.tsx` installs. The original is spread back so every other
// export keeps working.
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
import AdoptionsReviewView from "./AdoptionsReviewView";
import type { AdoptionQueueState } from "./useAdoptionQueue";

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

/** An adopt plan for one target, with the row's own file count in it. */
function makeAdoptPlan(target: string): OperationPlan {
  const review: Review = {
    workflow: "adopt",
    target,
    moves: 0,
    creates: 0,
    adopts: 1,
    deletes: 0,
    members: 2,
    groups: [{ name: "Core", members: 2, models: 2 }],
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
    steps: [{ index: 0, op: "adopt", summary: "add 2 files" }],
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

  it("ticks two projects into a two-project batch whose dialog plans the first one alone", async () => {
    // One adopt plan takes ONE project, so the batch dialog is sequential: the
    // first target is the only one planned, and the progress line names it.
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

    const bulk = container.querySelector("[data-adoption-bulk]") as HTMLButtonElement;
    expect(bulk).not.toBeNull();
    expect(bulk.textContent).toBe("Add files in 2 projects");
    fireEvent.click(bulk);

    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    expect(container.querySelector("[data-adopt-progress]")?.textContent).toBe(
      "Project 1 of 2 - Alpha",
    );
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "adopt",
        target: "p1",
        params: {},
      }),
    );
    expect(planOperationMock).toHaveBeenCalledTimes(1);
  });

  it("offers Select all shown before the first tick, above the list", () => {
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

    const controlRow = container.querySelector(".adoption-select-all") as HTMLElement;
    const list = container.querySelector(".adoption-rows") as HTMLElement;
    expect(
      controlRow.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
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
});
