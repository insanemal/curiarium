// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// App's own imports from the barrel, as a fixed object. `lib/uploadTree` and
// `lib/uploadQueue` reach `createFolder`/`uploadAsset` *through this barrel*, so
// the folder-scan upload path is only exercised if the mocks below carry them.
vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  FORBIDDEN_MESSAGE: "Your role does not allow this action.",
  apiHealth: vi.fn(async () => ({ ok: true, auth_required: true })),
  createFolder: vi.fn(),
  fileUrl: vi.fn((rel: string) => rel),
  getApiBase: vi.fn(() => "http://localhost:8000"),
  getAssetCounts: vi.fn(async () => ({ total: 0, unfiled: 0, missing: 0 })),
  getMe: vi.fn(async () => ({
    id: "u1",
    username: "editor",
    email: null,
    role: "editor",
    disabled: false,
    kind: "local",
  })),
  listProjects: vi.fn(async () => []),
  logout: vi.fn(async () => {}),
  refreshToken: vi.fn(),
  uploadAsset: vi.fn(),
}));

// An editor's Review entry resolves to the bundle queue, so `useBundleDetect`
// arms on entry. The report is empty on purpose: this file asserts imports
// reads only, and no queue assertion may shift because a neighbour fetched.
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

// Domain modules: the real hooks import from these, not the barrel.
vi.mock("../lib/api/settings", () => ({
  // App arms `useMountImport`; the walk is one ledger read.
  getMountImportStatus: vi.fn(),
  // App arms `useLibraryScan`; its pair comes from this domain module.
  getLibraryScanStatus: vi.fn(),
  startLibraryScan: vi.fn(),
}));

// The shell's active-work chip issues three `GET /operations?state=` reads at
// every app mount. An empty ledger keeps the chip hidden and the network out of
// this file, and leaves the queue's own reads untouched (`useOperationsQueue`
// is never armed here).
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  listOperations: vi.fn(async () => []),
}));

// `useFolderScan` imports `createFolder` from the domain module (the root folder
// it creates before uploading); the barrel's copy above creates nested ones.
vi.mock("../lib/api/folders", () => ({
  createFolder: vi.fn(),
}));

// The bar's theme picker reads the real `THEME_OPTIONS`, so only the three
// storage/theme functions are replaced.
vi.mock("../lib/settings", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/settings")>()),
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
  resolveTheme: () => "light",
}));

// The rail's location picker (`/library*` only). Every prop App passes is
// accepted and ignored; the folder version stays an observable, because it is
// what the two change signals a folder-scan upload fires are read through. The
// landmark is `Main` now - the `Destinations` nav beside it is the real one.
vi.mock("./Sidebar", async () => {
  const react = await import("react");
  return {
    default: ({ foldersVersion }: { foldersVersion?: number }) =>
      react.createElement("aside", {
        "aria-label": "Main",
        "data-testid": "files-sidebar",
        "data-folders-version": String(foldersVersion ?? 0),
      }),
  };
});

vi.mock("./ProjectView", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", null, "Project view") };
});

// `assetsVersion` is App's "assets changed" generation; the upload must bump it.
// `folderId` is the Library scope the URL names, which is where a folder-scan
// upload lands: the grid is the destination's, so it carries the id.
vi.mock("./asset-grid/AssetGrid", async () => {
  const react = await import("react");
  return {
    default: ({ assetsVersion, folderId }: { assetsVersion?: number; folderId?: string | null }) =>
      react.createElement(
        "div",
        {
          "data-testid": "asset-grid",
          "data-assets-version": String(assetsVersion ?? 0),
          "data-folder-id": folderId ?? "",
        },
        "Asset grid",
      ),
  };
});
vi.mock("./settings/Settings", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", null, "Settings view") };
});
vi.mock("./AuditLog", () => ({ default: () => null }));
vi.mock("./UploadBar", () => ({ default: () => null }));
vi.mock("./UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./Login", () => ({ default: () => null }));

import App from "./App";
import { createFolder, getMe, uploadAsset } from "../lib/api";
import { createFolder as createRootFolder } from "../lib/api/folders";
import { getMountImportStatus, type MountImportStatus } from "../lib/api/settings";
import { storeToken } from "../lib/auth";
import { describeQueueCount } from "./review/useReviewCounts";

const getMountImportStatusMock = vi.mocked(getMountImportStatus);
const createFolderMock = vi.mocked(createFolder);
const createRootFolderMock = vi.mocked(createRootFolder);
const uploadAssetMock = vi.mocked(uploadAsset);
const getMeMock = vi.mocked(getMe);

function makeStatus(overrides: Partial<MountImportStatus> = {}): MountImportStatus {
  return {
    status: "done",
    running: false,
    outcome: "registered",
    mode: "copy",
    root: "/mnt/models",
    reason: null,
    error: null,
    started_at: 1_700_000_000,
    finished_at: 1_700_000_042,
    registered: 4,
    known: 2,
    ignored: 1,
    failed: 0,
    rejected: 0,
    discovered: 7,
    skipped: 3,
    errors: [],
    ...overrides,
  };
}

const running = makeStatus({
  status: "running",
  running: true,
  outcome: null,
  finished_at: null,
  registered: 2,
  known: 1,
  ignored: 0,
  failed: 0,
  discovered: 4,
  skipped: 1,
});
const finished = makeStatus();

/** A promise whose settlement the test drives, for ordering two responses. */
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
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

function importsTab(): HTMLElement {
  return screen.getByRole("tab", { name: /^Imports running/ });
}

function badgeText(): string {
  // The tab's text also carries its label, so read only the count span.
  const tab = screen.getByTestId("review-count-imports");
  return tab.querySelector(".sidebar-count")?.textContent ?? "";
}

/** The count line at the top of the queue view (Mf-1sfc kept the class name). */
function queueCount(): HTMLElement {
  const element = document.querySelector(".review-queue-count");
  if (!element) throw new Error("No queue count in the queue view");
  return element as HTMLElement;
}

/** The Review destination's rail link. It exists only once `/me` answers, because
 *  the queue it opens is resolved from the role. */
function openReviewLink(): HTMLElement {
  return screen.getByRole("link", { name: "Review" });
}

/** App, rendered at whatever destination the address bar names. */
async function renderApp(): Promise<void> {
  render(<App />);
  await screen.findByRole("link", { name: "Review" });
}

function pathname(): string {
  return window.location.pathname;
}

/** Puts the address bar at `path` without a navigation, the way a deep link
 *  arrives. The URL is the only starting state App has now. */
function startAt(path: string): void {
  window.history.replaceState(null, "", path);
}

/**
 * Opening a queue is two steps now: the rail's Review link, which lands on the
 * resolved queue (bundles for this file's editor), then the tab for the queue
 * under test - a tab is a NAVIGATION, so it writes `/review/imports` into the
 * address bar. A viewer's entry already resolves to imports, so clicking its own
 * tab is a no-op re-selection rather than a second fetch.
 */
async function openImportsQueue(): Promise<void> {
  fireEvent.click(openReviewLink());
  fireEvent.click(await screen.findByRole("tab", { name: /^Imports running/ }));
  await screen.findByRole("heading", { name: "Imports running" });
}

beforeEach(() => {
  installMemoryStorage();
  storeToken("access-token");
  // Every test starts at a real destination: the address bar is the only place
  // the shell keeps "where am I".
  startAt("/library");
  getMeMock.mockReset();
  getMeMock.mockResolvedValue({
    id: "u1",
    username: "editor",
    email: null,
    role: "editor",
    disabled: false,
    kind: "local",
  });
  getMountImportStatusMock.mockReset();
  getMountImportStatusMock.mockResolvedValue(running);
  createFolderMock.mockReset();
  createFolderMock.mockResolvedValue({ id: "folder-nested", name: "nested", tags: [] });
  createRootFolderMock.mockReset();
  createRootFolderMock.mockResolvedValue({ id: "folder-workshop", name: "Workshop", tags: [] });
  uploadAssetMock.mockReset();
  uploadAssetMock.mockResolvedValue({ id: "asset-1" });
});

afterEach(() => {
  cleanup();
  startAt("/");
});

/** Resolves after real timers have had a chance to fire anything they hold. */
function settle(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

describe("App imports destination (AC-7)", () => {
  it("renders one tablist across a destination round trip, and /review/imports selects Imports", async () => {
    // The deep link first: `/review/imports` is not the editor's default queue,
    // so nothing but the address can explain the selection and the panel.
    startAt("/review/imports");
    await renderApp();

    expect(await screen.findByRole("heading", { name: "Imports running" })).toBeTruthy();
    // One entry point, not one per rail: the tab row is rendered inside the
    // destination, so there is exactly one tablist and exactly one tab.
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(screen.getAllByRole("tab", { name: /^Imports running/ })).toHaveLength(1);
    expect(importsTab().getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-imports");
    expect(pathname()).toBe("/review/imports");

    // Now leave the destination entirely. Nothing of Review is mounted there, so
    // a second tablist cannot even exist...
    fireEvent.click(screen.getByRole("link", { name: "Projects" }));
    await waitFor(() => expect(pathname()).toBe("/projects"));
    expect(screen.queryAllByRole("tablist")).toHaveLength(0);
    expect(screen.queryByRole("heading", { name: "Imports running" })).toBeNull();

    // ...and come back the way the operator's own history does. The queue was the
    // URL, so the same queue and the same selection are restored. (The rail's
    // Review link is NOT this route: it always names the role's resolved default
    // queue, so it would land on `/review/bundles` - a named boundary of the new
    // shell, not a regression.)
    window.history.back();
    await waitFor(() => expect(pathname()).toBe("/review/imports"));
    expect(await screen.findByRole("heading", { name: "Imports running" })).toBeTruthy();
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(screen.getAllByRole("tab", { name: /^Imports running/ })).toHaveLength(1);
    expect(importsTab().getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-imports");
  });

  it("opens the queue with exactly one entry read per entry, and re-entering re-reads once", async () => {
    startAt("/review/imports");
    await renderApp();
    await screen.findByRole("heading", { name: "Imports running" });

    // One ledger read is the whole record: no detail call follows it, and the
    // queue does not poll while the walk is running.
    expect(getMountImportStatusMock).toHaveBeenCalledTimes(1);

    // The round trip unmounts the queue, and an entry is one read: coming back is
    // a second entry, so exactly one more read - not zero (which would mean a
    // stale row from a component that outlived its destination) and not two.
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await waitFor(() => expect(pathname()).toBe("/library"));
    expect(screen.queryByRole("heading", { name: "Imports running" })).toBeNull();

    window.history.back();
    expect(await screen.findByRole("heading", { name: "Imports running" })).toBeTruthy();
    expect(pathname()).toBe("/review/imports");
    await waitFor(() => expect(getMountImportStatusMock).toHaveBeenCalledTimes(2));
  });

  it("does not fetch before the queue is opened", async () => {
    await renderApp();
    await settle(30);

    // App load reads no ledger row. Entering Review would first land on the
    // bundle queue - that is why this file mocks the bundle report at all - so
    // nothing here has armed the imports queue yet.
    expect(getMountImportStatusMock).not.toHaveBeenCalled();
  });
});

describe("App imports badge (AC-8)", () => {
  it("dashes an unfetched count, then says one while running and zero once the walk finished", async () => {
    await renderApp();

    // The counts live inside Review, so before entry there is no imports tab to
    // carry one - and no badge anywhere else claiming a zero.
    expect(screen.queryAllByTestId("review-count-imports")).toHaveLength(0);

    // Entering Review lands on the bundle queue; the imports tab is rendered but
    // has never fetched, so its count is unknown: a dash, never a zero.
    fireEvent.click(openReviewLink());
    const tab = await screen.findByRole("tab", { name: /^Imports running/ });
    expect(badgeText()).toBe("\u2013");
    expect(tab.getAttribute("title")).toBe("Count unavailable");
    expect(tab.getAttribute("aria-label")).toBe("Imports running: Count unavailable");

    fireEvent.click(tab);
    await screen.findByRole("heading", { name: "Imports running" });
    await waitFor(() => expect(badgeText()).toBe("1"));

    // The walk finishes; the operator's refresh is the next honest read.
    getMountImportStatusMock.mockResolvedValue(finished);
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() => expect(badgeText()).toBe("0"));
  });
});

describe("App imports coordinator (AC-9)", () => {
  it("words the imports tab and the queue's own count line from one count, one fetch", async () => {
    await renderApp();
    await openImportsQueue();

    await waitFor(() => expect(badgeText()).toBe("1"));
    expect(queueCount().textContent).toBe("1");
    // One wording function feeds both surfaces, so they cannot describe the
    // same number two ways.
    expect(queueCount().getAttribute("title")).toBe(describeQueueCount("imports", 1));
    expect(importsTab().getAttribute("title")).toBe(describeQueueCount("imports", 1));
    expect(getMountImportStatusMock).toHaveBeenCalledTimes(1);
  });

  it("fetches the entry read exactly once under StrictMode", async () => {
    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
    await screen.findByRole("link", { name: "Review" });

    await openImportsQueue();

    expect(getMountImportStatusMock).toHaveBeenCalledTimes(1);
  });

  it("never lets a superseded response paint over a newer one", async () => {
    const older = deferred<MountImportStatus>();
    const newer = deferred<MountImportStatus>();
    getMountImportStatusMock.mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);

    await renderApp();
    await openImportsQueue();
    // The entry read is still on the wire; a manual refresh overtakes it.
    await waitFor(() => expect(getMountImportStatusMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(getMountImportStatusMock).toHaveBeenCalledTimes(2));

    await act(async () => {
      newer.resolve(finished);
    });
    await waitFor(() => expect(badgeText()).toBe("0"));

    // The entry response lands last and carries the stale running row.
    await act(async () => {
      older.resolve(running);
    });

    expect(badgeText()).toBe("0");
    expect(screen.getByText("Succeeded")).toBeTruthy();
  });
});

describe("App imports folder scan (AC-4)", () => {
  it("creates the top-level folder, uploads, fires both change signals and lands on it", async () => {
    // Start INSIDE the queue: the arrival at the new folder must be the upload's
    // doing, not the initial state. The upload hands the folder id back to App,
    // which navigates to the folder's own address, so the destination is the
    // observable rather than a mode flag.
    startAt("/review/imports");
    await renderApp();
    await screen.findByRole("heading", { name: "Imports running" });
    // The rail's folder tree belongs to the Library destination, so it is not
    // mounted here at all.
    expect(screen.queryByRole("complementary", { name: "Main" })).toBeNull();

    const input = document.querySelector('input[type="file"]') as HTMLInputElement | null;
    if (!input) throw new Error("No folder-scan file input");
    const file = new File(["stl-bytes"], "part.stl", { type: "model/stl" });
    Object.defineProperty(file, "webkitRelativePath", { value: "Workshop/part.stl" });

    fireEvent.change(input, { target: { files: [file] } });

    // The folder name becomes a top-level folder before the files land in it.
    await waitFor(() =>
      expect(createRootFolderMock).toHaveBeenCalledWith("Workshop", [], undefined),
    );
    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalledTimes(1));
    expect(uploadAssetMock.mock.calls[0][0]).toBe(file);
    expect(uploadAssetMock.mock.calls[0][1]).toEqual({ folder_id: "folder-workshop" });

    // ...and the upload hands the new folder back to App, which lands on it: the
    // folder's own URL, the folder tree beside the grid, and no queue.
    await waitFor(() => expect(pathname()).toBe("/library/folders/folder-workshop"));
    expect(screen.getByRole("complementary", { name: "Main" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Imports running" })).toBeNull();
    expect(screen.queryByText("Project view")).toBeNull();

    // Both change signals: the assets generation and the folder generation.
    await waitFor(() =>
      expect(screen.getByTestId("files-sidebar").dataset.foldersVersion).toBe("1"),
    );
    const grid = await screen.findByTestId("asset-grid");
    expect(grid.dataset.assetsVersion).toBe("1");
    // The grid is the new folder's, because the URL says so.
    expect(grid.dataset.folderId).toBe("folder-workshop");
  });
});

describe("App imports for a viewer", () => {
  it("reads the walk state, gets no folder panel and never writes", async () => {
    getMeMock.mockResolvedValue({
      id: "u1",
      username: "viewer",
      email: null,
      role: "viewer",
      disabled: false,
      kind: "local",
    });

    await renderApp();
    await openImportsQueue();

    await waitFor(() => expect(badgeText()).toBe("1"));
    expect(screen.getByText("Import in progress")).toBeTruthy();
    expect(screen.queryByText("Local folder scan")).toBeNull();

    await settle(30);

    expect(createRootFolderMock).not.toHaveBeenCalled();
    expect(uploadAssetMock).not.toHaveBeenCalled();
  });
});
