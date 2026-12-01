// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { Operation, OperationStep } from "../lib/api/operations";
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
  return { active: [], busy: false, error: null, refresh: () => undefined, ...overrides };
}

/** The chip as the shell renders it: `open` is App's own state. */
function renderChip(state: ActiveWorkState, open = false, onToggle = (): void => undefined) {
  return render(<ActiveWorkChip state={state} open={open} onToggle={onToggle} />);
}

afterEach(cleanup);

describe("ActiveWorkChip", () => {
  it("renders nothing at all without an active operation", () => {
    // Catches a placeholder chip - and a wrapper element - appearing in the bar
    // whenever the ledger happens to be settled, which would shift the layout.
    const { container } = renderChip(makeState());
    expect(container.firstChild).toBeNull();
  });

  it("renders nothing at all when the last read failed", () => {
    // Catches a failed read shown as "0 active": a chip is a status, and a read
    // that failed is not an authority on how much work there is.
    const { container } = renderChip(
      makeState({ active: [makeOperation()], error: "Active work is unavailable right now." }),
    );
    expect(container.firstChild).toBeNull();
  });

  it("links to the queue with the count and the newest row's words", () => {
    // Catches a chip that navigates nowhere, that counts finished work, and one
    // whose accessible name only says a number.
    renderChip(makeState({ active: [makeOperation({ status: "running" })] }));

    const link = screen.getByRole("link");
    expect(link.textContent).toBe("Work · 1");
    expect(link.getAttribute("href")).toBe("/review/operations");
    expect(link.getAttribute("aria-label")).toBe(
      "Work: 1 active operation — Library scan, running. Open the operations queue.",
    );
  });

  it("pluralises for two rows and names the newest one", () => {
    // Catches "1 operations" and a label built from the oldest row on screen.
    renderChip(
      makeState({
        active: [
          makeOperation({ id: "op-new", status: "queued", created_at: "2026-01-01T00:00:05Z" }),
          makeOperation({ id: "op-old", status: "running", created_at: "2026-01-01T00:00:01Z" }),
        ],
      }),
    );

    const link = screen.getByRole("link");
    expect(link.textContent).toBe("Work · 2");
    expect(link.getAttribute("aria-label")).toBe(
      "Work: 2 active operations — Library scan, queued. Open the operations queue.",
    );
  });

  it("drives the disclosure button from the open prop and names the panel", () => {
    // Catches a disclosure whose state is its own (so the shell cannot open it)
    // and an `aria-controls` naming an id no element carries.
    const onToggle = vi.fn();
    const { rerender } = renderChip(makeState({ active: [makeOperation()] }), false, onToggle);

    const button = screen.getByRole("button", { name: "Work details" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe(ACTIVE_WORK_PANEL_ID);

    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledTimes(1);

    rerender(<ActiveWorkChip state={makeState({ active: [makeOperation()] })} open onToggle={onToggle} />);
    expect(
      screen.getByRole("button", { name: "Work details" }).getAttribute("aria-expanded"),
    ).toBe("true");
  });

  it("offers no Cancel and no Undo to a viewer", () => {
    // Catches an action smuggled into a read-only status chip, where a viewer
    // would be shown a button the server refuses.
    renderChip(makeState({ active: [makeOperation()] }), true);
    render(<ActiveWorkPanel state={makeState({ active: [makeOperation()] })} open />);

    expect(screen.queryByRole("button", { name: /cancel|undo/i })).toBeNull();
  });
});

describe("showsActiveWork", () => {
  it("is false while idle, false on a failed read, and true with an active row", () => {
    // Catches a failed read read as "0 active": a read that failed is not an
    // authority on how much work there is.
    expect(showsActiveWork(makeState())).toBe(false);
    expect(showsActiveWork(makeState({ active: [makeOperation()], error: "no ledger" }))).toBe(false);
    expect(showsActiveWork(makeState({ active: [makeOperation()] }))).toBe(true);
  });

  it("agrees with what the chip renders", () => {
    // Catches the exported predicate and the chip's own early return drifting:
    // the bar gates its wrapper on this, so a disagreement leaves a phantom gap
    // or hides a status that exists.
    const states = [
      makeState(),
      makeState({ active: [makeOperation()], error: "no ledger" }),
      makeState({ active: [makeOperation()] }),
    ];

    for (const state of states) {
      const { container } = renderChip(state);
      expect(container.querySelector('a[aria-label^="Work:"]') !== null).toBe(showsActiveWork(state));
      cleanup();
    }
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
    // The Oracle gate note: OperationProgress hardcodes `role="dialog"` and
    // cannot be made inert, so a non-modal disclosure must not render it.
    const { container } = render(<ActiveWorkPanel state={makeState({ active: [operation] })} open />);

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector("[aria-modal]")).toBeNull();
    expect(container.querySelector(`#${ACTIVE_WORK_PANEL_ID}`)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders nothing when closed or when there is nothing active", () => {
    // Catches a panel that stays in the DOM while the disclosure is collapsed,
    // and one that keeps rendering the last row it saw.
    const closed = render(<ActiveWorkPanel state={makeState({ active: [operation] })} open={false} />);
    expect(closed.container.firstChild).toBeNull();
    closed.unmount();

    const empty = render(<ActiveWorkPanel state={makeState()} open />);
    expect(empty.container.firstChild).toBeNull();
    empty.unmount();

    const failed = render(
      <ActiveWorkPanel state={makeState({ active: [operation], error: "no ledger" })} open />,
    );
    expect(failed.container.firstChild).toBeNull();
  });
});
