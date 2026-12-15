// @vitest-environment jsdom
import { StrictMode, createElement } from "react";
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

import { listOperations, type Operation } from "../../lib/api/operations";
import { ServerBusyError, UnauthorizedError } from "../../lib/api/http";
import { workChipText } from "./operationView";
import {
  ACTIVE_WORK_IDLE_POLL_MS,
  ACTIVE_WORK_POLL_MS,
  FAILED_WORK_LIMIT,
  useActiveWork,
} from "./useActiveWork";

const listOperationsMock = vi.mocked(listOperations);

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

/** The three states the hook is expected to ask for, in the order it asks. */
const ACTIVE_STATES = ["queued", "running", "cancelling"] as const;

/** One read set is three `state=` queries plus the failed count. */
const READ_SET = ACTIVE_STATES.length + 1;

/** Answers each `state=` query from `byState`, and nothing for the rest. */
function answerByState(byState: Partial<Record<string, Operation[]>>): void {
  listOperationsMock.mockImplementation(async input => byState[input?.state ?? ""] ?? []);
}

/** Holds every read open until the returned resolvers are called, so "in
 *  flight" is a fact rather than a race against the microtask queue. */
function holdReadsOpen(): Array<() => void> {
  const held: Array<() => void> = [];
  listOperationsMock.mockImplementation(
    () =>
      new Promise<Operation[]>(resolve => {
        held.push(() => resolve([]));
      }),
  );
  return held;
}

/** Like `holdReadsOpen`, but each held read is answered with the rows the test
 *  picks for the `state=` it asked about - so one set can be answered long after
 *  a newer one was issued. */
function holdReadsByState(): Array<(answers: Partial<Record<string, Operation[]>>) => void> {
  const held: Array<(answers: Partial<Record<string, Operation[]>>) => void> = [];
  listOperationsMock.mockImplementation(
    input =>
      new Promise<Operation[]>(resolve => {
        held.push(answers => resolve(answers[input?.state ?? ""] ?? []));
      }),
  );
  return held;
}

/** Lets every resolved mock's promise chain settle without moving the clock. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

/** Advances the poll clock and lets the read set it starts settle. */
async function tick(ms = ACTIVE_WORK_POLL_MS): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  listOperationsMock.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  // jsdom keeps `visibilityState` on the prototype; the ambient-trigger cases
  // install an own property to dictate it, so the next case must not inherit it.
  Reflect.deleteProperty(document, "visibilityState");
});

describe("useActiveWork reads", () => {
  it("issues a four-read set: one `state=` read per active state and the failed read", async () => {
    // Catches a hook that reads the whole ledger (and misses a long-running row
    // outside the page window), one that forgets a state or the failed count,
    // and one that adds a query parameter the endpoint does not have. The ORDER
    // is load-bearing: the source issues one `Promise.all`, so these four calls
    // are one read set and never four separate rounds. Also catches a `state=
    // done` read creeping back: the chip narrates no finish, so nothing reads it.
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);
    expect(listOperationsMock.mock.calls.map(([input]) => input)).toEqual([
      ...ACTIVE_STATES.map(state => ({ state, limit: 1 })),
      { state: "failed", acknowledged: "false", limit: FAILED_WORK_LIMIT },
    ]);
    expect(result.current.active).toEqual([]);
    expect(result.current.failedCount).toBe(0);
    // The finish narration went with the panel; nothing else may grow it back.
    expect(result.current).not.toHaveProperty("lastDone");
    expect(result.current.error).toBeNull();
    expect(result.current.busy).toBe(false);
  });

  it("counts only `status === \"failed\"` rows, and clears the count after a failed read", async () => {
    // Catches a count that trusts the `state=` filter blindly, one that counts a
    // failure an operator has already acknowledged, and one that keeps a stale
    // number after the ledger refused the read.
    answerByState({
      running: [makeOperation({ id: "op-run", status: "running" })],
      failed: [
        makeOperation({ id: "op-f1", status: "failed" }),
        makeOperation({ id: "op-f2", status: "failed" }),
        // Defensive: a terminal-but-not-failed row must not be counted.
        makeOperation({ id: "op-done", status: "done" }),
        // Defensive: an acknowledged failure is work somebody has SEEN, so the
        // chip must not keep reporting it even if the server sent the row back.
        makeOperation({
          id: "op-seen",
          status: "failed",
          acknowledged_at: "2026-01-01T00:01:00Z",
          acknowledged_by: "alice",
        }),
      ],
    });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.failedCount).toBe(2);

    listOperationsMock.mockRejectedValueOnce(new Error("the ledger is unavailable right now"));
    await tick();

    expect(result.current.failedCount).toBe(0);
  });

  it("the chip says No work running the moment the last failure is acknowledged", async () => {
    // The chip counts UNACKNOWLEDGED failures: the read asks for
    // `acknowledged=false`, so once the operator acknowledges the last failure
    // the ledger answers no failed row and the chip falls back to the exact
    // idle sentence rather than holding a failure nobody needs to see again.
    answerByState({ failed: [makeOperation({ id: "op-f1", status: "failed" })] });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.failedCount).toBe(1);
    expect(workChipText(result.current.active[0] ?? null, result.current.failedCount)).toBe(
      "1 failed",
    );

    // The operator acknowledged it: the `acknowledged=false` read now answers no
    // failed row at all.
    answerByState({});
    await tick(ACTIVE_WORK_IDLE_POLL_MS);

    const failedCount = result.current.failedCount;
    expect(failedCount).toBe(0);
    expect(workChipText(result.current.active[0] ?? null, failedCount)).toBe("No work running");
  });

  it("an unacknowledged failure still outranks a running operation", async () => {
    // The priority survives the ack feature by construction: a failure nobody
    // has seen is still the news, even while an operation is moving.
    const runningRow = makeOperation({ id: "op-run", status: "running" });
    answerByState({
      running: [runningRow],
      failed: [makeOperation({ id: "op-f1", status: "failed" })],
    });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.failedCount).toBe(1);
    expect(result.current.active.map(row => row.id)).toEqual(["op-run"]);
    expect(workChipText(runningRow, 1)).toBe("1 failed");
    expect(workChipText(result.current.active[0] ?? null, result.current.failedCount)).toBe(
      "1 failed",
    );
  });

  it("unions the three answers, de-duplicated and newest first", async () => {
    // Catches a hook that lets a row appear twice, that trusts the server's
    // `state=` filter to be exclusive, and one whose order is the promise
    // completion order rather than the ledger's newest-first.
    const shared = makeOperation({ id: "op-shared", created_at: "2026-01-01T00:00:02Z" });
    answerByState({
      queued: [
        makeOperation({ id: "op-old", status: "queued", created_at: "2026-01-01T00:00:01Z" }),
        shared,
        // Defensive filter: a terminal row served under an active state must not
        // reach the chip.
        makeOperation({ id: "op-done", status: "done", created_at: "2026-01-01T00:00:09Z" }),
      ],
      running: [
        makeOperation({ id: "op-new", status: "running", created_at: "2026-01-01T00:00:05Z" }),
        shared,
      ],
      cancelling: [
        makeOperation({
          id: "op-cancelling",
          status: "cancelling",
          created_at: "2026-01-01T00:00:03Z",
        }),
      ],
    });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.active.map(row => row.id)).toEqual([
      "op-new",
      "op-cancelling",
      "op-shared",
      "op-old",
    ]);
  });

  it("breaks a created_at tie by id, descending", async () => {
    // Catches an unstable order when two rows were written in the same second,
    // which is the case `inFlightFor` already tie-breaks the same way.
    const same = "2026-01-01T00:00:02Z";
    answerByState({
      running: [
        makeOperation({ id: "op-a", created_at: same }),
        makeOperation({ id: "op-b", created_at: same }),
      ],
    });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.active.map(row => row.id)).toEqual(["op-b", "op-a"]);
  });
});

describe("useActiveWork polling", () => {
  it("picks up work started elsewhere within one idle interval", async () => {
    // The owner's defect: a settled ledger was read once and never again, so a
    // scan started on another route, a post-scan Curator pass or a nightly pass
    // was invisible until a reload. Catches the `if (!activePresent) return;`
    // that silenced the timer.
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);
    expect(result.current.active).toEqual([]);

    // One millisecond short of the idle interval: still silent, so the cadence
    // is a cadence and not a busy loop.
    await tick(ACTIVE_WORK_IDLE_POLL_MS - 1);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    // Work began while nobody was looking at this shell.
    answerByState({ running: [makeOperation({ id: "op-1", status: "running" })] });
    await tick(1);

    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);
    expect(result.current.active.map(row => row.id)).toEqual(["op-1"]);
  });

  it("re-reads a known active row at the fast cadence", async () => {
    // Catches an idle cadence applied to moving work: the chip would lag the
    // queue it is summarising by up to eight times the queue's own interval.
    answerByState({ running: [makeOperation({ id: "op-1", status: "running" })] });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    await tick(ACTIVE_WORK_POLL_MS - 1);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    await tick(1);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);
    expect(result.current.active.map(row => row.id)).toEqual(["op-1"]);
  });

  it("reads a settled ledger slowly, never at the fast cadence", async () => {
    // Catches the opposite mistake - hammering every route's chip at the queue's
    // cadence - which is why the pre-ticket code chose silence instead. Four fast
    // intervals pass with nothing read at all.
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    await tick(ACTIVE_WORK_POLL_MS * 4);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    await tick(ACTIVE_WORK_IDLE_POLL_MS - ACTIVE_WORK_POLL_MS * 4);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);
    expect(result.current.active).toEqual([]);
  });

  it("one gesture costs one read set, and a background tab is what needs it", async () => {
    // AC-4. Catches two triggers stacking two read sets from one tab switch, and
    // - the reason the trigger exists - catches a hidden tab relying on the idle
    // timer, whose interval a throttled background tab can miss for minutes.
    renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    // Hold the focus-triggered read open: the dedupe is about a read that is
    // actually in flight, not about a race the microtask queue happens to win.
    const held = holdReadsOpen();

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);

    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    // A tab switch fires both; the ambient dedupe dropped the second.
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);

    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);

    // Let the held read finish so the next assertion is about the hidden tab and
    // not about the still-held dedupe.
    listOperationsMock.mockResolvedValue([]);
    await act(async () => {
      for (const resolve of held) resolve();
      await Promise.resolve();
    });
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);

    // A hidden tab has nothing new to show and is not worth a read.
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);
  });

  it("never swallows the shell's own nudge while an ambient read is in flight", async () => {
    // AC-5, the gate's correction. A blanket `inFlight` drop would make
    // `refresh()` a no-op whenever the poll's read happened to be in flight,
    // restoring the owner's defect for up to one idle interval. And because a
    // forced read takes a new sequence, the earlier read's `finally` must NOT
    // clear the flag - that guard is load-bearing, not decorative.
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    const held = holdReadsOpen();
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);

    // The shell just started a scan; its nudge must not be dropped.
    act(() => {
      result.current.refresh();
    });
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 3);

    // Let the AMBIENT read set finish while the forced one is still in flight.
    // It has already lost the sequence, so its `finally` must not clear the flag
    // the forced read now owns - an unconditional clear would let the focus
    // below through and stack a second read set on top of the forced one.
    await act(async () => {
      for (const resolve of held.slice(0, READ_SET)) resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 3);

    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 3);

    await act(async () => {
      for (const resolve of held.slice(READ_SET)) resolve();
      await Promise.resolve();
    });
  });

  it("recovers on the next idle tick after a failed first read", async () => {
    // AC-15. Catches a settled ledger whose chain died on the first failure: the
    // chip would stay empty (and keep its sentence) until a reload.
    listOperationsMock.mockRejectedValueOnce(new Error("the ledger is unavailable right now"));
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);
    expect(result.current.error).toBe("the ledger is unavailable right now");
    expect(result.current.active).toEqual([]);

    answerByState({ running: [makeOperation({ id: "op-1", status: "running" })] });
    await tick(ACTIVE_WORK_IDLE_POLL_MS);

    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);
    expect(result.current.error).toBeNull();
    expect(result.current.active.map(row => row.id)).toEqual(["op-1"]);
  });

  it("re-arms after a failed poll and clears the sentence on the next success", async () => {
    // Catches a poll chain that dies on the first failure - the chip frozen on
    // stale work with a sentence nobody can clear.
    const running = [makeOperation({ id: "op-1", status: "running" })];
    answerByState({ running });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    listOperationsMock.mockRejectedValueOnce(new Error("the ledger is unavailable right now"));
    await tick();
    expect(result.current.error).toBe("the ledger is unavailable right now");
    // A failed read is not news that the work ended.
    expect(result.current.active.map(row => row.id)).toEqual(["op-1"]);

    await tick();
    expect(result.current.error).toBeNull();
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 3);
  });
});

describe("useActiveWork clock", () => {
  it("the clock stays armed while a read is in flight", async () => {
    // The owner's defect, pinned at the clock itself: HEAD arms its timer from
    // the SETTLEMENT of a read, so the first tick that lands while a read is in
    // flight re-arms nothing and the chip freezes for the rest of the session.
    // Catches any return inside `read` that can stop the clock.
    renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    holdReadsOpen();
    await tick(ACTIVE_WORK_IDLE_POLL_MS);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);
    // The set just issued is still unanswered; the clock must not care.
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    // A full idle interval later the in-flight set is presumed lost, so the
    // deadline lets this tick through - and there must be a tick at all.
    await tick(ACTIVE_WORK_IDLE_POLL_MS);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 3);
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    await tick(ACTIVE_WORK_IDLE_POLL_MS);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 4);
  });

  it("an ambient tick re-issues once the in-flight read set is older than one idle interval", async () => {
    // Catches a latch standing in for a deadline: a set nobody ever answered
    // would silence the ambient read forever, and a status read that old is a
    // lost request, not an in-flight one.
    holdReadsOpen();
    renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    await tick(ACTIVE_WORK_IDLE_POLL_MS);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);

    await tick(ACTIVE_WORK_IDLE_POLL_MS);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 3);
  });

  it("a slow read that settles after a newer set was issued still paints", async () => {
    // The paint rule: the deadline gate allows two sets in flight, so the older
    // one can settle LAST. Painting on "is this still the newest sequence" would
    // throw that answer away - and it may be the only answer the chip ever got.
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);

    const held = holdReadsByState();
    // Set 1, issued by the clock and left unanswered.
    await tick(ACTIVE_WORK_IDLE_POLL_MS);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);

    // Set 2, issued because set 1 is a whole idle interval old: set 1 is now
    // superseded while still in flight.
    await tick(ACTIVE_WORK_IDLE_POLL_MS);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 3);

    await act(async () => {
      for (const resolve of held.slice(0, READ_SET)) {
        resolve({ running: [makeOperation({ id: "op-1", status: "running" })] });
      }
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(result.current.active.map(row => row.id)).toEqual(["op-1"]);
  });

  it("a read that settles after a newer one has painted is dropped as stale", async () => {
    // The regression guard for the paint rule, green before and after the fix: a
    // watermark is a FLOOR for painting, not a licence to paint anything. The
    // older set landing last must not roll the chip back to work that ended.
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    const held = holdReadsByState();
    // Set 1, ambient and left in flight.
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    // Set 2, the shell's own nudge: newer, and it answers first.
    act(() => {
      result.current.refresh();
    });
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 3);

    await act(async () => {
      for (const resolve of held.slice(READ_SET)) {
        resolve({ running: [makeOperation({ id: "op-2", status: "running" })] });
      }
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.active.map(row => row.id)).toEqual(["op-2"]);

    await act(async () => {
      for (const resolve of held.slice(0, READ_SET)) {
        resolve({ running: [makeOperation({ id: "op-1", status: "running" })] });
      }
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(result.current.active.map(row => row.id)).toEqual(["op-2"]);
  });

  it("a busy answer does not stop the clock", async () => {
    // A 503 is not a failed read: it marks the chip stale and keeps the clock
    // running. The last tick lands while the previous set is still in flight,
    // which is the one state HEAD cannot come back from.
    listOperationsMock.mockRejectedValueOnce(new ServerBusyError());
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);
    expect(result.current.error).toBeNull();
    expect(result.current.stale).toBe(true);
    expect(result.current.busy).toBe(false);

    // Every later read is held open, so the clock is the only thing that can
    // issue the next set at all.
    holdReadsOpen();
    await tick(ACTIVE_WORK_IDLE_POLL_MS);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 2);

    await tick(ACTIVE_WORK_IDLE_POLL_MS);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET * 3);
  });

  it("a busy answer keeps the last-known rows and the failed count, marked stale", async () => {
    // The defect this ticket fixes: a 503 used to fall into the generic catch and
    // set `error`, which blanks the chip exactly while the API is busy writing.
    // A busy answer is late, not different, so the last-known truth survives.
    answerByState({
      running: [makeOperation({ id: "op-run", status: "running" })],
      failed: [makeOperation({ id: "op-f1", status: "failed" })],
    });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.active.map(row => row.id)).toEqual(["op-run"]);
    expect(result.current.failedCount).toBe(1);
    expect(result.current.stale).toBe(false);
    expect(result.current.answered).toBe(true);

    listOperationsMock.mockRejectedValueOnce(new ServerBusyError());
    await tick();

    expect(result.current.active.map(row => row.id)).toEqual(["op-run"]);
    expect(result.current.failedCount).toBe(1);
    expect(result.current.error).toBeNull();
    expect(result.current.stale).toBe(true);
    expect(result.current.answered).toBe(true);
    expect(result.current.busy).toBe(false);

    // The next answer clears the mark; the fast cadence never stopped.
    answerByState({ running: [makeOperation({ id: "op-run", status: "running" })] });
    await tick();

    expect(result.current.stale).toBe(false);
    expect(result.current.answered).toBe(true);
  });

  it("a busy first answer is no authority (answered false, active [])", async () => {
    // A busy answer with no prior paint has no last-known truth to keep, so the
    // chip must not invent one - and it still must not be reported as a failure.
    listOperationsMock.mockRejectedValueOnce(new ServerBusyError());
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.error).toBeNull();
    expect(result.current.stale).toBe(true);
    expect(result.current.answered).toBe(false);
    expect(result.current.active).toEqual([]);
    expect(result.current.failedCount).toBe(0);
  });

  it("a 401 after a busy answer is still terminal", async () => {
    // Pins branch ORDER: 401 outranks busy. A busy check placed above the 401
    // check would swallow a revoked session into a stale mark and keep polling.
    const onUnauthorized = vi.fn();
    listOperationsMock.mockRejectedValueOnce(new ServerBusyError());
    const { result } = renderHook(() => useActiveWork({ onUnauthorized }));
    await settle();
    expect(result.current.stale).toBe(true);

    listOperationsMock.mockRejectedValue(new UnauthorizedError());
    await tick(ACTIVE_WORK_IDLE_POLL_MS);

    expect(onUnauthorized).toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    const calls = listOperationsMock.mock.calls.length;
    await tick(ACTIVE_WORK_IDLE_POLL_MS * 2);
    expect(listOperationsMock).toHaveBeenCalledTimes(calls);
  });
});

describe("useActiveWork failures", () => {
  it("hands a 401 to the host, writes no sentence and stops polling", async () => {
    // Catches a revoked session shown as an active-work failure - the operator
    // would retry a read that can only succeed after signing in again. The chain
    // must stay dead across an idle interval too, not only a fast one.
    const onUnauthorized = vi.fn();
    listOperationsMock.mockRejectedValue(new UnauthorizedError());
    const { result } = renderHook(() => useActiveWork({ onUnauthorized }));
    await settle();

    expect(onUnauthorized).toHaveBeenCalled();
    expect(result.current.error).toBeNull();
    expect(result.current.active).toEqual([]);
    expect(result.current.busy).toBe(false);
    // Terminal means no timer left standing either: HEAD leaves one pending and
    // only a restart would ever clear it.
    expect(vi.getTimerCount()).toBe(0);

    await tick(ACTIVE_WORK_IDLE_POLL_MS * 2);
    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);
  });

  it("surfaces a failed read as a sentence instead of throwing", async () => {
    // Catches a hook that lets a rejection escape the render and take the whole
    // shell down over a status chip.
    listOperationsMock.mockRejectedValue(new Error("the ledger is unavailable right now"));
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.error).toBe("the ledger is unavailable right now");
    expect(result.current.active).toEqual([]);
    expect(result.current.busy).toBe(false);
  });

  it("falls back to a fixed sentence when the failure carries no message", async () => {
    // Catches a chip that renders `undefined` where a sentence belongs.
    listOperationsMock.mockRejectedValue("not an Error");
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.error).toBe("Active work is unavailable right now.");
  });

  it("a plain 5xx is a failure, not staleness", async () => {
    // Only a 503 means "ask again": any other failure is news that the ledger
    // could not be read at all, so it keeps withholding the chip.
    listOperationsMock.mockRejectedValueOnce(new Error("boom"));
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.error).toBe("boom");
    expect(result.current.stale).toBe(false);
  });
});

describe("useActiveWork under StrictMode", () => {
  it("issues one read set for one mount, not two", async () => {
    // Catches the double read StrictMode would make real: two read sets on mount
    // also means two polling loops, which is the bug the ref guard exists for.
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }), {
      // The file is a `.ts` (the contract names it), so StrictMode is created
      // without JSX.
      wrapper: ({ children }) => createElement(StrictMode, null, children),
    });
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(READ_SET);
    expect(result.current.active).toEqual([]);
  });
});
