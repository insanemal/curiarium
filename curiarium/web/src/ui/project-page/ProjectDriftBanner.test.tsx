// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type {
  Operation,
  OperationGroup,
  OperationPlan,
  OperationReview,
  OperationStep,
  OperationUndo,
} from "../../lib/api/operations";
import type { ProjectBundleDrift } from "../../lib/api/projects";
import type { OperationRun } from "../operations/useOperationRun";
import ProjectDriftBanner from "./ProjectDriftBanner";
import type { PendingNumbers } from "./projectPageCounts";

/**
 * `OperationPanel` names the one-click control `data-<prefix>-action`; the API
 * note (and the sibling panel suite) spell it `data-<prefix>-action-button`.
 * Accept either, so this suite asserts "the banner's action is absent/present"
 * rather than which lane's spelling shipped.
 */
const ADOPT_ACTION = "[data-adopt-action-button], [data-adopt-action]";

function review(overrides: Partial<OperationReview> = {}): OperationReview {
  return {
    workflow: "adopt",
    target: "p1",
    moves: 0,
    creates: 0,
    adopts: 3,
    deletes: 0,
    members: 3,
    groups: [
      { name: "", members: 0, models: 0 },
      { name: "Hydra", members: 3, models: 3 },
    ],
    by_role: { model: 3, image: 0, text: 0, archive: 0, other: 0 },
    cover: null,
    excluded: [],
    existing_project_id: "p1",
    existing_project_name: "Hydra",
    move_list: [],
    projects: [],
    ...overrides,
  };
}

const STAGETOP_GROUPS: OperationGroup[] = [
  { name: "Community Wave", members: 20, models: 20 },
  { name: "PRUSA USERS ONLY", members: 9, models: 9 },
  { name: "StageTop 2 Ready Pack", members: 4, models: 4 },
  { name: "StageTop Wave One - Personal Use", members: 11, models: 11 },
  { name: "Wave 2", members: 20, models: 20 },
  { name: "Wave 3", members: 32, models: 32 },
  { name: "Wave 3.5", members: 32, models: 32 },
  { name: "Wave 4", members: 31, models: 31 },
  { name: "", members: 12, models: 12 },
];

function plan(overrides: Partial<OperationReview> = {}): OperationPlan {
  return {
    plan_id: "plan-adopt-1",
    workflow: "adopt",
    target: "p1",
    steps: [
      { index: 0, op: "adopt", summary: "add 171 files" },
      { index: 1, op: "refresh-groups", summary: "refresh the project's groups" },
      { index: 2, op: "verify-members", summary: "verify 171 members" },
    ],
    review: review({
      members: 171,
      adopts: 171,
      groups: STAGETOP_GROUPS,
      by_role: { model: 171, image: 0, text: 0, archive: 0, other: 0 },
      ...overrides,
    }),
  };
}

function step(overrides: Partial<OperationStep> = {}): OperationStep {
  return {
    index: 0,
    op: "adopt",
    status: "done",
    result: null,
    error: null,
    started_at: null,
    finished_at: null,
    ...overrides,
  };
}

function operation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-adopt",
    workflow: "adopt",
    target: "p1",
    status: "done",
    submitted_by: "u1",
    created_at: "2026-01-01T00:00:00Z",
    started_at: null,
    finished_at: null,
    error: null,
    undo_state: "available",
    superseded_by: null,
    steps: [step()],
    ...overrides,
  };
}

function undone(overrides: Partial<OperationUndo> = {}): OperationUndo {
  return {
    operation_id: "op-adopt",
    undone: true,
    project_id: "p1",
    project_name: "Hydra",
    moves: null,
    projects_removed: null,
    members_removed: 3,
    ...overrides,
  };
}

/** The run the page hands the banner, with only what a case cares about set. */
function run(overrides: Partial<OperationRun> = {}): OperationRun {
  return {
    plan: null,
    planFailure: null,
    submitFailure: null,
    pollFailure: null,
    undoFailure: null,
    operation: null,
    busy: false,
    orderedSteps: [],
    terminal: false,
    submit: vi.fn(async () => {}),
    undo: vi.fn(async () => undone()),
    reset: vi.fn(),
    ...overrides,
  };
}

function drift(overrides: Partial<ProjectBundleDrift> = {}): ProjectBundleDrift {
  return {
    state: "unknown",
    count: null,
    asset_ids: [],
    root: null,
    groups: [],
    root_members: 0,
    truncated: false,
    ...overrides,
  };
}

function pending(overrides: Partial<PendingNumbers> = {}): PendingNumbers {
  return { files: 171, groups: 8, loose: 12, ...overrides };
}

type Props = ComponentProps<typeof ProjectDriftBanner>;

function bannerProps(overrides: Partial<Props> = {}): Props {
  return {
    plan: null,
    pending: null,
    drift: drift(),
    run: run(),
    projectId: "p1",
    canContribute: true,
    active: false,
    onActiveChange: vi.fn(),
    onChanged: vi.fn(),
    onReplan: vi.fn(),
    ...overrides,
  };
}

function renderBanner(overrides: Partial<Props> = {}) {
  return render(<ProjectDriftBanner {...bannerProps(overrides)} />);
}

afterEach(() => {
  cleanup();
});

describe("ProjectDriftBanner with a plan", () => {
  it("states the plan's files, named groups and loose files in one sentence", () => {
    const answer = plan();
    renderBanner({ plan: answer, pending: pending(), run: run({ plan: answer }) });

    const notice = screen.getByRole("status", {
      name: "Files in this project's folder that are not in the project",
    });
    expect(notice.textContent).toContain("171 files");
    expect(notice.textContent).toContain("8 groups");
    expect(notice.textContent).toContain("12 loose files");
    // The action's label is the plan's outcome, character for character.
    const action = notice.querySelector(ADOPT_ACTION) as HTMLElement;
    expect(action.textContent).toBe("Add 171 files in 8 groups");
    expect(screen.getByRole("button", { name: "What will happen" })).toBeTruthy();
  });

  it("singularises the group and loose clauses without inventing a zero", () => {
    const answer = plan({
      groups: [{ name: "Hydra", members: 3, models: 3 }],
      members: 3,
    });
    renderBanner({
      plan: answer,
      pending: pending({ files: 3, groups: 1, loose: 0 }),
      run: run({ plan: answer }),
    });

    const notice = screen.getByRole("status", {
      name: "Files in this project's folder that are not in the project",
    });
    expect(notice.textContent).toContain("3 files");
    expect(notice.textContent).toContain("1 group");
    expect(notice.textContent).toContain("no loose files");
    expect(notice.textContent).not.toContain("12 loose files");
  });

  it("opens a read-only 'What will happen' dialog that states the plan", async () => {
    const submit = vi.fn(async () => {});
    const answer = plan();
    const props = bannerProps({
      plan: answer,
      pending: pending(),
      run: run({ plan: answer, submit }),
    });
    render(<ProjectDriftBanner {...props} />);

    fireEvent.click(screen.getByRole("button", { name: "What will happen" }));
    const dialog = screen.getByRole("dialog", { name: "What will happen" });
    expect(dialog.textContent).toContain("171 files");

    // The banner's ONE submit path is not duplicated inside the dialog.
    expect(dialog.querySelector(ADOPT_ACTION)).toBeNull();
    expect(document.querySelectorAll(ADOPT_ACTION).length).toBe(1);

    for (const control of Array.from(dialog.querySelectorAll("button"))) {
      fireEvent.click(control);
    }
    await waitFor(() => expect(submit).not.toHaveBeenCalled());
  });

  it("marks the action busy while the run is submitting", () => {
    const answer = plan();
    renderBanner({
      plan: answer,
      pending: pending(),
      run: run({ plan: answer, busy: true }),
    });
    const action = document.querySelector(ADOPT_ACTION) as HTMLButtonElement;
    expect(action.getAttribute("aria-busy")).toBe("true");
    expect(action.disabled).toBe(true);
  });
});

describe("ProjectDriftBanner parts fallback", () => {
  it("renders the drift sentence when there is no plan", () => {
    renderBanner({ drift: drift({ state: "known", count: 3 }) });

    expect(
      screen.getByText("3 files in this project's folder aren't in the project yet"),
    ).toBeTruthy();
    // With no plan there is no count to promise, so there is no action.
    expect(document.querySelector(ADOPT_ACTION)).toBeNull();
    expect(screen.queryByRole("button", { name: "What will happen" })).toBeNull();
  });

  it("renders the singular for one part", () => {
    renderBanner({ drift: drift({ state: "known", count: 1 }) });
    expect(
      screen.getByText("1 file in this project's folder isn't in the project yet"),
    ).toBeTruthy();
  });

  it("renders an en dash when the server cannot tell, never a zero", () => {
    renderBanner({ drift: drift({ state: "unknown", count: null }) });

    const line = screen.getByText("\u2013 files in this project's folder aren't in the project yet");
    expect(line.textContent).toContain("\u2013");
    expect(line.textContent).not.toContain("0");
    expect(document.querySelector(ADOPT_ACTION)).toBeNull();
  });

  it("renders no action for a viewer, who still reads the sentence", () => {
    renderBanner({
      canContribute: false,
      drift: drift({ state: "known", count: 3 }),
    });

    expect(
      screen.getByText("3 files in this project's folder aren't in the project yet"),
    ).toBeTruthy();
    expect(document.querySelector(ADOPT_ACTION)).toBeNull();
    expect(screen.queryByRole("button", { name: "What will happen" })).toBeNull();
  });
});

describe("ProjectDriftBanner silence", () => {
  it("renders nothing for a project the question does not apply to", () => {
    const view = renderBanner({ drift: drift({ state: "not_applicable", count: null }) });
    expect(view.container.firstChild).toBeNull();
  });

  it("renders nothing for a known zero", () => {
    const view = renderBanner({ drift: drift({ state: "known", count: 0 }) });
    expect(view.container.firstChild).toBeNull();
  });

  it("renders nothing when the drift measured no parts and nothing is running", () => {
    const view = renderBanner({ drift: drift({ state: "known", count: 0 }) });
    expect(view.container.firstChild).toBeNull();
  });
});

describe("ProjectDriftBanner keeps its run mounted", () => {
  it("survives the drift going to zero while a run is on screen", () => {
    // The drift can be driven to zero by the run itself. `active` is what keeps
    // the banner - and with it the result line and the undo - on screen.
    const answer = plan({
      groups: [{ name: "Hydra", members: 3, models: 3 }],
      members: 3,
      adopts: 3,
    });
    renderBanner({
      plan: answer,
      pending: pending({ files: 3, groups: 1, loose: 0 }),
      drift: drift({ state: "known", count: 0 }),
      active: true,
      run: run({ plan: answer, operation: operation() }),
    });

    expect(document.querySelector("[data-adopt-result]")?.textContent).toBe(
      "Done: 3 files added",
    );
    expect(document.querySelector("[data-adopt-undo]")?.textContent).toBe("Undo this adopt");
  });

  it("keeps the banner for an active run even when both counts are silent", () => {
    const view = renderBanner({
      drift: drift({ state: "not_applicable", count: null }),
      active: true,
      run: run({ operation: operation() }),
    });

    expect(view.container.querySelector("[data-bundle-drift]")).not.toBeNull();
    expect(document.querySelector("[data-adopt-result]")).not.toBeNull();
  });
});
