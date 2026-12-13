// @vitest-environment jsdom
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
  getOperation: vi.fn(),
  listOperations: vi.fn(),
}));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  planOperation: operationsApi.planOperation,
  submitOperation: operationsApi.submitOperation,
  getOperation: operationsApi.getOperation,
  listOperations: operationsApi.listOperations,
}));

import type { Operation, OperationPlan } from "../../lib/api/operations";
import ScanDialog from "./ScanDialog";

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
      excluded: [{ path: "import/.DS_Store", reason: "system metadata" }],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [],
    },
  };
}

function scanOperation(target: string): Operation {
  return {
    id: "op-scan",
    workflow: "library-scan",
    target,
    status: "queued",
    submitted_by: "editor",
    created_at: "2026-01-01T00:00:00Z",
    started_at: null,
    finished_at: null,
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [],
  };
}

/** A host with an opener control, because the focus return is only meaningful
 *  against the button the operator actually pressed. */
function Harness({
  scope = "",
  canContribute = true,
  startOpen = true,
  onClose,
  onSubmitted,
}: {
  scope?: string;
  canContribute?: boolean;
  startOpen?: boolean;
  onClose?: () => void;
  onSubmitted?: () => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const openerRef = useRef<HTMLButtonElement | null>(null);
  return (
    <div>
      <button type="button" ref={openerRef} onClick={() => setOpen(true)}>
        Open the scan
      </button>
      {open && (
        <ScanDialog
          scope={scope}
          canContribute={canContribute}
          opener={openerRef}
          onClose={() => {
            onClose?.();
            setOpen(false);
          }}
          onSubmitted={onSubmitted}
        />
      )}
    </div>
  );
}

function opener(): HTMLButtonElement {
  return screen.getByRole("button", { name: "Open the scan" });
}

/** A plan read the test holds open, so the dialog can be observed while the plan
 *  is still pending. */
function holdPlanRead(): void {
  operationsApi.planOperation.mockImplementation(() => new Promise<OperationPlan>(() => {}));
}

function cancelButton(dialog: HTMLElement): HTMLButtonElement {
  return within(dialog).getByRole<HTMLButtonElement>("button", { name: "Cancel" });
}

beforeEach(() => {
  operationsApi.planOperation.mockReset();
  operationsApi.planOperation.mockImplementation(async input => scanPlan(input.target));
  operationsApi.submitOperation.mockReset();
  operationsApi.submitOperation.mockImplementation(async () => scanOperation(""));
  operationsApi.getOperation.mockReset();
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
});

afterEach(cleanup);

describe("ScanDialog", () => {
  it("names the whole library's dialog for the library", async () => {
    render(<Harness />);

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    expect(within(dialog).getByRole("heading", { name: "Scan the library" })).toBeTruthy();
  });

  it("names a folder's dialog for the folder", async () => {
    render(<Harness scope="import/Moai" />);

    expect(await screen.findByRole("dialog", { name: "Scan 'import/Moai'" })).toBeTruthy();
    // The plan walks the scope the dialog names, and the confirmation is the
    // panel's own folder wording - the dialog adds no second verb.
    await waitFor(() =>
      expect(operationsApi.planOperation).toHaveBeenCalledWith({
        workflow: "library-scan",
        target: "import/Moai",
        params: {},
      }),
    );
    expect(await screen.findByRole("button", { name: "Scan 'import/Moai'" })).toBeTruthy();
  });

  it("holds the panel's review and its ONE confirmation in the body", async () => {
    render(<Harness />);

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    const body = dialog.querySelector<HTMLElement>("[data-scan-confirm]");
    if (body === null) throw new Error("the dialog body is not marked");

    const review = await within(body).findByRole("group", { name: "Library scan review" });
    expect(within(review).getByText("What will happen")).toBeTruthy();
    expect(within(review).getByText("walk 'the library'")).toBeTruthy();
    expect(within(review).getByText("What is excluded")).toBeTruthy();
    // Exactly ONE confirmation owns the submit, and it is the panel's.
    expect(within(body).getAllByRole("button", { name: "Scan the whole library" })).toHaveLength(1);
    const confirm = body.querySelector("[data-scan-action-button]");
    expect(confirm?.textContent).toBe("Scan the whole library");
  });

  it("lands initial focus on Cancel while the plan is still pending", async () => {
    // The dialog deliberately performs no focus of its own, and the row's trigger
    // goes `loading` - disabled, sometimes detached - the instant this opens. So
    // the initial focus is the foot's Cancel, or Escape and Tab could land on a
    // control outside the trap and never reach it.
    holdPlanRead();
    render(<Harness />);

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    // Cancel, not the confirm: a scan must never be submitted by a stray Enter.
    expect(document.activeElement).toBe(cancelButton(dialog));
  });

  it("lands initial focus on Cancel after a plan-time 429", async () => {
    // The refusal case is the one where focus otherwise has nowhere to go: the
    // review never renders, so there is no panel action to hold the caret.
    const refusal =
      "a whole-library scan was submitted by editor 30 s ago, and one whole-library scan per 10 minutes is the limit: the next one is allowed in 570 s. A folder scan has no cooldown.";
    operationsApi.planOperation.mockRejectedValue(new Error(refusal));
    render(<Harness />);

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    expect((await within(dialog).findByRole("alert")).textContent).toBe(refusal);
    expect(document.activeElement).toBe(cancelButton(dialog));
  });

  it("closes on Escape without submitting, and gives focus back to the opener", async () => {
    const onClose = vi.fn();
    render(<Harness startOpen={false} onClose={onClose} />);

    const trigger = opener();
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    await within(dialog).findByRole("group", { name: "Library scan review" });

    // Dispatched to the element that actually holds focus - Cancel is the dialog's
    // initial focus - so this is the real path: the key bubbles from the focused
    // control up to the scrim's handler, which is the only place Escape is heard.
    const cancel = cancelButton(dialog);
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onClose).toHaveBeenCalledTimes(1);
    // Escape is a way out, never an approval.
    expect(operationsApi.submitOperation).not.toHaveBeenCalled();
    // The caret goes back to the control the operator pressed, not to <body>.
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on Cancel without submitting", async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    await within(dialog).findByRole("group", { name: "Library scan review" });

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(operationsApi.submitOperation).not.toHaveBeenCalled();
  });

  it("submits exactly once from the panel's confirmation and closes on the row it queued", async () => {
    const onClose = vi.fn();
    const onSubmitted = vi.fn();
    render(<Harness onClose={onClose} onSubmitted={onSubmitted} />);

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    const confirm = await within(dialog).findByRole("button", { name: "Scan the whole library" });

    fireEvent.click(confirm);
    await waitFor(() => expect(operationsApi.submitOperation).toHaveBeenCalledTimes(1));
    expect(operationsApi.submitOperation).toHaveBeenCalledWith({
      planId: "plan-scan:",
      idempotencyKey: expect.any(String),
    });

    // The dialog closes on the ROW, so the row's own neighbour hears the submit
    // before the scrim goes: that is what keeps the control behind it busy.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(operationsApi.submitOperation).toHaveBeenCalledTimes(1);
  });

  it("keeps the dialog OPEN on a 429, with the server's sentence readable in it", async () => {
    // The window is a PLAN-time refusal, so it is a failure and not a submission:
    // closing here would hide the one sentence that says when the next one is
    // allowed.
    const refusal =
      "a whole-library scan was submitted by editor 30 s ago, and one whole-library scan per 10 minutes is the limit: the next one is allowed in 570 s. A folder scan has no cooldown.";
    operationsApi.planOperation.mockRejectedValue(new Error(refusal));

    render(<Harness />);

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe(refusal);
    expect(screen.getByRole("dialog", { name: "Scan the library" })).toBeTruthy();
    expect(operationsApi.submitOperation).not.toHaveBeenCalled();
  });

  it("refuses Cancel and Escape while the submit is in flight, and closes once on the row", async () => {
    // `useOperationRun.submit()` is not cancelled by unmount: dismissing the
    // dialog now would drop the panel before its `onSubmitted` could fire, queuing
    // a scan with no `markSubmitted()` and no `onScanChanged()` - and the row would
    // offer the same plan again, so the operator would discover the 429.
    const onClose = vi.fn();
    const onSubmitted = vi.fn();
    const answers: Array<(operation: Operation) => void> = [];
    operationsApi.submitOperation.mockImplementation(
      () =>
        new Promise<Operation>(resolve => {
          answers.push(resolve);
        }),
    );
    render(<Harness onClose={onClose} onSubmitted={onSubmitted} />);

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    const confirm = await within(dialog).findByRole("button", { name: "Scan the whole library" });
    fireEvent.click(confirm);
    await waitFor(() => expect(operationsApi.submitOperation).toHaveBeenCalledTimes(1));

    // The POST is out: the one way out is refused, so the panel lives to hear its
    // `onSubmitted`.
    const cancel = cancelButton(dialog);
    await waitFor(() => expect(cancel.disabled).toBe(true));
    fireEvent.click(cancel);
    // Escape is the Dialog's own: consumed (so it cannot reach the page behind)
    // and ignored while busy.
    fireEvent.keyDown(document.querySelector<HTMLElement>(".scrim") ?? cancel, {
      key: "Escape",
    });

    expect(screen.queryByRole("dialog", { name: "Scan the library" })).toBeTruthy();
    expect(operationsApi.submitOperation).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    // The round trip answers: the dialog closes ONCE, on the row it queued.
    await act(async () => {
      answers[0]?.(scanOperation(""));
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSubmitted).toHaveBeenCalledTimes(1);
    expect(operationsApi.submitOperation).toHaveBeenCalledTimes(1);
  });

  it("traps Tab inside the dialog", async () => {
    render(<Harness />);

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    const confirm = await within(dialog).findByRole("button", { name: "Scan the whole library" });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });

    // The ring's LAST member wrapping forward lands on its first, and never in the
    // page behind the scrim.
    cancel.focus();
    fireEvent.keyDown(cancel, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(cancel);

    // ...and the first member wraps backward to the last.
    confirm.focus();
    fireEvent.keyDown(confirm, { key: "Tab", shiftKey: true });
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(confirm);
  });
});
