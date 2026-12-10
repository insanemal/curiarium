// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The real App is the subject: the real rail (DestinationNav + Sidebar), the
// real StatusBar and the real AssetGrid all render here, which is what makes
// the focus, trap and virtualisation assertions mean anything. Only the
// network, the lazy views and the WebGL viewers are replaced.
vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  FORBIDDEN_MESSAGE: "Your role does not allow this action.",
  apiHealth: vi.fn(async () => ({ ok: true, auth_required: true })),
  fileUrl: vi.fn((rel: string) => rel),
  getApiBase: vi.fn(() => "http://localhost:8000"),
  getAssetCounts: vi.fn(async () => ({ total: 60, unfiled: 10, missing: 0 })),
  getMe: vi.fn(),
  listProjects: vi.fn(async () => []),
  logout: vi.fn(async () => {}),
  refreshToken: vi.fn(),
  // The folder tree (Sidebar).
  listFolders: vi.fn(async () => []),
  createFolder: vi.fn(),
  updateFolder: vi.fn(),
  downloadFolderZip: vi.fn(),
  deleteFolder: vi.fn(),
  getFolderDeletePreview: vi.fn(),
  // The asset grid and its dialogs.
  addProjectAssets: vi.fn(),
  batchDeleteAssets: vi.fn(),
  batchMoveAssets: vi.fn(),
  batchSetMeta: vi.fn(),
  batchSetTags: vi.fn(),
  createProject: vi.fn(),
  deleteAsset: vi.fn(),
  deleteAssetFile: vi.fn(),
  deletePreparedPrint: vi.fn(),
  downloadZip: vi.fn(),
  getAssetDeletePreview: vi.fn(),
  getLibraryScanStatus: vi.fn(),
  assetFilePreviewUrl: vi.fn((rel: string) => `${rel}?inline=1`),
  listAssetFileLimits: vi.fn(async () => ({
    count: 0,
    total_bytes: 0,
    max_count: 0,
    max_file_bytes: 0,
    max_total_bytes: 0,
  })),
  listAssetFiles: vi.fn(async () => []),
  renameAssetFile: vi.fn(),
  reorderAssetFiles: vi.fn(async (_assetId: string, fileIds: string[]) => fileIds),
  listAssets: vi.fn(),
  listCreators: vi.fn(async () => []),
  listTags: vi.fn(async () => []),
  setTags: vi.fn(),
  startLibraryScan: vi.fn(),
  updateAssetFolder: vi.fn(),
  updateAssetMeta: vi.fn(),
  uploadAsset: vi.fn(),
  uploadAssetFile: vi.fn(),
  uploadGeneratedThumbnail: vi.fn(),
}));

vi.mock("../lib/api/settings", () => ({
  getImportRuns: vi.fn(async () => ({ runs: [], total: 0, limit: 1, offset: 0 })),
  getImportRun: vi.fn(),
  getLibraryScanStatus: vi.fn(),
  startLibraryScan: vi.fn(),
}));

vi.mock("../lib/api/bundles", () => ({
  getBundleReport: vi.fn(async () => ({
    root: "",
    truncated: false,
    counts: { total: 0, high: 0, low: 0, ready: 0, blocked: 0, dismissed: 0, already_created: 0 },
    bundles: [],
    stale_dismissals: [],
  })),
  createBundles: vi.fn(),
  setBundleDismissed: vi.fn(),
}));

// The shell's active-work read is three `GET /operations` calls per mount; an
// empty ledger keeps the chip hidden and the network out of this file.
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  listOperations: vi.fn(async () => []),
}));

vi.mock("./ModelViewer", () => ({
  default: () => null,
  ModelSnapshot: () => null,
}));

vi.mock("./LightBurnPreview", () => ({
  default: () => null,
}));

// The lazy destinations are stand-ins: this file is about the shell, and each
// destination is proven by its own suite.
vi.mock("./settings/Settings", () => ({
  default: () => <div>Settings view</div>,
}));
vi.mock("./AuditLog", () => ({ default: () => <div>Audit view</div> }));
// Stateful, but additive: every existing test here still finds the "Project view"
// text. The read-outs exist so the picker hand-off below can say WHICH projects
// the pane can see and whether one of them was opened - the `hidden` wrapper App
// keeps an unvisited pane in is invisible to `getByRole`, so they are attributes.
vi.mock("./ProjectView", () => ({
  default: ({
    projects,
    selectedProjectId,
  }: {
    projects?: Array<{ id: string; name: string }> | null;
    selectedProjectId?: string | null;
  }) => (
    <div>
      Project view
      <p data-testid="project-ids">{(projects ?? []).map(project => project.id).join(",")}</p>
      <p data-testid="open-project">{selectedProjectId ?? "none"}</p>
    </div>
  ),
}));
vi.mock("./review/ReviewQueueTabs", () => ({ default: () => <div>Review view</div> }));
vi.mock("./review/BundleReviewView", () => ({ default: () => null }));
vi.mock("./review/ImportsReviewView", () => ({ default: () => null }));
vi.mock("./review/MissingFilesReviewView", () => ({ default: () => null }));
vi.mock("./review/TrashQueue", () => ({ default: () => null }));
vi.mock("./UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./Login", () => ({ default: () => null }));

import App from "./App";
import {
  getAssetCounts,
  getAssetDeletePreview,
  addProjectAssets,
  createProject,
  getMe,
  listAssets,
  listCreators,
  listFolders,
  listProjects,
  listTags,
  type Asset,
  type Folder,
  type Project,
} from "../lib/api";
import { storeToken, type Role } from "../lib/auth";
import { DRAWER_TABBABLE_SELECTOR, tabbableIn } from "../lib/focusTrap";
import {
  colsForWidth,
  computeVirtualWindow,
  rowOffsets,
  rowsTotal,
} from "../lib/virtualGrid";

const listAssetsMock = vi.mocked(listAssets);
const listFoldersMock = vi.mocked(listFolders);
const listCreatorsMock = vi.mocked(listCreators);
const listTagsMock = vi.mocked(listTags);
const listProjectsMock = vi.mocked(listProjects);
const addProjectAssetsMock = vi.mocked(addProjectAssets);
const createProjectMock = vi.mocked(createProject);
const getMeMock = vi.mocked(getMe);
const getAssetCountsMock = vi.mocked(getAssetCounts);
const getAssetDeletePreviewMock = vi.mocked(getAssetDeletePreview);

const TOTAL_ASSETS = 60;
const VIEWPORT_HEIGHT = 768;

/** Alpha owns a child, Beta is a sibling: the tree has two root rows. */
const FOLDERS: Folder[] = [
  { id: "folder-a", name: "Alpha", tags: [] },
  { id: "folder-a-1", name: "Alpha child", tags: [], parent_id: "folder-a" },
  { id: "folder-b", name: "Beta", tags: [] },
];

/** Vendor-free, WebGL-free fixture: a png with a thumbnail. */
function makeAsset(index: number): Asset {
  const id = `asset-${index}`;
  return {
    id,
    name: `Asset ${index}`,
    filename: `asset-${String(index).padStart(5, "0")}.png`,
    mime: "image/png",
    size: 10_000 - index,
    tags: [],
    url: `/api/assets/${id}/file`,
    thumb_url: `/api/assets/${id}/thumb`,
    supporting_file_count: 0,
  };
}

function makeAssets(count: number): Asset[] {
  return Array.from({ length: count }, (_, index) => makeAsset(index + 1));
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

type Listener = () => void;

/**
 * A per-test `matchMedia` stub. Each call hands out a fresh query object, so one
 * test (or one hook instance) cannot poison another's listener or `matches`.
 */
function stubNarrow(matches: boolean): void {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => {
      const listeners = new Set<Listener>();
      return {
        matches,
        media: query,
        onchange: null,
        addEventListener: (_type: string, listener: Listener) => {
          listeners.add(listener);
        },
        removeEventListener: (_type: string, listener: Listener) => {
          listeners.delete(listener);
        },
        addListener: (listener: Listener) => {
          listeners.add(listener);
        },
        removeListener: (listener: Listener) => {
          listeners.delete(listener);
        },
        dispatchEvent: () => true,
      };
    },
  });
}

function removeMatchMedia(): void {
  delete (window as { matchMedia?: unknown }).matchMedia;
}

/** The control a test uses to change the viewport. */
type Viewport = {
  setMatches: (next: boolean) => void;
};

/**
 * A `matchMedia` stub whose `matches` a test can flip and whose `change`
 * listeners it can fire, like a real resize. Every query object shares the same
 * value and listener set, because the hook keeps whichever object it was handed
 * at first render while later subscriptions must still be notified.
 */
function stubMutableNarrow(matches: boolean): Viewport {
  const listeners = new Set<Listener>();
  let current = matches;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: (query: string) => ({
      get matches(): boolean {
        return current;
      },
      media: query,
      onchange: null,
      addEventListener: (_type: string, listener: Listener) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: Listener) => {
        listeners.delete(listener);
      },
      addListener: (listener: Listener) => {
        listeners.add(listener);
      },
      removeListener: (listener: Listener) => {
        listeners.delete(listener);
      },
      dispatchEvent: () => true,
    }),
  });
  return {
    setMatches(next: boolean): void {
      current = next;
      for (const listener of Array.from(listeners)) listener();
    },
  };
}

beforeEach(() => {
  installMemoryStorage();
  storeToken("access-token");
  // The URL is the only navigation state: every test starts at the Library.
  window.history.replaceState(null, "", "/library");
  removeMatchMedia();
  listAssetsMock.mockReset();
  listAssetsMock.mockResolvedValue({ items: makeAssets(TOTAL_ASSETS), hasMore: false });
  listFoldersMock.mockReset();
  listFoldersMock.mockResolvedValue(FOLDERS);
  listCreatorsMock.mockReset();
  listCreatorsMock.mockResolvedValue([]);
  listTagsMock.mockReset();
  listTagsMock.mockResolvedValue([]);
  listProjectsMock.mockReset();
  listProjectsMock.mockResolvedValue([]);
  getMeMock.mockReset();
  getMeMock.mockResolvedValue({
    id: "u1",
    username: "admin",
    email: null,
    role: "admin",
    disabled: false,
    kind: "local",
  });
  getAssetCountsMock.mockReset();
  getAssetCountsMock.mockResolvedValue({ total: TOTAL_ASSETS, unfiled: 10, missing: 0 });
  getAssetDeletePreviewMock.mockReset();
  getAssetDeletePreviewMock.mockResolvedValue({ assets: 0, files: 0, bytes: 0, snapshot: null });
});

afterEach(() => {
  cleanup();
  removeMatchMedia();
  window.history.replaceState(null, "", "/");
});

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

function rail(): HTMLElement {
  const found = document.querySelector<HTMLElement>(".library-rail");
  if (!found) throw new Error("App rendered no rail");
  return found;
}

/** The status bar's first control at narrow: it owns the rail. */
function drawerToggle(): HTMLButtonElement {
  return screen.getByRole("button", { name: "Destinations" }) as HTMLButtonElement;
}

/** The one destination list, inside the rail. */
function destinations(): HTMLElement {
  return screen.getByRole("navigation", { name: "Destinations" });
}

function destinationLink(name: string): HTMLElement {
  return within(destinations()).getByRole("link", { name });
}

/** The rail's first Tab stop: the top of the sheet's own cycle. */
function firstRailMember(): HTMLElement {
  const members = tabbableIn(rail(), DRAWER_TABBABLE_SELECTOR);
  if (members.length === 0) throw new Error("the rail has no tabbable member");
  return members[0];
}

function treeRow(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-tree-row="${id}"]`);
  if (!row) throw new Error(`no tree row ${id}`);
  return row;
}

function summaryOf(row: HTMLElement): HTMLElement {
  const summary = row.querySelector<HTMLElement>("summary");
  if (!summary) throw new Error("row has no summary");
  return summary;
}

/** Query arguments of the last `listAssets` call. */
function lastListAssetsParams() {
  const calls = listAssetsMock.mock.calls;
  const params = calls.length ? calls[calls.length - 1][0] : undefined;
  if (!params) throw new Error("listAssets was never called");
  return params;
}

/** Render App at the Library destination with the tree and the grid painted. */
async function renderFilesApp(
  options: {
    narrow?: boolean;
    role?: Role;
    /** Replace the default `matchMedia` stub, e.g. with the mutable one. */
    stubViewport?: (matches: boolean) => void;
  } = {},
): Promise<HTMLElement> {
  const { narrow = true, role = "admin", stubViewport = stubNarrow } = options;
  stubViewport(narrow);
  getMeMock.mockResolvedValue({
    id: "u1",
    username: "someone",
    email: null,
    role,
    disabled: false,
    kind: "local",
  });
  render(<App />);
  await screen.findByText("Asset 1");
  await waitFor(() => expect(document.querySelector('[role="treeitem"]')).toBeTruthy());
  return mainElement();
}

/** Opens the sheet and returns the roving tree row focus landed on. */
function openDrawer(): HTMLElement {
  fireEvent.click(drawerToggle());
  const roving = document.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
  if (!roving) throw new Error("the open drawer focused no tree row");
  return roving;
}

function gridWrap(): HTMLElement {
  const wrap = document.querySelector<HTMLElement>("[data-virtual-grid]");
  if (!wrap) throw new Error("virtual grid wrapper not rendered");
  return wrap;
}

/**
 * Gives jsdom the two numbers a browser would provide for `<main>`: a 768px
 * viewport and a scroll position, then makes the grid wrapper's rect track it.
 */
function armVirtualiser(main: HTMLElement): HTMLElement {
  Object.defineProperty(main, "clientHeight", { value: VIEWPORT_HEIGHT, configurable: true });
  vi.spyOn(main, "getBoundingClientRect").mockReturnValue(rectOf(0, VIEWPORT_HEIGHT));
  const wrap = gridWrap();
  vi.spyOn(wrap, "getBoundingClientRect").mockImplementation(() => rectOf(-main.scrollTop, 0));
  return wrap;
}

function scrollGrid(scroller: HTMLElement, top: number): void {
  scroller.scrollTop = top;
  fireEvent.scroll(scroller);
}

function mountedRowIndexes(): number[] {
  return Array.from(document.querySelectorAll("[data-row-index]")).map(element =>
    Number(element.getAttribute("data-row-index")),
  );
}

function cardCheckboxes(): HTMLInputElement[] {
  // Cards only: the selection bar's tri-state box is named "Select all".
  return (screen.getAllByRole("checkbox", { name: /^Select / }) as HTMLInputElement[]).filter(
    checkbox => checkbox.closest('[data-testid="bulk-action-bar"]') === null,
  );
}

/**
 * The row window the shipped geometry implies for `offset`, derived from
 * `computeVirtualWindow` rather than from a literal row range.
 */
function expectedRows(offset: number, rowCount: number, viewportHeight = VIEWPORT_HEIGHT): number[] {
  const heights = new Array<number>(rowCount).fill(0);
  const tops = rowOffsets(heights);
  const total = rowsTotal(heights);
  const range = computeVirtualWindow({ offset, viewportHeight, tops, total });
  return Array.from({ length: range.endRow - range.startRow + 1 }, (_, index) => range.startRow + index);
}

function rowCountFor(assetCount: number): number {
  return Math.ceil(assetCount / colsForWidth(window.innerWidth));
}

/** `TAG.class class ...` for the element and every ancestor, up to the root. */
function ancestorChain(element: Element): string[] {
  const chain: string[] = [];
  let node: Element | null = element;
  while (node) {
    chain.push(`${node.tagName}.${node.className}`);
    node = node.parentElement;
  }
  return chain;
}

/**
 * What a browser's native Tab order does next, which jsdom does not implement:
 * the next node in document order that is natively focusable and actually
 * rendered. Written from the DOM, never from the drawer's selector, so the walk
 * below is an independent expectation rather than an echo.
 */
function nativeNext(root: HTMLElement, from: Element | null, backward: boolean): HTMLElement | null {
  const candidates = Array.from(
    root.querySelectorAll<HTMLElement>('button, input, summary, a[href], [tabindex="0"]'),
  ).filter(element => element.tabIndex >= 0 && !element.matches(":disabled") && isNativelyVisible(element));
  if (candidates.length === 0) return null;
  const index = from ? candidates.indexOf(from as HTMLElement) : -1;
  if (index < 0) return backward ? candidates[candidates.length - 1] : candidates[0];
  const next = index + (backward ? -1 : 1);
  if (next < 0) return candidates[candidates.length - 1];
  if (next >= candidates.length) return candidates[0];
  return candidates[next];
}

/** A control inside a closed `<details>` (other than its summary) is not rendered. */
function isNativelyVisible(element: HTMLElement): boolean {
  const closed = element.closest("details:not([open])");
  if (!closed) return true;
  const summary = Array.from(closed.children).find(child => child.tagName === "SUMMARY");
  return Boolean(summary && summary.contains(element));
}

describe("App folder drawer", () => {
  it("opens from a labelled control and lands focus inside", async () => {
    await renderFilesApp();
    const toggle = drawerToggle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const railId = toggle.getAttribute("aria-controls");
    expect(railId).toBeTruthy();
    expect(document.getElementById(railId!)).toBe(rail());
    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(rail().getAttribute("data-drawer-state")).toBe("closed-narrow");

    // jsdom performs no implicit activation for Enter or Space on a native
    // button, so this click is the event a browser dispatches for either key.
    fireEvent.click(toggle);

    const dialog = await screen.findByRole("dialog", { name: "Library folders" });
    expect(dialog).toBe(rail());
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.getAttribute("data-drawer-state")).toBe("open");
    expect(dialog.hasAttribute("hidden")).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const roving = document.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]');
    expect(roving).toBeTruthy();
    expect(document.activeElement).toBe(roving);
    expect(dialog.contains(document.activeElement!)).toBe(true);
  });

  it("closes on Escape and returns focus to the opener", async () => {
    await renderFilesApp();
    const toggle = drawerToggle();
    const roving = openDrawer();
    expect(document.activeElement).toBe(roving);

    fireEvent.keyDown(roving, { key: "Escape" });

    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(rail().getAttribute("data-drawer-state")).toBe("closed-narrow");
    expect(rail().getAttribute("role")).toBeNull();
    expect(rail().getAttribute("aria-modal")).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Library folders" })).toBeNull();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // Identity, not a re-query by name: focus went back to the exact control
    // that opened the sheet.
    expect(document.activeElement).toBe(toggle);
  });

  it("selecting anything inside the sheet closes it and proves the selection happened", async () => {
    await renderFilesApp();
    const toggle = drawerToggle();

    // A folder row. The sheet closes, and focus lands on the page heading the
    // destination just rendered - never on the row that is now hidden, and never
    // on `<body>`. (It used to go back to the sheet's toggle; phase 2c makes the
    // page's own `h1` the landing, which is strictly better than a control whose
    // only virtue was being visible.)
    openDrawer();
    fireEvent.click(within(treeRow("folder-a")).getByRole("link", { name: "Alpha" }));
    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(document.querySelector("[data-page-heading]"));
    expect(document.activeElement).not.toBe(toggle);
    expect(document.activeElement).not.toBe(document.body);
    await waitFor(() => expect(lastListAssetsParams().folder_id).toBe("folder-a"));

    // All files.
    openDrawer();
    fireEvent.click(within(rail()).getByRole("link", { name: "All files" }));
    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(document.querySelector("[data-page-heading]"));
    await waitFor(() => expect(lastListAssetsParams().folder_id).toBeUndefined());
    expect(lastListAssetsParams().unfiled).toBe(false);

    // Unfiled.
    openDrawer();
    fireEvent.click(within(rail()).getByRole("link", { name: "Unfiled" }));
    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(document.querySelector("[data-page-heading]"));
    await waitFor(() => expect(lastListAssetsParams().unfiled).toBe(true));
    expect(lastListAssetsParams().folder_id).toBeUndefined();
  });

  it("a selection from the grid does not steal focus", async () => {
    await renderFilesApp();
    // Into Alpha through the sheet, then one level deeper through the grid's own
    // subfolder disclosure, so a parent crumb exists to move back through.
    openDrawer();
    fireEvent.click(within(treeRow("folder-a")).getByRole("link", { name: "Alpha" }));
    // Subfolders live in a collapsible row now, not in a tile per folder.
    fireEvent.click(await screen.findByRole("button", { name: /^Subfolders/ }));
    const childLink = await waitFor(() => {
      const item = document.querySelector<HTMLElement>('[data-subfolder-item="folder-a-1"]');
      if (!item) throw new Error("subfolder item not rendered");
      return within(item).getByRole("link", { name: "Alpha child" });
    });
    fireEvent.click(childLink);
    await waitFor(() => expect(lastListAssetsParams().folder_id).toBe("folder-a-1"));

    // Scoped to the trail: the sidebar tree also has a link named Alpha.
    const crumb = await waitFor(() =>
      within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("link", {
        name: "Alpha",
      }),
    );
    crumb.focus();
    fireEvent.click(crumb);

    // Clicking the parent crumb makes it the page crumb, so its link is replaced
    // by the inert span and the destination focuses its own page heading. The
    // selection must still never hand focus to the drawer's own toggle (whose
    // sheet is closed) or drop it to <body>.
    await waitFor(() =>
      expect(document.activeElement).toBe(document.querySelector("[data-page-heading]")),
    );
    expect(document.activeElement).not.toBe(drawerToggle());
    expect(document.activeElement).not.toBe(document.body);
    await waitFor(() => expect(lastListAssetsParams().folder_id).toBe("folder-a"));
  });

  it("the tree keyboard contract survives inside the sheet", async () => {
    await renderFilesApp();
    const rowA = openDrawer();
    expect(document.activeElement).toBe(rowA);
    // Root folders are default-expanded, so Alpha's child row already exists.
    const rowChild = treeRow("folder-a-1");

    fireEvent.keyDown(rowA, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rowChild);
    expect(document.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);
    expect(rowChild.getAttribute("tabindex")).toBe("0");

    fireEvent.keyDown(rowChild, { key: "ArrowUp" });
    expect(document.activeElement).toBe(treeRow("folder-a"));

    // ArrowLeft collapses the open branch; ArrowRight expands it again and the
    // second ArrowRight enters the child row.
    fireEvent.keyDown(treeRow("folder-a"), { key: "ArrowLeft" });
    await waitFor(() => expect(document.querySelector('[data-tree-row="folder-a-1"]')).toBeNull());
    fireEvent.keyDown(treeRow("folder-a"), { key: "ArrowRight" });
    await waitFor(() => expect(document.querySelector('[data-tree-row="folder-a-1"]')).toBeTruthy());
    fireEvent.keyDown(treeRow("folder-a"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(treeRow("folder-a-1"));
    expect(document.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);

    fireEvent.keyDown(treeRow("folder-a-1"), { key: "Enter" });

    await waitFor(() => expect(lastListAssetsParams().folder_id).toBe("folder-a-1"));
    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(drawerToggle().getAttribute("aria-expanded")).toBe("false");
  });

  it("the Tab cycle equals the natively tabbable set", async () => {
    await renderFilesApp();
    const root = rail();
    openDrawer();

    // Scoped to the rail: the grid's breadcrumbs are links too, and they are
    // outside this Tab cycle. The Library's own section reads top to bottom -
    // the two scopes, the one create control, the filter, then the tree.
    const allFiles = within(root).getByRole("link", { name: "All files" });
    const unfiled = within(root).getByRole("link", { name: "Unfiled" });
    const newFolder = within(root).getByRole("button", { name: "New folder" });
    const searchInput = within(root).getByRole("searchbox", { name: "Filter folders" });
    const rowA = treeRow("folder-a");
    const summaryA = summaryOf(rowA);
    const summaryChild = summaryOf(treeRow("folder-a-1"));
    const summaryB = summaryOf(treeRow("folder-b"));
    // Root folders are default-expanded, so the child row is in the DOM too:
    // its summary is tabbable, its row is not (it is not the roving stop).
    const walk = [allFiles, unfiled, newFolder, searchInput, rowA, summaryA, summaryChild, summaryB];

    expect(treeRow("folder-a-1").getAttribute("tabindex")).toBe("-1");
    expect(treeRow("folder-b").getAttribute("tabindex")).toBe("-1");

    for (let index = 0; index < walk.length - 1; index += 1) {
      const member = walk[index];
      member.focus();
      expect(document.activeElement).toBe(member);
      const notPrevented = fireEvent.keyDown(member, { key: "Tab" });
      // Every step but the last is the browser's to take.
      expect(notPrevented, `Tab from member ${index} must be left to the browser`).toBe(true);
      const next = nativeNext(root, member, false);
      expect(next, `no native successor for member ${index}`).toBeTruthy();
      next!.focus();
      expect(document.activeElement).toBe(walk[index + 1]);
      // The trap must never land inside a closed row menu.
      expect(document.activeElement!.closest("details:not([open]) .rail-folder-menu")).toBeNull();
    }

    // One more Tab from the last member wraps back to the first. The rail's
    // first Tab stop is now the destination list's own first link, not the
    // tree's "New" button.
    summaryB.focus();
    expect(fireEvent.keyDown(summaryB, { key: "Tab" })).toBe(false);
    const first = firstRailMember();
    expect(first).toBe(destinationLink("Library"));
    expect(document.activeElement).toBe(first);

    // And Shift+Tab from the first lands on the last.
    first.focus();
    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(summaryB);
  });

  it("pins the roving row as the tree's single tab stop in the cycle", async () => {
    await renderFilesApp();
    const root = rail();

    // Select Beta, which closes the sheet and moves the tab stop to its row.
    openDrawer();
    fireEvent.click(within(treeRow("folder-b")).getByRole("link", { name: "Beta" }));
    await waitFor(() => expect(lastListAssetsParams().folder_id).toBe("folder-b"));
    expect(treeRow("folder-b").getAttribute("tabindex")).toBe("0");
    expect(treeRow("folder-a").getAttribute("tabindex")).toBe("-1");

    // Reopening lands on the roving row, and the walk now runs through it while
    // row A's summary stays in the cycle and row A's row does not.
    const roving = openDrawer();
    expect(roving).toBe(treeRow("folder-b"));

    const summaryA = summaryOf(treeRow("folder-a"));
    const summaryChild = summaryOf(treeRow("folder-a-1"));
    const unfiled = within(rail()).getByRole("link", { name: "Unfiled" });
    const newFolder = within(rail()).getByRole("button", { name: "New folder" });
    const filter = within(rail()).getByRole("searchbox", { name: "Filter folders" });
    unfiled.focus();
    // Between Unfiled and the tree sit the section's one create control and the
    // filter. Row A's own row is out of the cycle now; its summary and its
    // child's summary are still in it, and the tab stop is row B.
    expect(nativeNext(root, unfiled, false)).toBe(newFolder);
    expect(nativeNext(root, newFolder, false)).toBe(filter);
    expect(nativeNext(root, filter, false)).toBe(summaryA);
    expect(nativeNext(root, summaryA, false)).toBe(summaryChild);
    expect(nativeNext(root, summaryChild, false)).toBe(treeRow("folder-b"));
    expect(nativeNext(root, treeRow("folder-b"), false)).toBe(summaryOf(treeRow("folder-b")));
  });

  it("keeps a closed row menu out of the cycle and lets an open one join it", async () => {
    await renderFilesApp();
    const root = rail();
    openDrawer();

    const rowA = treeRow("folder-a");
    const summaryA = summaryOf(rowA);
    const closedMenuButton = rowA.querySelector<HTMLElement>(".rail-folder-menu button")!;
    expect(closedMenuButton).toBeTruthy();

    // Negative control: with the menu closed the native successor of the
    // summary is the child row's summary, never the hidden menu button.
    expect(nativeNext(root, summaryA, false)).toBe(summaryOf(treeRow("folder-a-1")));

    // Open row A's menu: its buttons are now rendered, so they join the walk.
    (rowA.querySelector("details") as HTMLDetailsElement).open = true;
    summaryA.focus();
    expect(fireEvent.keyDown(summaryA, { key: "Tab" })).toBe(true);
    const next = nativeNext(root, summaryA, false);
    expect(next).toBe(closedMenuButton);
    next!.focus();
    expect(document.activeElement!.closest("details:not([open]) .rail-folder-menu")).toBeNull();
  });

  it("puts the filter straight after Unfiled for a viewer", async () => {
    await renderFilesApp({ role: "viewer" });
    const root = rail();
    openDrawer();

    // A viewer cannot create folders, so there is no `New folder` control and
    // the Library section's cycle runs All files, Unfiled, the filter, then the
    // tree. The destination list's links sit ahead of it in the same rail, so
    // the section is measured on the sidebar's own subtree.
    expect(screen.queryByRole("button", { name: "New folder" })).toBeNull();
    const searchInput = within(root).getByRole("searchbox", { name: "Filter folders" });
    const allFiles = within(root).getByRole("link", { name: "All files" });
    const unfiled = within(root).getByRole("link", { name: "Unfiled" });
    const sidebar = rail().querySelector<HTMLElement>("aside");
    if (!sidebar) throw new Error("the rail holds no sidebar");
    expect(tabbableIn(sidebar, DRAWER_TABBABLE_SELECTOR).slice(0, 3)).toEqual([
      allFiles,
      unfiled,
      searchInput,
    ]);
    expect(nativeNext(root, unfiled, false)).toBe(searchInput);
    const first = firstRailMember();
    expect(first).toBe(destinationLink("Library"));

    // The backward wrap from the rail's first stop still lands on the last row.
    first.focus();
    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(summaryOf(treeRow("folder-b")));
  });

  // Honest scope note: jsdom's `fireEvent` dispatches inside `act`, which defers
  // React's flush until after every native listener on `document` has run. So
  // this test pins the SEMANTICS (one Escape closes one surface) but NOT the
  // browser flush ordering that the drawer's Escape listener must survive - in a
  // real browser React 18 flushes a discrete keydown synchronously at the end of
  // its root dispatch, before any bubble-phase document listener sees it. The
  // drawer's capture-phase registration is what makes the guard's pre-dispatch
  // DOM view structural rather than a timing accident. A raw out-of-`act`
  // dispatch would reproduce that ordering - the discrete flush is not
  // act-specific - but the not-wrapped-in-act warnings it rains down are why no
  // such test is kept; the ordering is enforced by the listener's phase instead.
  it("one Escape, one surface", async () => {
    await renderFilesApp();
    openDrawer();

    // The Sidebar's own create-folder editor is a dialog inside the sheet.
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const editor = await screen.findByRole("dialog", { name: "Create folder" });
    const nameInput = within(editor).getByPlaceholderText("Folder name");
    expect(document.activeElement).toBe(nameInput);

    fireEvent.keyDown(nameInput, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Create folder" })).toBeNull());
    // One Escape closed the editor only: the sheet is still the open dialog.
    expect(screen.getByRole("dialog", { name: "Library folders" })).toBe(rail());
    expect(rail().hasAttribute("hidden")).toBe(false);
    expect(drawerToggle().getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("dialog")).toBeNull();

    // Now the editor's nested picker: it owns Tab and Escape while it is open.
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    const reopened = await screen.findByRole("dialog", { name: "Create folder" });
    fireEvent.click(reopened.querySelector<HTMLElement>(".folder-picker-trigger")!);
    const picker = await screen.findByRole("dialog", { name: "Location" });
    const pickerInput = within(picker).getByRole("textbox", { name: "Search folders in Location" });
    const cancel = within(picker).getByRole("button", { name: "Cancel" });

    cancel.focus();
    fireEvent.keyDown(cancel, { key: "Tab" });
    expect(document.activeElement).toBe(pickerInput);
    expect(picker.contains(document.activeElement!)).toBe(true);

    fireEvent.keyDown(pickerInput, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Location" })).toBeNull());
    // Only the picker closed: the editor and the sheet are still there.
    expect(screen.getByRole("dialog", { name: "Create folder" })).toBe(reopened);
    expect(screen.getByRole("dialog", { name: "Library folders" })).toBe(rail());

    // Close the reopened editor the same way, which is also the state in which
    // the focused input is removed from the DOM.
    const reopenedInput = within(reopened).getByPlaceholderText("Folder name");
    reopenedInput.focus();
    fireEvent.keyDown(reopenedInput, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Create folder" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Library folders" })).toBe(rail());

    // A browser and jsdom both drop focus to <body> when the focused input
    // unmounts with its editor. That is exactly why the trap cannot live on the
    // rail div: <body> is an ancestor of the React root, so a keydown aimed at
    // it never reaches a handler hanging off the rail.
    expect(document.activeElement).toBe(document.body);
    // A pointer click on the non-focusable scrim leaves focus on <body> too, so
    // the recapture below is the same mechanism for both paths.
    expect(document.querySelector(".folder-drawer-scrim")).not.toBeNull();

    const members = tabbableIn(rail(), DRAWER_TABBABLE_SELECTOR);
    expect(members.length).toBeGreaterThan(1);
    const first = members[0];
    const last = members[members.length - 1];
    // Pin where "last" sits: the sheet's final member is the last folder row's
    // summary, not the tree's roving row.
    expect(last.tagName).toBe("SUMMARY");
    expect(treeRow("folder-b").contains(last)).toBe(true);

    // Tab from <body> is claimed by the trap and lands on the first member.
    expect(fireEvent.keyDown(document.body, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(rail().contains(document.activeElement)).toBe(true);

    // Shift+Tab from <body> recaptures backwards, onto the last member.
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    expect(fireEvent.keyDown(document.body, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(last);

    // Escape on <body> belongs to the sheet: it closes, and focus returns to
    // the exact control that opened it.
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    expect(fireEvent.keyDown(document.body, { key: "Escape" })).toBe(false);
    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(drawerToggle().getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(drawerToggle());
  });

  it("one Escape closes the dialog over the sheet, never the sheet too", async () => {
    await renderFilesApp();
    openDrawer();

    // A page-level modal (body-level sibling of the rail) opened over the sheet.
    const opener = screen.getByRole("button", { name: "Add files" });
    fireEvent.click(opener);
    const dialog = await screen.findByRole("dialog", { name: "Add files" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add files" })).toBeNull());
    // Exactly one surface closed: the sheet is still the open dialog.
    expect(screen.getByRole("dialog", { name: "Library folders" })).toBe(rail());
    expect(rail().hasAttribute("hidden")).toBe(false);
    expect(drawerToggle().getAttribute("aria-expanded")).toBe("true");
    // Focus went back to the control that opened the dialog, not to <body> and
    // not out of the sheet's own tree.
    expect(document.activeElement).toBe(opener);
  });

  it("a narrow -> wide -> narrow resize keeps the sheet and steals no focus", async () => {
    let viewport: Viewport = { setMatches: () => {} };
    await renderFilesApp({
      stubViewport: matches => {
        viewport = stubMutableNarrow(matches);
      },
    });
    const row = openDrawer();
    expect(document.activeElement).toBe(row);

    // Move the caret somewhere that is not the roving row, the way an operator
    // typing in the search field would.
    const searchInput = screen.getByRole("searchbox", {
      name: "Filter folders",
    }) as HTMLInputElement;
    searchInput.focus();
    expect(document.activeElement).toBe(searchInput);

    act(() => viewport.setMatches(false));
    act(() => viewport.setMatches(true));

    // The open sheet survived the round trip, and its state attributes never
    // flipped to a closed one.
    expect(drawerToggle().getAttribute("aria-expanded")).toBe("true");
    expect(rail().getAttribute("data-drawer-state")).toBe("open");
    expect(rail().hasAttribute("hidden")).toBe(false);
    // A width change re-focused nothing: the search field still owns the caret,
    // not the roving tree row that opening the sheet had focused.
    expect(document.activeElement).toBe(searchInput);
    expect(document.activeElement).not.toBe(row);
  });

  it("the drawer is not the grid's scroll container", async () => {
    const main = await renderFilesApp();
    const wrap = armVirtualiser(main);
    await waitFor(() => expect(mountedRowIndexes().length).toBeGreaterThan(0));

    const mainBefore = document.querySelector("main");
    const ancestorsBefore = ancestorChain(wrap);

    fireEvent.click(drawerToggle());
    expect(rail().getAttribute("role")).toBe("dialog");

    // (a) <main> is the same node while the sheet is open, and the scrim is
    // APPENDED after it: an unkeyed children array reconciled by index would
    // remount <main> if the scrim took a slot in front of it.
    expect(document.querySelector("main")).toBe(mainBefore);
    const row = main.parentElement!;
    const scrim = document.querySelector<HTMLElement>(".folder-drawer-scrim")!;
    expect(scrim).toBeTruthy();
    expect(row.lastElementChild).toBe(scrim);
    expect(Array.from(row.children).indexOf(scrim)).toBeGreaterThan(
      Array.from(row.children).indexOf(main),
    );
    // (b) the grid lives in <main>, never inside the drawer.
    expect(rail().contains(wrap)).toBe(false);
    expect(main.contains(wrap)).toBe(true);
    // (c) the virtual grid wrapper is the same node, so loaded pages and the
    // measured-height cache survived opening the sheet.
    expect(gridWrap()).toBe(wrap);

    // (d) with the sheet OPEN the mounted row window still tracks scrollTop.
    const rowCount = rowCountFor(TOTAL_ASSETS);
    const offset = 1400;
    scrollGrid(main, offset);
    await waitFor(() => expect(mountedRowIndexes()).toEqual(expectedRows(offset, rowCount)));
    expect(mountedRowIndexes().length).toBeLessThan(rowCount);

    // (e) opening the sheet changed no ancestor of the grid wrapper.
    expect(ancestorChain(gridWrap())).toEqual(ancestorsBefore);

    // (f) closing the sheet keeps <main>, the grid wrapper and the scroll.
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(document.querySelector("main")).toBe(mainBefore);
    expect(gridWrap()).toBe(wrap);
    expect(main.scrollTop).toBe(offset);
  });

  it("bulk selection is untouched", async () => {
    const main = await renderFilesApp();
    const wrap = armVirtualiser(main);
    await waitFor(() => expect(cardCheckboxes().length).toBeGreaterThanOrEqual(2));

    const before = cardCheckboxes();
    const [first, second] = before;
    fireEvent.click(first);
    fireEvent.click(second);
    expect(screen.getByText("2 selected")).toBeTruthy();
    const selectedIds = [first, second].map(
      checkbox => checkbox.closest("[data-asset-id]")!.getAttribute("data-asset-id"),
    );

    openDrawer();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });

    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(screen.getByText("2 selected")).toBeTruthy();
    const after = cardCheckboxes();
    // Same nodes in the same order: nothing in the grid was remounted.
    expect(after).toHaveLength(before.length);
    expect(after[0]).toBe(first);
    expect(after[1]).toBe(second);
    expect(after[0].checked).toBe(true);
    expect(after[1].checked).toBe(true);
    expect(after.filter(checkbox => checkbox.checked)).toHaveLength(2);
    expect(
      after
        .slice(0, 2)
        .map(checkbox => checkbox.closest("[data-asset-id]")!.getAttribute("data-asset-id")),
    ).toEqual(selectedIds);
    // Same wrapper: nothing remounted, so loaded pages survived too.
    expect(gridWrap()).toBe(wrap);
  });

  it("wide is unchanged", async () => {
    const main = await renderFilesApp({ narrow: false });

    // The drawer toggle is the narrow layout's control: the wide rail is always
    // in the flow, so nothing in the bar claims it.
    expect(screen.queryByRole("button", { name: "Destinations" })).toBeNull();
    const railEl = rail();
    expect(railEl.hasAttribute("hidden")).toBe(false);
    expect(railEl.getAttribute("role")).toBeNull();
    expect(railEl.getAttribute("aria-modal")).toBeNull();
    // The wide rail is a landmark, not a dialog: the library's own location
    // picker is the complementary landmark, and the destination list sits above
    // it in the same rail.
    expect(screen.getByRole("complementary", { name: "Main" })).toBeTruthy();
    expect(within(rail()).getByRole("navigation", { name: "Destinations" })).toBeTruthy();
    expect(document.querySelector(".folder-drawer-scrim")).toBeNull();

    const wrap = armVirtualiser(main);
    await waitFor(() => expect(mountedRowIndexes().length).toBeGreaterThan(0));
    const rowCount = rowCountFor(TOTAL_ASSETS);
    for (const offset of [700, 2500]) {
      scrollGrid(main, offset);
      await waitFor(() => expect(mountedRowIndexes()).toEqual(expectedRows(offset, rowCount)));
      expect(mountedRowIndexes().length).toBeLessThan(rowCount);
    }
    expect(gridWrap()).toBe(wrap);
  });

  it("the Destinations toggle exists at every destination", async () => {
    await renderFilesApp();
    const toggle = drawerToggle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-controls")).toBe("app-rail");
    // The bar carries no destination links: the one destination list is in the
    // rail, behind this toggle at narrow.
    expect(screen.getByRole("banner").querySelectorAll("a[aria-current]")).toHaveLength(0);

    // Settings.
    fireEvent.click(toggle);
    fireEvent.click(destinationLink("Settings"));
    expect(await screen.findByText("Settings view")).toBeTruthy();
    expect(window.location.pathname).toBe("/settings");
    // The sheet closed on the way and handed focus back to its own toggle.
    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(document.activeElement).toBe(toggle);
    expect(document.activeElement).not.toBe(document.body);
    // And the toggle - hence the rail - is still there.
    expect(drawerToggle()).toBe(toggle);

    // Audit.
    fireEvent.click(toggle);
    fireEvent.click(destinationLink("Audit"));
    expect(await screen.findByText("Audit view")).toBeTruthy();
    expect(window.location.pathname).toBe("/audit");
    expect(rail().hasAttribute("hidden")).toBe(true);
    expect(drawerToggle()).toBe(toggle);

    // Review, which resolves to the role's queue and rewrites the URL.
    fireEvent.click(toggle);
    fireEvent.click(destinationLink("Review"));
    expect(await screen.findByText("Review view")).toBeTruthy();
    await waitFor(() => expect(window.location.pathname).toBe("/review/bundles"));
    expect(drawerToggle()).toBe(toggle);

    // The rail's active destination is the one the toggle opened onto.
    fireEvent.click(toggle);
    expect(destinationLink("Review").getAttribute("aria-current")).toBe("page");
  });

  it("leaving a destination returns focus to the rail's active destination link", async () => {
    await renderFilesApp({ narrow: false });

    const projects = destinationLink("Projects");
    // jsdom's click does not focus the anchor the way a browser's activation
    // does, so the route change finds focus on <body> - exactly the state the
    // fallback exists for.
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.click(projects);

    expect(await screen.findByText("Project view")).toBeTruthy();
    expect(window.location.pathname).toBe("/projects");
    const current = destinations().querySelector<HTMLElement>('a[aria-current="page"]');
    expect(current).not.toBeNull();
    expect(current!.textContent).toBe("Projects");
    expect(document.activeElement).toBe(current);
    expect(document.activeElement).not.toBe(document.body);

    // And back: the Library destination renders a `PageHeader`, so its heading
    // takes focus (child effects flush before the parent's fallback, which then
    // stands down). Projects above is a stand-in with no header, which is exactly
    // the case the rail-link fallback still owns.
    const library = destinationLink("Library");
    (document.activeElement as HTMLElement).blur();
    fireEvent.click(library);
    expect(await screen.findByText("Asset 1")).toBeTruthy();
    expect(window.location.pathname).toBe("/library");
    expect(destinationLink("Library").getAttribute("aria-current")).toBe("page");
    expect(document.activeElement).toBe(document.querySelector("[data-page-heading]"));
    expect(document.activeElement).not.toBe(document.body);
  });

  it("the rail and its Destinations toggle exist at Projects too", async () => {
    stubNarrow(true);
    window.history.replaceState(null, "", "/projects");
    render(<App />);

    expect(await screen.findByText("Project view")).toBeTruthy();
    // There is no mode any more, so nothing can hide the rail: it is closed at
    // narrow for the one reason it is ever closed, and the toggle is present.
    const toggle = drawerToggle();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    const railEl = rail();
    expect(railEl.hasAttribute("hidden")).toBe(true);
    expect(railEl.getAttribute("data-drawer-state")).toBe("closed-narrow");
    expect(railEl.getAttribute("role")).toBeNull();
    expect(railEl.getAttribute("aria-modal")).toBeNull();
    expect(document.querySelector(".folder-drawer-scrim")).toBeNull();

    // What the rail holds at a destination other than the Library is the
    // destination list - and NOT the folder tree, which is the Library's
    // location picker alone.
    fireEvent.click(toggle);
    expect(railEl.getAttribute("role")).toBe("dialog");
    expect(destinationLink("Projects").getAttribute("aria-current")).toBe("page");
    expect(railEl.querySelector("aside")).toBeNull();
  });
});

describe("App project picker hand-off", () => {
  // The Library-view half of the owner's report: "Same as when I create a project
  // from the Files view. I have to refresh the whole thing." `AssetGrid` and
  // `ProjectPickerDialog` are the REAL components here, so this is the App link
  // of the chain tested end to end; the grid link is pinned in
  // `AssetGrid.project.test.tsx` and the picker link in `ProjectPickerDialog.test.tsx`.
  //
  // `listProjects` is left UNRESOLVED for the whole test. The picker's own list
  // therefore never paints and App's list effect never answers, so the only way a
  // row can appear in the projects pane is the append App was given.

  const serverRow: Project = {
    id: "p-picker",
    name: "Made from Files",
    description: null,
    creator: null,
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "own",
    systems: [],
    cover_asset_id: "asset-9",
    cover_thumb_url: "/api/assets/asset-9/thumb?v=4",
    asset_count: 0,
    total_size: 0,
    metadata_json: {},
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };

  function paneReadout(): { ids: string[]; open: string } {
    const text = (testId: string): string =>
      document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";
    const ids = text("project-ids");
    return { ids: ids ? ids.split(",") : [], open: text("open-project") };
  }

  /** Tick one card and open the picker from the bulk bar. */
  async function openPickerFromSelection(): Promise<HTMLElement> {
    const boxes = cardCheckboxes();
    fireEvent.click(boxes[0]);
    const bar = within(screen.getByTestId("bulk-action-bar"));
    fireEvent.click(bar.getByRole("button", { name: "Add to project…" }));
    return screen.findByRole("dialog", { name: "Add to project" });
  }

  it("appends what the picker created, and lands on nothing", async () => {
    listProjectsMock.mockReturnValue(new Promise<Project[]>(() => {}));
    createProjectMock.mockResolvedValue(serverRow);
    addProjectAssetsMock.mockResolvedValue({ added: ["asset-1"], skipped: [], failed: [] });
    await renderFilesApp({ narrow: false });

    const dialog = await openPickerFromSelection();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "New project name" }), {
      target: { value: "Made from Files" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create and add" }));

    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(addProjectAssetsMock).toHaveBeenCalledTimes(1));
    expect(createProjectMock).toHaveBeenCalledWith({ name: "Made from Files" });

    // No landing: the operator was mid-edit choosing which project to add to, so
    // nothing may change the destination or open a project and abandon that
    // choice. The URL is the only navigation state, so it is what says so.
    expect(window.location.pathname).toBe("/library");
    expect(screen.getByText("Asset 1")).toBeTruthy();
    // (`open-project` is unreadable while the pane has never mounted - which is
    // itself proof nothing landed there. It is read after the destination visit
    // below, and the Library's own grid is what the review is still sitting on.)
    expect(screen.queryByText("Project view")).toBeNull();

    // And still: the row reached App's list, from the append alone - the pane
    // mounts only on a visit to Projects, and the request that could have
    // replaced its contents is still outstanding.
    fireEvent.click(destinationLink("Projects"));
    expect(await screen.findByText("Project view")).toBeTruthy();
    expect(window.location.pathname).toBe("/projects");
    await waitFor(() => expect(paneReadout().ids).toContain("p-picker"));
    expect(paneReadout().open).toBe("none");
    // The create asked for the server's row, not a client-side sketch of one.
    expect(paneReadout().ids.filter(id => id === "p-picker")).toHaveLength(1);
  });

  it("never reports the picker's create as an import, even when the add fails", async () => {
    listProjectsMock.mockReturnValue(new Promise<Project[]>(() => {}));
    createProjectMock.mockResolvedValue(serverRow);
    addProjectAssetsMock.mockRejectedValue(new Error("Editor or administrator access required"));
    await renderFilesApp({ narrow: false });

    const dialog = await openPickerFromSelection();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "New project name" }), {
      target: { value: "Made from Files" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create and add" }));

    await waitFor(() => expect(createProjectMock).toHaveBeenCalledTimes(1));
    // The dialog survives the failed add (the operator retries it), so a landing
    // here would be doubly wrong: it would tear the retry out of their hands.
    expect(await screen.findByRole("dialog", { name: "Add to project" })).toBeTruthy();
    expect(window.location.pathname).toBe("/library");
    expect(screen.getByText("Asset 1")).toBeTruthy();

    fireEvent.click(destinationLink("Projects"));
    // The project exists, so the list owns it - append only, no landing.
    await waitFor(() => expect(paneReadout().ids).toContain("p-picker"));
    expect(paneReadout().open).toBe("none");
  });
});
