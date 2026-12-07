// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { Operation, OperationStep } from "../lib/api/operations";
import { queueRows, resultLine, stateLine } from "./operations/operationView";
import type { ActiveWorkState } from "./operations/useActiveWork";
import ActiveWorkChip, {
  ACTIVE_WORK_PANEL_ID,
  ActiveWorkPanel,
  showsActiveWork,
} from "./ActiveWorkChip";

function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-1",
    workflow: "library-scan",
    target: "",
    status: "running",
    submitted_by: "u1",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:01Z",
    finished_at: null,
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [],
    ...overrides,
  };
}

function makeStep(overrides: Partial<OperationStep> = {}): OperationStep {
  return {
    index: 0,
    op: "extract",
    status: "running",
    result: null,
    error: null,
    started_at: null,
    finished_at: null,
    ...overrides,
  };
}

function makeState(overrides: Partial<ActiveWorkState> = {}): ActiveWorkState {
  return {
    active: [],
    failedCount: 0,
    busy: false,
    error: null,
    // The finished-run read the panel narrates.
    lastDone: null,
    refresh: () => undefined,
    ...overrides,
  };
}

/** The chip as the shell renders it: `open` is App's own state. */
function renderChip(state: ActiveWorkState, open = false, onToggle = (): void => undefined) {
  return render(<ActiveWorkChip state={state} open={open} onToggle={onToggle} />);
}

/** An extracting run with four steps, two of them done: the `2 of 4` fixture. */
function extracting(): Operation {
  return makeOperation({
    workflow: "extract",
    status: "running",
    steps: [
      makeStep({ index: 0, op: "extract", status: "done" }),
      makeStep({ index: 1, op: "extract", status: "done" }),
      makeStep({ index: 2, op: "extract", status: "running" }),
      makeStep({ index: 3, op: "extract", status: "pending" }),
    ],
  });
}

/** A finished library scan whose own report is the four-counter census, and whose
 *  `undo_state` the server advertises even though that undo answers 409. */
function finishedScan(): Operation {
  return makeOperation({
    id: "op-scan-done",
    workflow: "library-scan",
    status: "done",
    finished_at: "2026-01-01T00:01:00Z",
    undo_state: "available",
    steps: [
      makeStep({
        index: 0,
        op: "scan",
        status: "done",
        result: { registered: 3, known: 1, missing: 1, ignored: 0 },
      }),
    ],
  });
}

afterEach(cleanup);

describe("ActiveWorkChip", () => {
  it("renders nothing at all when the last read failed", () => {
    // Catches a failed read shown as "0 active": a chip is a status, and a read
    // that failed is not an authority on how much work there is.
    const { container } = renderChip(
      makeState({ active: [makeOperation()], error: "Active work is unavailable right now." }),
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders one idle control reading `No work running`", () => {
    // Catches the chip hidden while idle: the queue is always a door.
    renderChip(makeState());

    const button = screen.getByRole("button", { name: "No work running" });
    expect(button.className).toBe("work-chip");
  });

  it("words a running operation with its progress and paints it running", () => {
    // Catches a chip that says a raw workflow key, that miscounts done steps,
    // and one that paints work in the danger tone.
    renderChip(makeState({ active: [extracting()] }));

    const button = screen.getByRole("button", { name: "Extracting · 2 of 4" });
    expect(button.className).toBe("work-chip is-running");
  });

  it("words a failure and paints it failed", () => {
    // Catches a failed run shown as running, and a singular that reads
    // "1 failures".
    renderChip(makeState({ failedCount: 1 }));

    const button = screen.getByRole("button", { name: "1 failed" });
    expect(button.className).toBe("work-chip is-failed");
  });

  it("carries exactly one work control in the cluster", () => {
    // Catches a second control (a link, a second button) smuggled in beside the
    // chip: the bar gives work one control.
    const { container } = renderChip(makeState({ active: [extracting()] }), true);

    expect(container.querySelectorAll(".work-chip")).toHaveLength(1);
    expect(container.querySelector(".work-cluster")).not.toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("opens the panel's one door as its first child", () => {
    // Catches a door that navigates elsewhere, or one buried under the rows.
    const { container } = renderChip(makeState({ active: [extracting()] }), true);

    const panel = container.querySelector(`#${ACTIVE_WORK_PANEL_ID}`);
    expect(panel).not.toBeNull();
    const first = panel?.firstElementChild as HTMLElement | null;
    expect(first?.tagName).toBe("A");
    expect(first?.textContent).toBe("Open Operations queue");
    expect(first?.getAttribute("href")).toBe("/review/operations");
  });

  it("drives the disclosure from the open prop, names the panel, and calls onToggle once", () => {
    // Catches a disclosure whose state is its own (so the shell cannot open it),
    // an `aria-controls` naming an id no element carries, and a double toggle.
    const onToggle = vi.fn();
    const { rerender } = renderChip(makeState({ active: [extracting()] }), false, onToggle);

    const button = screen.getByRole("button", { name: "Extracting · 2 of 4" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe(ACTIVE_WORK_PANEL_ID);

    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(
      <ActiveWorkChip state={makeState({ active: [extracting()] })} open onToggle={onToggle} />,
    );
    expect(
      screen.getByRole("button", { name: "Extracting · 2 of 4" }).getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("offers no Cancel and no Undo", () => {
    // Catches an action smuggled into a read-only status chip, where a viewer
    // would be shown a button the server refuses. The finished scan below even
    // advertises `undo_state: "available"`, but the undo route answers 409 for
    // that workflow, so the chip must never offer it: this assertion is about
    // the hands-off rule, not about hiding a control that would work.
    renderChip(makeState({ active: [makeOperation()] }), true);
    render(<ActiveWorkPanel state={makeState({ active: [makeOperation()] })} open />);

    expect(screen.queryByRole("button", { name: /cancel|undo/i })).toBeNull();

    const finished = finishedScan();
    const { container } = render(
      <ActiveWorkPanel state={makeState({ lastDone: finished })} open />,
    );

    // Scoped to this render: the two renders above still sit in `document.body`,
    // and the chip's own toggle is a button.
    expect(within(container).queryAllByRole("button")).toHaveLength(0);
    expect(container.textContent).toContain(resultLine(queueRows([finished])[0]));
  });
});

describe("showsActiveWork", () => {
  it("is false while idle, false on a failed read, and true with an active row", () => {
    // A read that failed is not an authority on how much work there is.
    expect(showsActiveWork(makeState())).toBe(false);
    expect(showsActiveWork(makeState({ active: [makeOperation()], error: "no ledger" }))).toBe(
      false,
    );
    expect(showsActiveWork(makeState({ active: [makeOperation()] }))).toBe(true);
  });
});

describe("ActiveWorkPanel", () => {
  const operation = makeOperation({
    status: "running",
    steps: [
      // Deliberately out of order: the panel sorts by `index`.
      makeStep({ index: 1, op: "move", status: "done" }),
      makeStep({ index: 0, op: "extract", status: "running" }),
    ],
  });

  it("renders the server's own state line and step lines verbatim", () => {
    // Catches a panel that re-words the runner (a second status vocabulary, a
    // client-side step list) instead of printing what the server wrote.
    const { container } = render(<ActiveWorkPanel state={makeState({ active: [operation] })} open />);

    expect(screen.getByText("The scan is running.")).toBeTruthy();
    expect(screen.getByText("extracting the archive…")).toBeTruthy();
    expect(screen.getByText("moved the folders")).toBeTruthy();

    const text = container.textContent ?? "";
    expect(text.indexOf("extracting the archive…")).toBeLessThan(text.indexOf("moved the folders"));
  });

  it("is a plain disclosure body: no dialog role, no aria-modal, no trap", () => {
    // A non-modal disclosure must not render `OperationProgress`, which
    // hardcodes `role="dialog"`.
    const { container } = render(<ActiveWorkPanel state={makeState({ active: [operation] })} open />);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector("[aria-modal]")).toBeNull();
    const panel = container.querySelector(`#${ACTIVE_WORK_PANEL_ID}`);
    expect(panel).toBeTruthy();
    // The panel is pinned to the bottom of the viewport, ABOVE the bar's chip, so
    // it opens upward and its entry animation rises into place (§7 row 2).
    expect(panel?.getAttribute("data-side")).toBe("above");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders nothing when closed or when the read failed", () => {
    // Catches a panel that stays in the DOM while the disclosure is collapsed,
    // and one that keeps rendering the last row it saw.
    const closed = render(<ActiveWorkPanel state={makeState({ active: [operation] })} open={false} />);
    expect(closed.container.firstChild).toBeNull();
    closed.unmount();

    const failed = render(
      <ActiveWorkPanel state={makeState({ active: [operation], error: "no ledger" })} open />,
    );
    expect(failed.container.firstChild).toBeNull();
  });

  it("still carries the Operations door while idle", () => {
    // The queue is reachable whether or not work is moving; the panel is the
    // door's home now that the bar's separate link is gone.
    const { container } = render(<ActiveWorkPanel state={makeState()} open />);

    const link = screen.getByRole("link", { name: "Open Operations queue" });
    expect(link.getAttribute("href")).toBe("/review/operations");
    expect(container.querySelector("ul")).toBeNull();
  });

  it("narrates the newest finished run, with a label and no control", () => {
    // Catches a finished run narrated as a live one, a second vocabulary for the
    // counters (the panel must say what `resultLine` says, or the queue and the
    // chip drift), an unlabelled row that reads as breaking news instead of as a
    // finish that may be a month old, and any control - Undo above all -
    // smuggled into a read-only status chip.
    const row = finishedScan();
    const { container } = render(<ActiveWorkPanel state={makeState({ lastDone: row })} open />);

    const block = container.querySelector<HTMLElement>("[data-work-finished]");
    expect(block).not.toBeNull();
    // Narrowed for `within`; the assertion above is the failure this case wants.
    if (block === null) throw new Error("the panel carries no finished block");

    // One vocabulary: the expected lines ARE the queue's own builders, never
    // literals retyped here - a second spelling would agree with the DOM even
    // when both drifted from the queue.
    expect(block.textContent).toContain(stateLine(row.workflow, row.status));
    expect(block.textContent).toContain(resultLine(queueRows([row])[0]));
    // A label, so a finished row from months ago does not read as news.
    expect(block.textContent).toMatch(/last finished/i);

    // Narration only: no button, no link, and no dialog to open.
    expect(within(block).queryByRole("button")).toBeNull();
    expect(within(block).queryByRole("link")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
