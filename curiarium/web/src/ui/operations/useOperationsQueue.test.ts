// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

// The hook reads the domain module directly (never the `../../lib/api` barrel),
// so the mock lives there. The original is spread back so the type surface keeps
// working.
const operationsApi = vi.hoisted(() => ({ listOperations: vi.fn() }));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  listOperations: operationsApi.listOperations,
}));

import React from "react";

import { listOperations, type Operation } from "../../lib/api/operations";
import { UnauthorizedError } from "../../lib/api/http";
import { justFinished, PAGE_SIZE, useOperationsQueue } from "./useOperationsQueue";

const listOperationsMock = vi.mocked(listOperations);

/** The queue's poll interval: the tests assert on the number, not on a symbol. */
const POLL_MS = 1500;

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

/** A full page of rows, so `hasMore` is true for the next page. */
function makePage(count: number, prefix = "op"): Operation[] {
  return Array.from({ length: count }, (_unused, index) =>
    makeOperation({ id: `${prefix}-${index}` }),
  );
}

/** A promise whose settlement the test drives, for ordering two responses. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Lets every resolved mock's promise chain settle without moving the clock. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Advances the poll clock and lets the read it starts settle. */
async function tick(ms = POLL_MS): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Is this the badge's UNFILTERED count read? It asks for a bare page - no
 *  filters and no offset - while every page read carries an `offset`. */
function isCountRead(params: unknown): boolean {
  const input = params as { offset?: number; state?: string; workflow?: string; submitted_by?: string };
  return input.offset === undefined && input.state === undefined && input.workflow === undefined;
}

/** The queue's own page reads, in order: everything except the badge's read, so
 *  the badge's extra read can never be mistaken for a page. */
function pageCalls(): unknown[][] {
  return listOperationsMock.mock.calls.filter(([input]) => !isCountRead(input));
}

/** The badge's unfiltered reads. */
function countCalls(): unknown[][] {
  return listOperationsMock.mock.calls.filter(([input]) => isCountRead(input));
}

/** What the next page reads answer, in order. The badge's own read is answered
 *  separately (`countReply`), so a page sequence never shifts under it. */
let pageReplies: Array<Operation[] | Error | Promise<Operation[]>> = [];
let countReply: Operation[] | null = [];

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  pageReplies = [];
  countReply = [];
  listOperationsMock.mockImplementation(async input => {
    if (isCountRead(input)) return countReply ?? [];
    const next = pageReplies.shift() ?? [];
    if (next instanceof Error) throw next;
    return next;
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useOperationsQueue activation", () => {
  it("issues no request while disabled and exactly one page 0 on enable", async () => {
    // Catches a queue that reads the ledger on every route, and one that issues
    // two entry reads for the same activation.
    const { result, rerender } = renderHook(
      (props: { enabled: boolean }) => useOperationsQueue(props),
      { initialProps: { enabled: false } },
    );
    await settle();

    expect(listOperationsMock).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);

    rerender({ enabled: true });
    await settle();

    // One page 0, and one unfiltered read for the badge.
    expect(pageCalls()).toHaveLength(1);
    expect(countCalls()).toHaveLength(1);
    expect(listOperationsMock).toHaveBeenCalledWith(
      expect.objectContaining({
        state: "",
        workflow: "",
        submitted_by: "",
        acknowledged: "both",
        limit: PAGE_SIZE,
        offset: 0,
      }),
    );
    expect(result.current.loaded).toBe(true);
    expect(result.current.loading).toBe(false);
  });

  it("reads the queue with acknowledged=both, and re-reads page 0 when that filter moves", async () => {
    // The queue keeps the history: an acknowledged failure stays on screen
    // marked with when and by whom, so the read names the server's own `both`
    // rather than leaning on its absent default. `acknowledged` is part of the
    // filter key, so moving it is a new page 0 and never a stale window.
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    const first = pageCalls()[pageCalls().length - 1]?.[0];
    expect(first).toEqual(expect.objectContaining({ acknowledged: "both", offset: 0 }));

    act(() => {
      result.current.setFilters({ acknowledged: "false" });
    });
    await settle();

    const calls = pageCalls();
    expect(calls).toHaveLength(2);
    expect(calls[calls.length - 1]?.[0]).toEqual(
      expect.objectContaining({ acknowledged: "false", offset: 0 }),
    );
  });

  it("sends every filter to the server as its own query field", async () => {
    // Catches a filter that is shown but not asked for, and a "Only mine" that
    // never reaches `submitted_by`.
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    act(() => {
      result.current.setFilters({ state: "failed", workflow: "extract", submitted_by: "u1" });
    });
    await settle();

    const calls = pageCalls();
    expect(calls[calls.length - 1]?.[0]).toEqual(
      expect.objectContaining({
        state: "failed",
        workflow: "extract",
        submitted_by: "u1",
        offset: 0,
      }),
    );
  });
});

describe("useOperationsQueue pages", () => {
  it("re-reads page 0 and replaces the rows when a filter changes", async () => {
    // Catches a filter change that pages on from the old offset (settling, say,
    // on offset 50 of a completely different query) or appends to the old rows.
    pageReplies = [
      makePage(PAGE_SIZE, "first"),
      [makeOperation({ id: "op-more" })],
      [makeOperation({ id: "op-done", status: "done" })],
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    await act(async () => {
      await result.current.loadMore();
    });
    expect(result.current.rows).toHaveLength(PAGE_SIZE + 1);

    act(() => {
      result.current.setFilters({ state: "done" });
    });
    await settle();

    const calls = pageCalls();
    const lastCall = calls[calls.length - 1]?.[0];
    expect(lastCall).toEqual(expect.objectContaining({ state: "done", offset: 0 }));
    expect(result.current.rows.map(row => row.id)).toEqual(["op-done"]);
  });

  it("reads offset 50 for Load more and appends rather than replacing", async () => {
    // Catches a Load more that re-reads page 0 (the list jumps back to the top)
    // and one that drops the page the operator was reading.
    pageReplies = [makePage(PAGE_SIZE, "first"), makePage(3, "second")];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();
    expect(result.current.hasMore).toBe(true);

    await act(async () => {
      await result.current.loadMore();
    });

    const calls = pageCalls();
    expect(calls[calls.length - 1]?.[0]).toEqual(expect.objectContaining({ offset: PAGE_SIZE }));
    expect(result.current.rows).toHaveLength(PAGE_SIZE + 3);
    expect(result.current.rows[0].id).toBe("first-0");
    expect(result.current.rows[result.current.rows.length - 1]?.id).toBe("second-2");
    // A short last page is the only honest end-of-list signal the route leaves.
    expect(result.current.hasMore).toBe(false);
  });
});

describe("useOperationsQueue polling", () => {
  it("polls only while a row is active, and stops once every row is terminal", async () => {
    // Catches a queue that hammers a settled ledger, and one that freezes while
    // an operation is still moving.
    pageReplies = [
      [makeOperation({ id: "op-1", status: "running" })],
      [makeOperation({ id: "op-1", status: "done", finished_at: "2026-01-01T00:01:00Z" })],
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    await tick(POLL_MS - 1);
    expect(pageCalls()).toHaveLength(1);

    await tick(1);
    expect(pageCalls()).toHaveLength(2);
    expect(result.current.rows[0].status).toBe("done");

    await tick(POLL_MS * 4);
    expect(pageCalls()).toHaveLength(2);
  });

  it("re-arms after a failed poll and clears the error on the next success", async () => {
    // Catches a poll chain that dies on the first failure (the queue stuck
    // mid-flight with a sentence nobody can clear) and an error left behind.
    pageReplies = [
      [makeOperation({ id: "op-1", status: "running" })],
      new Error("the ledger is unavailable right now"),
      [makeOperation({ id: "op-1", status: "running" })],
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    await tick(POLL_MS);
    expect(result.current.error).toBe("the ledger is unavailable right now");

    await tick(POLL_MS);
    expect(pageCalls()).toHaveLength(3);
    expect(result.current.error).toBeNull();
  });

  it("never paints a response a newer request superseded", async () => {
    // Catches a queue without a sequence guard: the mount read landing last would
    // paint the rows of a filter the operator already left.
    const slow = deferred<Operation[]>();
    const fast = deferred<Operation[]>();
    pageReplies = [slow.promise, fast.promise];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    act(() => {
      result.current.setFilters({ state: "done" });
    });
    await settle();
    expect(pageCalls()).toHaveLength(2);

    await act(async () => {
      fast.resolve([makeOperation({ id: "op-fast", status: "done" })]);
    });
    await settle();
    expect(result.current.rows.map(row => row.id)).toEqual(["op-fast"]);

    await act(async () => {
      slow.resolve([makeOperation({ id: "op-slow", status: "done" })]);
    });
    await settle();
    expect(result.current.rows.map(row => row.id)).toEqual(["op-fast"]);
  });
});

describe("useOperationsQueue failures", () => {
  it("hands a 401 to the host and writes no sentence", async () => {
    // Catches a revoked session shown as a queue failure - the operator would
    // retry a read that can only succeed after signing in again.
    const onUnauthorized = vi.fn();
    listOperationsMock.mockRejectedValue(new UnauthorizedError());
    const { result } = renderHook(() => useOperationsQueue({ enabled: true, onUnauthorized }));
    await settle();

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
    expect(result.current.loaded).toBe(false);
    expect(result.current.activeCount).toBeNull();

    await tick(POLL_MS * 4);
    expect(pageCalls()).toHaveLength(1);
  });

  it("stamps the last successful read and keeps that stamp through a failure", async () => {
    // The banner says when the rows below are from, so a failed poll must not
    // move the stamp backwards or clear it: the rows it still shows are the ones
    // the last GOOD read returned.
    pageReplies = [
      [makeOperation({ id: "op-1", status: "running" })],
      new Error("the ledger is unavailable right now"),
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    const firstRead = result.current.lastLoadedAt;
    expect(typeof firstRead).toBe("number");

    await tick(POLL_MS);
    expect(result.current.error).toBe("the ledger is unavailable right now");
    expect(result.current.lastLoadedAt).toBe(firstRead);
  });
});

describe("useOperationsQueue active count", () => {
  it("counts active work from an unfiltered read, not from the filtered page", async () => {
    // The filter is the operator's reading aid, not the truth about the ledger:
    // somebody who narrowed the queue to `done` and walked away still needs the
    // chip to say a build is running.
    const finished = makeOperation({ id: "op-done", status: "done" });
    pageReplies = [[finished], [finished]];
    countReply = [makeOperation({ id: "op-running", status: "running" }), finished];

    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    act(() => {
      result.current.setFilters({ state: "done" });
    });
    await settle();

    // The page on screen holds nothing active...
    expect(result.current.rows.map(row => row.status)).toEqual(["done"]);
    // ...and the badge still counts the row the filter hides.
    expect(result.current.activeCount).toBe(1);
  });

  it("answers null when the unfiltered page is full", async () => {
    // A full page is the only end-of-list signal the route leaves us, so a full
    // page could hold more active rows than it showed. `null` is the dash,
    // never a plausible-looking undercount.
    pageReplies = [[]];
    countReply = makePage(PAGE_SIZE, "busy");

    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    expect(result.current.activeCount).toBeNull();
    expect(countCalls()).toHaveLength(1);
  });

  it("reads the badge once inside load(), after the page settles, with no filters and no offset", async () => {
    // The badge's own effect keyed on `rows.length` froze the number while work
    // started and finished. It is read by `load()` now, so a settled page is
    // followed by exactly one unfiltered read of page 0.
    pageReplies = [[makeOperation({ id: "op-done", status: "done" })]];
    countReply = [makeOperation({ id: "op-live", status: "running" })];

    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    expect(pageCalls()).toHaveLength(1);
    expect(countCalls()).toHaveLength(1);
    expect(countCalls()[0]?.[0]).toEqual({ limit: PAGE_SIZE });
    expect(result.current.activeCount).toBe(1);
  });

  it("follows work that starts and finishes, because each settled page re-reads it", async () => {
    // A running page polls; the badge must count the board again each time, not
    // stay at the number the first read happened to find.
    pageReplies = [
      [makeOperation({ id: "op-live", status: "running" })],
      [makeOperation({ id: "op-live", status: "done" })],
    ];
    countReply = [makeOperation({ id: "op-live", status: "running" })];

    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();
    expect(result.current.activeCount).toBe(1);

    countReply = [makeOperation({ id: "op-live", status: "done" })];
    await tick(POLL_MS);

    expect(result.current.activeCount).toBe(0);
    expect(countCalls()).toHaveLength(2);
  });

  it("answers null for a failed badge read without writing the queue's error", async () => {
    // The page read owns the error sentence and the 401; a second report from
    // the badge would be the same failure twice, and a stale count is worse than
    // the dash.
    listOperationsMock.mockImplementation(async input => {
      if (isCountRead(input)) throw new Error("the ledger is unavailable right now");
      return [];
    });

    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    expect(result.current.activeCount).toBeNull();
    expect(result.current.error).toBeNull();
    expect(pageCalls()).toHaveLength(1);
    expect(countCalls()).toHaveLength(1);
  });

  it("issues no badge read while the queue is disabled", async () => {
    // `armed` gates the requests, so a closed queue pays for neither the page nor
    // the badge.
    const { rerender } = renderHook(
      (props: { enabled: boolean }) => useOperationsQueue(props),
      { initialProps: { enabled: false } },
    );
    await settle();
    expect(listOperationsMock).not.toHaveBeenCalled();

    rerender({ enabled: true });
    await settle();

    expect(pageCalls()).toHaveLength(1);
    expect(countCalls()).toHaveLength(1);
  });
});

/** The hook's just-finished cue outlives the row's 1.2s fade and then goes; the
 *  test asserts on the number, not on a symbol from the module. */
const JUST_DONE_MS = 1600;

/** A `StrictMode` wrapper, so the double-invoked effect is the real thing rather
 *  than a description of one. Built with `createElement` because this file is a
 *  `.ts` suite: the hook under test renders no JSX, so the harness should not need
 *  a `.tsx` name to say so. */
function Strict({ children }: { children: React.ReactNode }): React.ReactElement {
  return React.createElement(React.StrictMode, null, children);
}

describe("justFinished", () => {
  it("is the ids that were ACTIVE and are terminal now", () => {
    const previous = [
      makeOperation({ id: "op-1", status: "running" }),
      makeOperation({ id: "op-2", status: "queued" }),
      makeOperation({ id: "op-3", status: "done" }),
    ];
    const next = [
      makeOperation({ id: "op-1", status: "done" }),
      makeOperation({ id: "op-2", status: "cancelled" }),
      makeOperation({ id: "op-3", status: "done" }),
    ];

    expect(justFinished(previous, next)).toEqual(["op-1", "op-2"]);
  });

  it("ignores ids that were not on screen before, and a first page", () => {
    // A Load more page appends rows that have no previous state to have moved
    // from, so none of them can be "just finished" - and the first page has no
    // previous page at all.
    const appended = [makeOperation({ id: "new-1", status: "done" })];
    expect(justFinished([], appended)).toEqual([]);
    expect(justFinished([makeOperation({ id: "op-1", status: "running" })], appended)).toEqual([]);
  });

  it("does not fire for a row that is still moving, or still active", () => {
    const previous = [makeOperation({ id: "op-1", status: "running" })];
    expect(justFinished(previous, [makeOperation({ id: "op-1", status: "cancelling" })])).toEqual([]);
    expect(justFinished(previous, previous)).toEqual([]);
  });
});

describe("useOperationsQueue just-finished cue", () => {
  it("marks a row once when a poll sees it finish", async () => {
    // Catches a queue that never reports a completion (the row lands terminal and
    // nothing fades) and one that reports it twice.
    pageReplies = [
      [makeOperation({ id: "op-1", status: "running" }), makeOperation({ id: "op-2", status: "running" })],
      [makeOperation({ id: "op-1", status: "done" }), makeOperation({ id: "op-2", status: "running" })],
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();
    expect(result.current.justDone.size).toBe(0);

    await tick(POLL_MS);

    expect(result.current.rows[0]?.status).toBe("done");
    expect([...result.current.justDone.keys()]).toEqual(["op-1"]);
    expect(typeof result.current.justDone.get("op-1")).toBe("number");
  });

  it("ignores a read where the row was already terminal", async () => {
    // done -> done is every steady poll. Firing there would flash the fade on a
    // finished row every 1.5s.
    pageReplies = [
      [makeOperation({ id: "op-1", status: "done" }), makeOperation({ id: "op-2", status: "running" })],
      [makeOperation({ id: "op-1", status: "done" }), makeOperation({ id: "op-2", status: "running" })],
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();
    expect(result.current.justDone.size).toBe(0);

    await tick(POLL_MS);
    expect(result.current.justDone.size).toBe(0);
  });

  it("is neither re-fired nor extended by a poll that lands mid-fade", async () => {
    // The fade is 1.2s and the entry lives 1.6s, so the second poll (1.5s later)
    // lands INSIDE it. Re-stamping the id would restart the animation; re-arming
    // its timer would push the end out. Both are visible in the value and in when
    // it disappears.
    pageReplies = [
      [makeOperation({ id: "op-1", status: "running" }), makeOperation({ id: "op-2", status: "running" })],
      [makeOperation({ id: "op-1", status: "done" }), makeOperation({ id: "op-2", status: "running" })],
      [makeOperation({ id: "op-1", status: "done" }), makeOperation({ id: "op-2", status: "running" })],
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    await tick(POLL_MS);
    const finishedAt = result.current.justDone.get("op-1");
    expect(typeof finishedAt).toBe("number");

    await tick(POLL_MS);
    expect(pageCalls()).toHaveLength(3);
    expect(result.current.justDone.get("op-1")).toBe(finishedAt);

    // …and it still ends 1.6s after the FIRST completion, not the second poll.
    await tick(JUST_DONE_MS - POLL_MS);
    expect(result.current.justDone.has("op-1")).toBe(false);
  });

  it("drops the entry after the fade, so a later read cannot pick it up again", async () => {
    pageReplies = [
      [makeOperation({ id: "op-1", status: "running" }), makeOperation({ id: "op-2", status: "running" })],
      [makeOperation({ id: "op-1", status: "done" }), makeOperation({ id: "op-2", status: "running" })],
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    await tick(POLL_MS);
    expect(result.current.justDone.size).toBe(1);

    await tick(JUST_DONE_MS - 1);
    expect(result.current.justDone.size).toBe(1);
    await tick(1);
    expect(result.current.justDone.size).toBe(0);
  });

  it("never fires for rows a Load more page appends", async () => {
    pageReplies = [
      makePage(PAGE_SIZE, "first"),
      [makeOperation({ id: "second-0", status: "done" })],
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }));
    await settle();

    await act(async () => {
      await result.current.loadMore();
    });

    expect(result.current.rows).toHaveLength(PAGE_SIZE + 1);
    expect(result.current.justDone.size).toBe(0);
  });

  it("reads the ledger once and stamps one cue under StrictMode's double effect", async () => {
    // StrictMode invokes the activation effect twice; the second read would be a
    // second diff source, and a cue stamped from a discarded run is a fade nobody
    // sees. The guard is the hook's (`walked`), and the entry proves it held.
    pageReplies = [
      [makeOperation({ id: "op-1", status: "running" }), makeOperation({ id: "op-2", status: "running" })],
      [makeOperation({ id: "op-1", status: "done" }), makeOperation({ id: "op-2", status: "running" })],
    ];
    const { result } = renderHook(() => useOperationsQueue({ enabled: true }), { wrapper: Strict });
    await settle();
    expect(pageCalls()).toHaveLength(1);
    expect(result.current.justDone.size).toBe(0);

    await tick(POLL_MS);
    expect([...result.current.justDone.keys()]).toEqual(["op-1"]);

    await tick(JUST_DONE_MS);
    expect(result.current.justDone.size).toBe(0);
  });
});
