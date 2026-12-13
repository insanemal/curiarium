// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import type { Operation, OperationStep } from "../lib/api/operations";
import type { ActiveWorkState } from "./operations/useActiveWork";
import ActiveWorkChip, { showsActiveWork } from "./ActiveWorkChip";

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
    stale: false,
    answered: false,
    refresh: () => undefined,
    ...overrides,
  };
}

/** The chip as the shell renders it: one prop, no disclosure state anywhere. */
function renderChip(state: ActiveWorkState) {
  return render(<ActiveWorkChip state={state} />);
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

  it("renders one idle control reading `No work running`, straight to the queue", () => {
    // Catches the chip hidden while idle (the queue is always a door), a chip
    // that is not the door, and a door that goes anywhere but Operations.
    renderChip(makeState());

    const chip = screen.getByRole("link", { name: "No work running" });
    expect(chip.className).toBe("work-chip");
    expect(chip.getAttribute("href")).toBe("/review/operations");
  });

  it("words a running operation with its progress and paints it running", () => {
    // Catches a chip that says a raw workflow key, that miscounts done steps,
    // and one that paints work in the danger tone.
    renderChip(makeState({ active: [extracting()] }));

    const chip = screen.getByRole("link", { name: "Extracting · 2 of 4" });
    expect(chip.className).toBe("work-chip is-running");
    expect(chip.getAttribute("href")).toBe("/review/operations");
  });

  it("words a failure and paints it failed", () => {
    // Catches a failed run shown as running, and a singular that reads
    // "1 failures".
    renderChip(makeState({ failedCount: 1 }));

    const chip = screen.getByRole("link", { name: "1 failed" });
    expect(chip.className).toBe("work-chip is-failed");
  });

  it("marks a kept running row stale in its own text, keeping the running tone", () => {
    // A 503 is late, not different: the last-known text survives and the mark is
    // in the text itself, because the text IS the accessible name - no title, no
    // data attribute, no spinner.
    renderChip(makeState({ active: [extracting()], stale: true, answered: true }));

    const chip = screen.getByRole("link", { name: "Extracting · 2 of 4 (stale)" });
    expect(chip.className).toBe("work-chip is-running is-stale");
  });

  it("marks a kept failed count stale in its own text", () => {
    // The failed count is last-known truth too, and it must wear the same mark.
    renderChip(makeState({ failedCount: 1, stale: true, answered: true }));

    const chip = screen.getByRole("link", { name: "1 failed (stale)" });
    expect(chip.className).toBe("work-chip is-failed is-stale");
  });

  it("marks an idle chip stale rather than blanking the queue door", () => {
    // A settled ledger under a busy API still owes the operator the door.
    renderChip(makeState({ stale: true, answered: true }));

    const chip = screen.getByRole("link", { name: "No work running (stale)" });
    expect(chip.className).toBe("work-chip is-stale");
  });

  it("renders nothing when a busy answer is the first answer ever", () => {
    // No paint has happened, so there is no last-known truth to keep: a stale
    // chip here would invent a status out of a read that never landed.
    const { container } = renderChip(makeState({ active: [extracting()], stale: true, answered: false }));
    expect(container.firstChild).toBeNull();
  });

  it("is exactly one control, and a link rather than a disclosure", () => {
    // Catches a second control smuggled in beside the chip (the bar gives work
    // one control), the `.work-cluster` wrapper the panel needed, and an
    // `aria-expanded`/`aria-controls` pair with nothing left to expand.
    const { container } = renderChip(makeState({ active: [extracting()] }));

    expect(container.querySelectorAll(".work-chip")).toHaveLength(1);
    expect(container.querySelectorAll("a[aria-expanded], [aria-controls]")).toHaveLength(0);
    expect(container.querySelector(".work-cluster")).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("opens no panel: no fixed overlay, no panel id", () => {
    // Catches the owner's counter-intuitive shape coming back: a click that
    // reveals a floating panel instead of somewhere to go.
    const { container } = renderChip(makeState({ active: [extracting()] }));

    expect(container.querySelector("#active-work-panel, .active-work-panel")).toBeNull();
    expect(container.querySelector("[data-work-finished]")).toBeNull();
  });

  it("offers no Cancel, no Undo, no finished narration", () => {
    // Catches an action smuggled into a read-only status chip, where a viewer
    // would be shown a button the server refuses, and a chip that narrates a
    // finish or reprints the scan's four-counter census - both are the queue's
    // news, not the bar's.
    const { container } = renderChip(
      makeState({ active: [extracting()], failedCount: 1 }),
    );

    expect(screen.queryByRole("button", { name: /cancel|undo/i })).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(container.textContent ?? "").not.toMatch(/last finished|undo/i);
    expect(container.textContent ?? "").not.toContain("known");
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

  it("stays true for a stale kept row, and false for a stale first answer", () => {
    // Staleness is about the answer's freshness, not about whether the row is
    // worth a control: a kept row still mounts the cluster.
    expect(showsActiveWork(makeState({ active: [makeOperation()], stale: true, answered: true }))).toBe(
      true,
    );
    expect(showsActiveWork(makeState({ stale: true, answered: false }))).toBe(false);
  });
});
