// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The queue renders the REAL AssetGrid pinned to `missingOnly`, so this barrel
// mock has to carry every name that grid's import graph reaches (the same
// factory AssetGrid.test.tsx uses) plus App's own imports: health, counts,
// `/me`, projects and the session calls. A fixed object is what keeps the
// assertions below reading a mock instead of the network.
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

// An editor's Review entry resolves to the bundle queue, so `useBundleDetect`
// arms on entry. The report is empty on purpose: this file asserts the missing
// queue only, and no assertion may shift because a neighbour fetched.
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
  createBundles: vi.fn(),
  setBundleDismissed: vi.fn(),
}));

// The shell's active-work read is three `GET /operations` calls at every App
// mount (via `ui/operations/useActiveWork`). An empty ledger keeps the network
// out of this file without stubbing the module's other exports, which the
// operations queue imports at module scope.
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

// The queue's hook imports its pair from the DOMAIN module, while the card's
// Re-scan reaches the same routes through the barrel above. Both are stubbed:
// they are two mock instances for one pair of endpoints.
vi.mock("../lib/api/settings", () => ({
  getImportRuns: vi.fn(async () => ({ runs: [], total: 0, limit: 1, offset: 0 })),
  getImportRun: vi.fn(),
  getLibraryScanStatus: vi.fn(),
  startLibraryScan: vi.fn(),
}));

// `loadSettings`/`saveSettings`/`resolveTheme` are the only seams this file
// needs; the real grid also imports `slicerLabelFor`/`engraverLabelFor`, so the
// actual module is spread rather than replaced.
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

// The review entry point is the rail's `Review` link (DestinationNav is real),
// and the tree is a location picker App mounts on `/library*` alone, so the
// stand-in only has to be that node - with one exception: `foldersVersion` is
// echoed as `data-folders-version` so a stale folder tree is observable instead
// of invisible (Mf-9hhd).
vi.mock("./Sidebar", async () => {
  const react = await import("react");
  return {
    default: (props: { foldersVersion?: number }) =>
      react.createElement("aside", {
        "aria-label": "Files",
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
import {
  deleteAsset,
  getAssetCounts,
  getLibraryScanStatus,
  getMe,
  listAssets,
  listCreators,
  listFolders,
  listTags,
  type Asset,
  type Me,
} from "../lib/api";
import {
  getLibraryScanStatus as readQueueScanStatus,
  startLibraryScan as startCardScan,
  type LibraryScanStatus,
} from "../lib/api/settings";
import {
  planOperation,
  submitOperation,
  type Operation,
  type OperationPlan,
} from "../lib/api/operations";
import { storeToken, type Role } from "../lib/auth";
import { ESTIMATED_ROW_HEIGHT, GRID_GAP_PX, colsForWidth } from "../lib/virtualGrid";
import { describeQueueCount } from "./review/useReviewCounts";

const getAssetCountsMock = vi.mocked(getAssetCounts);
const getMeMock = vi.mocked(getMe);
const listAssetsMock = vi.mocked(listAssets);
const listTagsMock = vi.mocked(listTags);
const listCreatorsMock = vi.mocked(listCreators);
const listFoldersMock = vi.mocked(listFolders);
const deleteAssetMock = vi.mocked(deleteAsset);
// The queue's own status read (domain module)...
const getQueueStatusMock = vi.mocked(readQueueScanStatus);
const planOperationMock = vi.mocked(planOperation);
const submitScanMock = vi.mocked(submitOperation);
// ...and the card's Re-scan pair (barrel).
const getCardScanStatusMock = vi.mocked(getLibraryScanStatus);
const startCardScanMock = vi.mocked(startCardScan);

/** The ledger's answer to `useActiveWork` and to every door's in-flight lookup.
 *  Mutable because the shell only learns a scan is walking once one is
 *  submitted. */
let ledgerRows: Operation[] = [];

/** The plan the server issues for a whole-library scan: one step, no counts. */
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
function scanRow(): Operation {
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
  };
}

/** Press the queue's scan door and confirm the review it shows. */
async function startScanFromQueue(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Rescan storage folder" }));
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Scan the whole library" }));
  await flush();
}

/** One flagged row: the file is gone but the library entry still points at it. */
const missingAsset: Asset = {
  id: "asset-missing",
  name: "Lost bracket",
  filename: "lost-bracket.stl",
  mime: "model/stl",
  size: 2048,
  tags: [],
  url: "/api/assets/asset-missing/file",
  thumb_url: null,
  supporting_file_count: 0,
  missing_since: "2026-10-27T11:31:34+00:00",
};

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

/** Puts the address bar at `path` without a navigation, the way a deep link
 *  arrives: the URL is the app's only navigation state. */
function startAt(path: string): void {
  window.history.replaceState(null, "", path);
}

function pathname(): string {
  return window.location.pathname;
}

/** The Review entry exists only once `/me` answers, so this waits for the role. */
async function renderApp(): Promise<void> {
  render(<App />);
  await screen.findByRole("link", { name: "Review" });
}

/** The rail's Review destination: the app's one entry point into the queues. */
function reviewLink(): HTMLElement {
  return screen.getByRole("link", { name: "Review" });
}

function missingTab(): HTMLElement {
  return screen.getByRole("tab", { name: /^Missing files/ });
}

/**
 * Opening the missing queue is two steps now: the rail's Review link, which
 * lands on the URL's queue (`/review/bundles` for an editor,
 * `/review/imports` for a viewer), then the Missing files tab - a real
 * navigation to `/review/missing`, which is what arms the queue's hook.
 */
async function openQueue(): Promise<void> {
  fireEvent.click(reviewLink());
  fireEvent.click(await screen.findByRole("tab", { name: /^Missing files/ }));
  await screen.findByRole("heading", { name: /^Missing files/ });
}

/** The queue's entry status read lands after the heading, so wait for it. */
async function queueReady(): Promise<void> {
  await waitFor(() => expect(getQueueStatusMock).toHaveBeenCalledTimes(1));
}

function badge(): HTMLElement {
  // The tab carries the wording and the count; `title` lives on the tab itself.
  return screen.getByTestId("review-count-missing");
}

function badgeText(): string {
  // The tab's text also carries its label, so read only the count span.
  return badge().querySelector(".sidebar-count")?.textContent ?? "";
}

function headerCount(): HTMLElement {
  const element = document.querySelector(".review-queue-count");
  if (!element) throw new Error("No queue count in the header");
  return element as HTMLElement;
}

/** `listAssets` calls that were issued with the missing pin. */
function pinnedCalls() {
  return listAssetsMock.mock.calls.filter(([params]) => params?.missing === true);
}

/** The argument of the last pinned `listAssets` call. */
function lastPinnedParams() {
  const calls = pinnedCalls();
  return calls[calls.length - 1]?.[0];
}

function cardFor(assetId: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(`[data-asset-id="${assetId}"]`);
  if (!card) throw new Error(`card ${assetId} is not rendered`);
  return card;
}

async function findCard(assetId: string): Promise<HTMLElement> {
  return waitFor(() => cardFor(assetId));
}

/**
 * Opens a card's kebab and returns the menu. The menu is portalled to
 * `document.body`, so it is never inside the card and must be queried at
 * screen scope.
 */
function openCardMenu(card: HTMLElement): HTMLElement {
  fireEvent.click(within(card).getByRole("button", { name: "More actions" }));
  return screen.getByRole("menu");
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

/** Flushes the grid's rAF-throttled recompute and the React work it schedules. */
async function flushFrame(): Promise<void> {
  await act(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
}

/** jsdom has no layout: supply the DOMRect-shaped value the offset math reads. */
function rectOf(top: number, height: number): DOMRect {
  return {
    top,
    bottom: top + height,
    height,
    left: 0,
    right: 0,
    width: 0,
    x: 0,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

function mainElement(): HTMLElement {
  const main = document.querySelector<HTMLElement>("main");
  if (!main) throw new Error("App rendered no <main>");
  return main;
}

/**
 * Gives jsdom the two numbers a browser would provide for `<main>`: a 768px
 * viewport and a scroll position, then makes the grid wrapper's rect track it.
 */
function armVirtualiser(main: HTMLElement): void {
  Object.defineProperty(main, "clientHeight", { value: 768, configurable: true });
  vi.spyOn(main, "getBoundingClientRect").mockReturnValue(rectOf(0, 768));
  const wrap = document.querySelector<HTMLElement>("[data-virtual-grid]");
  if (!wrap) throw new Error("virtual grid wrapper not rendered");
  vi.spyOn(wrap, "getBoundingClientRect").mockImplementation(() => rectOf(-main.scrollTop, 0));
}

function mountedRowIndexes(): number[] {
  return Array.from(document.querySelectorAll("[data-row-index]")).map(element =>
    Number(element.getAttribute("data-row-index")),
  );
}

beforeEach(() => {
  installMemoryStorage();
  // The URL is the shell's only navigation state, so every test starts from the
  // Library destination it would have loaded from a cold start.
  startAt("/library");
  storeToken("access-token");

  getMeMock.mockReset();
  getMeMock.mockResolvedValue(me("editor"));

  // The whole-library counts: one read on app load, refetched only when a
  // change signal bumps `assetsVersion`/`folderVersion`/`countsVersion`.
  getAssetCountsMock.mockReset();
  getAssetCountsMock.mockResolvedValue({ total: 9, unfiled: 0, missing: 1 });

  // The library grid lists the unfiled library at app load (no pin); the queue
  // lists the pinned set. Both read the same mock, so the pin is what decides.
  listAssetsMock.mockReset();
  listAssetsMock.mockImplementation(async params => ({
    items: params?.missing === true ? [missingAsset] : [],
    hasMore: false,
  }));
  listTagsMock.mockReset();
  listTagsMock.mockResolvedValue([]);
  listCreatorsMock.mockReset();
  listCreatorsMock.mockResolvedValue([]);
  listFoldersMock.mockReset();
  listFoldersMock.mockResolvedValue([]);

  deleteAssetMock.mockReset();
  deleteAssetMock.mockResolvedValue({ ok: true, trash_path: ".trash/asset-missing", files: 0, bytes: 0 });

  getQueueStatusMock.mockReset();
  getQueueStatusMock.mockResolvedValue(makeStatus());
  planOperationMock.mockReset();
  planOperationMock.mockResolvedValue(scanPlan());
  submitScanMock.mockReset();
  submitScanMock.mockResolvedValue(scanRow());
  ledgerRows = [];
  operationsApi.listOperations.mockImplementation(async () => ledgerRows);
  // The poll's read. A `running` row keeps `isTerminal` false, so the queue's
  // poll never reports the completion itself: the scan finishes through
  // `getLibraryScanStatus`, and a terminal row here would announce it twice.
  operationsApi.getOperation.mockReset();
  operationsApi.getOperation.mockResolvedValue(scanRow());

  getCardScanStatusMock.mockReset();
  getCardScanStatusMock.mockResolvedValue(makeStatus());
  startCardScanMock.mockReset();
  startCardScanMock.mockResolvedValue(makeStatus({ running: true, finished_at: null }));
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  startAt("/");
});

describe("App missing queue entry policy and pin (Mf-1tx3)", () => {
  it("does not read the scan status or pin the listing before the queue is opened", async () => {
    // DEVIATION from the shell plan, recorded here because this is the pin it
    // proposed to move: the plan wanted "one `getLibraryScanStatus` read at
    // mount". That is NOT what the shell does, and must not be. `useLibraryScan`
    // names "nothing reads the status on app load" as its invariant twice
    // (`Do not paper over it with a load-time status read`), and the accepted
    // boundary is that a reload mid-scan shows a stale tree. The shell reads
    // once per ACTIVATION instead - opening the missing queue, or arming a
    // shell-started scan - so this test keeps its original claim.
    await renderApp();
    await settle(30);

    // The count lives on the queue's own tab, so nothing carries a badge before
    // Review is entered - and the entry is not paid for at app load either.
    expect(screen.queryAllByTestId("review-count-missing")).toHaveLength(0);
    expect(getQueueStatusMock).not.toHaveBeenCalled();
    expect(pinnedCalls()).toHaveLength(0);

    // Entering Review lands on the bundle queue; the missing tab's number comes
    // from the counts read app load already paid for, and an unfailed counts
    // read is a number, not a dash.
    fireEvent.click(reviewLink());
    await waitFor(() => expect(badgeText()).toBe("1"));
    expect(getQueueStatusMock).not.toHaveBeenCalled();
    expect(pinnedCalls()).toHaveLength(0);
  });

  it("opens the queue with exactly one scan-status read and pins the listing", async () => {
    await renderApp();
    await openQueue();
    await queueReady();
    await settle(30);

    expect(getQueueStatusMock).toHaveBeenCalledTimes(1);

    // The library grid already listed WITHOUT the pin at app load, so only the
    // calls issued after the queue opened are expected to carry `missing: true`.
    const pinned = pinnedCalls();
    expect(pinned.length).toBeGreaterThan(0);
    const params = lastPinnedParams();
    expect(params?.missing).toBe(true);
    expect(typeof params?.limit).toBe("number");
    expect(typeof params?.offset).toBe("number");

    // The facets must describe the same pinned set as the listing.
    expect(listTagsMock).toHaveBeenLastCalledWith(expect.objectContaining({ missing: true }));
    expect(listCreatorsMock).toHaveBeenLastCalledWith(expect.objectContaining({ missing: true }));
  });

  it("reads the scan status exactly once under StrictMode", async () => {
    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
    await screen.findByRole("link", { name: "Review" });

    await openQueue();
    await queueReady();
    await settle(30);

    expect(getQueueStatusMock).toHaveBeenCalledTimes(1);
    // No `listAssets` count is asserted on purpose: this test owns the scan
    // status, not the listing. The shared `useAssetList` now does have a
    // StrictMode entry guard - a walked ref keyed on the pile, added by ticket
    // `Mf-m45p` - so a one-list-fetch count here would hold; it is simply the
    // claim `asset-grid/useAssetList.test.tsx` already makes.
  });

  // The old claim here was "a Files/Projects mode switch keeps the queue open
  // without re-reading the status". The mode is deleted, and a destination round
  // trip is not the same shape: leaving Review unmounts the queue and returning
  // is a new ACTIVATION, which re-reads by design (`useLibraryScan` says so:
  // "the queue's re-entry re-read is unchanged"). The row-and-selection claim
  // survives, and the read is pinned per activation instead of per app load.
  it("counts one status read per activation, not per app load, across a destination round trip", async () => {
    await renderApp();
    await openQueue();
    await queueReady();

    // One tab row, rendered inside the destination, and it is the selected one.
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(missingTab().getAttribute("aria-selected")).toBe("true");

    // Leaving for the Library destination unmounts the queue...
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: /^Missing files/ })).toBeNull(),
    );
    expect(pathname()).toBe("/library");
    await settle(30);
    // ...and leaving alone reads nothing: the hook is disabled, not polling.
    expect(getQueueStatusMock).toHaveBeenCalledTimes(1);

    // Coming back is a second activation: exactly one more read, and still one
    // tab row with the missing queue selected.
    fireEvent.click(reviewLink());
    fireEvent.click(await screen.findByRole("tab", { name: /^Missing files/ }));
    await screen.findByRole("heading", { name: /^Missing files/ });
    await waitFor(() => expect(getQueueStatusMock).toHaveBeenCalledTimes(2));
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(missingTab().getAttribute("aria-selected")).toBe("true");
    expect(pathname()).toBe("/review/missing");
  });
});

describe("App missing queue coherence (Mf-1tx3)", () => {
  it("refetches the grid and the counts once when a rescan finishes", async () => {
    getQueueStatusMock
      // Entry read: a finished scan, so nothing is polling yet.
      .mockResolvedValueOnce(makeStatus({ finished_at: 100, missing: 1 }))
      // The one poll after Rescan: the scan finished.
      .mockResolvedValue(makeStatus({ finished_at: 200, missing: 1 }));

    await renderApp();
    await openQueue();
    await queueReady();
    await waitFor(() => expect(badgeText()).toBe("1"));
    await waitFor(() => expect(pinnedCalls().length).toBe(1));

    const pinnedBefore = pinnedCalls().length;
    expect(getAssetCountsMock).toHaveBeenCalledTimes(1);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await startScanFromQueue();
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "library-scan",
        target: "",
        params: {},
      });
      expect(submitScanMock).toHaveBeenCalledTimes(1);
      // The POST landed and the hook poll is armed; advance past POLL_MS.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      await flush();
    } finally {
      vi.useRealTimers();
    }

    // The scan finishing bumps BOTH change signals (assets and folders) in one
    // commit, so App's counts effect runs once: the app-load read plus exactly
    // one post-scan read, and the pinned grid is re-issued exactly once.
    await waitFor(() => expect(getAssetCountsMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(pinnedCalls().length).toBe(pinnedBefore + 1));
    expect(lastPinnedParams()?.missing).toBe(true);
    // Exactly two reads, on purpose: the panel's Rescan now goes through
    // `scanFromShell` (arm, then run) - the arm changes nothing because the
    // queue already had this hook enabled - so the reads are the entry read and
    // the one poll the fake timers drove. The POST's own answer is not a read.
    expect(getQueueStatusMock).toHaveBeenCalledTimes(2);

    await settle(30);
    expect(getAssetCountsMock).toHaveBeenCalledTimes(2);
    expect(pinnedCalls().length).toBe(pinnedBefore + 1);
  });

  it("refreshes the folder tree when a scan started from the queue finishes while the operator is on the library view (Mf-9hhd)", async () => {
    getQueueStatusMock
      // Entry read: an EARLIER scan had already finished, so nothing polls yet.
      .mockResolvedValueOnce(makeStatus({ finished_at: 100, missing: 1 }))
      // The read the submitted row triggers: the NEW scan is walking.
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null, missing: 1 }))
      // The poll after it: the scan finished and registered 3 files, so it
      // created folders as well as assets.
      .mockResolvedValue(makeStatus({ finished_at: 200, registered: 3, missing: 1 }));

    await renderApp();

    // The tree is a location picker: App mounts the stand-in only on
    // `/library*`, so the pre-scan probe happens here, at the Library
    // destination every test starts on. It echoes the folder-tree version App
    // passes it, so a stale tree is observable, and "0" proves the harness
    // reads the live prop rather than a constant.
    const sidebar = () => document.querySelector('aside[aria-label="Files"]') as HTMLElement;
    expect(sidebar()).toBeTruthy();
    expect(sidebar().getAttribute("data-folders-version")).toBe("0");

    await openQueue();
    await queueReady();
    await waitFor(() => expect(badgeText()).toBe("1"));

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      // The queue's own panel surface: the submitted row lands on the ledger,
      // which is what keeps the shell's one poller alive after the queue
      // unmounts. (Before the fix the queue called its own `run()` and the tree
      // stayed stale - what this test reproduced as `expected '0' to be '1'`.)
      submitScanMock.mockImplementation(async () => {
        ledgerRows = [scanRow()];
        return scanRow();
      });
      await startScanFromQueue();
      expect(submitScanMock).toHaveBeenCalledTimes(1);

      // Leave the review destination for the library view while the scan walks:
      // the rail's Library link is the address of that destination, and re-
      // mounting the tree is what makes its staleness observable at all.
      fireEvent.click(screen.getByRole("link", { name: "Library" }));
      await flush();
      expect(screen.queryByRole("heading", { name: /^Missing files/ })).toBeNull();
      expect(pathname()).toBe("/library");
      expect(sidebar().getAttribute("data-folders-version")).toBe("0");

      // One poll interval passes with the queue closed. `enabled` is the only
      // thing that keeps that timer alive.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      await flush();
    } finally {
      vi.useRealTimers();
    }

    // The discriminator: the tree may not stay stale. "1" is also an
    // exactly-once claim - a double announcement would make it "2".
    expect(sidebar().getAttribute("data-folders-version")).toBe("1");

    // Status reads: the queue's entry read, the read the submit triggered and
    // the one poll that observed the finish - the last two while nothing but
    // the shell was mounted.
    const readsAfterFinish = getQueueStatusMock.mock.calls.length;
    expect(readsAfterFinish).toBe(3);

    // Both change signals bump in ONE commit, so the counts are refetched once
    // after the app-load read rather than once per signal.
    expect(getAssetCountsMock).toHaveBeenCalledTimes(2);
  });

  it("refreshes the folder tree exactly once when a per-card Re-scan settles (Mf-9hhd)", async () => {
    // The card's Re-scan starts and polls its own scan pair through the barrel;
    // the queue's `useLibraryScan` never sees it and so announces nothing. The
    // tree bump has to ride the card path's own settle, and only once.
    getQueueStatusMock.mockResolvedValue(makeStatus({ finished_at: 100, failed: 0, missing: 1 }));
    listAssetsMock.mockImplementation(async params => ({
      items: params?.missing === true ? [missingAsset] : [],
      hasMore: false,
    }));
    getAssetCountsMock.mockResolvedValue({ total: 9, unfiled: 0, missing: 1 });
    startCardScanMock.mockResolvedValue(makeStatus({ running: true, finished_at: null }));
    getCardScanStatusMock.mockResolvedValue(makeStatus({ finished_at: 200, missing: 1 }));

    await renderApp();

    // As above: the tree is mounted on `/library*` only, so the live-prop probe
    // happens at the destination every test starts on.
    const sidebar = () => document.querySelector('aside[aria-label="Files"]') as HTMLElement;
    expect(sidebar()).toBeTruthy();
    expect(sidebar().getAttribute("data-folders-version")).toBe("0");

    await openQueue();
    await queueReady();
    await waitFor(() => expect(badgeText()).toBe("1"));

    const card = await findCard(missingAsset.id);
    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Re-scan" }));

    // The settle refetches the grid and bumps the tree in the same turn, so the
    // second pinned listing is the in-destination signal that the settle landed.
    await waitFor(() => expect(pinnedCalls().length).toBeGreaterThan(1));

    // Nothing keeps bumping it afterwards: the card's poll loop is finished.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      await flush();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
      });
      await flush();
    } finally {
      vi.useRealTimers();
    }

    // The tree is mounted only at the Library destination, and the version
    // lives in App, so leaving the queue reveals exactly what the settle left
    // behind: "1". An exactly-once claim - a second bump would make it "2".
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await waitFor(() => expect(pathname()).toBe("/library"));
    expect(sidebar()).toBeTruthy();
    expect(sidebar().getAttribute("data-folders-version")).toBe("1");
  });

  it("drops the badge and the header by one after a Forget", async () => {
    getAssetCountsMock
      .mockResolvedValueOnce({ total: 9, unfiled: 0, missing: 1 })
      .mockResolvedValue({ total: 9, unfiled: 0, missing: 0 });

    await renderApp();
    await openQueue();
    await queueReady();
    await waitFor(() => expect(badgeText()).toBe("1"));

    const card = await findCard(missingAsset.id);
    // `missing_since` is a danger Badge: the word "Missing" with the full
    // "Missing since …" line as its accessible name.
    expect(within(card).getByText("Missing")).toBeTruthy();
    expect(within(card).getByLabelText(/^Missing since /)).toBeTruthy();

    // Forget entry is the missing card's delete: the same typed confirmation
    // the server demands (`confirm_name`).
    fireEvent.click(
      within(openCardMenu(card)).getByRole("menuitem", { name: "Forget entry" }),
    );
    const dialog = within(screen.getByRole("dialog", { name: /^Forget/ }));
    const confirm = dialog.getByRole("button", { name: "Forget entry" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(dialog.getByLabelText("Type the file name to confirm"), {
      target: { value: missingAsset.filename },
    });
    fireEvent.click(confirm);

    await waitFor(() => expect(deleteAssetMock).toHaveBeenCalledTimes(1));
    expect(deleteAssetMock).toHaveBeenCalledWith(missingAsset.id, missingAsset.filename);

    // One delete = one refetch of the counts: the app-load read plus this one.
    await waitFor(() => expect(getAssetCountsMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(badgeText()).toBe("0"));
    expect(headerCount().textContent).toBe("0");
    expect(getAssetCountsMock).toHaveBeenCalledTimes(2);
  });

  it("takes a reappeared file out of the queue and off the badge", async () => {
    // The API half of this proof is `test_a_cleared_flag_leaves_the_list` in
    // curiarium/api/tests/test_asset_missing_filter.py: a cleared flag drops the
    // row from `GET /assets?missing=true`. This half proves the queue follows it.
    let pinnedReads = 0;
    listAssetsMock.mockImplementation(async params => {
      if (params?.missing !== true) return { items: [], hasMore: false };
      pinnedReads += 1;
      return { items: pinnedReads === 1 ? [missingAsset] : [], hasMore: false };
    });
    getAssetCountsMock
      .mockResolvedValueOnce({ total: 9, unfiled: 0, missing: 1 })
      .mockResolvedValue({ total: 9, unfiled: 0, missing: 0 });
    startCardScanMock.mockResolvedValue(makeStatus({ running: true, finished_at: null }));
    getCardScanStatusMock.mockResolvedValue(makeStatus({ finished_at: 200, missing: 0 }));

    await renderApp();
    await openQueue();
    await queueReady();
    await waitFor(() => expect(badgeText()).toBe("1"));

    const card = await findCard(missingAsset.id);
    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Re-scan" }));

    await waitFor(() => expect(startCardScanMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(document.querySelector(`[data-asset-id="${missingAsset.id}"]`)).toBeNull(),
    );
    await waitFor(() => expect(badgeText()).toBe("0"));
    expect(headerCount().textContent).toBe("0");
    // The queue never left its pin to notice the file was back.
    expect(lastPinnedParams()?.missing).toBe(true);
  });

  it("never calls a failed scan a clean disk", async () => {
    getQueueStatusMock.mockResolvedValue(
      makeStatus({
        running: false,
        finished_at: 100,
        registered: 0,
        known: 0,
        ignored: 0,
        missing: 0,
        failed: 2,
        errors: ["a.stl: boom", "b.stl: boom"],
      }),
    );
    getAssetCountsMock.mockResolvedValue({ total: 9, unfiled: 0, missing: 0 });
    listAssetsMock.mockImplementation(async () => ({ items: [], hasMore: false }));

    await renderApp();
    await openQueue();
    await queueReady();

    // The headline honesty assertion of this slice: an empty queue after a
    // failed scan is "we could not check", never "the disk is clean".
    expect(await screen.findByText("2 files failed")).toBeTruthy();
    expect(screen.getByText("a.stl: boom")).toBeTruthy();
    expect(screen.getByText(/could not check every file/)).toBeTruthy();

    const block = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-missing-empty="failed"]');
      if (!found) throw new Error("the failed empty-state is not rendered");
      return found;
    });
    expect(block.textContent).toMatch(/did not finish/);
    expect(block.textContent).toMatch(/may not be listed yet/);
    expect(document.body.textContent).not.toMatch(/is on disk/);
    expect(document.body.textContent).not.toMatch(/Every file an asset points at/);
  });

  it("does not call a failed card Re-scan a clean disk", async () => {
    // The queue's own entry read is clean; the card's Re-scan cannot check
    // every file, so the previous all-clear must not survive it.
    getQueueStatusMock.mockResolvedValue(makeStatus({ finished_at: 100, failed: 0, missing: 1 }));
    let pinnedReads = 0;
    listAssetsMock.mockImplementation(async params => {
      if (params?.missing !== true) return { items: [], hasMore: false };
      pinnedReads += 1;
      // The file came back, so the refresh after the scan returns no rows.
      return { items: pinnedReads === 1 ? [missingAsset] : [], hasMore: false };
    });
    getAssetCountsMock
      .mockResolvedValueOnce({ total: 9, unfiled: 0, missing: 1 })
      .mockResolvedValue({ total: 9, unfiled: 0, missing: 0 });
    startCardScanMock.mockResolvedValue(makeStatus({ running: true, finished_at: null }));
    getCardScanStatusMock.mockResolvedValue(
      makeStatus({
        finished_at: 200,
        missing: 0,
        failed: 2,
        errors: ["a.stl: boom", "b.stl: boom"],
      }),
    );

    await renderApp();
    await openQueue();
    await queueReady();
    await waitFor(() => expect(badgeText()).toBe("1"));

    const card = await findCard(missingAsset.id);
    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Re-scan" }));

    await waitFor(() =>
      expect(document.querySelector(`[data-asset-id="${missingAsset.id}"]`)).toBeNull(),
    );

    const block = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-missing-empty="failed"]');
      if (!found) throw new Error("the failed empty-state is not rendered");
      return found;
    });
    expect(block.textContent).toMatch(/did not finish/);
    expect(document.body.textContent).not.toMatch(/is on disk/);
    expect(document.body.textContent).not.toMatch(/Every file an asset points at/);
    expect(document.body.textContent).not.toMatch(/every check passed/);
    expect(document.body.textContent).toMatch(/could not check every file/);
  });

  it("does not call a card scan clean while it has not finished", async () => {
    getQueueStatusMock.mockResolvedValue(makeStatus({ finished_at: 100, failed: 0, missing: 1 }));
    let pinnedReads = 0;
    listAssetsMock.mockImplementation(async params => {
      if (params?.missing !== true) return { items: [], hasMore: false };
      pinnedReads += 1;
      return { items: pinnedReads === 1 ? [missingAsset] : [], hasMore: false };
    });
    getAssetCountsMock
      .mockResolvedValueOnce({ total: 9, unfiled: 0, missing: 1 })
      .mockResolvedValue({ total: 9, unfiled: 0, missing: 0 });
    startCardScanMock.mockResolvedValue(makeStatus({ running: true, finished_at: null }));
    getCardScanStatusMock
      // The card's first read: still walking, so its loop parks in the sleep.
      .mockResolvedValueOnce(makeStatus({ running: true, finished_at: null }))
      // The next read: the scan stopped but never recorded a finish.
      .mockResolvedValue(makeStatus({ running: false, finished_at: null, failed: 0 }));

    await renderApp();
    await openQueue();
    await queueReady();
    await waitFor(() => expect(badgeText()).toBe("1"));

    const card = await findCard(missingAsset.id);

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Re-scan" }));
      await flush();

      // A scan that has not finished is `unknown`: the clean entry read is stale.
      expect(document.body.textContent).not.toMatch(/every check passed/);
      expect(document.body.textContent).toMatch(/No completed scan is known/);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });
      await flush();
    } finally {
      vi.useRealTimers();
    }

    // No `finished_at` is no completed scan at all, so the empty queue stays
    // unknown rather than becoming the clean entry read again.
    const block = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-missing-empty="unknown"]');
      if (!found) throw new Error("the unknown empty-state is not rendered");
      return found;
    });
    expect(block.textContent).toMatch(/Nothing is flagged as missing yet/);
    expect(document.body.textContent).not.toMatch(/every check passed/);
    expect(document.body.textContent).not.toMatch(/is on disk/);
  });

  it("does not call a folder-scoped card Re-scan clean, but still clears a failed verdict", async () => {
    // The anti-over-correction guard: a card Re-scan that failed nothing must
    // clear the queue's previous "could not check" verdict. A card's file sits
    // in a folder, so the run it starts is FOLDER-scoped: it clears the verdict
    // without claiming the whole library was checked.
    getQueueStatusMock.mockResolvedValue(makeStatus({ finished_at: 100, failed: 2, missing: 1 }));
    listAssetsMock.mockImplementation(async params => ({
      items: params?.missing === true ? [missingAsset] : [],
      hasMore: false,
    }));
    getAssetCountsMock.mockResolvedValue({ total: 9, unfiled: 0, missing: 1 });
    startCardScanMock.mockResolvedValue(makeStatus({ running: true, finished_at: null }));
    getCardScanStatusMock.mockResolvedValue(
      makeStatus({
        finished_at: 200,
        failed: 0,
        missing: 1,
        scope: "import/2-color_standing_cat_62536",
      }),
    );

    await renderApp();
    await openQueue();
    await queueReady();
    await waitFor(() => expect(badgeText()).toBe("1"));
    expect(await screen.findByText(/could not check every file/)).toBeTruthy();

    const card = await findCard(missingAsset.id);
    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Re-scan" }));

    // The header names the folder the run walked, so it does not present the
    // scoped counters as a whole-library all-clear.
    await waitFor(() =>
      expect(document.body.textContent).toMatch(/which walked import\/2-color_standing_cat_62536/),
    );
    // The failed verdict is cleared...
    expect(document.body.textContent).not.toMatch(/could not check every file/);
    // ...without claiming every check passed.
    expect(document.body.textContent).not.toMatch(/every check passed/);
    // The file is still missing, so the row remains and no empty state appears.
    expect(document.querySelector(`[data-asset-id="${missingAsset.id}"]`)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Every file an asset points at is on disk/);
  });
});

describe("App missing queue counts and coordinator (Mf-1tx3)", () => {
  it("reads the missing count from one fetch into both the badge and the header", async () => {
    getAssetCountsMock.mockResolvedValue({ total: 40, unfiled: 3, missing: 12 });

    await renderApp();
    await openQueue();
    await queueReady();

    await waitFor(() => expect(badgeText()).toBe("12"));
    expect(headerCount().textContent).toBe("12");
    // One wording feeds both surfaces, so the same number cannot be described
    // two ways.
    expect(badge().getAttribute("title")).toBe(describeQueueCount("missing", 12));
    expect(headerCount().getAttribute("title")).toBe(describeQueueCount("missing", 12));
    // Opening the queue costs no extra counts read.
    expect(getAssetCountsMock).toHaveBeenCalledTimes(1);
  });

  it("dashes the count and says Count unavailable when the counts fetch failed", async () => {
    // App logs a non-auth counts failure on the console; that noise is not an
    // assertion.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    getAssetCountsMock.mockRejectedValue(new Error("counts are down"));

    try {
      await renderApp();
      await openQueue();
      await queueReady();

      expect(badgeText()).toBe("\u2013");
      expect(badge().getAttribute("title")).toBe("Count unavailable");
      expect(headerCount().textContent).toBe("\u2013");
      expect(headerCount().getAttribute("title")).toBe("Count unavailable");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("reads a known zero as an empty queue, not an unknown", async () => {
    getAssetCountsMock.mockResolvedValue({ total: 4, unfiled: 0, missing: 0 });
    listAssetsMock.mockImplementation(async () => ({ items: [], hasMore: false }));

    await renderApp();
    await openQueue();
    await queueReady();

    await waitFor(() => expect(badgeText()).toBe("0"));
    expect(badge().getAttribute("title")).toBe("0 missing files awaiting a decision");
    expect(headerCount().textContent).toBe("0");
  });

  it("renders an empty all-clear only when the scan is clean", async () => {
    getAssetCountsMock.mockResolvedValue({ total: 4, unfiled: 0, missing: 0 });
    getQueueStatusMock.mockResolvedValue(makeStatus({ finished_at: 100, missing: 0, failed: 0 }));
    listAssetsMock.mockImplementation(async () => ({ items: [], hasMore: false }));

    await renderApp();
    await openQueue();
    await queueReady();

    expect(await screen.findByText("Every file an asset points at is on disk.")).toBeTruthy();
    expect(document.querySelector('[data-missing-empty="clean"]')).toBeTruthy();
  });

  it("stays flag-truth when no completed scan is known", async () => {
    getAssetCountsMock.mockResolvedValue({ total: 4, unfiled: 0, missing: 0 });
    getQueueStatusMock.mockResolvedValue(makeStatus({ finished_at: null, missing: 0 }));
    listAssetsMock.mockImplementation(async () => ({ items: [], hasMore: false }));

    await renderApp();
    await openQueue();
    await queueReady();

    const block = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-missing-empty="unknown"]');
      if (!found) throw new Error("the unknown empty-state is not rendered");
      return found;
    });
    expect(block.textContent).toMatch(/Nothing is flagged as missing yet/);
    // No completed scan is not evidence that nothing is missing.
    expect(document.body.textContent).not.toMatch(/is on disk/);
  });
});

describe("App missing queue roles (Mf-1tx3)", () => {
  it("gives an editor the rescan, Re-scan and Forget", async () => {
    getMeMock.mockResolvedValue(me("editor"));

    await renderApp();
    await openQueue();
    await queueReady();

    const card = await findCard(missingAsset.id);
    expect(screen.getByRole("button", { name: "Rescan storage folder" })).toBeTruthy();

    const menu = openCardMenu(card);
    expect(within(menu).getByRole("menuitem", { name: "Re-scan" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Forget entry" })).toBeTruthy();
  });

  // The contributor is the role this ticket moved the scan down to: the two scan
  // surfaces are CONTRIBUTE, so they are here, while the WRITE repairs are not.
  it("gives a contributor both scan surfaces and no Forget", async () => {
    getMeMock.mockResolvedValue(me("contributor"));

    await renderApp();
    await openQueue();
    await queueReady();

    const card = await findCard(missingAsset.id);
    expect(screen.getByRole("button", { name: "Rescan storage folder" })).toBeTruthy();

    const menu = openCardMenu(card);
    expect(within(menu).getByRole("menuitem", { name: "Re-scan" })).toBeTruthy();
    // Forget entry is the missing card's delete, and that stays WRITE.
    expect(within(menu).queryByRole("menuitem", { name: "Forget entry" })).toBeNull();
  });

  it("gives a viewer the queue, the banner and no write control at all", async () => {
    getMeMock.mockResolvedValue(me("viewer"));

    await renderApp();

    // A viewer has no bundle tab, so their Review entry resolves to the first
    // queue they may see - imports. The missing queue is one tab away.
    fireEvent.click(reviewLink());
    await waitFor(() => expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-imports"));
    fireEvent.click(await screen.findByRole("tab", { name: /^Missing files/ }));
    await screen.findByRole("heading", { name: /^Missing files/ });
    await queueReady();

    // The tab and the queue are READ surfaces: a viewer keeps both.
    expect(missingTab().getAttribute("aria-selected")).toBe("true");
    const card = await findCard(missingAsset.id);
    // `missing_since` is a danger Badge: the word "Missing" with the full
    // "Missing since …" line as its accessible name.
    expect(within(card).getByText("Missing")).toBeTruthy();
    expect(within(card).getByLabelText(/^Missing since /)).toBeTruthy();

    // Absent from the DOM, not disabled: the rescan is the `library-scan`
    // operation row, and the workflow is CONTRIBUTE.
    expect(screen.queryByRole("button", { name: "Rescan storage folder" })).toBeNull();

    const menu = openCardMenu(card);
    expect(within(menu).queryByRole("menuitem", { name: "Re-scan" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Forget entry" })).toBeNull();

    // The scan's operation row is READ, so a viewer still reads the status, once.
    expect(getQueueStatusMock).toHaveBeenCalledTimes(1);
  });
});

describe("App missing queue empty-state scan action (Mf-7mio)", () => {
  // The empty state's action is the same CONTRIBUTE rescan, so the editor default
  // here already covers a role that holds it; the panel's own gate is pinned in
  // MissingFilesReviewView.test.tsx.
  it("offers the scan inside the empty state for a contributor", async () => {
    getAssetCountsMock.mockResolvedValue({ total: 4, unfiled: 0, missing: 0 });
    listAssetsMock.mockImplementation(async () => ({ items: [], hasMore: false }));

    await renderApp();
    await openQueue();
    await queueReady();

    const block = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-missing-empty]");
      if (!found) throw new Error("the empty-state is not rendered");
      return found;
    });

    // One action in the empty state, with the same wording as every other
    // surface, and clicking it runs the queue's own scan.
    const action = within(block).getByRole("button", { name: "Rescan storage folder" });
    expect(block.querySelector('[data-scan-surface="empty"]')).toBeTruthy();
    expect(within(block).getAllByRole("button", { name: "Rescan storage folder" })).toHaveLength(1);

    fireEvent.click(action);
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "library-scan",
        target: "",
        params: {},
      }),
    );
    expect(submitScanMock).not.toHaveBeenCalled();
  });

  it("shows a viewer the empty-state copy and no scan button", async () => {
    getMeMock.mockResolvedValue(me("viewer"));
    getAssetCountsMock.mockResolvedValue({ total: 4, unfiled: 0, missing: 0 });
    listAssetsMock.mockImplementation(async () => ({ items: [], hasMore: false }));

    await renderApp();
    await openQueue();
    await queueReady();

    const block = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-missing-empty]");
      if (!found) throw new Error("the empty-state is not rendered");
      return found;
    });

    expect(block.textContent).toMatch(/No missing files flagged/);
    expect(within(block).queryByRole("button", { name: /rescan storage folder/i })).toBeNull();
    expect(block.querySelector('[data-scan-surface="empty"]')).toBeNull();
    expect(submitScanMock).not.toHaveBeenCalled();
  });
});

describe("App missing queue virtualisation (Mf-d8vc)", () => {
  it("reaches the final rows of a 47-asset missing queue", async () => {
    const missingAssets: Asset[] = Array.from({ length: 47 }, (_, index) => ({
      ...missingAsset,
      id: `missing-${index + 1}`,
      name: `Missing ${index + 1}`,
      filename: `missing-${index + 1}.stl`,
      url: `/api/assets/missing-${index + 1}/file`,
    }));
    listAssetsMock.mockImplementation(async params => ({
      items: params?.missing === true ? missingAssets : [],
      hasMore: false,
    }));
    getAssetCountsMock.mockResolvedValue({ total: 47, unfiled: 0, missing: 47 });

    await renderApp();
    await openQueue();
    expect(await findCard("missing-1")).toBeTruthy();

    const main = mainElement();
    armVirtualiser(main);
    const rowCount = Math.ceil(missingAssets.length / colsForWidth(window.innerWidth));
    // The scroll height the shipped geometry implies: one row height per row
    // plus one gap between neighbours.
    main.scrollTop = rowCount * ESTIMATED_ROW_HEIGHT + (rowCount - 1) * GRID_GAP_PX;
    fireEvent.scroll(main);
    await flushFrame();

    // The queue's grid sits inside <main>, so one document-capture listener
    // sees the scroll of the node the offset math reads fresh: the bottom of
    // the queue is reachable.
    const rows = mountedRowIndexes();
    expect(rows[0]).toBeGreaterThan(0);
    expect(rows[rows.length - 1]).toBe(rowCount - 1);
    expect(document.querySelector('[data-asset-id="missing-47"]')).toBeTruthy();
  });
});
