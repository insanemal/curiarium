// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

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
import type { OperationPlan } from "../../lib/api/operations";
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
    return createPlan(input.target);
  });
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
});

afterEach(cleanup);

describe("BundlePrimaryAction: one outcome per row state", () => {
  it("gives a ready row the create door and no sentence", () => {
    renderAction();

    expect(primary().getAttribute("data-bundle-primary")).toBe("ready");
    expect(screen.getByRole("button", { name: "Create project" })).toBeTruthy();
    expect(document.querySelector(".review-primary-reason")).toBeNull();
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
