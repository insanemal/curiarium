// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";

// Domain module, not the `../../lib/api` barrel: the hook imports from it, and
// `vi.hoisted` keeps the mock function reachable from the hoisted factory. The
// original is spread back so every other export keeps working.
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
import type { PlacementQueue, PlacementRow } from "../../lib/api/projects";
import { useProjectPlacement } from "./useProjectPlacement";

const ROW: PlacementRow = {
  path: "Unsorted/dragon.stl",
  name: "dragon.stl",
  project_id: "p1",
  proposed: "Arcane Guild/dragon.stl",
  maker: "Arcane Guild",
  rule: "maker-folder",
  import_area: false,
  blocked: null,
};

const QUEUE: PlacementQueue = {
  rows: [ROW],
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

describe("useProjectPlacement", () => {
  it("never reads while disabled", async () => {
    const { result } = renderHook(() =>
      useProjectPlacement({ projectId: "p1", enabled: false, assetsVersion: 0 }),
    );
    await settle();

    expect(getPlacementQueueMock).not.toHaveBeenCalled();
    expect(result.current.row).toBeNull();
    expect(result.current.importArea).toBe("");
    expect(result.current.error).toBeNull();
  });

  it("reads once with the project id and answers the first row and import area", async () => {
    const { result } = renderHook(() =>
      useProjectPlacement({ projectId: "p1", enabled: true, assetsVersion: 0 }),
    );

    await waitFor(() => expect(result.current.row).toEqual(ROW));

    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);
    expect(getPlacementQueueMock).toHaveBeenCalledWith("p1");
    expect(result.current.importArea).toBe("Downloads/Import");
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
  });

  it("answers row null for an empty queue", async () => {
    getPlacementQueueMock.mockResolvedValue(EMPTY);
    const { result } = renderHook(() =>
      useProjectPlacement({ projectId: "p1", enabled: true, assetsVersion: 0 }),
    );
    await settle();

    expect(result.current.row).toBeNull();
    expect(result.current.importArea).toBe("Downloads/Import");
  });

  it("re-reads exactly once when assetsVersion bumps", async () => {
    const { result, rerender } = renderHook(
      ({ assetsVersion }: { assetsVersion: number }) =>
        useProjectPlacement({ projectId: "p1", enabled: true, assetsVersion }),
      { initialProps: { assetsVersion: 0 } },
    );
    await waitFor(() => expect(result.current.row).toEqual(ROW));
    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);

    rerender({ assetsVersion: 1 });
    await settle();

    expect(getPlacementQueueMock).toHaveBeenCalledTimes(2);
    expect(getPlacementQueueMock).toHaveBeenLastCalledWith("p1");
  });

  it("hands a 401 to onUnauthorized with no sentence of its own", async () => {
    const onUnauthorized = vi.fn();
    getPlacementQueueMock.mockRejectedValue(new UnauthorizedError());
    const { result } = renderHook(() =>
      useProjectPlacement({
        projectId: "p1",
        enabled: true,
        assetsVersion: 0,
        onUnauthorized,
      }),
    );
    await settle();

    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
    expect(result.current.row).toBeNull();
  });

  it("sets the failure sentence and leaves no stale door on a failed read", async () => {
    getPlacementQueueMock.mockRejectedValueOnce(new Error("network down"));
    const { result, rerender } = renderHook(
      ({ assetsVersion }: { assetsVersion: number }) =>
        useProjectPlacement({ projectId: "p1", enabled: true, assetsVersion }),
      { initialProps: { assetsVersion: 0 } },
    );
    await settle();

    expect(result.current.error).toBe("network down");
    expect(result.current.row).toBeNull();

    // A row that was on screen must not survive a later failed read.
    getPlacementQueueMock.mockResolvedValueOnce(QUEUE);
    rerender({ assetsVersion: 1 });
    await waitFor(() => expect(result.current.row).toEqual(ROW));

    getPlacementQueueMock.mockRejectedValueOnce(new Error("network down"));
    rerender({ assetsVersion: 2 });
    await waitFor(() => expect(result.current.error).toBe("network down"));
    expect(result.current.row).toBeNull();
  });

  it("re-reads when the project id changes", async () => {
    const { result, rerender } = renderHook(
      ({ projectId }: { projectId: string }) =>
        useProjectPlacement({ projectId, enabled: true, assetsVersion: 0 }),
      { initialProps: { projectId: "p1" } },
    );
    await waitFor(() => expect(result.current.row).toEqual(ROW));
    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);

    rerender({ projectId: "p2" });
    await settle();

    expect(getPlacementQueueMock).toHaveBeenCalledTimes(2);
    expect(getPlacementQueueMock).toHaveBeenLastCalledWith("p2");
  });

  it("reads exactly once under React.StrictMode", async () => {
    const { result } = renderHook(
      () => useProjectPlacement({ projectId: "p1", enabled: true, assetsVersion: 0 }),
      { wrapper: React.StrictMode },
    );

    await waitFor(() => expect(result.current.row).toEqual(ROW));
    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);
  });
});
