// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// Same scaffolding as App.missing.test.tsx: this file mounts the real App, so
// the barrel has to carry every name its import graph reaches.
vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  FORBIDDEN_MESSAGE: "Your role does not allow this action.",
  addProjectAssets: vi.fn(),
  apiHealth: vi.fn(async () => ({ ok: true, auth_required: true })),
  assetFilePreviewUrl: vi.fn((rel: string) => `${rel}?inline=1`),
  batchDeleteAssets: vi.fn(),
  batchMoveAssets: vi.fn(),
  batchSetMeta: vi.fn(),
  batchSetTags: vi.fn(),
  createFolder: vi.fn(),
  createProject: vi.fn(),
  deleteAsset: vi.fn(),
  deleteAssetFile: vi.fn(),
  deletePreparedPrint: vi.fn(),
  downloadAsset: vi.fn(),
  downloadZip: vi.fn(),
  fileUrl: vi.fn((rel: string) => rel),
  getApiBase: vi.fn(() => "http://localhost:8000"),
  getAssetCounts: vi.fn(),
  getAssetDeletePreview: vi.fn(),
  getLibraryScanStatus: vi.fn(),
  getMe: vi.fn(),
  listAssetFileLimits: vi.fn(async () => ({
    count: 0,
    total_bytes: 0,
    max_count: 0,
    max_file_bytes: 0,
    max_total_bytes: 0,
  })),
  listAssetFiles: vi.fn(async () => []),
  listAssets: vi.fn(),
  listCreators: vi.fn(),
  listFolders: vi.fn(),
  listProjectAssets: vi.fn(),
  listProjects: vi.fn(),
  listTags: vi.fn(),
  logout: vi.fn(async () => {}),
  refreshToken: vi.fn(),
  renameAssetFile: vi.fn(),
  reorderAssetFiles: vi.fn(async (_assetId: string, fileIds: string[]) => fileIds),
  setTags: vi.fn(),
  startLibraryScan: vi.fn(),
  updateAssetFolder: vi.fn(),
  updateAssetMeta: vi.fn(),
  uploadAsset: vi.fn(),
  uploadAssetFile: vi.fn(),
}));

// Entering Review arms the resolved queue, so both neighbours are stubbed with
// empty answers: no assertion in this file may shift because one fetched.
vi.mock("../lib/api/bundles", () => ({
  getBundleReport: vi.fn(async () => ({
    root: "",
    truncated: false,
    counts: {
      total: 0,
      high: 0,
      low: 0,
      ready: 0,
      blocked: 0,
      dismissed: 0,
      already_created: 0,
    },
    bundles: [],
    stale_dismissals: [],
  })),
  setBundleDismissed: vi.fn(),
}));

// The shell's hook reads its pair from the DOMAIN module; the card's Re-scan
// reaches the barrel instead, so both are stubbed.
vi.mock("../lib/api/settings", () => ({
  getImportRuns: vi.fn(async () => ({ runs: [], total: 0, limit: 1, offset: 0 })),
  getImportRun: vi.fn(),
  getLibraryScanStatus: vi.fn(),
}));

// The shell's active-work chip is three `GET /operations` reads at every App
// mount; an empty ledger keeps them off the network. Only `listOperations` is
// replaced, so the rest of the module keeps its real shapes.
// The scan door is the shared operation surface now, so the plan and the submit
// are stubbed here and the ledger answers whatever the test says is walking.
const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
  listOperations: vi.fn(),
  getOperation: vi.fn(),
}));
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  planOperation: operationsApi.planOperation,
  submitOperation: operationsApi.submitOperation,
  listOperations: operationsApi.listOperations,
  getOperation: operationsApi.getOperation,
}));

vi.mock("../lib/settings", async importOriginal => {
  const actual = await importOriginal<typeof import("../lib/settings")>();
  return {
    ...actual,
    loadSettings: () => ({
      slicer: { enabled: false, selected: "orca" },
      engraving: { enabled: false, selected: "lightburn" },
      theme: { selected: "light" },
      makerworld: { cookie: "" },
      thingiverse: { cookie: "" },
      imports: { rememberCookies: false },
      network: { publicUrl: "" },
      previews: { mode: "automatic" },
    }),
    saveSettings: () => {},
    resolveTheme: () => "light" as const,
  };
});

// The rail stand-in echoes `foldersVersion` as `data-folders-version`, so a
// stale folder tree after a finished scan is observable (Mf-9hhd).
vi.mock("./Sidebar", async () => {
  const react = await import("react");
  return {
    default: (props: { foldersVersion?: number }) =>
      react.createElement("aside", {
        "aria-label": "Main",
        "data-folders-version": String(props.foldersVersion ?? 0),
      }),
  };
});

vi.mock("./ProjectView", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", null, "Project view") };
});

vi.mock("./settings/Settings", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", null, "Settings view") };
});
vi.mock("./AuditLog", () => ({ default: () => null }));
vi.mock("./UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./Login", () => ({ default: () => null }));

import App from "./App";
import { getAssetCounts, getMe, listAssets, listCreators, listFolders, listTags, type Me } from "../lib/api";
import { getLibraryScanStatus as readScanStatus, type LibraryScanStatus } from "../lib/api/settings";
import {
  planOperation,
  submitOperation,
  type Operation,
  type OperationPlan,
} from "../lib/api/operations";
import { storeToken, type Role } from "../lib/auth";

const getAssetCountsMock = vi.mocked(getAssetCounts);
const getMeMock = vi.mocked(getMe);
const listAssetsMock = vi.mocked(listAssets);
const listTagsMock = vi.mocked(listTags);
const listCreatorsMock = vi.mocked(listCreators);
const listFoldersMock = vi.mocked(listFolders);
const getScanStatusMock = vi.mocked(readScanStatus);
const planOperationMock = vi.mocked(planOperation);
const submitScanMock = vi.mocked(submitOperation);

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

function me(role: Role): Me {
  return { id: "u1", username: role, email: null, role, disabled: false, kind: "local" };
}

/** jsdom may resolve `window.localStorage` to undefined; install a real one. */
function installMemoryStorage(): void {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

/** The Review entry exists only once `/me` answers, so this waits for the role. */
async function renderApp(): Promise<void> {
  render(<App />);
  await screen.findByRole("link", { name: "Review" });
}

/** Resolves after real timers have had a chance to fire anything they hold. */
function settle(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** Flushes pending promise resolutions (and React work) without touching timers. */
async function flush(): Promise<void> {
  await act(async () => {
    for (let tick = 0; tick < 12; tick += 1) await Promise.resolve();
  });
}

/** The plan the server issues for a whole-library scan. A scan measures no files
 *  at plan time, so its review carries no count and no projects. */
function scanPlan(): OperationPlan {
  return {
    plan_id: "plan-scan",
    workflow: "library-scan",
    target: "",
    steps: [{ index: 0, op: "scan", summary: "walk 'the library'" }],
    review: {
      workflow: "library-scan",
      target: "",
      moves: 0,
      creates: 0,
      adopts: 0,
      deletes: 0,
      members: 0,
      groups: [],
      cover: null,
      excluded: [],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [],
    },
  };
}

/** The row a submitted scan leaves on the ledger. */
function scanRow(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-scan",
    workflow: "library-scan",
    target: "",
    status: "running",
    submitted_by: "editor",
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

/** The `state=done` row the ledger keeps once the run has ended, carrying the
 *  census the scan reported. Nothing reads `state=done` any more (Mf-ciwr deleted
 *  the chip's fifth read), so this fixture now feeds only `getOperation`; it is
 *  kept as the row the scan-status read and a door's own lookup answer with. */
function doneScanRow(): Operation {
  return scanRow({
    status: "done",
    finished_at: "2026-01-01T00:01:00Z",
    steps: [
      {
        index: 0,
        op: "scan",
        status: "done",
        result: { registered: 3, known: 1, missing: 1, ignored: 0 },
        error: null,
        started_at: null,
        finished_at: null,
      },
    ],
  });
}

/** Answers each `state=` query from `byState`, and answers nothing to a query
 *  with no `state` (a door's in-flight lookup on mount). Needed because the
 *  chip's read set issues one query per active state: one row returned for EVERY
 *  query would answer all three of them, which is not a ledger any real server
 *  would produce. `useActiveWork.test.ts`'s `answerByState` is the model. */
function answerByState(byState: Partial<Record<string, Operation[]>>): void {
  operationsApi.listOperations.mockImplementation(
    async input => byState[input?.state ?? ""] ?? [],
  );
}

/** Press the Library toolbar's door and confirm the review it shows. Two
 *  gestures on purpose: the plan is a READ the operator asks for, and the review
 *  is the thing they approve. */
async function startScanFromToolbar(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Scan library" }));
  await flush();
  // `getByRole`, not `findByRole`: this helper runs under fake timers, and a
  // `waitFor` would wait on a clock nobody is advancing.
  fireEvent.click(screen.getByRole("button", { name: "Scan the whole library" }));
  await flush();
}

beforeEach(() => {
  installMemoryStorage();
  // The URL is the only navigation state: every test here starts on the cold
  // library, which is where the shell's scan surface lives.
  window.history.replaceState(null, "", "/library");
  storeToken("access-token");

  getMeMock.mockReset();
  getMeMock.mockResolvedValue(me("editor"));

  getAssetCountsMock.mockReset();
  getAssetCountsMock.mockResolvedValue({ total: 9, unfiled: 0, missing: 1 });

  listAssetsMock.mockReset();
  listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
  listTagsMock.mockReset();
  listTagsMock.mockResolvedValue([]);
  listCreatorsMock.mockReset();
  listCreatorsMock.mockResolvedValue([]);
  listFoldersMock.mockReset();
  listFoldersMock.mockResolvedValue([]);

  getScanStatusMock.mockReset();
  getScanStatusMock.mockResolvedValue(makeStatus());
  planOperationMock.mockReset();
  planOperationMock.mockResolvedValue(scanPlan());
  submitScanMock.mockReset();
  submitScanMock.mockResolvedValue(scanRow());
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
  // The poll's read. A `running` row keeps `isTerminal` false, so this shell's
  // poll never reports the completion itself: the scan finishes through
  // `getLibraryScanStatus`, and a terminal row here would announce it twice.
  operationsApi.getOperation.mockReset();
  operationsApi.getOperation.mockResolvedValue(scanRow());
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("App storage scan from the cold Library toolbar (Mf-7mio)", () => {
  it("starts a scan from the library toolbar and follows it to the finished trigger", async () => {
    getMeMock.mockResolvedValue(me("editor"));
    getScanStatusMock
      // The activation read and the read the submit triggers: the scan is
      // walking.
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null }))
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null }))
      // The poll after POLL_MS: the scan finished.
      .mockResolvedValue(makeStatus({ finished_at: 200, missing: 1 }));

    await renderApp();
    await settle(30);

    // Nothing is fetched on app load: the toolbar action only renders.
    expect(getScanStatusMock).not.toHaveBeenCalled();

    const toolbarAction = screen.getByRole("button", { name: "Scan library" });
    expect(toolbarAction.closest('[data-scan-surface="library-toolbar"]')).toBeTruthy();
    // The command shares the Library page head's action row with Add files,
    // where the scope it walks is visible - and it is not in the banner. Both
    // moved out of the sticky filter toolbar with the 3b redesign.
    expect(toolbarAction.closest(".page-actions")?.querySelector("[data-add-files]")).toBeTruthy();
    expect(document.querySelector("header [data-scan-surface]")).toBeNull();
    // The cold library shows exactly one scan surface - the toolbar's.
    expect(screen.queryAllByText("Scan library")).toHaveLength(1);

    // Mutation note: the ledger is the arm now, so a test whose queue is not
    // walking reds the finish below - the trigger never returns to "Scan
    // library" - because the shell's scan poll loop never arms.
    answerByState({ running: [scanRow()] });
    // Since Mf-5i2v the shell's active-work clock is a setInterval, so faking only the timeout pair leaves a real interval behind the fake clock: the fake advance then drives no poll, and the real one can fire across a test boundary.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      fireEvent.click(toolbarAction);
      await flush();
      // The plan is a READ the press asks for; the submit is the one write.
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "library-scan",
        target: "",
        params: {},
      });
      fireEvent.click(screen.getByRole("button", { name: "Scan the whole library" }));
      await flush();
      expect(submitScanMock).toHaveBeenCalledTimes(1);
      // The title row states no read of the scan: its own sentences were evicted
      // to the work chip (Mf-hhg7). A run still IN FLIGHT keeps its progress
      // popup wherever it is mounted - only a finished one is evicted - so the
      // thing that must be absent here is the counter sentence.
      expect(screen.queryByText("Scan in progress")).toBeNull();
      expect(screen.queryByText(/Last scan:/)).toBeNull();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      await flush();

      // The door's own poll answers the ended row, which puts the trigger back.
      operationsApi.getOperation.mockResolvedValue(doneScanRow());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(300);
      });
      await flush();

      // The trigger is back, and it is the whole of what the toolbar says: no
      // counter sentence, no scope sentence, no finished popup.
      const toolbar = document.querySelector('[data-scan-surface="library-toolbar"]');
      expect(toolbar?.textContent).toBe("Scan library");
      expect(toolbar?.querySelector("[data-scan-scope]")).toBeNull();
      expect(screen.queryByText(/Last scan:/)).toBeNull();
      expect(screen.queryByText(/Checked:/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refreshes the folder tree and the grid once when a toolbar-started scan finishes (Mf-9hhd)", async () => {
    getScanStatusMock
      // Entry read: the scan the Library toolbar started is still walking.
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null }))
      // The poll after POLL_MS: it finished and registered 3 files, so it
      // created folders as well as assets.
      .mockResolvedValue(makeStatus({ finished_at: 200, registered: 3, missing: 1 }));

    await renderApp();
    await settle(30);

    const tree = () => document.querySelector('aside[aria-label="Main"]') as HTMLElement;
    expect(tree()).toBeTruthy();
    expect(tree().getAttribute("data-folders-version")).toBe("0");

    const listAssetsBefore = listAssetsMock.mock.calls.length;

    answerByState({ running: [scanRow()] });
    const toolbarAction = screen.getByRole("button", { name: "Scan library" });
    // The Library toolbar, not the queue's panel: the submitted row is on the
    // ledger, which is what keeps the poll loop alive without the queue.
    expect(toolbarAction.closest('[data-scan-surface="library-toolbar"]')).toBeTruthy();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await startScanFromToolbar();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      await flush();
    } finally {
      vi.useRealTimers();
    }

    // "1" is also an exactly-once claim: a second announcement would make it "2".
    expect(tree().getAttribute("data-folders-version")).toBe("1");

    // The asset side of the same commit: the grid refetches in place on
    // `assetsVersion`, one extra listing and not two.
    expect(listAssetsMock.mock.calls.length).toBe(listAssetsBefore + 1);
    // Both change signals landed in one commit, so the counts are read once
    // after the app-load read.
    await waitFor(() => expect(getAssetCountsMock).toHaveBeenCalledTimes(2));
  });

  it("keeps polling after the operator leaves the library mid-scan (Mf-9hhd)", async () => {
    // The submitted row is on the ledger, so the shell's poll outlives the
    // library destination - which is exactly what a queue-initiated rescan used
    // to miss: it stopped being observed the moment its own view unmounted.
    getScanStatusMock
      // Entry read: the scan the Library toolbar started is still walking.
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null }))
      // The poll after POLL_MS: it finished and registered 3 files.
      .mockResolvedValue(makeStatus({ finished_at: 200, registered: 3, missing: 1 }));

    await renderApp();
    await settle(30);

    const tree = () => document.querySelector('aside[aria-label="Main"]') as HTMLElement;
    expect(tree()).toBeTruthy();
    expect(tree().getAttribute("data-folders-version")).toBe("0");

    answerByState({ running: [scanRow()] });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await startScanFromToolbar();
      expect(submitScanMock).toHaveBeenCalledTimes(1);

      // Navigate to Review while the scan is still walking: the folder tree is
      // a location picker, so it - and the library destination - leaves the
      // screen, and only the shell stays mounted.
      fireEvent.click(screen.getByRole("link", { name: "Review" }));
      await flush();
      expect(window.location.pathname).toBe("/review/bundles");
      expect(screen.queryByRole("complementary", { name: "Main" })).toBeNull();

      // The one poll interval happens off the library.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      await flush();
    } finally {
      vi.useRealTimers();
    }

    // The entry read plus the off-library poll: the loop was alive without the
    // library destination mounted.
    expect(getScanStatusMock).toHaveBeenCalledTimes(2);

    // The tree still bumps, once: coming back shows the version the shell
    // announced while nothing was watching it.
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await flush();
    expect(tree().getAttribute("data-folders-version")).toBe("1");
  });

  // The toolbar's action moved down to CONTRIBUTE (Mf-gciy), so the persona
  // this ticket exists for is the one that cannot delete: a contributor still
  // gets the whole-root rescan from the cold library.
  it("gives a contributor the library toolbar's action", async () => {
    getMeMock.mockResolvedValue(me("contributor"));

    await renderApp();
    await settle(30);

    const toolbarAction = screen.getByRole("button", { name: "Scan library" });
    expect(toolbarAction.closest('[data-scan-surface="library-toolbar"]')).toBeTruthy();
    // Mounting reads nothing: the entry read happens when the scan is armed.
    expect(getScanStatusMock).not.toHaveBeenCalled();
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(submitScanMock).not.toHaveBeenCalled();

    await startScanFromToolbar();

    expect(submitScanMock).toHaveBeenCalledTimes(1);
  });

  it("gives a viewer no Scan button and no read line on the Library title row", async () => {
    getMeMock.mockResolvedValue(me("viewer"));

    await renderApp();
    await settle(30);

    // Absent from the DOM, not disabled: the rescan is the `library-scan`
    // operation row, and the workflow is CONTRIBUTE. With no status read yet
    // there is also nothing to report, so the whole toolbar row is absent.
    expect(screen.queryByRole("button", { name: /Scan library|Rescan/ })).toBeNull();
    expect(document.querySelector('[data-scan-surface="library-toolbar"]')).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(submitScanMock).not.toHaveBeenCalled();
    expect(getScanStatusMock).not.toHaveBeenCalled();

    // A viewer's Review entry resolves to imports; the missing queue is a tab
    // away, and its entry read stays READ. The queue states the last scan in its
    // own header sentence, which is where a viewer keeps the read: the title row
    // no longer prints `Last scan:`/`Checked:` for anyone, because the finished
    // run is narrated in the work chip (Mf-hhg7).
    fireEvent.click(screen.getByRole("link", { name: "Review" }));
    await waitFor(() => expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-imports"));
    fireEvent.click(await screen.findByRole("tab", { name: /^Missing files/ }));
    await screen.findByRole("heading", { name: /^Missing files/ });
    await waitFor(() => expect(getScanStatusMock).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/checked the whole library; every check passed/)).toBeTruthy();

    // Back on the library the shell still knows what the last scan said, but a
    // viewer's title row carries no read line and no action: the scope's only
    // read for them is the queue above.
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await flush();

    expect(document.querySelector('[data-scan-surface="library-toolbar"]')).toBeNull();
    expect(screen.queryByText(/Last scan:/)).toBeNull();
    expect(screen.queryByText(/Checked:/)).toBeNull();
    expect(screen.queryByRole("button", { name: /Scan library|Rescan/ })).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(submitScanMock).not.toHaveBeenCalled();
  });

  it("carries only the trigger on the title row once the scan read is armed", async () => {
    // Catches the three tenants the owner photographed: the trigger, the
    // `Last scan:` counters and the `Checked:` scope sentence all sat in the
    // Library's `.page-actions`, so the row painted 839px inside a 358px head at
    // 390 and pushed Add files past the viewport. A cold Library reads no
    // counters, so the read is armed by entering the missing queue first.
    getMeMock.mockResolvedValue(me("editor"));

    await renderApp();
    await settle(30);
    expect(getScanStatusMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("link", { name: "Review" }));
    fireEvent.click(await screen.findByRole("tab", { name: /^Missing files/ }));
    await screen.findByRole("heading", { name: /^Missing files/ });
    await waitFor(() => expect(getScanStatusMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await flush();

    const toolbar = document.querySelector('[data-scan-surface="library-toolbar"]');
    expect(toolbar).not.toBeNull();
    // The whole row, composed: the command and not one character more.
    expect(toolbar?.textContent).toBe("Scan library");
    expect(toolbar?.querySelector("[data-scan-scope]")).toBeNull();
    expect(toolbar?.querySelector("[data-scan-dialog]")).toBeNull();
    expect(toolbar?.querySelector("[data-scan-step]")).toBeNull();
  });

  it("evicts a finished scan's popup from the title row (Mf-hhg7)", async () => {
    // Catches a COMPLETED run's narration parked under the command that ran it:
    // the head doubled 46 -> 106 at 1024/1280/1440 and the row overflowed at 390
    // with Add files at x=743, because the popup lived inside `.page-actions`.
    getMeMock.mockResolvedValue(me("editor"));
    getScanStatusMock
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null }))
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null }))
      .mockResolvedValue(makeStatus({ finished_at: 200, missing: 1 }));

    await renderApp();
    await settle(30);

    answerByState({ running: [scanRow()] });
    // The door's own poll answers the finished row: this case is about the state
    // a COMPLETED run leaves in the title row, not about a queued one (which
    // keeps its popup wherever it is mounted).
    operationsApi.getOperation.mockResolvedValue(doneScanRow());

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await startScanFromToolbar();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1700);
      });
      await flush();
    } finally {
      vi.useRealTimers();
    }

    const actions = document.querySelector(".page-actions");
    expect(actions).not.toBeNull();
    expect(actions?.querySelector("[data-scan-dialog]")).toBeNull();
    expect(actions?.querySelector("[data-scan-step]")).toBeNull();
    expect(actions?.querySelector("[data-scan-result]")).toBeNull();
    // The command is still there, alone, beside Add files.
    expect(actions?.querySelector("[data-add-files]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Scan library" })).toBeTruthy();
  });

  it("prints a finished scan's counters nowhere on Library", async () => {
    // The census belongs to the Operations queue and nowhere else (Mf-ciwr). The
    // chip states that a run is happening; it does not narrate the finish, so
    // none of the four numbers is printed on Library at all.
    getMeMock.mockResolvedValue(me("editor"));
    getScanStatusMock
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null }))
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null }))
      .mockResolvedValue(makeStatus({ finished_at: 200, missing: 1 }));

    await renderApp();
    await settle(30);

    answerByState({ running: [scanRow()] });
    operationsApi.getOperation.mockResolvedValue(doneScanRow());

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
    try {
      await startScanFromToolbar();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1700);
      });
      await flush();
      // The run has ended, so the ledger answers nothing active. Nothing reads
      // `state=done` any more: the chip has no finish to narrate.
      answerByState({});
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1700);
      });
      await flush();
    } finally {
      vi.useRealTimers();
    }

    // Nothing of the scan is left in the title row.
    expect(screen.queryByText(/Last scan:/)).toBeNull();
    expect(document.querySelector("[data-scan-scope]")).toBeNull();

    // The counters are printed NOWHERE on Library: not in the title row, not in
    // the bar, and there is no panel to open and find them in.
    expect((document.body.textContent ?? "").match(/known/gi) ?? []).toHaveLength(0);
    expect(document.getElementById("active-work-panel")).toBeNull();

    // The chip is the door, and it states rather than narrates.
    const chip = screen.getByRole("link", { name: "No work running" });
    expect(chip.getAttribute("href")).toBe("/review/operations");
  });
});
