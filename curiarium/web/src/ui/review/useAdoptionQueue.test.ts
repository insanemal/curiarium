// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

// Domain module, not the `../../lib/api` barrel: the hook imports from it, and
// a barrel mock that forgot one export would make every assertion here vacuous.
const { getAdoptionQueueMock } = vi.hoisted(() => ({ getAdoptionQueueMock: vi.fn() }));

vi.mock("../../lib/api/projects", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/projects")>()),
  getAdoptionQueue: getAdoptionQueueMock,
}));

// The hook matches `err instanceof UnauthorizedError`, so the test has to
// construct the same class the hook sees.
vi.mock("../../lib/api/http", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
}));

import { UnauthorizedError } from "../../lib/api/http";
import type { AdoptionQueue } from "../../lib/api/projects";
import { useAdoptionQueue } from "./useAdoptionQueue";

const QUEUE: AdoptionQueue = {
  rows: [
    {
      project_id: "p1",
      name: "Arcane Guild",
      root: "Arcane Guild",
      count: 3,
      sample: ["Arcane Guild/dragon.stl", "Arcane Guild/statue.stl", "Arcane Guild/tower.stl"],
    },
  ],
  counts: { projects: 1, files: 3, unreadable: 0 },
};

const EMPTY: AdoptionQueue = { rows: [], counts: { projects: 0, files: 0, unreadable: 0 } };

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
  getAdoptionQueueMock.mockReset();
  getAdoptionQueueMock.mockResolvedValue(QUEUE);
});

afterEach(() => {
  cleanup();
});

describe("useAdoptionQueue activation", () => {
  it("reads nothing while the queue is closed", async () => {
    const { result } = renderHook(() => useAdoptionQueue({ enabled: false }));
    await settle();

    expect(getAdoptionQueueMock).not.toHaveBeenCalled();
    expect(result.current.queue).toBeNull();
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("reads exactly once per activation and reports when it settled", async () => {
    const { result } = renderHook(() => useAdoptionQueue({ enabled: true }));
    expect(result.current.loading).toBe(true);

    await settle();

    expect(getAdoptionQueueMock).toHaveBeenCalledTimes(1);
    expect(result.current.queue).toEqual(QUEUE);
    expect(result.current.loading).toBe(false);
    expect(result.current.refreshing).toBe(false);
    expect(result.current.lastRefreshedAt).toEqual(expect.any(Number));
  });

  it("reads exactly once under React.StrictMode", async () => {
    const { result } = renderHook(() => useAdoptionQueue({ enabled: true }), {
      wrapper: React.StrictMode,
    });

    await waitFor(() => expect(result.current.queue).toEqual(QUEUE));

    expect(getAdoptionQueueMock).toHaveBeenCalledTimes(1);
  });

  it("reads again when the queue is closed and opened again", async () => {
    const { rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useAdoptionQueue({ enabled }),
      { initialProps: { enabled: true } },
    );
    await settle();
    expect(getAdoptionQueueMock).toHaveBeenCalledTimes(1);

    rerender({ enabled: false });
    await settle();
    rerender({ enabled: true });
    await settle();

    expect(getAdoptionQueueMock).toHaveBeenCalledTimes(2);
  });
});

describe("useAdoptionQueue read failures", () => {
  it("signs out on a 401 instead of reporting an error", async () => {
    getAdoptionQueueMock.mockRejectedValueOnce(new UnauthorizedError());
    const onUnauthorized = vi.fn();

    const { result } = renderHook(() => useAdoptionQueue({ enabled: true, onUnauthorized }));
    await settle();

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
    expect(result.current.queue).toBeNull();
    expect(result.current.lastRefreshedAt).toBeNull();
  });

  it("reports the thrown sentence when the first read fails", async () => {
    getAdoptionQueueMock.mockRejectedValueOnce(new Error("Adopt census refused"));

    const { result } = renderHook(() => useAdoptionQueue({ enabled: true }));
    await settle();

    expect(result.current.error).toBe("Adopt census refused");
    expect(result.current.queue).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("falls back to its own sentence when the throw carries no message", async () => {
    getAdoptionQueueMock.mockRejectedValueOnce(new Error("   "));

    const { result } = renderHook(() => useAdoptionQueue({ enabled: true }));
    await settle();

    expect(result.current.error).toBe("Failed to read the files waiting to be adopted");
  });

  it("keeps the rows when a refresh fails", async () => {
    const { result } = renderHook(() => useAdoptionQueue({ enabled: true }));
    await settle();
    expect(result.current.queue).toEqual(QUEUE);
    const refreshedAt = result.current.lastRefreshedAt;

    getAdoptionQueueMock.mockRejectedValueOnce(
      new Error("Failed to read the files waiting to be adopted"),
    );
    await act(async () => {
      await result.current.refresh();
    });

    expect(result.current.queue).toEqual(QUEUE);
    expect(result.current.error).toBe("Failed to read the files waiting to be adopted");
    expect(result.current.lastRefreshedAt).toBe(refreshedAt);
    expect(result.current.refreshing).toBe(false);
  });
});

describe("useAdoptionQueue refetches", () => {
  it("refetches once when assets change while the queue is open", async () => {
    const { rerender, result } = renderHook(
      ({ assetsVersion }: { assetsVersion: number }) =>
        useAdoptionQueue({ enabled: true, assetsVersion }),
      { initialProps: { assetsVersion: 1 } },
    );
    await settle();
    expect(getAdoptionQueueMock).toHaveBeenCalledTimes(1);

    getAdoptionQueueMock.mockResolvedValue(EMPTY);
    rerender({ assetsVersion: 2 });
    await settle();

    expect(getAdoptionQueueMock).toHaveBeenCalledTimes(2);
    expect(result.current.queue).toEqual(EMPTY);
  });

  it("shows the previous rows while the assets-change read is in flight", async () => {
    const { rerender, result } = renderHook(
      ({ assetsVersion }: { assetsVersion: number }) =>
        useAdoptionQueue({ enabled: true, assetsVersion }),
      { initialProps: { assetsVersion: 1 } },
    );
    await settle();

    const pending = deferred<AdoptionQueue>();
    getAdoptionQueueMock.mockReturnValueOnce(pending.promise);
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
        useAdoptionQueue({ enabled, assetsVersion }),
      { initialProps: { enabled: true, assetsVersion: 1 } },
    );
    await settle();
    expect(getAdoptionQueueMock).toHaveBeenCalledTimes(1);

    rerender({ enabled: false, assetsVersion: 1 });
    await settle();
    rerender({ enabled: false, assetsVersion: 2 });
    await settle();

    expect(getAdoptionQueueMock).toHaveBeenCalledTimes(1);
  });

  it("lets the newest read win when the older one answers last", async () => {
    const { result } = renderHook(() => useAdoptionQueue({ enabled: true }));
    await settle();

    const older = deferred<AdoptionQueue>();
    const newer = deferred<AdoptionQueue>();
    getAdoptionQueueMock.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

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
