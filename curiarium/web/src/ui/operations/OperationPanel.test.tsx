// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";

// The panel reads and writes the domain module directly, so the mock lives
// there. The original is spread back so every other export keeps working.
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
  undoOperation,
  type Operation,
  type OperationPlan,
  type OperationReview as Review,
} from "../../lib/api/operations";
import { UnauthorizedError } from "../../lib/api/http";
import OperationPanel from "./OperationPanel";
import { actionLabel, OPERATION_WORKFLOWS } from "./operationView";
import { projectHref } from "../../lib/route";
import type { OperationRun } from "./useOperationRun";

const planOperationMock = vi.mocked(planOperation);
const submitOperationMock = vi.mocked(submitOperation);
const getOperationMock = vi.mocked(getOperation);
const undoOperationMock = vi.mocked(undoOperation);
const listOperationsMock = vi.mocked(listOperations);

function makeReview(overrides: Partial<Review> = {}): Review {
  return {
    workflow: "split-and-create",
    target: "Container",
    moves: 3,
    creates: 3,
    adopts: 0,
    deletes: 0,
    members: 27,
    groups: [],
    cover: null,
    excluded: [],
    existing_project_id: null,
    existing_project_name: null,
    move_list: [
      { source: "Container/Alpha", target: "Alpha", kind: "dir", action: "hoist" },
      { source: "Container/Beta", target: "Beta", kind: "dir", action: "hoist" },
      { source: "Container/Gamma", target: "Gamma", kind: "dir", action: "hoist" },
    ],
    projects: [
      { name: "Alpha", root: "Alpha", members: 9 },
      { name: "Beta", root: "Beta", members: 9 },
      { name: "Gamma", root: "Gamma", members: 9 },
    ],
    ...overrides,
  };
}

function makePlan(overrides: Partial<OperationPlan> = {}): OperationPlan {
  return {
    plan_id: "plan-1",
    workflow: "split-and-create",
    target: "Container",
    steps: [{ index: 0, op: "move", summary: "hoist three folders" }],
    review: makeReview(),
    ...overrides,
  };
}

function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-7",
    workflow: "split-and-create",
    target: "Container",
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

/** An adopt plan with 171 files in 8 named groups, plus the folder's own `""`
 *  bucket - which is root files, not a group, so the label counts 8. */
function makeAdoptPlan(overrides: Partial<OperationPlan> = {}): OperationPlan {
  const groups = Array.from({ length: 8 }, (_, index) => ({
    name: `Group ${index + 1}`,
    members: 20,
    models: 20,
  }));
  groups.push({ name: "", members: 11, models: 11 });
  return {
    plan_id: "plan-adopt-1",
    workflow: "adopt",
    target: "p1",
    steps: [{ index: 0, op: "adopt", summary: "add 171 files" }],
    review: makeReview({
      workflow: "adopt",
      target: "p1",
      moves: 0,
      creates: 0,
      adopts: 1,
      members: 171,
      groups,
      by_role: { model: 171, image: 0, text: 0, archive: 0, other: 0 },
      excluded: [{ path: "Hydra/notes.psd", reason: "does not hold a model" }],
      existing_project_id: "p1",
      existing_project_name: "Hydra",
      move_list: [],
      projects: [],
    }),
    ...overrides,
  };
}

/** A complete run, so a test that reads ONE field cannot accidentally leave
 *  another (`busy`, `undo`, `reset`) `undefined` and silently pass. */
function makeRun(overrides: Partial<OperationRun> = {}): OperationRun {
  return {
    plan: makeAdoptPlan(),
    planFailure: null,
    submitFailure: null,
    pollFailure: null,
    undoFailure: null,
    operation: null,
    busy: false,
    orderedSteps: [],
    terminal: false,
    submit: vi.fn(async () => {}),
    undo: vi.fn(async () => null),
    reset: vi.fn(),
    ...overrides,
  };
}

/** The host's run, handed to a one-click adopt door. `overrides` are the panel's
 *  own props, spread last, so a case can state one door POLICY (who owns the
 *  narration) without restating the seam every other case reads. */
function injectedPanel(
  run: OperationRun,
  overrides: Partial<ComponentProps<typeof OperationPanel>> = {},
): ReactElement {
  return (
    <OperationPanel
      workflow="adopt"
      target="p1"
      canContribute
      injectedRun={run}
      variant="one-click"
      dataPrefix="adopt"
      {...overrides}
    />
  );
}

function actionButton(): HTMLButtonElement | null {
  return document.querySelector("[data-adopt-action]");
}

function renderPanel(
  overrides: Partial<ComponentProps<typeof OperationPanel>> = {},
): ReturnType<typeof render> {
  return render(
    <OperationPanel
      workflow="split-and-create"
      target="Container"
      params={{ shape: "split-top-folders" }}
      canContribute
      dataPrefix="split"
      {...overrides}
    />,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  planOperationMock.mockResolvedValue(makePlan());
  submitOperationMock.mockResolvedValue(makeOperation());
  getOperationMock.mockResolvedValue(makeOperation({ status: "done" }));
  listOperationsMock.mockResolvedValue([]);
  undoOperationMock.mockResolvedValue({
    operation_id: "op-7",
    undone: true,
    project_id: null,
    project_name: null,
    moves: 0,
    projects_removed: [],
  });
});

afterEach(cleanup);

describe("OperationPanel", () => {
  it("renders one review and one confirm, submits that plan's id and then narrates the run", async () => {
    // Catches a door that offers the action twice, submits anything but the
    // server-issued plan id, or loses the progress popup after the click.
    const { container } = renderPanel();

    const button = await screen.findByRole("button", { name: "Split into 3 projects" });
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByText("What will happen")).toBeTruthy();

    fireEvent.click(button);

    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
    expect(submitOperationMock).toHaveBeenCalledWith({
      planId: "plan-1",
      idempotencyKey: expect.any(String),
    });

    await waitFor(() => expect(container.querySelector("[data-split-dialog]")).toBeTruthy());
    expect(container.querySelector("[data-split-plan]")).toBeNull();
  });

  it("adopts a row already in flight for the same target and offers no second confirm", async () => {
    // Catches the second operation the resume rule forbids: the row is shown
    // instead of the review, and nothing is submitted over its paths.
    listOperationsMock.mockResolvedValue([
      makeOperation({ id: "op-9", status: "running", submitted_by: "u2" }),
    ]);
    const { container } = renderPanel();

    const sentence = await screen.findByText(/already in flight/);
    expect(sentence.textContent).toContain("submitted by u2");
    expect(container.querySelector('[data-split-in-flight="true"]')).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Split into 3 projects" })).toBeNull();

    const dialog = await screen.findByRole("dialog");
    expect(dialog.getAttribute("data-split-dialog")).toBe("true");
    expect(submitOperationMock).not.toHaveBeenCalled();
    // The plan READ is issued on mount beside the lookup, and it is a READ that
    // writes nothing: what the resume rule forbids is a second SUBMIT over the
    // same paths, which is the assertion above. Holding the plan back until the
    // lookup answers would delay a read the operator has already paid for.
    expect(submitOperationMock).not.toHaveBeenCalled();
  });

  it("does not announce a row it found already in flight as a submit", async () => {
    // Catches adopting a row another mount queued and announcing it as this
    // door's submit, which refetches the host's library on a mere navigation
    // (entering the Library during a running scan, Mf-ifmn / App.missing.test.tsx).
    listOperationsMock.mockResolvedValue([
      makeOperation({ id: "op-9", status: "running", submitted_by: "u2" }),
    ]);
    // The polled row stays running forever, so a legitimate finish-announcement
    // (onChanged, primed by changedReported) can never fire in this case.
    getOperationMock.mockResolvedValue(
      makeOperation({ id: "op-9", status: "running", submitted_by: "u2" }),
    );
    const onSubmitted = vi.fn();
    const onChanged = vi.fn();
    renderPanel({ onSubmitted, onChanged });

    expect(await screen.findByText(/already in flight/)).toBeTruthy();
    await act(async () => {
      await Promise.resolve();
    });

    expect(onSubmitted).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("announces the row its own submit queued exactly once", async () => {
    // This half stops someone "fixing" the case above by deleting the
    // announcement (the chip adoption and useLibraryScan's poll hang off this
    // signal): the guard must key on the row found at MOUNT, not silence every
    // submit.
    const onSubmitted = vi.fn();
    renderPanel({ onSubmitted });

    fireEvent.click(await screen.findByRole("button", { name: "Split into 3 projects" }));
    await waitFor(() => expect(onSubmitted).toHaveBeenCalledTimes(1));

    // The poll re-renders the same id and must not re-announce it.
    await act(async () => {
      await Promise.resolve();
    });
    expect(onSubmitted).toHaveBeenCalledTimes(1);
  });

  it("does not resume a terminal row for the target, and offers the review instead", async () => {
    // Catches a resume of finished work: a done row is not in flight, so its
    // confirm must be offered again rather than re-narrating an old operation.
    listOperationsMock.mockResolvedValue([
      makeOperation({ id: "op-9", status: "done", finished_at: "2026-01-01T00:01:00Z" }),
    ]);
    const { container } = renderPanel();

    expect(await screen.findByRole("button", { name: "Split into 3 projects" })).toBeTruthy();
    expect(container.querySelector('[data-split-in-flight="true"]')).toBeNull();
  });

  it("does not resume a row for another target of the same workflow", async () => {
    // Catches a lookup that matches the workflow but forgets the target: an
    // operation over "Other" says nothing about "Container".
    listOperationsMock.mockResolvedValue([makeOperation({ id: "op-9", target: "Other" })]);
    const { container } = renderPanel();

    expect(await screen.findByRole("button", { name: "Split into 3 projects" })).toBeTruthy();
    expect(container.querySelector('[data-split-in-flight="true"]')).toBeNull();
  });

  it("renders nothing and issues no request for a viewer", async () => {
    // Catches a write door mounted below contributor that still asks the server
    // to plan - and still shows a control the role cannot use.
    const { container } = renderPanel({ canContribute: false });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.innerHTML).toBe("");
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(listOperationsMock).not.toHaveBeenCalled();
  });

  it("hands a 401 from the in-flight lookup to the host", async () => {
    // Catches an expired session swallowed by the lookup: the shell is the one
    // that can sign the operator out.
    const onUnauthorized = vi.fn();
    listOperationsMock.mockRejectedValue(new UnauthorizedError());
    renderPanel({ onUnauthorized });

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
  });

  it("shows no action when the plan creates nothing because the project already exists", async () => {
    // A create whose plan names NO project is the server saying the work is
    // already done. The review still states it; a button over it would promise a
    // create that will not happen.
    planOperationMock.mockResolvedValue(
      makePlan({
        workflow: "create-project",
        target: "import/Moai",
        steps: [],
        review: makeReview({
          workflow: "create-project",
          target: "import/Moai",
          moves: 0,
          creates: 0,
          members: 0,
          move_list: [],
          projects: [],
          existing_project_id: "project-7",
          existing_project_name: "Moai statue",
        }),
      }),
    );
    const { container } = renderPanel({
      workflow: "create-project",
      target: "import/Moai",
      params: { name: "Moai statue", bundle: {} },
      dataPrefix: "create",
    });

    // The review is there, and it names the project that stopped the create...
    expect(await screen.findByText("What will happen")).toBeTruthy();
    expect(screen.getByText(/already exists, so there is nothing to create/)).toBeTruthy();
    // ...and there is no action at all, not merely a disabled one.
    expect(container.querySelector("[data-create-action-button]")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Create/ })).toBeNull();
    // The reason is the server's own sentence, verbatim, and the one door that
    // can act is the project that already exists.
    expect(container.querySelector("[data-create-no-action-reason]")?.textContent).toBe(
      'The project "Moai statue" already exists, so there is nothing to create.',
    );
    expect(container.querySelector("[data-create-no-action-door]")?.getAttribute("href")).toBe(
      "/projects/project-7",
    );
    expect(submitOperationMock).not.toHaveBeenCalled();
  });

  it("plans a trigger door on press, not on mount", async () => {
    // Catches a two-stage door that posts a plan for every row the operator
    // passes: the trigger must be the only thing that asks.
    renderPanel({ variant: "trigger", triggerLabel: "Create project from this match" });

    expect(screen.getByRole("button", { name: "Create project from this match" })).toBeTruthy();
    expect(planOperationMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Create project from this match" }));

    await waitFor(() => expect(planOperationMock).toHaveBeenCalledTimes(1));
  });

  it("hides the review behind its trigger until the trigger is pressed", async () => {
    // Catches a two-stage door that shows the review (and its action) before the
    // operator asked to see it.
    renderPanel({ variant: "trigger", triggerLabel: "Extract archive" });

    const trigger = await screen.findByRole("button", { name: "Extract archive" });
    expect(screen.queryByText("What will happen")).toBeNull();
    expect(trigger.getAttribute("data-split-trigger")).toBe("true");

    fireEvent.click(trigger);

    expect(await screen.findByText("What will happen")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Split into 3 projects" })).toBeTruthy();
  });

  it("evicts a finished run's popup when the host owns the narration", () => {
    // Catches a done row that paints its popup in the title row the host just
    // evicted it from: the Library title row folds the finished scan into its
    // own sentence, so a popup parked under it is that sentence twice.
    render(
      injectedPanel(
        makeRun({
          operation: makeOperation({
            workflow: "adopt",
            status: "done",
            finished_at: "2026-01-01T00:01:00Z",
          }),
        }),
        { inlineDone: false },
      ),
    );

    expect(document.querySelector("[data-adopt-dialog]")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a failed run's sentence in place whatever the host says", () => {
    // Catches a gate on `!isTerminal`, or on anything wider than `done`, which
    // would silently mute refusals - the one sentence an operator must still
    // read beside the command they just gave.
    render(
      injectedPanel(
        makeRun({
          operation: makeOperation({
            workflow: "adopt",
            status: "failed",
            error: "the move was refused",
            finished_at: "2026-01-01T00:01:00Z",
          }),
        }),
        { inlineDone: false },
      ),
    );

    const dialog = document.querySelector("[data-adopt-dialog]");
    expect(dialog).not.toBeNull();
    // The runner's own words, not a paraphrase: the refusal is the row's.
    expect(dialog?.textContent).toContain("the move was refused");
    expect(document.querySelector("[data-adopt-error]")).not.toBeNull();
  });

  it("keeps the finished popup when the prop is omitted", () => {
    // The regression lock for the injected-project path and every other door:
    // the default must stay `true`, so a run no title row owns still narrates
    // where it was started.
    render(
      injectedPanel(
        makeRun({
          operation: makeOperation({
            workflow: "adopt",
            status: "done",
            finished_at: "2026-01-01T00:01:00Z",
          }),
        }),
      ),
    );

    const dialog = document.querySelector("[data-adopt-dialog]");
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Done: 171 files added");
  });
});

describe("OperationPanel with an injected run", () => {
  it("draws the injected plan's label and asks the server for no plan of its own", async () => {
    // THE seam this door exists for: the host already planned, so a second plan
    // here would be a second answer that could disagree with the sentence the
    // operator just read. The lookup is silent for the same reason.
    const plan = makeAdoptPlan();
    const run = makeRun({ plan });
    render(injectedPanel(run));
    await act(async () => {
      await Promise.resolve();
    });

    expect(actionButton()?.textContent).toBe(actionLabel("adopt", plan.review));
    expect(actionButton()?.textContent).toBe("Add 171 files in 8 groups");
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(listOperationsMock).not.toHaveBeenCalled();
  });

  it("reads busy off the injected run, not off a request of its own", () => {
    // Catches a seam that draws the host's plan but keeps its own busy flag: the
    // button would stay live while the host's submit is in flight and queue a
    // second adopt of the same paths.
    const { rerender } = render(injectedPanel(makeRun({ busy: true })));

    expect(actionButton()?.disabled).toBe(true);
    expect(actionButton()?.getAttribute("aria-busy")).toBe("true");

    rerender(injectedPanel(makeRun({ busy: false })));

    expect(actionButton()?.disabled).toBe(false);
    expect(actionButton()?.hasAttribute("aria-busy")).toBe(false);
  });

  it("submits the injected run and never calls submitOperation itself", async () => {
    // Catches a seam that renders the host's label over its OWN submit: the
    // panel would queue an operation nobody's plan describes.
    const run = makeRun();
    render(injectedPanel(run));

    fireEvent.click(actionButton() as HTMLButtonElement);
    await act(async () => {
      await Promise.resolve();
    });

    expect(run.submit).toHaveBeenCalledTimes(1);
    expect(submitOperationMock).not.toHaveBeenCalled();
  });

  it("narrates progress off the injected run, from its row to its result", () => {
    // Catches a seam that submits the host's run but narrates none of it: the
    // operator would press the button and see nothing at all happen.
    const { rerender } = render(
      injectedPanel(makeRun({ operation: makeOperation({ workflow: "adopt", status: "queued" }) })),
    );

    const dialog = screen.getByRole("dialog", { name: "Adopt progress" });
    expect(dialog.getAttribute("data-adopt-dialog")).toBe("true");
    expect(dialog.textContent).toContain("The adopt is queued.");
    // The action is the row's stage's only control, and it is gone while the row
    // is on screen: a second submit over the same paths is what the resume rule
    // forbids.
    expect(actionButton()).toBeNull();

    rerender(
      injectedPanel(
        makeRun({
          operation: makeOperation({
            workflow: "adopt",
            status: "done",
            finished_at: "2026-01-01T00:01:00Z",
          }),
        }),
      ),
    );

    expect(document.querySelector("[data-adopt-result]")?.textContent).toBe(
      "Done: 171 files added",
    );
  });

  it("undoes through the injected run and never calls undoOperation itself", async () => {
    // Catches a seam that draws the host's row but folds it back through its own
    // request: the host's run would keep a row the server already undid, and the
    // undo would answer a different mount's operation.
    const run = makeRun({
      operation: makeOperation({
        workflow: "adopt",
        status: "done",
        finished_at: "2026-01-01T00:01:00Z",
        undo_state: "available",
      }),
    });
    render(injectedPanel(run));

    fireEvent.click(document.querySelector("[data-adopt-undo]") as HTMLButtonElement);
    await act(async () => {
      await Promise.resolve();
    });

    expect(run.undo).toHaveBeenCalledTimes(1);
    expect(undoOperationMock).not.toHaveBeenCalled();
  });

  it("offers no action for an injected run whose plan is null, and does not crash", () => {
    // A plan that has not answered (or a 409 from the planner) is "nothing to
    // offer yet": a button here would promise work no plan describes.
    const { container } = render(injectedPanel(makeRun({ plan: null })));

    expect(actionButton()).toBeNull();
    expect(container.querySelector("[data-adopt-plan-failure]")).toBeNull();
    expect(container.innerHTML).not.toBe("");
  });

  it("states the injected run's plan failure", () => {
    // Catches a seam that swallows the host's refusal: the operator would see an
    // empty banner and no reason for it.
    render(injectedPanel(makeRun({ plan: null, planFailure: "Failed to plan the adopt." })));

    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-adopt-plan-failure")).toBe("true");
    expect(alert.textContent).toBe("Failed to plan the adopt.");
    expect(actionButton()).toBeNull();
  });

  it("renders no review for the one-click door", () => {
    // The plan's detail is the HOST's dialog on the project page; a second copy
    // under the banner is what the rewrite removed. The label is the only place
    // a count may appear here, so the facts are absent as their own rows.
    render(injectedPanel(makeRun()));

    expect(screen.queryByText("What will happen")).toBeNull();
    expect(document.querySelector("[data-adopt-plan]")).toBeNull();
    expect(document.querySelector("[data-adopt-facts]")).toBeNull();
    expect(document.querySelector("[data-adopt-role]")).toBeNull();
    // The exact fact text, not the count inside the label.
    expect(screen.queryByText("171 files")).toBeNull();
    expect(screen.queryByText("8 groups")).toBeNull();
  });

  it("states the one-click door's nothing outcome instead of rendering silence", () => {
    // Today this door rendered NOTHING AT ALL when its plan had nothing to do:
    // the round trip was spent and its reason dropped on the floor.
    const base = makeAdoptPlan();
    const run = makeRun({
      plan: { ...base, review: { ...base.review, members: 0, groups: [] } },
    });
    const { container } = render(injectedPanel(run));

    expect(container.querySelector("[data-adopt-no-action-reason]")?.textContent).toBe(
      "Every file in this folder is already in the project.",
    );
    expect(container.querySelector("[data-adopt-no-action-door]")?.getAttribute("href")).toBe(
      "/projects/p1",
    );
    expect(actionButton()).toBeNull();
  });

  it("renders nothing for a viewer even when a run is injected", async () => {
    // The role gate is unchanged by the seam: a viewer gets no control at all,
    // and the host's run is not even looked at.
    const { container } = render(
      <OperationPanel
        workflow="adopt"
        target="p1"
        canContribute={false}
        injectedRun={makeRun()}
        variant="one-click"
        dataPrefix="adopt"
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.innerHTML).toBe("");
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(listOperationsMock).not.toHaveBeenCalled();
  });
});

describe("OperationPanel: every plan ends in exactly one outcome", () => {
  /** One plan per workflow, in the shape the SERVER issues it. `creates: 0` is
   *  NOT a nothing signal: adopt, extract, library-scan, enrich and the thumbnail
   *  fill all carry it while having real work to do. */
  type Case = {
    name: string;
    workflow: string;
    review: Partial<Review>;
  } & (
    | { outcome: "action"; label: string }
    | { outcome: "nothing"; reason: string; door: string | null }
  );

  const CASES: readonly Case[] = [
    {
      name: "create-project, nothing exists yet",
      label: "Create 'Moai statue' from 3 files",
      workflow: "create-project",
      review: {
        workflow: "create-project",
        target: "import/Moai",
        moves: 0,
        creates: 1,
        members: 3,
        move_list: [],
        projects: [{ name: "Moai statue", root: "import/Moai", members: 3 }],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "create-project, the project already exists",
      reason: 'The project "Moai statue" already exists, so there is nothing to create.',
      door: "project-7",
      workflow: "create-project",
      review: {
        workflow: "create-project",
        target: "import/Moai",
        moves: 0,
        creates: 0,
        members: 0,
        move_list: [],
        projects: [],
        existing_project_id: "project-7",
        existing_project_name: "Moai statue",
      },
      outcome: "nothing",
    },
    {
      name: "split-and-create",
      label: "Split into 3 projects",
      workflow: "split-and-create",
      review: {
        workflow: "split-and-create",
        target: "Container",
        moves: 3,
        creates: 3,
        members: 27,
        move_list: [
          { source: "Container/Alpha", target: "Alpha", kind: "dir", action: "hoist" },
          { source: "Container/Beta", target: "Beta", kind: "dir", action: "hoist" },
          { source: "Container/Gamma", target: "Gamma", kind: "dir", action: "hoist" },
        ],
        projects: [
          { name: "Alpha", root: "Alpha", members: 9 },
          { name: "Beta", root: "Beta", members: 9 },
          { name: "Gamma", root: "Gamma", members: 9 },
        ],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "adopt, 171 files",
      label: "Add 171 files in 8 groups",
      workflow: "adopt",
      review: {
        workflow: "adopt",
        target: "p1",
        moves: 0,
        creates: 0,
        adopts: 1,
        members: 171,
        groups: makeAdoptPlan().review.groups,
        move_list: [],
        projects: [],
        existing_project_id: "p1",
        existing_project_name: "Hydra",
      },
      outcome: "action",
    },
    {
      name: "adopt, nothing left to add",
      reason: "Every file in this folder is already in the project.",
      door: "p1",
      workflow: "adopt",
      review: {
        workflow: "adopt",
        target: "p1",
        moves: 0,
        creates: 0,
        adopts: 0,
        members: 0,
        groups: [],
        move_list: [],
        projects: [],
        existing_project_id: "p1",
        existing_project_name: "Hydra",
      },
      outcome: "nothing",
    },
    {
      name: "extract-and-create",
      label: "Extract and create 'Moai' from 14 files",
      workflow: "extract-and-create",
      review: {
        workflow: "extract-and-create",
        target: "import/Moai.zip",
        moves: 1,
        creates: 1,
        members: 14,
        projects: [{ name: "Moai", root: "Moai", members: 14 }],
        move_list: [
          {
            source: "import/Moai.zip",
            target: "Moai/_source/Moai.zip",
            kind: "file",
            action: "file-archive",
          },
        ],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "extract-and-create, already created",
      reason: 'The project "Moai" already exists, so there is nothing to create.',
      door: "project-7",
      workflow: "extract-and-create",
      review: {
        workflow: "extract-and-create",
        target: "import/Moai.zip",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: "project-7",
        existing_project_name: "Moai",
      },
      outcome: "nothing",
    },
    {
      name: "extract",
      label: "Extract 14 files",
      workflow: "extract",
      review: {
        workflow: "extract",
        target: "import/Moai.zip",
        moves: 0,
        creates: 0,
        members: 14,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "library-scan",
      label: "Scan the whole library",
      workflow: "library-scan",
      review: {
        workflow: "library-scan",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "import-link",
      label: "Import from the page",
      workflow: "import-link",
      review: {
        workflow: "import-link",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "import-zip",
      label: "Import 3 files from the zip",
      workflow: "import-zip",
      review: {
        workflow: "import-zip",
        target: "import/Moai.zip",
        moves: 0,
        creates: 0,
        members: 3,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "enrich",
      label: "Read the source page",
      workflow: "enrich",
      review: {
        workflow: "enrich",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "regenerate-thumbs, work to do",
      label: "Fill 41 thumbnails in the whole library",
      workflow: "regenerate-thumbs",
      review: {
        workflow: "regenerate-thumbs",
        target: "",
        moves: 0,
        creates: 0,
        members: 41,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "regenerate-thumbs, nothing to do",
      reason: "No missing thumbnails",
      door: null,
      workflow: "regenerate-thumbs",
      review: {
        workflow: "regenerate-thumbs",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "nothing",
    },
    {
      name: "mount-import",
      label: "Import the mounted folder",
      workflow: "mount-import",
      review: {
        workflow: "mount-import",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "relocate",
      label: "Move 2 projects under 2 folders",
      workflow: "relocate",
      review: {
        workflow: "relocate",
        target: "",
        moves: 2,
        creates: 0,
        members: 2,
        projects: [],
        move_list: [
          { source: "import/Keel", target: "Artisan Guild/Keel", kind: "dir", action: "move" },
          { source: "import/Reef", target: "Thingiverse/Reef", kind: "dir", action: "move" },
        ],
        existing_project_id: null,
        existing_project_name: null,
        placement: {
          moves: 2,
          stays: 0,
          refused: 0,
          folders: ["Artisan Guild", "Thingiverse"],
          sentence:
            "2 projects move, 0 stay, 0 refused - each refusal names the path and the reason it cannot move",
          nothing_reason: null,
          stay: [],
          unconfirmed: [],
          archive_reads: { read: 0, cached: 0 },
        },
      },
      outcome: "action",
    },
    {
      // A suggestion run's plan carries no COUNT: whether anything is proposed is
      // the run's own answer, computed once from the cached rows. So the door ends
      // in its action whatever the zeroes say - a "nothing" outcome here would be a
      // promise the plan cannot keep, and the run is cheap by contract.
      name: "vocabulary-suggest",
      label: "Find makers and systems",
      workflow: "vocabulary-suggest",
      review: {
        workflow: "vocabulary-suggest",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      // The measure pass is scoped, so the label names the scope the plan carries
      // rather than a raw workflow key.
      name: "curator-measure, the whole library",
      label: "Measure the whole library",
      workflow: "curator-measure",
      review: {
        workflow: "curator-measure",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      name: "vocabulary-impact",
      label: "Measure vocabulary impact",
      workflow: "vocabulary-impact",
      review: {
        workflow: "vocabulary-impact",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
      },
      outcome: "action",
    },
    {
      // A rebuild's work is the server's own decisions. `keep` is what SURVIVES
      // and is deliberately non-zero here: reading it as work would offer a
      // button over a plan that changes nothing.
      name: "vocabulary-rebuild, suggestions to clear",
      label: "Rebuild suggestions",
      workflow: "vocabulary-rebuild",
      review: {
        workflow: "vocabulary-rebuild",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
        rebuild: {
          clear: 12,
          merge: 0,
          create: 0,
          updated: 0,
          keep: 40,
          keep_makers: 30,
          keep_systems: 10,
          by_tier: { name: 30, document: 10 },
          skipped_pointed_at: 0,
          skipped_uncovered: 0,
          sentence:
            "This would clear 12 suggestions the current rules no longer propose and keep 40; confirmed and rejected names are untouched.",
          nothing_reason: null,
        },
      },
      outcome: "action",
    },
    {
      name: "vocabulary-rebuild, nothing would change",
      reason: "Every suggestion the current rules propose is already queued.",
      door: null,
      workflow: "vocabulary-rebuild",
      review: {
        workflow: "vocabulary-rebuild",
        target: "",
        moves: 0,
        creates: 0,
        members: 0,
        projects: [],
        move_list: [],
        existing_project_id: null,
        existing_project_name: null,
        rebuild: {
          clear: 0,
          merge: 0,
          create: 0,
          updated: 0,
          keep: 40,
          keep_makers: 30,
          keep_systems: 10,
          by_tier: { name: 30, document: 10 },
          skipped_pointed_at: 0,
          skipped_uncovered: 0,
          sentence: "This would clear 0 suggestions and keep 40.",
          nothing_reason: "Every suggestion the current rules propose is already queued.",
        },
      },
      outcome: "nothing",
    },
  ];

  it.each(CASES)("ends in exactly one outcome: $name", async testCase => {
    planOperationMock.mockResolvedValue(
      makePlan({
        plan_id: `plan-${testCase.name}`,
        workflow: testCase.workflow,
        target: testCase.review.target ?? "",
        steps: [{ index: 0, op: "scan", summary: "one step" }],
        review: makeReview({ ...testCase.review, workflow: testCase.workflow }),
      }),
    );
    const { container } = renderPanel({
      workflow: testCase.workflow,
      target: testCase.review.target ?? "",
      params: testCase.workflow === "create-project" ? { name: "Moai statue", bundle: {} } : {},
      dataPrefix: "guard",
    });

    if (testCase.outcome === "action") {
      // One plan, one confirm - not merely "a" confirm. A second copy would
      // queue a second operation over the same paths.
      await waitFor(() =>
        expect(container.querySelectorAll("[data-guard-action-button]")).toHaveLength(1),
      );
      expect(container.querySelectorAll("[data-guard-no-action-reason]")).toHaveLength(0);
      expect(container.querySelector("[data-guard-action-button]")?.textContent).toBe(
        testCase.label,
      );
      return;
    }

    // The door spent a request computing this plan: a nothing plan states exactly
    // ONE reason, offers no button, and names the project that can act on it.
    await waitFor(() =>
      expect(container.querySelectorAll("[data-guard-no-action-reason]")).toHaveLength(1),
    );
    expect(container.querySelectorAll("[data-guard-action-button]")).toHaveLength(0);
    expect(container.querySelector("[data-guard-no-action-reason]")?.textContent).toBe(
      testCase.reason,
    );
    const door = container.querySelector("[data-guard-no-action-door]");
    if (testCase.door === null) {
      expect(door).toBeNull();
    } else {
      expect(door?.getAttribute("href")).toBe(projectHref(testCase.door));
    }
  });

  it("names no project when the plan names none, whatever the door submits", async () => {
    // RED ON fe3532e7 BY CONSTRUCTION. Before the amendment
    // `createActionLabel(review, params)` fell back to `params.name`, so this
    // exact tree rendered `Create 'Moai statue' from 3 files`. The plan is the
    // PRE-amendment shape (`projects: []`) while the door submits its real
    // params: the only name the label may read is the plan's, and the plan
    // names none. This is the DOM-side twin of the `@ts-expect-error` lock in
    // `operationView.test.ts` - a param is not a source, and the fallback chain
    // cannot come back.
    planOperationMock.mockResolvedValue(
      makePlan({
        plan_id: "plan-param-is-not-a-source",
        workflow: "create-project",
        target: "import/Moai",
        steps: [{ index: 0, op: "create-project", summary: "create the project" }],
        review: makeReview({
          workflow: "create-project",
          target: "import/Moai",
          moves: 0,
          creates: 1,
          members: 3,
          move_list: [],
          projects: [],
          existing_project_id: null,
          existing_project_name: null,
        }),
      }),
    );
    const { container } = renderPanel({
      workflow: "create-project",
      target: "import/Moai",
      params: { name: "Moai statue", bundle: {} },
      dataPrefix: "guard",
    });

    await waitFor(() =>
      expect(container.querySelectorAll("[data-guard-action-button]")).toHaveLength(1),
    );
    expect(container.querySelector("[data-guard-action-button]")?.textContent).toBe(
      "Create a project from 3 files",
    );
  });

  it("covers every workflow the ledger carries", () => {
    // A new workflow without a guard row is a workflow whose plan nobody proved
    // ends in an outcome. The message names the missing workflow.
    const covered = [...new Set(CASES.map(testCase => testCase.workflow))].sort();
    const expected = [...OPERATION_WORKFLOWS].sort();
    const missing = expected.filter(workflow => !covered.includes(workflow));
    expect(missing, `the guard table has no outcome case for: ${missing.join(", ")}`).toEqual(
      [],
    );
    expect(covered).toEqual(expected);
  });
});
