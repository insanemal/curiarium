// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The door's writes are the only requests this component may make, so they are
// mocked at their domain module.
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

import type { BundleDetectItem } from "../../lib/api/bundles";
import type { Operation, OperationPlan } from "../../lib/api/operations";
import BundlePrimaryAction from "./BundlePrimaryAction";
import type { LibraryScanState } from "./useLibraryScan";

const planOperationMock = vi.mocked(operationsApi.planOperation);

function makeRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return {
    key: "Moai",
    rel_path: "Moai",
    title: "Moai",
    name_suggestion: "Moai statue",
    creator: null,
    licence: null,
    licence_url: null,
    source_url: null,
    detector: "engine:one-project",
    confidence: "high",
    metadata_shape: "one-project",
    description_excerpt: null,
    model_count: 3,
    image_count: 1,
    text_count: 0,
    other_count: 0,
    archive_count: 0,
    cover: { asset_id: null, rel_path: null, reason: "none", url: null, thumb_url: null },
    images: [],
    status: "ready",
    blocked_reason: null,
    groups: [],
    archive: null,
    dismissed: false,
    existing_project_id: null,
    existing_project_name: null,
    assets_total: 4,
    matches: [],
    ...overrides,
  };
}

function makeScanState(): LibraryScanState {
  return {
    scan: null,
    running: false,
    error: null,
    loaded: true,
    refresh: vi.fn(),
    adopt: vi.fn(),
  };
}

/** The plan a `create-project` door is issued from. The plan names the one
 *  project the create will make: its name, root and member count. */
function createPlan(target: string): OperationPlan {
  return {
    plan_id: `plan-create:${target}`,
    workflow: "create-project",
    target,
    steps: [{ index: 0, op: "create-project", summary: "create 1 project" }],
    review: {
      workflow: "create-project",
      target,
      moves: 0,
      creates: 1,
      adopts: 0,
      deletes: 0,
      members: 4,
      groups: [],
      cover: null,
      excluded: [],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [{ name: "Moai statue", root: target, members: 4 }],
    },
  };
}

/** The plan a `library-scan` door is issued from: one step, no counts, and the
 *  folder it walks as its target. */
function scanPlan(target: string): OperationPlan {
  return {
    plan_id: `plan-scan:${target}`,
    workflow: "library-scan",
    target,
    steps: [{ index: 0, op: "scan", summary: `walk '${target || "the library"}'` }],
    review: {
      workflow: "library-scan",
      target,
      moves: 0,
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
    },
  };
}

/** One finished `create-project` row, so a submit has an answer to poll. */
function createOperation(target: string): Operation {
  return {
    id: "op-create",
    workflow: "create-project",
    target,
    status: "done",
    submitted_by: "operator",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:01Z",
    finished_at: "2026-01-01T00:00:02Z",
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [
      {
        index: 0,
        op: "create-project",
        status: "done",
        result: { status: "created", name: "Moai statue", project_id: "project-1" },
        error: null,
        started_at: null,
        finished_at: null,
      },
    ],
  };
}

function extractPlan(target: string): OperationPlan {
  return {
    plan_id: `plan-extract:${target}`,
    workflow: "extract-and-create",
    target,
    steps: [
      { index: 0, op: "extract", summary: "extract 14 files" },
      { index: 1, op: "create-project", summary: "create 1 project" },
    ],
    review: {
      workflow: "extract-and-create",
      target,
      moves: 0,
      creates: 1,
      adopts: 0,
      deletes: 0,
      members: 14,
      groups: [],
      cover: null,
      excluded: [],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [{ name: "Moai statue", root: target, members: 14 }],
      entries: [],
    },
  };
}

type Props = React.ComponentProps<typeof BundlePrimaryAction>;

function renderAction(overrides: Partial<Props> = {}) {
  const handlers = {
    onCreated: vi.fn(),
    onArranged: vi.fn(),
    onArchiveCreated: vi.fn(),
    onScanChanged: vi.fn(),
    onUnauthorized: vi.fn(),
  };
  const props: Props = {
    row: makeRow(),
    canContribute: true,
    canScan: false,
    scan: makeScanState(),
    actionsLocked: false,
    name: "Moai statue",
    shape: undefined,
    excluded: [],
    ...handlers,
    ...overrides,
  };
  render(<BundlePrimaryAction {...props} />);
  return handlers;
}

function primary(): HTMLElement {
  const node = document.querySelector<HTMLElement>("[data-bundle-primary]");
  if (!node) throw new Error("no primary slot");
  return node;
}

beforeEach(() => {
  planOperationMock.mockReset();
  planOperationMock.mockImplementation(async input => {
    if (input.workflow === "extract-and-create") return extractPlan(input.target);
    if (input.workflow === "library-scan") return scanPlan(input.target);
    return createPlan(input.target);
  });
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
  operationsApi.submitOperation.mockReset();
  operationsApi.submitOperation.mockResolvedValue(createOperation("Moai"));
  operationsApi.getOperation.mockReset();
  operationsApi.getOperation.mockResolvedValue(createOperation("Moai"));
});

afterEach(cleanup);

describe("BundlePrimaryAction: one outcome per row state", () => {
  it("gives a ready row the create door and no sentence", () => {
    renderAction();

    expect(primary().getAttribute("data-bundle-primary")).toBe("ready");
    expect(screen.getByRole("button", { name: "Create project" })).toBeTruthy();
    expect(document.querySelector(".review-primary-reason")).toBeNull();
  });

  it("offers the create door's one action once the plan lands, and submits it once", async () => {
    // The door spent a round trip computing a plan, so it must END in something
    // the operator can press. The plan names the one project the create will
    // make, so the label's name and count both come from the review.
    renderAction();

    fireEvent.click(screen.getByRole("button", { name: "Create project" }));

    const action = await screen.findByRole("button", { name: "Create 'Moai statue' from 4 files" });
    expect(action.getAttribute("data-create-action-button")).toBe("true");
    expect(document.querySelector("[data-create-no-action-reason]")).toBeNull();

    fireEvent.click(action);
    await waitFor(() => expect(operationsApi.submitOperation).toHaveBeenCalledTimes(1));
  });

  it("gives an archive-first row the extract-and-create door, labelled with its file count", async () => {
    renderAction({
      row: makeRow({
        key: "import/Moai.zip",
        rel_path: "import/Moai.zip",
        status: "blocked",
        blocked_reason: "archive_only",
        archive: null,
      }),
    });

    expect(primary().getAttribute("data-bundle-primary")).toBe("extract-first");
    // The panel plans on mount, so its own action label carries the count.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Extract and create 'Moai statue' from 14 files" }),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole("button", { name: "Create project" })).toBeNull();
  });

  it("gives a not-scanned row the folder scan, in the detail surface's words", () => {
    renderAction({
      row: makeRow({
        status: "blocked",
        blocked_reason: "unresolved_directory",
      }),
      canScan: true,
    });

    expect(primary().getAttribute("data-bundle-primary")).toBe("not-scanned");
    expect(screen.getByRole("button", { name: "Scan this folder" })).toBeTruthy();
  });

  it("opens the folder's review in a dialog and leaves the primary slot ONE control", async () => {
    // The plan's narration used to render in the row itself; measured, a review
    // node in the inspector's slot pushed everything under it down (Mf-6olg).
    renderAction({
      row: makeRow({
        status: "blocked",
        blocked_reason: "unresolved_directory",
      }),
      canScan: true,
    });

    const slot = primary().querySelector<HTMLElement>('[data-scan-surface="detail"]');
    if (!slot) throw new Error("the detail scan surface is not rendered");
    fireEvent.click(within(slot).getByRole("button", { name: "Scan this folder" }));

    const dialog = await screen.findByRole("dialog", { name: "Scan 'Moai'" });
    const review = await within(dialog).findByRole("group", { name: "Library scan review" });
    expect(within(review).getByText("walk 'Moai'")).toBeTruthy();
    // The confirmation is the panel's own, and it names the folder.
    expect(within(dialog).getByRole("button", { name: "Scan 'Moai'" })).toBeTruthy();
    // The slot behind it stays one control, inside the primary slot.
    expect(within(slot).getAllByRole("button")).toHaveLength(1);
    expect(slot.querySelector("[data-scan-plan]")).toBeNull();
    // Cancel closes without writing.
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(operationsApi.submitOperation).not.toHaveBeenCalled();
  });

  it("gives a not-scanned row no dialog until it is opened", () => {
    renderAction({
      row: makeRow({ status: "blocked", blocked_reason: "unresolved_directory" }),
      canScan: true,
    });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();
  });

  it("gives an already-project row no door and one sentence", () => {
    renderAction({
      row: makeRow({
        existing_project_id: "p-1",
        existing_project_name: "Moai statue",
        existing_project_match: "marker",
      }),
    });

    expect(primary().getAttribute("data-bundle-primary")).toBe("already-project");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelector(".review-primary-reason")?.textContent).toBe(
      "Already created as project Moai statue",
    );
  });

  it("gives a dismissed row no door and one sentence", () => {
    renderAction({ row: makeRow({ dismissed: true }) });

    expect(primary().getAttribute("data-bundle-primary")).toBe("dismissed");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelector(".review-primary-reason")?.textContent).toBe(
      "This bundle is dismissed. Undo dismiss puts it back in the queue.",
    );
  });

  it("stands a sentence where a chosen shape cannot be enacted, and opens no door at all", () => {
    renderAction({
      shape: "manual",
      row: makeRow({
        matches: [
          {
            shape: "one-project",
            rule: "engine:one-project",
            confidence: "high",
            model_count: 3,
            image_count: 1,
            text_count: 0,
            other_count: 0,
            note: null,
            creatable: true,
          },
          {
            shape: "manual",
            rule: "manual",
            confidence: "low",
            model_count: 3,
            image_count: 1,
            text_count: 0,
            other_count: 0,
            note: "needs arranging first: one project per top folder",
            creatable: false,
          },
        ],
      }),
    });

    expect(primary().getAttribute("data-bundle-primary")).toBe("ready");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(document.querySelector(".review-primary-reason")?.textContent).toBe(
      "needs arranging first: one project per top folder",
    );
  });

  it("falls back to the client's own sentence when the server sent no note", () => {
    renderAction({
      shape: "manual",
      row: makeRow({
        matches: [
          {
            shape: "manual",
            rule: "manual",
            confidence: "low",
            model_count: 3,
            image_count: 1,
            text_count: 0,
            other_count: 0,
            note: null,
            creatable: false,
          },
        ],
      }),
    });

    expect(document.querySelector(".review-primary-reason")?.textContent).toBe(
      "This match needs its files arranged first.",
    );
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("gives a viewer no door in any actionable state", () => {
    renderAction({ canContribute: false });
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    cleanup();

    renderAction({
      canContribute: false,
      row: makeRow({ key: "A.zip", rel_path: "A.zip", status: "blocked", blocked_reason: "archive_only" }),
    });
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    cleanup();

    renderAction({
      canContribute: false,
      canScan: false,
      row: makeRow({ status: "blocked", blocked_reason: "unresolved_directory" }),
    });
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
