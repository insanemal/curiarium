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
import { UnauthorizedError } from "../../lib/api/http";
import { ACTIVE_WORK_POLL_MS, FAILED_WORK_LIMIT, useActiveWork } from "./useActiveWork";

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

/** Answers each `state=` query from `byState`, and nothing for the rest. */
function answerByState(byState: Partial<Record<string, Operation[]>>): void {
  listOperationsMock.mockImplementation(async input => byState[input?.state ?? ""] ?? []);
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
});

describe("useActiveWork reads", () => {
  it("issues the three active `state=` reads at limit 1 and the failed read at the cap", async () => {
    // Catches a hook that reads the whole ledger (and misses a long-running row
    // outside the page window), one that forgets a state or the failed count,
    // and one that adds a query parameter the endpoint does not have.
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(ACTIVE_STATES.length + 1);
    expect(listOperationsMock.mock.calls.map(([input]) => input)).toEqual([
      ...ACTIVE_STATES.map(state => ({ state, limit: 1 })),
      { state: "failed", limit: FAILED_WORK_LIMIT },
    ]);
    expect(result.current.active).toEqual([]);
    expect(result.current.failedCount).toBe(0);
    expect(result.current.error).toBeNull();
    expect(result.current.busy).toBe(false);
  });

  it("counts only `status === \"failed\"` rows, and clears the count after a failed read", async () => {
    // Catches a count that trusts the `state=` filter blindly, and one that
    // keeps a stale number after the ledger refused the read.
    answerByState({
      running: [makeOperation({ id: "op-run", status: "running" })],
      failed: [
        makeOperation({ id: "op-f1", status: "failed" }),
        makeOperation({ id: "op-f2", status: "failed" }),
        // Defensive: a terminal-but-not-failed row must not be counted.
        makeOperation({ id: "op-done", status: "done" }),
      ],
    });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(result.current.failedCount).toBe(2);

    listOperationsMock.mockRejectedValueOnce(new Error("the ledger is unavailable right now"));
    await tick();

    expect(result.current.failedCount).toBe(0);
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
  it("polls only while a row is active, and stops once every row is terminal", async () => {
    // Catches a chip that hammers a settled ledger from every route, and one
    // that freezes while an operation is still moving.
    let byState: Partial<Record<string, Operation[]>> = {
      running: [makeOperation({ id: "op-1", status: "running" })],
    };
    listOperationsMock.mockImplementation(async input => byState[input?.state ?? ""] ?? []);
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(4);
    expect(result.current.active.map(row => row.id)).toEqual(["op-1"]);

    await tick(ACTIVE_WORK_POLL_MS - 1);
    expect(listOperationsMock).toHaveBeenCalledTimes(4);

    // The runner finished the row: the next read set answers nothing active.
    byState = {};
    await tick(1);
    expect(listOperationsMock).toHaveBeenCalledTimes(8);
    expect(result.current.active).toEqual([]);

    await tick(ACTIVE_WORK_POLL_MS * 4);
    expect(listOperationsMock).toHaveBeenCalledTimes(8);
  });

  it("re-arms after a failed poll and clears the sentence on the next success", async () => {
    // Catches a poll chain that dies on the first failure - the chip frozen on
    // stale work with a sentence nobody can clear.
    const running = [makeOperation({ id: "op-1", status: "running" })];
    answerByState({ running });
    const { result } = renderHook(() => useActiveWork({ onUnauthorized: () => undefined }));
    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(4);

    listOperationsMock.mockRejectedValueOnce(new Error("the ledger is unavailable right now"));
    await tick();
    expect(result.current.error).toBe("the ledger is unavailable right now");
    // A failed read is not news that the work ended.
    expect(result.current.active.map(row => row.id)).toEqual(["op-1"]);

    await tick();
    expect(result.current.error).toBeNull();
    expect(listOperationsMock).toHaveBeenCalledTimes(12);
  });
});

describe("useActiveWork failures", () => {
  it("hands a 401 to the host, writes no sentence and stops polling", async () => {
    // Catches a revoked session shown as an active-work failure - the operator
    // would retry a read that can only succeed after signing in again.
    const onUnauthorized = vi.fn();
    listOperationsMock.mockRejectedValue(new UnauthorizedError());
    const { result } = renderHook(() => useActiveWork({ onUnauthorized }));
    await settle();

    expect(onUnauthorized).toHaveBeenCalled();
    expect(result.current.error).toBeNull();
    expect(result.current.active).toEqual([]);
    expect(result.current.busy).toBe(false);

    await tick(ACTIVE_WORK_POLL_MS * 4);
    expect(listOperationsMock).toHaveBeenCalledTimes(4);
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

    expect(listOperationsMock).toHaveBeenCalledTimes(4);
    expect(result.current.active).toEqual([]);
  });
});
