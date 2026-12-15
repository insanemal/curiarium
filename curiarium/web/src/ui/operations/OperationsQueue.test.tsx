// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// The component writes through the domain module directly, so the mock lives
// there. The original is spread back so the type surface keeps working.
const operationsApi = vi.hoisted(() => ({
  undoOperation: vi.fn(),
  cancelOperation: vi.fn(),
  acknowledgeOperation: vi.fn(),
  unacknowledgeOperation: vi.fn(),
  acknowledgeOperations: vi.fn(),
}));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  undoOperation: operationsApi.undoOperation,
  cancelOperation: operationsApi.cancelOperation,
  acknowledgeOperation: operationsApi.acknowledgeOperation,
  unacknowledgeOperation: operationsApi.unacknowledgeOperation,
  acknowledgeOperations: operationsApi.acknowledgeOperations,
}));

import {
  acknowledgeOperation,
  acknowledgeOperations,
  cancelOperation,
  unacknowledgeOperation,
  undoOperation,
  type Operation,
  type OperationStep,
} from "../../lib/api/operations";
import OperationsQueue from "./OperationsQueue";
import { isActiveStatus, queueRows, statusLabel } from "./operationView";
import { useOperationsQueue, type OperationsQueueState } from "./useOperationsQueue";

const undoOperationMock = vi.mocked(undoOperation);
const cancelOperationMock = vi.mocked(cancelOperation);
const acknowledgeOperationMock = vi.mocked(acknowledgeOperation);
const unacknowledgeOperationMock = vi.mocked(unacknowledgeOperation);
const acknowledgeOperationsMock = vi.mocked(acknowledgeOperations);

/** The server's superseded refusal, whole: a dict `detail` the API layer already
 *  reduces to `reason`, so the queue must show the sentence byte-for-byte. */
const SUPERSEDED = "a later operation (op-7) changed the same paths after this one";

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

/** A state object the component can render, with every writer a spy. */
function makeState(overrides: Partial<OperationsQueueState> = {}): OperationsQueueState {
  const rows = overrides.rows ?? [];
  return {
    rows,
    view: queueRows(rows),
    loading: false,
    loaded: true,
    error: null,
    lastLoadedAt: null,
    filters: { state: "", workflow: "", submitted_by: "", acknowledged: "both" },
    setFilters: vi.fn(),
    refresh: vi.fn(async () => {}),
    loadMore: vi.fn(async () => {}),
    hasMore: false,
    activeCount: rows.filter(row => isActiveStatus(row.status)).length,
    ...overrides,
  };
}

/** A wrapper that keeps the filters, so "Only mine" can be ticked and unticked:
 *  a controlled chip whose state never changes would report one value twice. */
function Harness({
  rows = [] as Operation[],
  me = "me",
}: {
  rows?: Operation[];
  me?: string;
}): React.ReactElement {
  const [filters, setFilters] = React.useState(makeState().filters);
  const state = makeState({
    rows,
    filters,
    setFilters: next => setFilters(previous => ({ ...previous, ...next })),
  });
  return <OperationsQueue state={state} me={me} canContribute />;
}

/** A promise whose settlement the test drives, for a write still in flight. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  undoOperationMock.mockResolvedValue({
    operation_id: "op-1",
    undone: true,
    project_id: null,
    project_name: null,
    moves: null,
    projects_removed: null,
  });
  cancelOperationMock.mockResolvedValue(makeOperation({ status: "cancelled" }));
  acknowledgeOperationMock.mockResolvedValue(
    makeOperation({
      status: "failed",
      error: "the move was refused",
      acknowledged_at: "2026-01-01T00:01:00Z",
      acknowledged_by: "alice",
    }),
  );
  unacknowledgeOperationMock.mockResolvedValue(
    makeOperation({
      status: "failed",
      error: "the move was refused",
      acknowledged_at: null,
      acknowledged_by: null,
    }),
  );
  acknowledgeOperationsMock.mockResolvedValue({
    acknowledged: [],
    already_acknowledged: [],
    skipped: [],
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OperationsQueue rows", () => {
  it("renders every status with its submitter's username and the table's summary", () => {
    // Catches a row that shows a status token it never labelled, one that hides
    // who queued the work on a SHARED queue, and a summary that claims a total
    // the route never answers.
    const statuses = ["queued", "running", "cancelling", "cancelled", "done", "failed"];
    const rows = statuses.map(status =>
      makeOperation({ id: `op-${status}`, status, submitted_by: `user-${status}` }),
    );
    render(<OperationsQueue state={makeState({ rows })} me="me" canContribute />);

    for (const status of statuses) {
      expect(
        screen.getByText(statusLabel(status), { selector: "[data-operations-status]" }),
      ).toBeTruthy();
      expect(screen.getByText(`user-${status}`)).toBeTruthy();
    }
    expect(document.querySelector("[data-operations-summary]")?.textContent).toBe(
      "6 shown \u00b7 3 in flight \u00b7 1 failed",
    );
  });

  it("renders the one Operations heading, whose pill counts work in flight", () => {
    // The other four queues go through `ReviewQueueView`; this one did not, and
    // was the only Review tab with no `h1`. The pill and the tab share the one
    // in-flight number, and an unknown count omits the unit entirely.
    const rows = [
      makeOperation({ id: "op-run", status: "running" }),
      makeOperation({ id: "op-done", status: "done" }),
    ];
    const { rerender } = render(
      <OperationsQueue state={makeState({ rows, activeCount: 1 })} me="me" canContribute />,
    );

    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    const heading = headings[0];
    expect(heading.textContent).toContain("Operations");
    const count = heading.querySelector(".review-queue-count");
    expect(count?.getAttribute("title")).toBe("1 operation in flight");
    expect(count?.textContent).toBe("1 in flight");

    rerender(
      <OperationsQueue
        state={makeState({ rows, activeCount: null })}
        me="me"
        canContribute
      />,
    );
    expect(heading.querySelector(".review-queue-count")?.textContent).toBe("\u2013");
  });

  it("sends the status and type filters as their own values", () => {
    // Catches a select wired to the wrong filter field, and a filter whose
    // options do not name every workflow the server runs (mount-import was the
    // one the old hand-written list missed).
    const state = makeState();
    render(<OperationsQueue state={state} me="me" canContribute />);

    fireEvent.change(screen.getByLabelText("Filter by status"), {
      target: { value: "failed" },
    });
    expect(state.setFilters).toHaveBeenCalledWith({ state: "failed" });

    fireEvent.change(screen.getByLabelText("Filter by type"), {
      target: { value: "extract" },
    });
    expect(state.setFilters).toHaveBeenCalledWith({ workflow: "extract" });

    expect(screen.getByRole("option", { name: "Mounted import" })).toBeTruthy();
    expect(screen.getAllByRole("option", { name: "Any" })).toHaveLength(2);
  });

  it("toggles Only mine through the chip's aria-pressed", () => {
    // Catches a mine filter that sends a boolean or cannot be undone. The chip
    // is a real pressed button, so the state is announced, not only painted.
    render(<Harness />);
    const mine = screen.getByRole("button", { name: "Only mine" });

    expect(mine.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(mine);
    expect(mine.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(mine);
    expect(mine.getAttribute("aria-pressed")).toBe("false");
  });

  it("omits the Only-mine chip when the session has no username", () => {
    // An auth-disabled session answers no `/me`, so the chip would name nobody:
    // the shared ledger still reads.
    render(<Harness me="" />);

    expect(screen.queryByRole("button", { name: "Only mine" })).toBeNull();
  });
});

describe("OperationsQueue detail", () => {
  it("keeps exactly one row expanded", () => {
    // Catches two step narrations open at once, which reads as two running rows.
    const rows = [
      makeOperation({ id: "op-1", workflow: "extract", status: "running" }),
      makeOperation({ id: "op-2", workflow: "adopt", status: "running" }),
    ];
    const { container } = render(
      <OperationsQueue state={makeState({ rows })} me="me" canContribute />,
    );

    const first = screen.getByRole("button", { name: "Show details for Extract an archive" });
    const second = screen.getByRole("button", { name: "Show details for Adopt grown files" });
    fireEvent.click(first);
    fireEvent.click(second);

    expect(first.getAttribute("aria-expanded")).toBe("false");
    expect(second.getAttribute("aria-expanded")).toBe("true");
    expect(container.querySelectorAll("[data-operations-detail-row]")).toHaveLength(1);
    expect(container.querySelector('[data-operations-detail-row="op-2"]')).toBeTruthy();
  });

  it("narrates a FAILED row with its own steps and its error", () => {
    // Catches a detail view that only knows how to narrate live work: a failed
    // operation is the one the operator most needs to read.
    const row = makeOperation({
      id: "op-bad",
      status: "failed",
      error: "the move was refused",
      steps: [
        makeStep({ index: 0, op: "move", status: "failed", error: "the move was refused" }),
      ],
    });
    render(<OperationsQueue state={makeState({ rows: [row] })} me="me" canContribute />);

    fireEvent.click(screen.getByRole("button", { name: "Show details for Split into projects" }));

    expect(document.querySelector(".op-detail")).toBeTruthy();
    // The sentence is its own hook because the Result cell is no longer the
    // sentence alone: a contributor's failed row carries Acknowledge beside it.
    expect(
      document.querySelector("[data-operations-result-sentence]")?.textContent,
    ).toBe("the move was refused");
    expect(
      document.querySelector('[data-operations-step-op="move"][data-operations-step-status="failed"]'),
    ).toBeTruthy();
  });
});

describe("OperationsQueue: the suggestion rebuild", () => {
  /** One finished rebuild row carrying the step report the runner wrote. */
  function rebuildRow(overrides: Partial<Operation> = {}): Operation {
    return makeOperation({
      id: "op-rebuild",
      workflow: "vocabulary-rebuild",
      target: "",
      status: "done",
      undo_state: "available",
      finished_at: "2026-01-01T00:01:00Z",
      steps: [
        makeStep({
          index: 0,
          op: "vocabulary-rebuild",
          status: "done",
          started_at: "2026-01-01T00:00:01Z",
          finished_at: "2026-01-01T00:01:00Z",
          result: {
            clear: 12,
            merge: 0,
            create: 0,
            updated: 0,
            keep: 40,
            keep_makers: 30,
            keep_systems: 10,
            by_tier: { name: 30, document: 10 },
            batch: "b1",
            revision: "f".repeat(64),
            cancelled: false,
          },
        }),
      ],
      ...overrides,
    });
  }

  it("names the row, its own report and the undo the server advertises", () => {
    // Unlike the suggestion run, a rebuild writes an audited batch and IS
    // undoable: the row's undo comes from `undo_state`, not a client allowlist.
    // The done line is the STEP's report - the plan is not re-read here.
    render(<OperationsQueue state={makeState({ rows: [rebuildRow()] })} me="me" canContribute />);

    expect(screen.getByRole("button", { name: "Show details for Rebuild suggestions" })).toBeTruthy();
    expect(document.querySelector("[data-operations-result]")?.textContent).toBe(
      "Done: cleared 12 suggestions, kept 40.",
    );
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("narrates the rebuild's one step in its own words when the detail is open", () => {
    // The step op is the workflow's own key, and the detail view's phrase comes
    // from one owner: an unknown op would read `vocabulary-rebuild done`.
    const rows = [rebuildRow({ status: "running", finished_at: null, undo_state: "available" })];
    render(<OperationsQueue state={makeState({ rows })} me="me" canContribute />);

    fireEvent.click(screen.getByRole("button", { name: "Show details for Rebuild suggestions" }));
    expect(
      document.querySelector('[data-operations-step-op="vocabulary-rebuild"]'),
    ).toBeTruthy();
  });
});

describe("OperationsQueue writes", () => {
  it("offers Undo only while the server says it is available, and shows a superseded refusal verbatim", async () => {
    // Catches an undo offered over a row the server already folded, a refusal
    // paraphrased (the reason names the operation that won the race), and a
    // button that unmounts under its own sentence.
    const undone = makeOperation({ id: "op-undone", status: "done", undo_state: "undone" });
    const folded = render(
      <OperationsQueue state={makeState({ rows: [undone] })} me="me" canContribute />,
    );
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(document.querySelector("[data-operations-action]")?.textContent).toBe("Undone");
    folded.unmount();

    undoOperationMock.mockRejectedValueOnce(new Error(SUPERSEDED));
    const row = makeOperation({
      id: "op-7",
      status: "done",
      undo_state: "available",
      finished_at: "2026-01-01T00:01:00Z",
    });
    render(<OperationsQueue state={makeState({ rows: [row] })} me="me" canContribute />);

    fireEvent.click(screen.getByRole("button", { name: "Undo" }));

    await waitFor(() => expect(undoOperationMock).toHaveBeenCalledWith("op-7"));
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-operations-failure")).toBe("true");
    expect(alert.textContent).toBe(SUPERSEDED);
    // The button stays mounted: a dead button would swallow the answer.
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("offers Cancel only while the operation can still be stopped", () => {
    // Catches a Cancel over a finished row (a request the server can only
    // refuse) and one offered to a viewer.
    const live = makeOperation({ id: "op-live", status: "queued" });
    const done = makeOperation({ id: "op-done", status: "done" });
    const { unmount } = render(
      <OperationsQueue state={makeState({ rows: [live] })} me="me" canContribute />,
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    unmount();

    render(<OperationsQueue state={makeState({ rows: [done] })} me="me" canContribute />);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    cleanup();

    render(<OperationsQueue state={makeState({ rows: [live] })} me="me" canContribute={false} />);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("marks only the acted row's button busy", async () => {
    // A page-wide busy flag dims every row's action for a request about one; the
    // operator cannot tell which row the spinner belongs to.
    const write = deferred<Operation>();
    cancelOperationMock.mockReturnValueOnce(write.promise);
    const rows = [
      makeOperation({ id: "op-a", status: "queued" }),
      makeOperation({ id: "op-b", status: "queued" }),
    ];
    render(<OperationsQueue state={makeState({ rows })} me="me" canContribute />);

    const before = screen.getAllByRole("button", { name: "Cancel" });
    fireEvent.click(before[0]);

    const during = screen.getAllByRole("button", { name: "Cancel" });
    expect(during[0].getAttribute("aria-busy")).toBe("true");
    expect(during[1].getAttribute("aria-busy")).toBeNull();

    write.resolve(makeOperation({ id: "op-a", status: "cancelled" }));
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: "Cancel" })[0].getAttribute("aria-busy")).toBeNull(),
    );
  });

  it("cancels through the server and refreshes the queue", async () => {
    // Catches a Cancel that only changes local state: the runner owns the row.
    const onChanged = vi.fn();
    const state = makeState({ rows: [makeOperation({ id: "op-live", status: "queued" })] });
    render(<OperationsQueue state={state} me="me" canContribute onChanged={onChanged} />);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(cancelOperationMock).toHaveBeenCalledWith("op-live"));
    await waitFor(() => expect(state.refresh).toHaveBeenCalledTimes(1));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("acknowledges a failure through the server, refreshes the queue and re-reads the chip", async () => {
    // The acknowledgement is a write on the row, not a local hide: the row must
    // be re-read (it keeps its error and gains its stamps) and `onChanged` is
    // what re-reads the shell's chip so the last failure stops being counted.
    const onChanged = vi.fn();
    const state = makeState({
      rows: [
        makeOperation({ id: "op-bad", status: "failed", error: "the move was refused" }),
      ],
    });
    render(<OperationsQueue state={state} me="me" canContribute onChanged={onChanged} />);

    fireEvent.click(screen.getByRole("button", { name: "Acknowledge" }));

    await waitFor(() => expect(acknowledgeOperationMock).toHaveBeenCalledWith("op-bad"));
    await waitFor(() => expect(state.refresh).toHaveBeenCalledTimes(1));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("shows the server's refusal of an acknowledgement verbatim and keeps the row", async () => {
    // A 409 names why the operation cannot be acknowledged yet; the sentence is
    // the operator's answer, not a generic failure.
    const refusal = "the operation is still running; only a finished operation can be acknowledged";
    acknowledgeOperationMock.mockRejectedValueOnce(new Error(refusal));
    const state = makeState({
      rows: [makeOperation({ id: "op-bad", status: "failed", error: "the move was refused" })],
    });
    render(<OperationsQueue state={state} me="me" canContribute />);

    fireEvent.click(screen.getByRole("button", { name: "Acknowledge" }));

    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-operations-failure")).toBe("true");
    expect(alert.textContent).toBe(refusal);
    expect(state.refresh).not.toHaveBeenCalled();
  });

  it("takes an acknowledgement back through the server and refreshes the queue and the chip", async () => {
    // A mis-click is reversible from the screen that showed it, and the reversal
    // restores the failure to the chip's count via the same two refreshes.
    const onChanged = vi.fn();
    const state = makeState({
      rows: [
        makeOperation({
          id: "op-seen",
          status: "failed",
          error: "the move was refused",
          acknowledged_at: "2026-01-01T00:01:00Z",
          acknowledged_by: "alice",
        }),
      ],
    });
    render(<OperationsQueue state={state} me="me" canContribute onChanged={onChanged} />);

    expect(document.querySelector("[data-operations-acknowledged]")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Unacknowledge" }));

    await waitFor(() => expect(unacknowledgeOperationMock).toHaveBeenCalledWith("op-seen"));
    await waitFor(() => expect(state.refresh).toHaveBeenCalledTimes(1));
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("acknowledges the ticked failures in one write and clears the selection", async () => {
    // The bulk write's operand is the operator's own selection, and the selection
    // is cleared only because the server accepted it: a refused write keeps the
    // operator's choice so a retry is one click.
    const onChanged = vi.fn();
    const state = makeState({
      rows: [
        makeOperation({ id: "op-a", workflow: "extract", status: "failed", error: "a refused" }),
        makeOperation({ id: "op-b", workflow: "adopt", status: "failed", error: "b refused" }),
        makeOperation({ id: "op-done", workflow: "split-and-create", status: "done" }),
      ],
    });
    render(<OperationsQueue state={state} me="me" canContribute onChanged={onChanged} />);

    // Nothing selected, so nothing to write and no button to press.
    expect(screen.queryByRole("button", { name: /Acknowledge \\d+ selected/ })).toBeNull();
    expect(document.querySelector("[data-operations-bulk-ack]")).toBeNull();

    fireEvent.click(screen.getByRole("checkbox", { name: "Select Extract an archive" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select Adopt grown files" }));

    const bulk = screen.getByRole("button", { name: "Acknowledge 2 selected" });
    expect(bulk.getAttribute("data-operations-bulk-ack")).toBe("true");
    fireEvent.click(bulk);

    await waitFor(() =>
      expect(acknowledgeOperationsMock).toHaveBeenCalledWith({ ids: ["op-a", "op-b"] }),
    );
    await waitFor(() => expect(state.refresh).toHaveBeenCalledTimes(1));
    expect(onChanged).toHaveBeenCalledTimes(1);

    // The selection is gone and the bulk button with it; the row checkboxes are
    // unticked. The done row was never part of the operand.
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Acknowledge 2 selected" })).toBeNull(),
    );
    expect(
      Array.from(document.querySelectorAll<HTMLInputElement>("[data-operations-select]")).map(
        box => box.checked,
      ),
    ).toEqual([false, false]);
  });
});

describe("OperationsQueue states", () => {
  it("says why an empty page is empty, shows an error, and pages only when there is more", () => {
    // Catches a blank pane, an error swallowed, a filtered empty page claiming
    // the ledger is empty, and a Load more offered past the end of the list.
    const { rerender } = render(
      <OperationsQueue state={makeState({ rows: [] })} me="me" canContribute />,
    );
    expect(screen.getByText("No operations yet.")).toBeTruthy();
    // Nothing shown, so the summary speaks no zeroes.
    expect(document.querySelector("[data-operations-summary]")?.textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();

    rerender(
      <OperationsQueue
        state={makeState({
          rows: [],
          filters: { state: "failed", workflow: "", submitted_by: "", acknowledged: "both" },
        })}
        me="me"
        canContribute
      />,
    );
    expect(screen.getByText("No operations match these filters.")).toBeTruthy();

    rerender(
      <OperationsQueue
        state={makeState({ rows: [], error: "The operations queue is unavailable." })}
        me="me"
        canContribute
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("The operations queue is unavailable.");
    expect(screen.queryByText("No operations yet.")).toBeNull();

    const loadMore = vi.fn(async () => {});
    rerender(
      <OperationsQueue
        state={makeState({ rows: [makeOperation()], hasMore: true, loadMore })}
        me="me"
        canContribute
      />,
    );
    expect(document.querySelector("[data-operations-summary]")?.textContent).toBe(
      "1 shown (so far) \u00b7 1 in flight \u00b7 0 failed",
    );
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  it("shows the loading sentence while the first page is in flight", () => {
    // Catches a queue that renders an empty state before it has read anything.
    render(
      <OperationsQueue state={makeState({ loading: true, loaded: false })} me="me" canContribute />,
    );

    expect(screen.getByText("Loading operations...")).toBeTruthy();
    expect(screen.queryByText("No operations yet.")).toBeNull();
  });

  it("keeps the rows under a danger banner that offers Retry and says when they were read", () => {
    // §6.8: an error is a banner that keeps the last good data, offers Retry and
    // stamps that data - not a bare red paragraph under a healthy-looking table.
    const refresh = vi.fn(async () => {});
    const readAt = new Date(2026, 0, 1, 14, 5).getTime();
    render(
      <OperationsQueue
        state={makeState({
          rows: [makeOperation({ status: "done" })],
          error: "The operations queue is unavailable.",
          lastLoadedAt: readAt,
          refresh,
        })}
        me="me"
        canContribute
      />,
    );

    const alert = screen.getByRole("alert");
    expect(alert.getAttribute("data-operations-error")).toBe("true");
    expect(alert.textContent).toContain("The operations queue is unavailable.");
    expect(alert.textContent).toContain("last ones we could read");
    // The row under the failure is untouched: an error never replaces good data.
    expect(document.querySelector("[data-operations-table]")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("passes the just-finished cue through to the table", () => {
    // The hook computes `justDone`; the shell used to drop it, so the row's fade
    // was dead in production even though the table honoured it.
    render(
      <OperationsQueue
        state={makeState({
          rows: [makeOperation({ status: "done" })],
          justDone: new Map([["op-1", 1500]]),
        })}
        me="me"
        canContribute
      />,
    );

    expect(
      document.querySelector('[data-operations-row="op-1"]')?.className,
    ).toBe("row-just-done");
  });
});

/** The live hook's `setFilters`, captured so a test can drive a filter change on
 *  the real queue: the filters belong to the hook, not to the component. */
let liveSetFilters: OperationsQueueState["setFilters"] | null = null;

function LiveQueueForRead(): React.ReactElement {
  const state = useOperationsQueue({ enabled: true });
  liveSetFilters = state.setFilters;
  return <OperationsQueue state={state} me="alice" canContribute={false} />;
}

describe("OperationsQueue acknowledgement never happens on a read", () => {
  afterEach(() => {
    liveSetFilters = null;
  });

  it("merely reading the queue never acknowledges anything", async () => {
    // AC-14: an acknowledgement happens only because an operator clicked the one
    // button that says so - never on a mount read, a poll tick, a filter change
    // or an expanded row. The live hook is what makes the poll real.
    vi.useFakeTimers();
    try {
      const live: Operation = {
        ...wireRow,
        id: "op-live",
        workflow: "split-and-create",
        status: "running",
        finished_at: null,
      };
      const fetchMock = vi.fn(async (url: string) => {
        const query = new URLSearchParams(url.split("?")[1] ?? "");
        let emptied = false;
        query.forEach(value => {
          if (value === "") emptied = true;
        });
        return { ok: true, status: 200, json: async () => (emptied ? [] : [live]) };
      });
      vi.stubGlobal("fetch", fetchMock);

      render(<LiveQueueForRead />);
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(document.querySelector("[data-operations-row='op-live']")).toBeTruthy();
      const mounted = fetchMock.mock.calls.length;
      expect(mounted).toBeGreaterThan(0);

      // Two poll ticks while the row is moving: each one is a read set of its own.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      expect(fetchMock.mock.calls.length).toBeGreaterThan(mounted);

      // A filter change is a new page 0 read, never a write.
      await act(async () => {
        liveSetFilters?.({ state: "failed" });
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      // Expanding a row reads nothing new and writes nothing.
      fireEvent.click(screen.getByRole("button", { name: "Show details for Split into projects" }));
      expect(document.querySelector("[data-operations-detail-row='op-live']")).toBeTruthy();

      // Not one write client was called by any of it.
      expect(acknowledgeOperationMock).not.toHaveBeenCalled();
      expect(unacknowledgeOperationMock).not.toHaveBeenCalled();
      expect(acknowledgeOperationsMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers a viewer no checkbox, no Acknowledge and no bulk button", () => {
    // AC-13's queue half: the failure is still readable and still says why, and
    // there is no control on the page a viewer could only be refused for.
    const rows = [
      makeOperation({ id: "op-bad", workflow: "extract", status: "failed", error: "the move was refused" }),
      makeOperation({
        id: "op-seen",
        workflow: "adopt",
        status: "failed",
        error: "the move was refused",
        acknowledged_at: "2026-01-01T00:01:00Z",
        acknowledged_by: "alice",
      }),
    ];
    render(<OperationsQueue state={makeState({ rows })} me="me" canContribute={false} />);

    expect(document.querySelector("[data-operations-select]")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(document.querySelector("[data-operations-ack]")).toBeNull();
    expect(document.querySelector("[data-operations-unack]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Acknowledge" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Unacknowledge" })).toBeNull();
    expect(document.querySelector("[data-operations-bulk-ack]")).toBeNull();

    // The history is still readable: the sentence and the acknowledgement line.
    expect(
      document.querySelector('[data-operations-row="op-bad"] [data-operations-result-sentence]')
        ?.textContent,
    ).toBe("the move was refused");
    expect(
      document.querySelector('[data-operations-row="op-seen"] [data-operations-acknowledged]')
        ?.textContent,
    ).toContain("alice");
  });
});

/** One row exactly as `operations_service.operation_payload` emits it: the same
 *  keys and the same types, nothing renamed for a test's convenience. */
const wireRow: Operation = {
  id: "op-scan",
  workflow: "library-scan",
  target: "",
  status: "done",
  submitted_by: "alice",
  created_at: "2026-01-01T00:00:00Z",
  started_at: "2026-01-01T00:00:01Z",
  finished_at: "2026-01-01T00:05:00Z",
  error: null,
  undo_state: "none",
  superseded_by: null,
  acknowledged_at: null,
  acknowledged_by: null,
  steps: [
    {
      index: 0,
      op: "scan",
      status: "done",
      result: { registered: 0, known: 2684, missing: 417, ignored: 78 },
      error: null,
      started_at: "2026-01-01T00:00:01Z",
      finished_at: "2026-01-01T00:05:00Z",
    },
  ],
};

/** The ledger the way the SERVER answers it: one row for a query that means what
 *  it says, and the empty page for a query carrying an empty filter - which is
 *  the measured `GET /operations?submitted_by=` (200 with `[]`). The badge's
 *  read carries no parameters at all, so it gets the row. */
function serveLedger(): ReturnType<typeof vi.fn> {
  return vi.fn(async (url: string) => {
    const query = new URLSearchParams(url.split("?")[1] ?? "");
    let emptied = false;
    query.forEach(value => {
      if (value === "") emptied = true;
    });
    return {
      ok: true,
      status: 200,
      json: async () => (emptied ? [] : [wireRow]),
    };
  });
}

/** The real hook driving the real component, so the URL `listOperations` builds
 *  is the one the queue's own read issues. */
function LiveQueue(): React.ReactElement {
  const state = useOperationsQueue({ enabled: true });
  return <OperationsQueue state={state} me="alice" canContribute={false} />;
}

describe("OperationsQueue wire seam", () => {
  it("renders the row the server returns for the URL the queue actually builds", async () => {
    // The seam neither side's suite held: the hook's tests mock `listOperations`,
    // so the request SHAPE is never asserted, and the API's tests never see the
    // client's URL. False state caught: the queue's default filters
    // (`{state:"", workflow:"", submitted_by:""}`) sent as VALUES, which the
    // server answers with an empty page - the measured "No operations yet" panel
    // over a healthy endpoint.
    const fetchMock = serveLedger();
    vi.stubGlobal("fetch", fetchMock);

    render(<LiveQueue />);

    await waitFor(() =>
      expect(document.querySelector("[data-operations-row='op-scan']")).toBeTruthy(),
    );
    expect(document.querySelector("[data-operations-empty]")).toBeNull();
    expect(document.querySelector("[data-operations-workflow='library-scan']")?.textContent).toBe(
      "Library scan",
    );
    expect(document.querySelector("[data-operations-submitter]")?.textContent).toBe("alice");
    // The scan's own report, not a generic "Done: the scan finished."
    expect(document.querySelector("[data-operations-result]")?.textContent).toBe(
      "0 new \u00b7 2684 known \u00b7 417 missing \u00b7 78 ignored",
    );

    const url = String(fetchMock.mock.calls[0]?.[0] ?? "");
    const query = new URLSearchParams(url.split("?")[1] ?? "");
    // The queue asks for BOTH: an acknowledged failure stays on screen marked
    // with when and by whom, so the history is never hidden. None of the three
    // "any" filters is sent (a vocabulary filter's "" would be read as a value
    // the server does not know), and `acknowledged` is no exception to that: it
    // is sent as the server's own `both`, never as the empty string.
    expect(query.get("acknowledged")).toBe("both");
    for (const key of ["state", "workflow", "submitted_by"]) {
      expect(query.has(key)).toBe(false);
    }
  });
});
