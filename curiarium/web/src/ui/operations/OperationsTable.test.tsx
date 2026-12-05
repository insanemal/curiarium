// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { Operation, OperationStep } from "../../lib/api/operations";
import OperationsTable from "./OperationsTable";
import { progressLine, queueRows, resultLine, statusLabel, type QueueRow } from "./operationView";

function makeStep(overrides: Partial<OperationStep> = {}): OperationStep {
  return {
    index: 0,
    op: "move",
    status: "pending",
    result: null,
    error: null,
    started_at: null,
    finished_at: null,
    ...overrides,
  };
}

function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-1",
    workflow: "split-and-create",
    target: "Container",
    status: "done",
    submitted_by: "alice",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:01Z",
    finished_at: "2026-01-01T00:00:05Z",
    error: null,
    undo_state: "available",
    superseded_by: null,
    steps: [],
    ...overrides,
  };
}

function makeRow(overrides: Partial<Operation> = {}): QueueRow {
  return queueRows([makeOperation(overrides)])[0];
}

type Props = React.ComponentProps<typeof OperationsTable>;

/** The controlled disclosure: the table knows nothing of open state, exactly as
 *  the queue owns it. */
function Harness({
  rows,
  canContribute = true,
  busyId = null,
  justDone,
  onUndo = vi.fn(),
  onCancel = vi.fn(),
}: {
  rows: QueueRow[];
  canContribute?: boolean;
  busyId?: string | null;
  justDone?: ReadonlyMap<string, number>;
  onUndo?: Props["onUndo"];
  onCancel?: Props["onCancel"];
}): React.ReactElement {
  const [expandedId, setExpandedId] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState<string | null>(busyId);
  return (
    <OperationsTable
      rows={rows}
      canContribute={canContribute}
      busyId={busy}
      expandedId={expandedId}
      justDone={justDone}
      onToggle={setExpandedId}
      onUndo={row => {
        setBusy(row.id);
        onUndo(row);
      }}
      onCancel={row => {
        setBusy(row.id);
        onCancel(row);
      }}
    />
  );
}

function dataRow(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-operations-row="${id}"]`);
  if (row === null) throw new Error(`no data row ${id}`);
  return row;
}

/** Every focusable control inside an element: the tab-stop count AC-6 pins. */
function tabStops(element: HTMLElement): HTMLElement[] {
  return Array.from(
    element.querySelectorAll<HTMLElement>(
      "button, a[href], input, select, textarea, [tabindex]",
    ),
  ).filter(element => element.tabIndex >= 0);
}

afterEach(() => cleanup());

describe("OperationsTable headers", () => {
  it("renders the mockup's nine column headers in order", () => {
    // Catches a column that moved, one that vanished, and a details chevron
    // whose column announces nothing to a screen reader.
    const { container } = render(<Harness rows={[makeRow()]} />);
    const headers = Array.from(container.querySelectorAll("thead th"));

    expect(headers).toHaveLength(9);
    expect(headers.map(header => header.textContent)).toEqual([
      "",
      "Status",
      "Operation",
      "Target",
      "By",
      "Started",
      "Took",
      "Result",
      "Undo",
    ]);
    expect(headers[0].getAttribute("aria-label")).toBe("Details");
    for (const header of headers) expect(header.getAttribute("scope")).toBe("col");
  });
});

describe("OperationsTable cells", () => {
  it("puts the server's fields in their own cells", () => {
    // The row's data-* hooks are the surface's contract: a later restyle may
    // move a cell's markup, but these attributes say which fact it holds.
    render(<Harness rows={[makeRow()]} />);
    const row = dataRow("op-1");

    expect(row.querySelector('[data-operations-status="done"]')?.textContent).toBe("Done");
    expect(row.querySelector("[data-operations-workflow]")?.textContent).toBe("Split into projects");
    expect(row.querySelector("[data-operations-target]")?.textContent).toBe("Container");
    expect(row.querySelector("[data-operations-submitter]")?.textContent).toBe("alice");
    // The raw ISO string stays on the hook; the cell prints the operator's own
    // locale, which a test must not assert (it is host-dependent).
    expect(row.querySelector("[data-operations-started]")?.getAttribute("data-operations-started")).toBe(
      "2026-01-01T00:00:01Z",
    );
    expect(row.querySelector("[data-operations-started]")?.textContent).not.toBe("");
    expect(row.querySelector("[data-operations-took]")?.textContent).toBe("4.00 s");
    expect(row.querySelector("[data-operations-result]")?.textContent).not.toBe("");
  });

  it("names the whole library when the server's target is blank", () => {
    // `""` is the server's spelling for the whole library; a blank cell would
    // read as a missing target.
    render(<Harness rows={[makeRow({ target: "" })]} />);

    expect(document.querySelector("[data-operations-target]")?.textContent).toBe(
      "The whole library",
    );
  });

  it("moves each of the six statuses' word and tone together", () => {
    // A badge that paints a tone without its word is a colour-only state
    // (F27); a word whose tone disagrees claims a different status.
    const tones: Record<string, string> = {
      queued: "neutral",
      running: "accent",
      cancelling: "warning",
      cancelled: "neutral",
      done: "success",
      failed: "danger",
    };
    const rows = Object.keys(tones).map(status =>
      makeRow({ id: `op-${status}`, status, finished_at: null }),
    );
    render(<Harness rows={rows} />);

    for (const [status, tone] of Object.entries(tones)) {
      const badge = dataRow(`op-${status}`).querySelector("[data-operations-status]");
      expect(badge?.textContent).toBe(statusLabel(status));
      expect(badge?.getAttribute("data-tone")).toBe(tone);
    }
  });
});

describe("OperationsTable result", () => {
  it("shows a failed row's error as a sentence in danger text, with no Retry", () => {
    // The mockup's Retry needs an API change (the ledger exposes no args_json),
    // so a failed row states the server's own reason and offers no door that
    // cannot work.
    render(
      <Harness
        rows={[
          makeRow({
            id: "op-bad",
            workflow: "import-link",
            status: "failed",
            error: "Source returned 403 — add a Printables cookie",
            finished_at: "2026-01-01T00:00:05Z",
          }),
        ]}
      />,
    );

    const result = dataRow("op-bad").querySelector("[data-operations-result]");
    expect(result?.textContent).toBe("Source returned 403 — add a Printables cookie");
    expect(result?.querySelector(".text-danger")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  });

  it("falls back to its own sentence when a failed row carries no error", () => {
    render(<Harness rows={[makeRow({ status: "failed", error: null })]} />);

    expect(document.querySelector("[data-operations-result]")?.textContent).toBe(
      "The operation failed.",
    );
  });

  it("reads a folded row's superseded/undone state in words, never as a button", () => {
    // A row the server folded offers no undo; the word is the answer, not a
    // disabled button that still looks like a door.
    const rows = [
      makeRow({ id: "op-superseded", undo_state: "superseded" }),
      makeRow({ id: "op-undone", undo_state: "undone" }),
    ];
    render(<Harness rows={rows} />);

    expect(dataRow("op-superseded").querySelector("[data-operations-action]")?.textContent).toBe(
      "Superseded",
    );
    expect(dataRow("op-undone").querySelector("[data-operations-action]")?.textContent).toBe(
      "Undone",
    );
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });
});

describe("OperationsTable result column", () => {
  it("carries the whole scan census in the cell's title and prints every word of it", () => {
    // Catches the result line being clipped and its full text unreachable: the
    // census is wider than the column, so a cell with no title, or one printing
    // a shortened string, leaves the operator's one answer unreadable.
    const row = makeRow({
      id: "op-scan",
      workflow: "library-scan",
      status: "done",
      steps: [
        makeStep({
          index: 0,
          op: "scan",
          status: "done",
          result: { registered: 0, known: 2684, missing: 417, ignored: 78 },
        }),
      ],
    });
    render(<Harness rows={[row]} />);

    // The expectation is the view model's own line, never a literal: whatever
    // the row computes is what the cell must both print and title.
    const line = resultLine(row);
    expect(line).toBe("0 new \u00b7 2684 known \u00b7 417 missing \u00b7 78 ignored");

    const cell = dataRow("op-scan").querySelector<HTMLElement>("[data-operations-result]");
    expect(cell?.getAttribute("title")).toBe(line);
    expect(cell?.textContent).toBe(line);
    // The width the fix needs lives in the `[data-operations-table]` rule, and
    // `.op-result` is the cell's half of that contract: a cell that lost the
    // class would elide again while every other assertion here still passed.
    expect(cell?.classList.contains("op-result")).toBe(true);
    // An inline width would be a second, driftable answer to the same question.
    expect(cell?.getAttribute("style")).toBeNull();
    expect(cell?.style.width).toBe("");
    expect(cell?.style.maxWidth).toBe("");
  });

  it("titles the two columns that give Result its width", () => {
    // Operation and Target surrender the slack to Result, so each must carry
    // its own whole value: a label that newly elides is not a new unreachable
    // string.
    render(<Harness rows={[makeRow()]} />);
    const row = dataRow("op-1");

    expect(row.querySelector("[data-operations-workflow]")?.closest("td")?.getAttribute("title")).toBe(
      "Split into projects",
    );
    expect(row.querySelector("[data-operations-target]")?.getAttribute("title")).toBe(
      "Container",
    );
  });

  it("gives an active row's title the same step sentence its cell prints", () => {
    // Catches a title that narrates a different step than the visible line, and
    // a running row whose progress track leaves its sentence untitled.
    const row = makeRow({
      id: "op-running",
      status: "running",
      finished_at: null,
      steps: [
        makeStep({ index: 0, op: "move", status: "done" }),
        makeStep({ index: 1, op: "move", status: "running" }),
        makeStep({ index: 2, op: "create-project", status: "pending" }),
      ],
    });
    render(<Harness rows={[row]} />);

    const line = progressLine(row.operation);
    expect(line).toBe("Step 2 of 3 \u00b7 moving the folders\u2026");

    const cell = dataRow("op-running").querySelector<HTMLElement>("[data-operations-result]");
    expect(cell?.getAttribute("title")).toBe(line);
    // Exact, not `.toContain`: the cell's only text is the sentence, because
    // the track beside it is an empty span. A title that named one step while
    // the cell printed another would pass a containment check.
    expect(cell?.textContent).toBe(line);
    expect(cell?.getAttribute("style")).toBeNull();
    expect(cell?.style.width).toBe("");
    expect(cell?.style.maxWidth).toBe("");
  });
});

describe("OperationsTable disclosure", () => {
  it("expands into a sibling row with the four facts and the steps in index order", () => {
    // Catches a detail block nested inside the data row (which would break the
    // one-cell-per-column grammar), a chevron whose aria-expanded disagrees
    // with what is on screen, and a payload order trusted over the index.
    const row = makeRow({
      id: "op-9",
      status: "running",
      finished_at: null,
      steps: [
        makeStep({ index: 2, op: "verify-members", status: "pending" }),
        makeStep({ index: 0, op: "move", status: "done" }),
        makeStep({ index: 1, op: "create-project", status: "running" }),
      ],
    });
    render(<Harness rows={[row]} />);

    const chevron = screen.getByRole("button", {
      name: "Show details for Split into projects",
    });
    expect(chevron.getAttribute("aria-expanded")).toBe("false");
    expect(chevron.getAttribute("aria-controls")).toBe("operations-row-op-9");

    fireEvent.click(chevron);

    expect(chevron.getAttribute("aria-expanded")).toBe("true");
    const detailRow = document.querySelector<HTMLElement>(
      '[data-operations-detail-row="op-9"]',
    );
    expect(detailRow).not.toBeNull();
    expect(dataRow("op-9").nextElementSibling).toBe(detailRow);

    const cell = document.getElementById("operations-row-op-9");
    expect(cell?.classList.contains("op-detail")).toBe(true);
    expect(cell?.getAttribute("colspan")).toBe("9");

    const labels = Array.from(cell?.querySelectorAll(".op-fact dt") ?? []).map(
      node => node.textContent,
    );
    expect(labels).toEqual(["Submitted", "Started", "Finished", "Operation ID"]);
    expect(cell?.querySelector("[data-operations-detail-id]")?.textContent).toBe("op-9");

    const ops = Array.from(cell?.querySelectorAll("[data-operations-step]") ?? []).map(node => [
      node.getAttribute("data-operations-step-op"),
      node.getAttribute("data-operations-step-status"),
    ]);
    expect(ops).toEqual([
      ["move", "done"],
      ["create-project", "running"],
      ["verify-members", "pending"],
    ]);
    for (const step of Array.from(cell?.querySelectorAll("[data-operations-step]") ?? [])) {
      expect(step.querySelectorAll("[data-tone]")).toHaveLength(1);
    }
  });
});

describe("OperationsTable progress", () => {
  it("shows an active row's track and its step sentence", () => {
    // The percentage is never the only signal: the same sentence is visible and
    // is the progressbar's accessible name.
    const row = makeRow({
      status: "running",
      finished_at: null,
      steps: [
        makeStep({ index: 0, op: "move", status: "done" }),
        makeStep({ index: 1, op: "move", status: "running" }),
        makeStep({ index: 2, op: "create-project", status: "pending" }),
        makeStep({ index: 3, op: "verify-members", status: "pending" }),
      ],
    });
    render(<Harness rows={[row]} />);

    const bar = screen.getByRole("progressbar");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(bar.getAttribute("aria-valuenow")).toBe("1");
    expect(bar.getAttribute("aria-valuemax")).toBe("4");
    expect(bar.getAttribute("aria-label")).toBe("Step 2 of 4 \u00b7 moving the folders\u2026");
    expect(document.querySelector("[data-operations-result]")?.textContent).toContain(
      "Step 2 of 4 \u00b7 moving the folders\u2026",
    );
  });
});

describe("OperationsTable just-finished rows (§7 row 6)", () => {
  it("marks exactly the rows the queue says have just finished, and the cue is on the row", () => {
    // The table never guesses: the ids come from `useOperationsQueue`'s diff, so a
    // row that was terminal on both sides of a poll is NOT marked, and a row absent
    // from the map keeps no class at all (rather than an empty string the stylesheet
    // would have to tolerate).
    const rows = [
      makeRow({ id: "op-done", status: "done" }),
      makeRow({ id: "op-other", status: "done" }),
    ];
    render(<Harness rows={rows} justDone={new Map([["op-done", 1500]])} />);

    expect(dataRow("op-done").className).toBe("row-just-done");
    expect(dataRow("op-other").className).toBe("");
    // One row wears it, and it is a `<tr>`: the stylesheet animates the row's
    // CELLS (`.row-just-done td`), which is what a table row can actually paint.
    expect(document.querySelectorAll(".row-just-done")).toHaveLength(1);
    expect(dataRow("op-done").tagName).toBe("TR");
  });

  it("marks nothing when the queue reports nothing, which is every steady read", () => {
    render(<Harness rows={[makeRow({ id: "op-1", status: "running" })]} justDone={new Map()} />);

    expect(document.querySelectorAll(".row-just-done")).toHaveLength(0);
  });

  it("keeps the cue off the detail row it expands into", () => {
    // The fade is the LEDGER row's; a detail row that inherited it would fade the
    // wrong box every time an operator opened a finished operation.
    render(<Harness rows={[makeRow({ id: "op-1", status: "done", undo_state: "none" })]} justDone={new Map([["op-1", 1500]])} />);

    fireEvent.click(screen.getByRole("button", { name: "Show details for Split into projects" }));
    const detailRow = document.querySelector<HTMLElement>('[data-operations-detail-row="op-1"]');
    if (detailRow === null) throw new Error("detail row missing");
    expect(detailRow.querySelectorAll(".row-just-done")).toHaveLength(0);
    expect(detailRow.className).toBe("");
  });
});

describe("OperationsTable tab stops (AC-6)", () => {
  it("gives a row without a write exactly one tab stop, a row with one exactly two, and the detail row none", () => {
    // The chevron is the row's planned control; a row's one action is the other
    // PLANNED control, which is why two is allowed there. Anything beyond that
    // - a stray focusable inside a cell, or a control in the detail row - fails
    // here before it reaches the keyboard.
    const rows = [
      makeRow({ id: "op-read", workflow: "extract", status: "done", undo_state: "none" }),
      makeRow({ id: "op-write", workflow: "adopt", status: "done", undo_state: "available" }),
    ];
    render(<Harness rows={rows} canContribute />);

    expect(tabStops(dataRow("op-read"))).toHaveLength(1);
    expect(tabStops(dataRow("op-write"))).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Show details for Extract an archive" }));
    const detailRow = document.querySelector<HTMLElement>(
      '[data-operations-detail-row="op-read"]',
    );
    if (detailRow === null) throw new Error("detail row missing");
    expect(tabStops(detailRow)).toHaveLength(0);
  });

  it("offers a viewer the chevron and no action button", () => {
    render(<Harness rows={[makeRow({ status: "done", undo_state: "available" })]} canContribute={false} />);

    expect(tabStops(dataRow("op-1"))).toHaveLength(1);
    expect(dataRow("op-1").querySelector("[data-operations-action]")?.textContent).toBe("");
  });
});
