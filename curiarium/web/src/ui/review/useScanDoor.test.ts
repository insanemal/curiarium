// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";

const operationsApi = vi.hoisted(() => ({
  listOperations: vi.fn(),
}));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  listOperations: operationsApi.listOperations,
}));

import { UnauthorizedError } from "../../lib/api/http";
import type { Operation } from "../../lib/api/operations";
import type { LibraryScanStatus } from "../../lib/api/settings";
import { SCAN_COOLDOWN_SECONDS, useScanDoor } from "./useScanDoor";
import type { LibraryScanState } from "./useLibraryScan";

const listOperationsMock = vi.mocked(operationsApi.listOperations);

const NOW = new Date("2026-01-01T00:10:00Z");

/** One ledger row, `agoSeconds` before `NOW` unless a test says otherwise. */
function operationRow(
  overrides: Partial<Operation> & { agoSeconds?: number } = {},
): Operation {
  const { agoSeconds = 0, ...rest } = overrides;
  return {
    id: "op-scan",
    workflow: "library-scan",
    target: "",
    status: "done",
    submitted_by: "editor",
    created_at: new Date(NOW.getTime() - agoSeconds * 1000).toISOString(),
    started_at: new Date(NOW.getTime() - agoSeconds * 1000).toISOString(),
    finished_at: new Date(NOW.getTime() - agoSeconds * 1000 + 1000).toISOString(),
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [],
    ...rest,
  };
}

function makeStatus(overrides: Partial<LibraryScanStatus> = {}): LibraryScanStatus {
  return {
    running: false,
    started_at: 1_700_000_000,
    finished_at: 1_700_000_010,
    scope: "",
    registered: 3,
    known: 1,
    ignored: 0,
    missing: 1,
    failed: 0,
    errors: [],
    ...overrides,
  };
}

function makeState(overrides: Partial<LibraryScanState> = {}): LibraryScanState {
  return {
    scan: makeStatus(),
    running: false,
    error: null,
    loaded: true,
    refresh: vi.fn(),
    adopt: vi.fn(),
    ...overrides,
  };
}

/** The ledger's epoch second for a row's creation, which is what `freesAt` is
 *  built from. */
function createdEpoch(row: Operation): number {
  return Math.floor(Date.parse(row.created_at) / 1000);
}

type DoorProps = Parameters<typeof useScanDoor>[0];

function renderDoor(overrides: Partial<DoorProps> = {}) {
  return renderHook(() =>
    useScanDoor({
      state: makeState(),
      canContribute: true,
      scope: "",
      ...overrides,
    }),
  );
}

/** Flush the mount read and the state update it causes. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 6; tick += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  listOperationsMock.mockReset();
  listOperationsMock.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useScanDoor whole-root walk", () => {
  it("is idle when nothing charges the window", async () => {
    const { result } = renderDoor();
    await settle();

    expect(result.current.phase).toBe("idle");
    expect(result.current.freesAt).toBeNull();
    // One small read of THIS scope's rows, and no status read of its own.
    expect(listOperationsMock).toHaveBeenCalledTimes(1);
    expect(listOperationsMock).toHaveBeenCalledWith({
      workflow: "library-scan",
      target: "",
      limit: 20,
    });
  });

  it("lets a cancelled row that never started spend nothing, but one that started charge", async () => {
    // The server's own rule (`_charges_the_library_scan_budget`): a run cancelled
    // before it walked costs nothing, so it cannot shut the door.
    const neverStarted = operationRow({ status: "cancelled", started_at: null, agoSeconds: 60 });
    listOperationsMock.mockResolvedValue([neverStarted]);
    const { result } = renderDoor();
    await settle();
    expect(result.current.phase).toBe("idle");
    expect(result.current.freesAt).toBeNull();
    cleanup();

    const started = operationRow({ status: "cancelled", agoSeconds: 60 });
    listOperationsMock.mockResolvedValue([started]);
    const second = renderDoor();
    await settle();
    expect(second.result.current.phase).toBe("cooldown");
    expect(second.result.current.freesAt).toBe(createdEpoch(started) + SCAN_COOLDOWN_SECONDS);
  });

  it.each(["queued", "running", "cancelling", "done", "failed"])(
    "charges the window for a %s row inside it",
    async status => {
      const row = operationRow({ status, agoSeconds: 60 });
      // A fresh array per read, as a real answer would be: an identical array
      // would be a state update React bails out of, and the re-read would then be
      // unobservable for a reason that has nothing to do with the door.
      listOperationsMock.mockImplementation(async () => [row]);
      const { result } = renderDoor();
      await settle();

      // Every charging status blocks the door, and every one spends the same ten
      // minutes. The three ACTIVE ones say so as `running` (a walk holds the
      // slot); the two finished ones say it as the window they spent.
      const active =
        status === "queued" || status === "running" || status === "cancelling";
      expect(result.current.phase).toBe(active ? "running" : "cooldown");
      expect(result.current.freesAt).toBe(createdEpoch(row) + SCAN_COOLDOWN_SECONDS);
    },
  );

  it("stops the walk at the first row outside the window, past a newer charging one it skipped", async () => {
    // Newest-first: the cancelled-without-start row is INSIDE the window and spent
    // nothing, so it is skipped; the older row is outside it, and everything older
    // still is too - so the walk stops and the door is open.
    listOperationsMock.mockResolvedValue([
      operationRow({ id: "op-new", status: "cancelled", started_at: null, agoSeconds: 60 }),
      operationRow({ id: "op-old", status: "done", agoSeconds: 700 }),
    ]);
    const { result } = renderDoor();
    await settle();

    expect(result.current.phase).toBe("idle");
    expect(result.current.freesAt).toBeNull();
  });

  it("charges an OLDER charging row hidden behind a newer row that spent nothing", async () => {
    // The mutant this exists for: a walk that STOPS at the first non-charging row
    // answers `idle` here. Both rows are inside the window, so the newer
    // cancelled-without-start one spends nothing and the walk must carry on to the
    // older one - which is how twenty newer non-charging rows can hide a charge.
    const skipped = operationRow({
      id: "op-new",
      status: "cancelled",
      started_at: null,
      agoSeconds: 60,
    });
    const charging = operationRow({ id: "op-old", status: "done", agoSeconds: 120 });
    listOperationsMock.mockImplementation(async () => [skipped, charging]);
    const { result } = renderDoor();
    await settle();

    expect(result.current.phase).toBe("cooldown");
    expect(result.current.freesAt).toBe(createdEpoch(charging) + SCAN_COOLDOWN_SECONDS);
  });

  it("measures the window in milliseconds, so a second is never given away", async () => {
    // The server compares the exact age (`age >= 600`) against a microsecond
    // timestamp, so flooring `created_at` would open the door up to a second early.
    const justOutside = operationRow({
      status: "done",
      created_at: new Date(NOW.getTime() - (SCAN_COOLDOWN_SECONDS * 1000 + 200)).toISOString(),
    });
    listOperationsMock.mockImplementation(async () => [justOutside]);
    const open = renderDoor();
    await settle();

    // 600 s + 200 ms old: outside the window, so the door is idle.
    expect(open.result.current.phase).toBe("idle");
    expect(open.result.current.freesAt).toBeNull();
    open.unmount();

    const justInside = operationRow({
      status: "done",
      created_at: new Date(NOW.getTime() - (SCAN_COOLDOWN_SECONDS * 1000 - 200)).toISOString(),
    });
    listOperationsMock.mockImplementation(async () => [justInside]);
    const shut = renderDoor();
    await settle();

    // 599 s + 800 ms old: still inside, so it charges - and the deadline is
    // rounded UP to the next whole epoch second, so the client may be a second
    // late and never early.
    expect(shut.result.current.phase).toBe("cooldown");
    expect(shut.result.current.freesAt).toBe(
      createdEpoch(justInside) + SCAN_COOLDOWN_SECONDS + 1,
    );
  });

  it("frees itself at freesAt and cancels that timer on unmount", async () => {
    const row = operationRow({ status: "done", agoSeconds: 60 });
    listOperationsMock.mockImplementation(async () => [row]);
    const { result, unmount } = renderDoor();
    await settle();

    expect(result.current.phase).toBe("cooldown");
    // ONE timer, armed at the deadline: 540 s from now.
    expect(vi.getTimerCount()).toBe(1);

    // Past `freesAt` the same rows are outside the window, so the re-read opens
    // the door - no reload, no second press.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SCAN_COOLDOWN_SECONDS * 1000);
    });
    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(2);
    expect(result.current.phase).toBe("idle");
    expect(result.current.freesAt).toBeNull();

    // The timer is the effect's, so unmounting takes it with it. This row was
    // created a minute ago on the CLOCK THE TIMERS MOVED, so it spends a fresh
    // window and arms a fresh timer.
    const fresh = operationRow({
      status: "done",
      created_at: new Date(Date.now() - 60_000).toISOString(),
    });
    listOperationsMock.mockImplementation(async () => [fresh]);
    act(() => result.current.refresh());
    await settle();
    expect(result.current.phase).toBe("cooldown");
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("useScanDoor scope", () => {
  it("runs no cooldown walk for a folder scope but still sees its own in-flight row", async () => {
    // A whole-root run 60 s old closes the library door and must not touch a
    // folder's: the server bounds the whole root only.
    listOperationsMock.mockResolvedValue([operationRow({ status: "done", agoSeconds: 60 })]);
    const folder = renderDoor({ scope: "import/Moai" });
    await settle();
    expect(folder.result.current.phase).toBe("idle");
    expect(folder.result.current.freesAt).toBeNull();
    // The read is still this scope's own, so the ledger answers nothing to block on.
    expect(listOperationsMock).toHaveBeenCalledWith({
      workflow: "library-scan",
      target: "import/Moai",
      limit: 20,
    });
    folder.unmount();

    listOperationsMock.mockResolvedValue([
      operationRow({ id: "op-folder", target: "import/Moai", status: "running" }),
    ]);
    const own = renderDoor({ scope: "import/Moai" });
    await settle();
    expect(own.result.current.phase).toBe("running");
  });

  it("keeps markSubmitted()'s optimistic bit on ONLY the scope that set it", async () => {
    listOperationsMock.mockResolvedValue([]);
    const { result, rerender } = renderHook((props: DoorProps) => useScanDoor(props), {
      initialProps: { state: makeState(), canContribute: true, scope: "import/A" },
    });
    await settle();
    expect(result.current.phase).toBe("idle");

    // The ledger has not caught up with the confirm: its answer is held, so the
    // row that confirmed must not flash idle in the meantime.
    const answers: Array<(rows: Operation[]) => void> = [];
    listOperationsMock.mockImplementation(
      () =>
        new Promise<Operation[]>(resolve => {
          answers.push(resolve);
        }),
    );
    act(() => result.current.markSubmitted());
    expect(result.current.phase).toBe("running");

    // A detail rail reuses the ONE instance across rows: folder B must not read
    // `Scanning` because folder A confirmed.
    rerender({ state: makeState(), canContribute: true, scope: "import/B" });
    await settle();
    expect(result.current.phase).toBe("idle");

    // Back on A, the bit A set is still there: A's read has not settled.
    rerender({ state: makeState(), canContribute: true, scope: "import/A" });
    await settle();
    expect(result.current.phase).toBe("running");

    // The answer lands: the door is the ledger's again.
    await act(async () => {
      for (const answer of answers) answer([]);
      for (let tick = 0; tick < 6; tick += 1) await Promise.resolve();
    });
    expect(result.current.phase).toBe("idle");
  });

  it("is running for a whole-root in-flight row and idle for a folder one", async () => {
    listOperationsMock.mockResolvedValue([
      operationRow({ id: "op-root", target: "", status: "running" }),
    ]);
    const root = renderDoor();
    await settle();
    expect(root.result.current.phase).toBe("running");
    root.unmount();

    listOperationsMock.mockResolvedValue([
      operationRow({ id: "op-folder", target: "import/Moai", status: "running" }),
    ]);
    const wholeRoot = renderDoor();
    await settle();
    // A folder run must not make the whole-library row read `Scanning`.
    expect(wholeRoot.result.current.phase).toBe("idle");
  });

  it("reads `Scanning` from the shell's own read only for its own scope", async () => {
    listOperationsMock.mockResolvedValue([]);
    const folderWalk = makeState({
      running: true,
      scan: makeStatus({ running: true, finished_at: null, scope: "import/Moai" }),
    });
    const root = renderDoor({ state: folderWalk });
    await settle();
    expect(root.result.current.phase).toBe("idle");
    root.unmount();

    const wholeRootWalk = makeState({
      running: true,
      scan: makeStatus({ running: true, finished_at: null, scope: "" }),
    });
    const whole = renderDoor({ state: wholeRootWalk });
    await settle();
    expect(whole.result.current.phase).toBe("running");
  });
});

describe("useScanDoor reads", () => {
  it("issues nothing for a viewer", async () => {
    const { result } = renderDoor({ canContribute: false });
    await settle();

    expect(result.current.phase).toBe("idle");
    expect(listOperationsMock).not.toHaveBeenCalled();
  });

  it("issues nothing where the host has no scan surface", async () => {
    const { result } = renderDoor({ enabled: false, scope: "Moai" });
    await settle();

    expect(result.current.phase).toBe("idle");
    expect(listOperationsMock).not.toHaveBeenCalled();
  });

  it("fails OPEN on anything but a 401, and signs the operator out on one", async () => {
    listOperationsMock.mockRejectedValue(new Error("the ledger is down"));
    const failed = renderDoor();
    await settle();
    // Failing open is the deliberate trade: refusing a scan the server would
    // accept is worse than discovering a 429 once.
    expect(failed.result.current.phase).toBe("idle");
    expect(failed.result.current.freesAt).toBeNull();
    failed.unmount();

    const onUnauthorized = vi.fn();
    listOperationsMock.mockRejectedValue(new UnauthorizedError("expired"));
    renderDoor({ onUnauthorized });
    await settle();
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it("reads again when the shell's walk ends", async () => {
    listOperationsMock.mockResolvedValue([]);
    const { result, rerender } = renderHook(
      (props: DoorProps) => useScanDoor(props),
      {
        initialProps: {
          state: makeState({
            running: true,
            scan: makeStatus({ running: true, finished_at: null }),
          }),
          canContribute: true,
          scope: "",
        },
      },
    );
    await settle();
    expect(listOperationsMock).toHaveBeenCalledTimes(1);

    // The ledger now holds the row the run left behind: `finished_at` moving is
    // the shell's signal that it must be re-read.
    const row = operationRow({ status: "done", agoSeconds: 0 });
    listOperationsMock.mockResolvedValue([row]);
    rerender({
      state: makeState(),
      canContribute: true,
      scope: "",
    });
    await settle();

    expect(listOperationsMock).toHaveBeenCalledTimes(2);
    expect(result.current.phase).toBe("cooldown");
  });

  it("stays running from markSubmitted() until the read it triggers resolves", async () => {
    listOperationsMock.mockResolvedValue([]);
    const { result } = renderDoor();
    await settle();
    expect(result.current.phase).toBe("idle");

    // The ledger has not caught up with the confirm yet: its answer is a promise
    // that has not settled, and the row must not flash idle in the meantime.
    let answer: (rows: Operation[]) => void = () => {};
    listOperationsMock.mockImplementation(
      () =>
        new Promise<Operation[]>(resolve => {
          answer = resolve;
        }),
    );

    act(() => result.current.markSubmitted());
    expect(result.current.phase).toBe("running");

    // Still pending: still running.
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.phase).toBe("running");

    // The answer says nothing is on the ledger: the door is the ledger's again.
    await act(async () => {
      answer([]);
      for (let tick = 0; tick < 6; tick += 1) await Promise.resolve();
    });
    expect(result.current.phase).toBe("idle");
  });

  it("keeps reading `Scanning` after markSubmitted when the ledger answers the row", async () => {
    listOperationsMock.mockResolvedValue([]);
    const { result } = renderDoor();
    await settle();

    const row = operationRow({ status: "queued", agoSeconds: 0 });
    listOperationsMock.mockResolvedValue([row]);
    act(() => result.current.markSubmitted());
    await settle();

    expect(result.current.phase).toBe("running");
  });
});
