// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The dialog's per-project runners plan, submit and poll through the operations
// domain module, so it is mocked here - the same seam `OperationPanel.test.tsx`
// installs. The original is spread back so every other export keeps working.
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

/** The grown files a plan reports, per project: A+B+C sums to four. */
const MEMBERS: Record<string, number> = { A: 2, B: 1, C: 1 };

const TARGETS: readonly AdoptTarget[] = [
  { projectId: "A", name: "Alpha", count: 2 },
  { projectId: "B", name: "Beta", count: 3 },
];

const THREE: readonly AdoptTarget[] = [
  { projectId: "A", name: "Alpha", count: 2 },
  { projectId: "B", name: "Beta", count: 1 },
  { projectId: "C", name: "Gamma", count: 1 },
];

/** A promise the test settles by hand, so a plan or a submit can be held open. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => {
    resolve = done;
  });
  return { promise, resolve };
}

/** An adopt plan for one target, carrying that project's own file count. */
function makeAdoptPlan(target: string, overrides: Partial<Review> = {}): OperationPlan {
  const members = overrides.members ?? MEMBERS[target] ?? 2;
  const review: Review = {
    workflow: "adopt",
    target,
    moves: 0,
    creates: 0,
    adopts: members,
    deletes: 0,
    members,
    groups: members === 0 ? [] : [{ name: "Core", members, models: members }],
    cover: null,
    excluded: [],
    existing_project_id: null,
    existing_project_name: null,
    move_list: [],
    projects: [],
    ...overrides,
  };
  return {
    plan_id: `plan-${target}`,
    workflow: "adopt",
    target,
    steps: [{ index: 0, op: "adopt", summary: `add ${members} files` }],
    review,
  };
}

/** The project an operation id or plan id belongs to. */
function targetOf(id: string): string {
  return id.replace(/^op-/, "").replace(/^plan-/, "").replace(/^live-/, "");
}

function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-A",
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

/** The batch's ONE confirm, once every child has answered its plan. */
async function submitButton(): Promise<HTMLButtonElement> {
  return waitFor(() => {
    const node = document.querySelector("[data-adopt-batch-submit]");
    expect(node).not.toBeNull();
    return node as HTMLButtonElement;
  });
}

/** The projects the batch lists, in the order it lists them. */
function listedProjects(dialog: HTMLElement): (string | null)[] {
  return Array.from(dialog.querySelectorAll("[data-adopt-batch-project]")).map(node =>
    node.getAttribute("data-adopt-batch-project"),
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  planOperationMock.mockImplementation(async request => makeAdoptPlan(request.target));
  submitOperationMock.mockImplementation(async request =>
    makeOperation({ id: `op-${request.planId}`, target: targetOf(request.planId) }),
  );
  getOperationMock.mockImplementation(async id =>
    makeOperation({ id, target: targetOf(id), status: "running" }),
  );
  listOperationsMock.mockResolvedValue([]);
});

afterEach(cleanup);

describe("AdoptBatchDialog", () => {
  it("(a) lists every selected project in one dialog with one outcome-labelled confirm", async () => {
    // One review over the whole selection: every chosen project listed in the
    // queue's order with its own facts, one total, one confirm - and no
    // per-project wizard controls anywhere.
    renderDialog(THREE);

    const dialog = screen.getByRole("dialog") as HTMLElement;
    expect(dialog.querySelector("h2")?.textContent).toBe("Add files in 3 projects");

    const list = dialog.querySelector("ul.review-detail-facts[data-adopt-batch-list]");
    expect(list?.getAttribute("aria-label")).toBe("Projects in this batch");

    await waitFor(() => expect(listedProjects(dialog)).toEqual(["A", "B", "C"]));
    const items = Array.from(dialog.querySelectorAll("[data-adopt-batch-project]"));
    expect(items.map(item => item.querySelector("h3")?.textContent)).toEqual([
      "Alpha",
      "Beta",
      "Gamma",
    ]);
    // Each row states what that project's own plan would add.
    await waitFor(() =>
      expect(
        items.map(item => item.querySelector("[data-adopt-batch-project-facts]")?.textContent),
      ).toEqual([
        "Add 2 files in 1 group - Core 2",
        "Add 1 file in 1 group - Core 1",
        "Add 1 file in 1 group - Core 1",
      ]),
    );

    const total = await waitFor(() => {
      const node = dialog.querySelector("[data-adopt-batch-total]");
      expect(node?.textContent).toBe("Adding 4 files to 3 projects");
      return node as HTMLElement;
    });
    expect(total.getAttribute("role")).toBe("status");

    const submit = dialog.querySelectorAll("[data-adopt-batch-submit]");
    expect(submit).toHaveLength(1);
    expect(submit[0].textContent).toBe("Add all 4 files to 3 projects");

    // No Next, no Skip, no Finish and no per-project confirm: Close is the only
    // other control in the dialog.
    expect(dialog.querySelector("[data-adopt-batch-next]")).toBeNull();
    expect(dialog.querySelector("[data-adopt-batch-skip]")).toBeNull();
    expect(dialog.querySelector("[data-adopt-batch-finish]")).toBeNull();
    expect(dialog.querySelector("[data-adopt-batch-action-button]")).toBeNull();
    expect(Array.from(dialog.querySelectorAll("button")).map(button => button.textContent)).toEqual([
      "Close",
      "Add all 4 files to 3 projects",
    ]);
  });

  it("(b) submits one adopt per project from one click, each with its own plan and key", async () => {
    const { onChanged } = renderDialog(THREE);
    const submit = await submitButton();
    fireEvent.click(submit);

    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(3));

    for (const target of ["A", "B", "C"]) {
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "adopt",
        target,
        params: {},
      });
      expect(listOperationsMock).toHaveBeenCalledWith({
        workflow: "adopt",
        target,
        limit: 20,
      });
    }
    expect(planOperationMock).toHaveBeenCalledTimes(3);
    expect(listOperationsMock).toHaveBeenCalledTimes(3);

    const requests = submitOperationMock.mock.calls.map(([request]) => request);
    expect(new Set(requests.map(request => request.planId))).toEqual(
      new Set(["plan-A", "plan-B", "plan-C"]),
    );
    const keys = requests.map(request => request.idempotencyKey);
    expect(keys.every(key => typeof key === "string" && key !== "")).toBe(true);
    expect(new Set(keys).size).toBe(3);

    // Every project names its own state once the round is done, the confirm is
    // spent, and the host hears about the round.
    await waitFor(() => {
      for (const target of ["A", "B", "C"]) {
        expect(
          document.querySelector(`[data-adopt-batch-status="${target}"]`)?.textContent,
        ).toBe("Queued");
      }
    });
    expect(document.querySelector("[data-adopt-batch-submit]")).toBeNull();
    // Every project queued, so there is nothing partial to report.
    expect(document.querySelector("[data-adopt-batch-partial]")).toBeNull();
    expect(onChanged).toHaveBeenCalled();
  });

  it("(c) a second click dispatched in the same gesture sends nothing more", async () => {
    renderDialog(THREE);
    const submit = await submitButton();

    // Both clicks land before React can re-render the disabled control, so only
    // the handler's own sync guard can stop the second one.
    act(() => {
      fireEvent.click(submit);
      fireEvent.click(submit);
    });

    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(document.querySelector("[data-adopt-batch-submit]")).toBeNull());
    expect(submitOperationMock).toHaveBeenCalledTimes(3);
    expect(planOperationMock).toHaveBeenCalledTimes(3);
  });

  it("(d) names a refused project with the server's sentence and leaves it out of the confirm", async () => {
    const refusal = "the plan was computed against a library that moved: plan again";
    planOperationMock.mockImplementation(async request => {
      if (request.target === "B") throw new Error(refusal);
      return makeAdoptPlan(request.target);
    });
    renderDialog(THREE);

    const refused = await waitFor(() => {
      const node = document.querySelector(
        '[data-adopt-batch-project="B"] [data-adopt-batch-refused]',
      );
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(refused.textContent).toBe(refusal);
    expect(refused.getAttribute("role")).toBe("alert");

    // The confirm and the total count only the two projects that can be added.
    const submit = await submitButton();
    expect(submit.textContent).toBe("Add all 3 files to 2 projects");
    expect(document.querySelector("[data-adopt-batch-total]")?.textContent).toBe(
      "Adding 3 files to 2 projects; 1 project cannot be added",
    );

    fireEvent.click(submit);
    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(2));
    expect(submitOperationMock.mock.calls.map(([request]) => request.planId)).toEqual([
      "plan-A",
      "plan-C",
    ]);
  });

  it("(e) names the project that failed to queue and says the rest ran", async () => {
    const refusal = "an operation over those paths is already queued";
    submitOperationMock.mockImplementation(async request => {
      if (request.planId === "plan-B") throw new Error(refusal);
      return makeOperation({
        id: `op-${request.planId}`,
        target: targetOf(request.planId),
      });
    });
    renderDialog(THREE);

    fireEvent.click(await submitButton());

    // Every project was attempted, in the queue's order: one refusal never stops
    // the others.
    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(3));

    const failure = await waitFor(() => {
      const node = document.querySelector('[data-adopt-batch-failure="B"]');
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(failure.textContent).toBe(refusal);
    expect(failure.getAttribute("role")).toBe("alert");

    await waitFor(() =>
      expect(document.querySelector('[data-adopt-batch-status="A"]')?.textContent).toBe("Queued"),
    );
    expect(document.querySelector('[data-adopt-batch-status="C"]')?.textContent).toBe("Queued");
    expect(document.querySelector('[data-adopt-batch-status="B"]')).toBeNull();

    await waitFor(() =>
      expect(document.querySelector("[data-adopt-batch-partial]")?.textContent).toBe(
        "1 project did not queue; the rest still ran. Nothing is rolled back.",
      ),
    );
  });

  it("(f) waits on the plans and offers no confirm while one is still being read", async () => {
    const pending = deferred<OperationPlan>();
    planOperationMock.mockImplementation(request =>
      request.target === "B" ? pending.promise : Promise.resolve(makeAdoptPlan(request.target)),
    );
    renderDialog(THREE);

    await waitFor(() =>
      expect(document.querySelector("[data-adopt-batch-total]")?.textContent).toBe(
        "Reading the plans for 3 projects",
      ),
    );
    expect(
      document.querySelector('[data-adopt-batch-project="B"] [data-adopt-batch-planning]')
        ?.textContent,
    ).toBe("Reading the plan");
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.querySelector("[data-adopt-batch-submit]")).toBeNull();
  });

  it("(g) offers no confirm and says nothing can be added when every plan refuses", async () => {
    planOperationMock.mockRejectedValue(new Error("a scan is running: plan again"));
    renderDialog(THREE);

    await waitFor(() =>
      expect(document.querySelectorAll("[data-adopt-batch-refused]")).toHaveLength(3),
    );
    expect(
      Array.from(document.querySelectorAll("[data-adopt-batch-refused]")).every(
        node => node.getAttribute("role") === "alert",
      ),
    ).toBe(true);
    await waitFor(() =>
      expect(document.querySelector("[data-adopt-batch-total]")?.textContent).toBe(
        "Nothing can be added",
      ),
    );
    expect(document.querySelector("[data-adopt-batch-submit]")).toBeNull();
  });

  it("(h) never plans or submits a project whose adopt is already in flight", async () => {
    listOperationsMock.mockImplementation(async request =>
      request?.target === "B"
        ? [makeOperation({ id: "op-live-B", target: "B", status: "running", submitted_by: "u2" })]
        : [],
    );
    renderDialog(THREE);

    const flight = await waitFor(() => {
      const node = document.querySelector(
        '[data-adopt-batch-project="B"] [data-adopt-batch-inflight]',
      );
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(flight.textContent).toBe(
      "An operation for this project is already in flight (submitted by u2) - it is not queued again.",
    );

    const submit = await submitButton();
    expect(submit.textContent).toBe("Add all 3 files to 2 projects");
    expect(planOperationMock).not.toHaveBeenCalledWith({
      workflow: "adopt",
      target: "B",
      params: {},
    });
    expect(planOperationMock).toHaveBeenCalledTimes(2);

    fireEvent.click(submit);
    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(2));
    expect(
      submitOperationMock.mock.calls.some(([request]) => request.planId === "plan-B"),
    ).toBe(false);
  });

  it("(i) gives a viewer no dialog and issues no read at all", async () => {
    renderDialog(THREE, { canContribute: false });

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelector("[data-adopt-batch-list]")).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(listOperationsMock).not.toHaveBeenCalled();
  });

  it("(j) keeps a single project's flow unchanged", async () => {
    const onClose = vi.fn();
    renderDialog([{ projectId: "B", name: "Beta", count: 1 }], { onClose });

    expect(screen.getByRole("dialog", { name: "Add 1 file" })).toBeTruthy();
    expect(document.querySelector("[data-adopt-progress]")?.textContent).toBe(
      "Project 1 of 1 - Beta",
    );
    expect(document.querySelector("[data-adopt-batch-list]")).toBeNull();
    expect(document.querySelector("[data-adopt-batch-submit]")).toBeNull();
    await waitFor(() => expect(document.querySelector("[data-adopt-batch-plan]")).not.toBeNull());

    const finish = document.querySelector("[data-adopt-batch-finish]") as HTMLButtonElement;
    expect(finish).not.toBeNull();
    expect(finish.disabled).toBe(false);
    fireEvent.click(finish);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("(k) never orphans focus to <body> when the confirm leaves the DOM", async () => {
    renderDialog(THREE);
    const submit = await submitButton();
    const dialog = screen.getByRole("dialog") as HTMLElement;

    // jsdom does not move focus on a click, so focus the control by hand: the
    // pressed button is the one that leaves the DOM, and it has to be the active
    // element for its removal to be the thing this test is about.
    submit.focus();
    fireEvent.click(submit);

    await waitFor(() => expect(document.querySelector("[data-adopt-batch-submit]")).toBeNull());
    expect(document.activeElement).not.toBe(document.body);
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it("(l) re-homes focus off the disabled confirm while the round is still in flight", async () => {
    const pending = deferred<Operation>();
    submitOperationMock.mockReturnValue(pending.promise);
    renderDialog(THREE);

    const submit = await submitButton();
    const dialog = screen.getByRole("dialog") as HTMLElement;
    const closeButton = within(dialog).getByRole("button", { name: "Close" });

    submit.focus();
    fireEvent.click(submit);

    // While the round is out the confirm is still on screen, disabled and
    // loading; focus must have moved to Close rather than sitting on a control
    // no browser keeps focused.
    await waitFor(() => expect(submit.matches(":disabled")).toBe(true));
    await waitFor(() => expect(document.activeElement).toBe(closeButton));
    expect((document.activeElement as HTMLElement).matches(":disabled")).toBe(false);
  });

  it("(m) names a project with nothing to add and leaves it out of the confirm", async () => {
    planOperationMock.mockImplementation(async request =>
      request.target === "B" ? makeAdoptPlan("B", { members: 0 }) : makeAdoptPlan(request.target),
    );
    renderDialog(THREE);

    const refused = await waitFor(() => {
      const node = document.querySelector(
        '[data-adopt-batch-project="B"] [data-adopt-batch-refused]',
      );
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(refused.textContent).toBe("Every file in this folder is already in the project.");
    expect(refused.getAttribute("role")).toBe("alert");
    // Plain text, never the rejection surface's link: a batch rows carries no
    // control of its own.
    expect(refused.querySelector("a")).toBeNull();

    const submit = await submitButton();
    expect(submit.textContent).toBe("Add all 3 files to 2 projects");
    expect(document.querySelector("[data-adopt-batch-total]")?.textContent).toBe(
      "Adding 3 files to 2 projects; 1 project cannot be added",
    );
  });

  it("(n) leaves an in-flight project out of the label and the total, with no refusal tail", async () => {
    listOperationsMock.mockImplementation(async request =>
      request?.target === "C"
        ? [makeOperation({ id: "op-live-C", target: "C", status: "queued", submitted_by: "u9" })]
        : [],
    );
    renderDialog(THREE);

    const flight = await waitFor(() => {
      const node = document.querySelector(
        '[data-adopt-batch-project="C"] [data-adopt-batch-inflight]',
      );
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    expect(flight.textContent).toBe(
      "An operation for this project is already in flight (submitted by u9) - it is not queued again.",
    );

    const total = await waitFor(() => {
      const node = document.querySelector("[data-adopt-batch-total]");
      expect(node?.textContent).toBe("Adding 3 files to 2 projects");
      return node as HTMLElement;
    });
    // An in-flight project is not a refusal: it never appears in the tail.
    expect(total.textContent).not.toContain("cannot be added");

    const submit = await submitButton();
    expect(submit.textContent).toBe("Add all 3 files to 2 projects");
    expect(planOperationMock).not.toHaveBeenCalledWith({
      workflow: "adopt",
      target: "C",
      params: {},
    });
  });

  it("closes a batch dialog from Close, once", async () => {
    const onClose = vi.fn();
    renderDialog(THREE, { onClose });

    const dialog = screen.getByRole("dialog") as HTMLElement;
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
