// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import {
  SCAN_ALREADY_RUNNING,
  scanStatusFromOperation,
  type LibraryScanStatus,
} from "../../lib/api/settings";
import type { Operation, OperationPlan } from "../../lib/api/operations";
import ScanStorageAction, { hasScanSurface } from "./ScanStorageAction";
import type { LibraryScanState } from "./useLibraryScan";

const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
  listOperations: vi.fn(),
}));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  planOperation: operationsApi.planOperation,
  submitOperation: operationsApi.submitOperation,
  listOperations: operationsApi.listOperations,
}));

import { planOperation, submitOperation } from "../../lib/api/operations";

const planOperationMock = vi.mocked(planOperation);
const submitOperationMock = vi.mocked(submitOperation);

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

/** The operation row a scan the server refused leaves behind: the slot was held
 *  by another walker, so the row ends `failed` with the server's own sentence. */
function refusedScanRow(): Operation {
  return {
    id: "op-scan",
    workflow: "library-scan",
    target: "",
    status: "failed",
    submitted_by: "u1",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:00Z",
    finished_at: "2026-01-01T00:00:00Z",
    error: SCAN_ALREADY_RUNNING,
    undo_state: "none",
    superseded_by: null,
    steps: [
      {
        index: 0,
        op: "scan",
        status: "failed",
        result: null,
        error: SCAN_ALREADY_RUNNING,
        started_at: null,
        finished_at: null,
      },
    ],
  };
}

/** The plan the server issues for a scan. A scan measures no counts at plan time,
 *  which is why its review carries no fact line; the six excluded reasons are the
 *  walk's own rules and the step summaries are its one step. */
function scanPlanFor(target: string): OperationPlan {
  return {
    plan_id: `plan-scan:${target}`,
    workflow: "library-scan",
    target,
    steps: [{ index: 0, op: "scan", summary: `walk '${target || "the library"}'` }],
    review: {
      workflow: "library-scan",
      target,
      moves: 0,
      creates: 0,
      adopts: 0,
      deletes: 0,
      members: 0,
      groups: [],
      cover: null,
      excluded: [
        { path: "import/notes.psd", reason: "not a 3D model" },
        { path: "import/.DS_Store", reason: "system metadata" },
        { path: "import/Thumbs.db", reason: "system metadata" },
        { path: "import/readme.txt", reason: "text, not a model" },
        { path: "import/.git", reason: "a hidden directory" },
        { path: "import/partial.stl.part", reason: "an unfinished download" },
      ],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [],
    },
  };
}

function scanOperation(): Operation {
  return {
    id: "op-scan-1",
    workflow: "library-scan",
    target: "",
    status: "queued",
    submitted_by: "u1",
    created_at: "2026-01-01T00:00:00Z",
    started_at: null,
    finished_at: null,
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [
      {
        index: 0,
        op: "scan",
        status: "pending",
        result: null,
        error: null,
        started_at: null,
        finished_at: null,
      },
    ],
  };
}

/** The whole hook state, so a test states only the field it is about. */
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

function renderAction(
  state: LibraryScanState,
  props: {
    surface?: "library-toolbar" | "panel" | "empty" | "detail";
    canContribute?: boolean;
    scope?: string;
    showStatus?: boolean;
    triggerVariant?: "primary" | "secondary";
  } = {},
) {
  return render(
    <ScanStorageAction
      state={state}
      canContribute={props.canContribute ?? true}
      surface={props.surface ?? "empty"}
      scope={props.scope}
      showStatus={props.showStatus}
      triggerVariant={props.triggerVariant}
    />,
  );
}

beforeEach(() => {
  planOperationMock.mockReset();
  planOperationMock.mockImplementation(async input => scanPlanFor(input.target));
  submitOperationMock.mockReset();
  submitOperationMock.mockResolvedValue(scanOperation());
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe("ScanStorageAction", () => {
  it("gives a contributor the button, because the scan is CONTRIBUTE", () => {
    renderAction(makeState());

    expect(screen.getByRole("button", { name: "Rescan storage folder" })).toBeTruthy();
  });

  it("prints no status line before any scan is known", () => {
    // The control is real, so the surface mounts - but no status read has
    // succeeded, and a "Last scan: 0 new, 0 known..." would be invented.
    renderAction(makeState({ scan: null, loaded: false }));

    expect(screen.getByRole("button", { name: "Rescan storage folder" })).toBeTruthy();
    expect(screen.queryByText(/Last scan:/)).toBeNull();
  });

  it("names the library on the Library toolbar surface and carries its surface", () => {
    const { container } = renderAction(makeState(), { surface: "library-toolbar" });

    // The one library-wide mount is the Library toolbar beside Add files, and it
    // names the library rather than "the storage folder": the queue's three
    // surfaces keep the detail-scale wording (`Rescan storage folder`), asserted
    // below.
    const button = screen.getByRole("button", { name: "Scan library" });
    expect(button.textContent).toBe("Scan library");
    expect(
      container.querySelector('[data-scan-surface="library-toolbar"]'),
    ).toBeTruthy();
  });

  it("names the folder on a detection row's surface", () => {
    renderAction(makeState(), { surface: "detail" });

    expect(screen.getByRole("button", { name: "Scan this folder" }).textContent).toBe(
      "Scan this folder",
    );
  });

  it("keeps the queue panel's storage-folder wording", () => {
    renderAction(makeState(), { surface: "panel" });

    expect(screen.getByRole("button", { name: "Rescan storage folder" }).textContent).toBe(
      "Rescan storage folder",
    );
  });

  it("plans the scan on press and shows its scope and pruning rules before it submits", async () => {
    const onChanged = vi.fn();
    render(
      <ScanStorageAction
        state={makeState()}
        canContribute
        surface="detail"
        scope="import/Moai"
        onChanged={onChanged}
      />,
    );

    // Nothing is planned before the press: a mounted door costs no request.
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(submitOperationMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Scan this folder" }));

    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "library-scan",
        target: "import/Moai",
        params: {},
      }),
    );
    expect(planOperationMock).toHaveBeenCalledTimes(1);

    // A plan is a READ that creates no row, so the shell's one change signal
    // must stay quiet: firing here would let the active-work chip adopt a row
    // that does not exist. Only the submit announces a change.
    expect(onChanged).not.toHaveBeenCalled();

    // The review the operator reads: the step summary, and every rule the walk
    // leaves files out by. A scan measures no files at plan time, so there is NO
    // count fact to print - an empty fact list is the honest answer.
    await waitFor(() => expect(screen.getByText("What will happen")).toBeTruthy());
    expect(screen.getByText("walk 'import/Moai'")).toBeTruthy();
    expect(screen.getByText("What is excluded")).toBeTruthy();
    const excluded = document.querySelectorAll("[data-scan-excluded]");
    expect(excluded).toHaveLength(6);
    expect(screen.queryByText(/^1 file$/)).toBeNull();
    expect(document.querySelector("[data-scan-fact]")).toBeNull();

    // Still nothing written: the review is a READ.
    expect(submitOperationMock).not.toHaveBeenCalled();

    const actions = screen.getByRole("group", { name: "Library scan review" });
    fireEvent.click(within(actions).getByRole("button", { name: "Scan 'import/Moai'" }));

    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
    expect(submitOperationMock).toHaveBeenCalledWith({
      planId: "plan-scan:import/Moai",
      idempotencyKey: expect.any(String),
    });
    // The shell hears about the submit so its chip adopts the row.
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
  });

  it("asks for the whole library when no scope is given", async () => {
    renderAction(makeState(), { surface: "library-toolbar" });

    fireEvent.click(screen.getByRole("button", { name: "Scan library" }));

    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "library-scan",
        target: "",
        params: {},
      }),
    );
    expect(screen.getByText("walk 'the library'")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Scan the whole library" })).toBeTruthy();
  });

  it("reads Scanning... and disables the button while a scan runs", () => {
    renderAction(makeState({ scan: makeStatus({ running: true, finished_at: null }), running: true }), {
      surface: "panel",
    });

    const button = screen.getByRole("button", { name: "Scanning..." }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText("Scan in progress")).toBeTruthy();
    expect(screen.queryByText(/Last scan:/)).toBeNull();
  });

  it("prints the last-scan line byte-identically", () => {
    renderAction(makeState({ scan: makeStatus({ registered: 3, known: 1, missing: 1, failed: 0 }) }));

    expect(screen.getByText("Last scan: 3 new, 1 known, 1 missing, 0 failed")).toBeTruthy();
  });

  it("names the scope the last scan checked, and claims no coverage while it runs", () => {
    const { container, unmount } = renderAction(
      makeState({ scan: makeStatus({ finished_at: 1_700_000_010, scope: "" }) }),
    );
    expect(container.querySelector("[data-scan-scope]")?.textContent).toBe(
      "Checked: the whole library",
    );
    unmount();

    renderAction(makeState({ scan: makeStatus({ scope: "import/Moai" }) }));
    expect(screen.getByText("Checked: import/Moai")).toBeTruthy();
    cleanup();

    // A run holding the slot has not checked anything yet, so it claims no
    // coverage.
    renderAction(
      makeState({ scan: makeStatus({ running: true, finished_at: null, scope: "import/Moai" }) }),
    );
    expect(screen.queryByText(/Checked:/)).toBeNull();
    cleanup();

    // A run that stopped without recording a finish is not a checked scope either.
    renderAction(
      makeState({ scan: makeStatus({ running: false, finished_at: null, scope: "import/Moai" }) }),
    );
    expect(screen.queryByText(/Checked:/)).toBeNull();
    cleanup();

    // It is a READ: a viewer sees the coverage line too.
    renderAction(makeState({ scan: makeStatus({ scope: "import/Moai" }) }), {
      surface: "panel",
      canContribute: false,
    });
    expect(screen.getByText("Checked: import/Moai")).toBeTruthy();
  });

  it("shows the error line the host reports", () => {
    renderAction(makeState({ error: "Failed to plan the operation" }), { surface: "detail" });

    expect(screen.getByText("Failed to plan the operation")).toBeTruthy();
    expect(document.querySelector('[data-scan-surface="detail"]')?.textContent).toContain(
      "Failed to plan the operation",
    );
  });

  it("shows a row-carried refusal as a scan already holding the slot", () => {
    // The refusal is the operation row's own `failed` answer now, not a thrown
    // 409: what the operator must see is that a scan IS running, and the
    // server's sentence must still reach this surface through the row.
    const scan = scanStatusFromOperation(refusedScanRow());
    renderAction(makeState({ scan, running: true }), { surface: "detail" });

    const button = screen.getByRole("button", { name: "Scanning..." }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText("Scan in progress")).toBeTruthy();
    expect(screen.queryByText(/Last scan:/)).toBeNull();
    expect(scan.errors).toEqual([SCAN_ALREADY_RUNNING]);
  });

  it("gives a viewer the read line but no button", () => {
    const { container } = renderAction(makeState(), { surface: "panel", canContribute: false });

    expect(screen.queryByRole("button", { name: /Rescan storage folder/ })).toBeNull();
    expect(container.querySelectorAll("button")).toHaveLength(0);
    expect(screen.getByText("Last scan: 3 new, 1 known, 1 missing, 0 failed")).toBeTruthy();
  });

  it("renders nothing when it has nothing to show", () => {
    const { container } = renderAction(makeState({ scan: null, loaded: false }), {
      surface: "library-toolbar",
      canContribute: false,
    });

    expect(container.firstChild).toBeNull();
    expect(container.querySelector("[data-scan-surface]")).toBeNull();
  });

  it("folds the status away on a surface whose header already states it", () => {
    // The missing queue's panel folds the counters and the scope into its own
    // header sentence, so this line would be the same fact printed three ways.
    const { container } = renderAction(makeState(), { surface: "panel", showStatus: false });

    expect(screen.queryByText(/Last scan:/)).toBeNull();
    expect(container.querySelector("[data-scan-scope]")).toBeNull();
    expect(container.querySelector("[data-scan-surface]")?.textContent).toBe(
      "Rescan storage folder",
    );
    expect(screen.getByRole("button", { name: "Rescan storage folder" })).toBeTruthy();
  });

  it("keeps the refusal line even when the status is folded away", () => {
    // The refusal's sentence is not the status flag's: it must still reach the
    // operator on a surface that states the scan through its own header.
    renderAction(makeState({ error: "Failed to plan the operation" }), {
      surface: "panel",
      showStatus: false,
    });

    expect(screen.queryByText(/Last scan:/)).toBeNull();
    expect(screen.getByText("Failed to plan the operation")).toBeTruthy();
  });

  it("prints the status and the scope as one unbroken pair with default props", () => {
    // The Library toolbar and the queue's empty state keep today's render: the
    // counters line then the scope line, in that order, with nothing between
    // them. Asserted as the composed text, so a separator, a reorder or a
    // dropped line all fail here rather than passing on a substring.
    const { container, unmount } = renderAction(makeState(), { surface: "library-toolbar" });
    const toolbar = container.querySelector<HTMLElement>("[data-scan-surface]");
    if (!toolbar) throw new Error("the scan surface is not rendered");
    expect(toolbar.textContent).toBe(
      "Scan libraryLast scan: 3 new, 1 known, 1 missing, 0 failedChecked: the whole library",
    );
    const counters = toolbar.querySelectorAll("span")[0];
    expect(counters.className).toBe("text-xs opacity-80");
    expect(counters.textContent).toBe("Last scan: 3 new, 1 known, 1 missing, 0 failed");
    const scope = toolbar.querySelector("[data-scan-scope]");
    expect(scope?.className).toBe("text-xs opacity-80");
    expect(scope?.textContent).toBe("Checked: the whole library");
    unmount();

    const empty = renderAction(makeState(), { surface: "empty" });
    const emptySurface = empty.container.querySelector<HTMLElement>("[data-scan-surface]");
    if (!emptySurface) throw new Error("the scan surface is not rendered");
    expect(emptySurface.textContent).toBe(
      "Rescan storage folder" +
        "Last scan: 3 new, 1 known, 1 missing, 0 failed" +
        "Checked: the whole library",
    );
  });

  it("weighs its trigger per surface and keeps the primary look by default", () => {
    const { unmount } = renderAction(makeState(), { surface: "panel", triggerVariant: "secondary" });
    const secondary = screen.getByRole("button", { name: "Rescan storage folder" });
    expect(secondary.className.split(" ")).toContain("btn-secondary");
    expect(secondary.className.split(" ")).not.toContain("btn-primary");
    unmount();

    // The Library toolbar keeps its primary look: the scan is that toolbar's
    // one library-wide action.
    renderAction(makeState(), { surface: "library-toolbar" });
    const primary = screen.getByRole("button", { name: "Scan library" });
    expect(primary.className.split(" ")).toContain("btn-primary");
    expect(primary.className.split(" ")).not.toContain("btn-secondary");
  });
});

describe("hasScanSurface", () => {
  it("is false when there is no control and no read", () => {
    // A viewer with a cold read must mount nothing at all.
    expect(hasScanSurface(makeState({ scan: null, loaded: false }), false)).toBe(false);
  });

  it("is true for a contributor, for a status read and for an error line", () => {
    // Each of the three ways the surface becomes worth mounting, stated alone.
    expect(hasScanSurface(makeState({ scan: null, loaded: false }), true)).toBe(true);
    expect(hasScanSurface(makeState(), false)).toBe(true);
    expect(hasScanSurface(makeState({ scan: null, error: "no scan status" }), false)).toBe(true);
  });

  it("treats the status read as opt-in, so a folding surface mounts nothing", () => {
    // A role that may not scan and a surface that states the scan itself must
    // mount nothing, not an empty wrapper. The flag is opt-in: the default
    // still counts the status read.
    expect(hasScanSurface(makeState(), false, false)).toBe(false);
    expect(hasScanSurface(makeState(), false)).toBe(true);
    // The error line is not the flag's: a refusal still needs its surface.
    expect(hasScanSurface(makeState({ error: "no scan status" }), false, false)).toBe(true);
  });
});
