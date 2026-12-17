// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

// Domain module, not the `../../lib/api` barrel: the hook imports from it, and
// a barrel mock that forgot one export would make every assertion here vacuous.
// `vi.hoisted` keeps the mock functions reachable from the hoisted factory.
const { getPlacementQueueMock } = vi.hoisted(() => ({ getPlacementQueueMock: vi.fn() }));

vi.mock("../../lib/api/projects", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/projects")>()),
  getPlacementQueue: getPlacementQueueMock,
}));

// The hook matches `err instanceof UnauthorizedError`, so the test has to
// construct the same class the hook sees.
vi.mock("../../lib/api/http", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
}));

import { UnauthorizedError } from "../../lib/api/http";
import type { PlacementQueue } from "../../lib/api/projects";
import { usePlacementQueue } from "./usePlacementQueue";

const QUEUE: PlacementQueue = {
  rows: [
    {
      path: "Unsorted/dragon.stl",
      name: "dragon.stl",
      project_id: "p1",
      proposed: "Arcane Guild/dragon.stl",
      maker: "Arcane Guild",
      rule: "maker-folder",
      import_area: false,
      blocked: null,
    },
  ],
  counts: {
    moves: 1,
    blocked: 0,
    decided: 1,
    in_place: 0,
    never_measured: 0,
    not_candidate: 0,
    unreadable: 0,
  },
  import_area: "Downloads/Import",
};

const EMPTY: PlacementQueue = {
  rows: [],
  counts: {
    moves: 0,
    blocked: 0,
    decided: 0,
    in_place: 0,
    never_measured: 0,
    not_candidate: 0,
    unreadable: 0,
  },
  import_area: "Downloads/Import",
};

/** A promise whose settlement the test drives, for ordering two responses. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

/** Lets every pending promise chain settle. */
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  getPlacementQueueMock.mockReset();
  getPlacementQueueMock.mockResolvedValue(QUEUE);
});

afterEach(() => {
  cleanup();
});

describe("usePlacementQueue activation", () => {
  it("reads nothing while the queue is closed", async () => {
    const { result } = renderHook(() => usePlacementQueue({ enabled: false }));
    await settle();

    expect(getPlacementQueueMock).not.toHaveBeenCalled();
    expect(result.current.queue).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("reads exactly once per activation and reports when it settled", async () => {
    const { result } = renderHook(() => usePlacementQueue({ enabled: true }));
    expect(result.current.loading).toBe(true);

    await settle();

    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);
    expect(result.current.queue).toEqual(QUEUE);
    expect(result.current.loading).toBe(false);
    expect(result.current.refreshing).toBe(false);
    expect(result.current.lastRefreshedAt).toEqual(expect.any(Number));
  });

  it("reads exactly once under React.StrictMode", async () => {
    const { result } = renderHook(() => usePlacementQueue({ enabled: true }), {
      wrapper: React.StrictMode,
    });

    await waitFor(() => expect(result.current.queue).toEqual(QUEUE));

    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);
  });

  it("reads again when the queue is closed and opened again", async () => {
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => usePlacementQueue({ enabled }),
      { initialProps: { enabled: true } },
    );
    await settle();
    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);

    rerender({ enabled: false });
    await settle();
    rerender({ enabled: true });
    await settle();

    expect(getPlacementQueueMock).toHaveBeenCalledTimes(2);
  });
});

describe("usePlacementQueue read failures", () => {
  it("signs out on a 401 instead of reporting an error", async () => {
    getPlacementQueueMock.mockRejectedValueOnce(new UnauthorizedError());
    const onUnauthorized = vi.fn();

    const { result } = renderHook(() => usePlacementQueue({ enabled: true, onUnauthorized }));
    await settle();

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
    expect(result.current.queue).toBeNull();
    expect(result.current.lastRefreshedAt).toBeNull();
  });

  it("reports the thrown sentence when the first read fails", async () => {
    getPlacementQueueMock.mockRejectedValueOnce(new Error("Placement plan refused"));

    const { result } = renderHook(() => usePlacementQueue({ enabled: true }));
    await settle();

    expect(result.current.error).toBe("Placement plan refused");
    expect(result.current.queue).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("falls back to its own sentence when the throw carries no message", async () => {
    getPlacementQueueMock.mockRejectedValueOnce(new Error("   "));

    const { result } = renderHook(() => usePlacementQueue({ enabled: true }));
    await settle();

    expect(result.current.error).toBe("Failed to read the projects to move");
  });

  it("keeps the rows when a refresh fails", async () => {
    const { result } = renderHook(() => usePlacementQueue({ enabled: true }));
    await settle();
    expect(result.current.queue).toEqual(QUEUE);
    const refreshedAt = result.current.lastRefreshedAt;

    getPlacementQueueMock.mockRejectedValueOnce(new Error("Failed to read the projects to move"));
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.queue).toEqual(QUEUE);
    expect(result.current.error).toBe("Failed to read the projects to move");
    expect(result.current.lastRefreshedAt).toBe(refreshedAt);
    expect(result.current.refreshing).toBe(false);
  });
});

describe("usePlacementQueue refetches", () => {
  it("refetches once when assets change while the queue is open", async () => {
    const { rerender, result } = renderHook(
      ({ assetsVersion }: { assetsVersion: number }) =>
        usePlacementQueue({ enabled: true, assetsVersion }),
      { initialProps: { assetsVersion: 1 } },
    );
    await settle();
    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);

    getPlacementQueueMock.mockResolvedValue(EMPTY);
    rerender({ assetsVersion: 2 });
    await settle();

    expect(getPlacementQueueMock).toHaveBeenCalledTimes(2);
    expect(result.current.queue).toEqual(EMPTY);
  });

  it("shows the previous rows while the assets-change read is in flight", async () => {
    const { rerender, result } = renderHook(
      ({ assetsVersion }: { assetsVersion: number }) =>
        usePlacementQueue({ enabled: true, assetsVersion }),
      { initialProps: { assetsVersion: 1 } },
    );
    await settle();

    const pending = deferred<PlacementQueue>();
    getPlacementQueueMock.mockReturnValueOnce(pending.promise);
    rerender({ assetsVersion: 2 });
    await settle();

    expect(result.current.refreshing).toBe(true);
    expect(result.current.queue).toEqual(QUEUE);

    await act(async () => {
      pending.resolve(EMPTY);
    });

    expect(result.current.queue).toEqual(EMPTY);
    expect(result.current.refreshing).toBe(false);
  });

  it("reads nothing when assets change while the queue is closed", async () => {
    const { rerender } = renderHook(
      ({ enabled, assetsVersion }: { enabled: boolean; assetsVersion: number }) =>
        usePlacementQueue({ enabled, assetsVersion }),
      { initialProps: { enabled: true, assetsVersion: 1 } },
    );
    await settle();
    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);

    rerender({ enabled: false, assetsVersion: 1 });
    await settle();
    rerender({ enabled: false, assetsVersion: 2 });
    await settle();

    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);
  });

  it("reads again with the new project when the project changes", async () => {
    const { rerender } = renderHook(
      ({ projectId }: { projectId: string | undefined }) =>
        usePlacementQueue({ enabled: true, projectId }),
      { initialProps: { projectId: "p1" as string | undefined } },
    );
    await settle();
    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);
    expect(getPlacementQueueMock).toHaveBeenLastCalledWith("p1");

    rerender({ projectId: "p2" });
    await settle();

    expect(getPlacementQueueMock).toHaveBeenCalledTimes(2);
    expect(getPlacementQueueMock).toHaveBeenLastCalledWith("p2");
  });

  it("lets the newest read win when the older one answers last", async () => {
    const { result } = renderHook(() => usePlacementQueue({ enabled: true }));
    await settle();

    const older = deferred<PlacementQueue>();
    const newer = deferred<PlacementQueue>();
    getPlacementQueueMock.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

    act(() => {
      void result.current.refresh();
    });
    await settle();
    act(() => {
      void result.current.refresh();
    });
    await settle();

    await act(async () => {
      newer.resolve(EMPTY);
    });
    expect(result.current.queue).toEqual(EMPTY);

    await act(async () => {
      older.resolve(QUEUE);
    });

    expect(result.current.queue).toEqual(EMPTY);
  });
});
