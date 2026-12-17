// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

// The dialog mounts a real `OperationPanel`, so the panel's domain module is
// mocked here - the same seam `OperationPanel.test.tsx` installs. The original is
// spread back so every other export keeps working.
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
import AdoptBatchDialog, { type AdoptTarget } from "./AdoptBatchDialog";

const planOperationMock = vi.mocked(planOperation);
const submitOperationMock = vi.mocked(submitOperation);
const getOperationMock = vi.mocked(getOperation);
const listOperationsMock = vi.mocked(listOperations);

const TARGETS: readonly AdoptTarget[] = [
  { projectId: "A", name: "Alpha", count: 2 },
  { projectId: "B", name: "Beta", count: 3 },
];

/** An adopt plan for one target. */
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
    id: "op-a",
    workflow: "adopt",
    target: "A",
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

function renderDialog(
  targets: readonly AdoptTarget[] = TARGETS,
  overrides: Partial<{ canContribute: boolean; onChanged: () => void; onClose: () => void }> = {},
) {
  const onChanged = overrides.onChanged ?? vi.fn();
  const onClose = overrides.onClose ?? vi.fn();
  const view = render(
    <AdoptBatchDialog
      targets={targets}
      canContribute={overrides.canContribute ?? true}
      onChanged={onChanged}
      onClose={onClose}
    />,
  );
  return { ...view, onChanged, onClose };
}

/** The review's ONE confirm, as `OperationPanel.test.tsx` finds a door's action
 *  button: the panel's own `data-<prefix>-action-button` flag. */
function actionButton(): HTMLButtonElement | null {
  return document.querySelector("[data-adopt-batch-action-button]");
}

function control(attribute: string): HTMLButtonElement | null {
  return document.querySelector(`[${attribute}]`);
}

/** Waits for the current target's plan and presses its confirm, so the first
 *  adopt is queued and the dialog is watching it. */
async function submitCurrentAdopt(): Promise<void> {
  const action = await waitFor(() => {
    const node = actionButton();
    expect(node).not.toBeNull();
    return node as HTMLButtonElement;
  });
  fireEvent.click(action);
  await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  vi.resetAllMocks();
  planOperationMock.mockImplementation(async request => makeAdoptPlan(request.target));
  submitOperationMock.mockResolvedValue(makeOperation({ id: "op-a", target: "A" }));
  getOperationMock.mockResolvedValue(makeOperation({ id: "op-a", target: "A", status: "running" }));
  listOperationsMock.mockResolvedValue([]);
});

afterEach(cleanup);

describe("AdoptBatchDialog", () => {
  it("never plans the next project while the current adopt is in flight", async () => {
    // One adopt plan cannot cover two projects, and two at once would race on
    // the same roster: while A runs, B is not planned and Next/Skip do nothing.
    renderDialog();

    expect(document.querySelector("[data-adopt-progress]")?.textContent).toBe(
      "Project 1 of 2 - Alpha",
    );
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "adopt",
        target: "A",
        params: {},
      }),
    );
    expect(planOperationMock).toHaveBeenCalledTimes(1);

    await submitCurrentAdopt();

    await waitFor(() => expect(control("data-adopt-batch-next")?.disabled).toBe(true));
    const skip = control("data-adopt-batch-skip") as HTMLButtonElement;
    expect(skip.disabled).toBe(true);

    fireEvent.click(control("data-adopt-batch-next") as HTMLButtonElement);
    fireEvent.click(skip);
    await act(async () => {
      await Promise.resolve();
    });

    expect(planOperationMock).toHaveBeenCalledTimes(1);
    expect(planOperationMock).not.toHaveBeenCalledWith({
      workflow: "adopt",
      target: "B",
      params: {},
    });
    expect(document.querySelector("[data-adopt-progress]")?.textContent).toBe(
      "Project 1 of 2 - Alpha",
    );
  });

  it("advances to the next project and plans it once the current adopt settles", async () => {
    // Nothing auto-advances: the operator presses Next, and only then is the
    // second target planned - alone, with no params of its own.
    let settled = false;
    getOperationMock.mockImplementation(async () =>
      makeOperation({ id: "op-a", target: "A", status: settled ? "done" : "running" }),
    );
    const { onChanged } = renderDialog();

    await submitCurrentAdopt();
    await waitFor(() => expect(control("data-adopt-batch-next")?.disabled).toBe(true));

    settled = true;
    const next = await waitFor(
      () => {
        const node = control("data-adopt-batch-next") as HTMLButtonElement | null;
        expect(node?.disabled).toBe(false);
        return node as HTMLButtonElement;
      },
      { timeout: 3000 },
    );

    fireEvent.click(next);

    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "adopt",
        target: "B",
        params: {},
      }),
    );
    expect(planOperationMock).toHaveBeenCalledTimes(2);
    expect(document.querySelector("[data-adopt-progress]")?.textContent).toBe(
      "Project 2 of 2 - Beta",
    );
    expect(onChanged).toHaveBeenCalled();
  });

  it("clears the wait on advance, so the next project's Next is usable", async () => {
    // `pending` closes the one-frame window after confirm, and it must not leak
    // into the next project: otherwise B could never move on to C.
    let settled = false;
    getOperationMock.mockImplementation(async () =>
      makeOperation({ id: "op-a", target: "A", status: settled ? "done" : "running" }),
    );
    renderDialog([
      { projectId: "A", name: "Alpha", count: 2 },
      { projectId: "B", name: "Beta", count: 3 },
      { projectId: "C", name: "Gamma", count: 1 },
    ]);

    await submitCurrentAdopt();
    settled = true;
    const next = await waitFor(
      () => {
        const node = control("data-adopt-batch-next") as HTMLButtonElement | null;
        expect(node?.disabled).toBe(false);
        return node as HTMLButtonElement;
      },
      { timeout: 3000 },
    );
    fireEvent.click(next);

    await waitFor(() =>
      expect(document.querySelector("[data-adopt-progress]")?.textContent).toBe(
        "Project 2 of 3 - Beta",
      ),
    );
    expect((control("data-adopt-batch-next") as HTMLButtonElement).disabled).toBe(false);
    expect((control("data-adopt-batch-skip") as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps Finish and Skip reachable when the plan is refused with a 409", async () => {
    // The refusal is the server's sentence, shown verbatim; the escape hatch is
    // the footer, which stays even though no operation ever reached the page.
    const refusal = "the plan was computed against a library that moved: plan again";
    planOperationMock.mockRejectedValue(new Error(refusal));
    renderDialog();

    const alert = await waitFor(() => {
      const node = document.querySelector("[data-adopt-batch-plan-failure]");
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(alert.textContent).toBe(refusal);

    const finish = control("data-adopt-batch-finish") as HTMLButtonElement;
    const skip = control("data-adopt-batch-skip") as HTMLButtonElement;
    expect(finish).not.toBeNull();
    expect(finish.disabled).toBe(false);
    expect(skip).not.toBeNull();
    expect(skip.disabled).toBe(false);

    fireEvent.click(skip);
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "adopt",
        target: "B",
        params: {},
      }),
    );
  });

  it("closes from Finish whatever the plan's stage is", async () => {
    const onClose = vi.fn();
    renderDialog(TARGETS, { onClose });

    await waitFor(() => expect(actionButton()).not.toBeNull());
    const finish = control("data-adopt-batch-finish") as HTMLButtonElement;
    expect(finish).not.toBeNull();
    fireEvent.click(finish);

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("names a one-project dialog with the row's own door label", async () => {
    renderDialog([{ projectId: "B", name: "Beta", count: 3 }]);

    expect(document.querySelector("[role='dialog']")).not.toBeNull();
    expect(document.querySelector("[role='dialog'] h2")?.textContent).toBe("Add 3 files");
    expect(document.querySelector("[data-adopt-progress]")?.textContent).toBe(
      "Project 1 of 1 - Beta",
    );
    // One target: nothing to skip or advance to, but Finish is always there.
    expect(control("data-adopt-batch-skip")).toBeNull();
    expect(control("data-adopt-batch-next")).toBeNull();
    expect(control("data-adopt-batch-finish")).not.toBeNull();
  });

  it("names a batch dialog with the project count", () => {
    renderDialog();
    expect(document.querySelector("[role='dialog'] h2")?.textContent).toBe(
      "Add files in 2 projects",
    );
  });
});
