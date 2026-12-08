// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler, createRef, type ReactElement } from "react";

import { type Asset, type Folder } from "../lib/api";
import { AssetNotFoundError } from "../lib/api/assets";
import {
  ESTIMATED_ROW_HEIGHT,
  GRID_GAP_PX,
  OVERSCAN_ROWS,
  colsForWidth,
  computeVirtualWindow,
  rowOffsets,
  rowsTotal,
} from "../lib/virtualGrid";

vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  addProjectAssets: vi.fn(),
  batchDeleteAssets: vi.fn(),
  batchMoveAssets: vi.fn(),
  batchSetMeta: vi.fn(),
  batchSetTags: vi.fn(),
  createProject: vi.fn(),
  createFolder: vi.fn(),
  deleteAsset: vi.fn(),
  deleteAssetFile: vi.fn(),
  deletePreparedPrint: vi.fn(),
  downloadZip: vi.fn(),
  fileUrl: vi.fn((rel: string) => rel),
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
  listFolders: vi.fn(async () => []),
  listProjects: vi.fn(async () => []),
  listCreators: vi.fn(async () => []),
  listTags: vi.fn(async () => []),
  setTags: vi.fn(),
  updateAssetFolder: vi.fn(),
  updateAssetMeta: vi.fn(),
  uploadAsset: vi.fn(),
  uploadAssetFile: vi.fn(),
}));

// The per-card Re-scan reaches `startLibraryScan` through the DOMAIN module: the
// barrel no longer re-exports it (a scan is started by the operations surface
// now), so this is the one mock that seam needs.
const settingsApi = vi.hoisted(() => ({ startLibraryScan: vi.fn() }));
vi.mock("../lib/api/settings", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/settings")>()),
  startLibraryScan: settingsApi.startLibraryScan,
}));

vi.mock("./ModelViewer", () => ({
  default: () => null,
  ModelSnapshot: () => null,
}));

vi.mock("./LightBurnPreview", () => ({
  default: () => null,
}));

import { assetHref, folderHref } from "../lib/route";
import AssetGrid from "./asset-grid/AssetGrid";
import { GROUP_CARD_CAP } from "./asset-grid/assetGridMeta";
import Toaster from "./Toaster";
import { resetToasts } from "../lib/toast";
import { startLibraryScan } from "../lib/api/settings";
import {
  batchDeleteAssets,
  batchMoveAssets,
  batchSetMeta,
  batchSetTags,
  createFolder,
  deleteAsset,
  deleteAssetFile,
  deletePreparedPrint,
  fileUrl,
  getAssetDeletePreview,
  getLibraryScanStatus,
  listAssetFileLimits,
  listAssetFiles,
  listAssets,
  listCreators,
  listFolders,
  listTags,
  renameAssetFile,
  reorderAssetFiles,
  setTags,
  updateAssetFolder,
  updateAssetMeta,
  uploadAsset,
  uploadAssetFile,
} from "../lib/api";

const listAssetsMock = vi.mocked(listAssets);
const listCreatorsMock = vi.mocked(listCreators);
const listTagsMock = vi.mocked(listTags);
const listFoldersMock = vi.mocked(listFolders);
const batchDeleteAssetsMock = vi.mocked(batchDeleteAssets);
const batchMoveAssetsMock = vi.mocked(batchMoveAssets);
const batchSetMetaMock = vi.mocked(batchSetMeta);
const batchSetTagsMock = vi.mocked(batchSetTags);
const setTagsMock = vi.mocked(setTags);
const fileUrlMock = vi.mocked(fileUrl);
const deleteAssetMock = vi.mocked(deleteAsset);
const startLibraryScanMock = vi.mocked(startLibraryScan);
const getLibraryScanStatusMock = vi.mocked(getLibraryScanStatus);
const updateAssetMetaMock = vi.mocked(updateAssetMeta);
const updateAssetFolderMock = vi.mocked(updateAssetFolder);
const uploadAssetMock = vi.mocked(uploadAsset);
const uploadAssetFileMock = vi.mocked(uploadAssetFile);
const createFolderMock = vi.mocked(createFolder);
const deleteAssetFileMock = vi.mocked(deleteAssetFile);
const deletePreparedPrintMock = vi.mocked(deletePreparedPrint);
const getAssetDeletePreviewMock = vi.mocked(getAssetDeletePreview);
const listAssetFilesMock = vi.mocked(listAssetFiles);
const listAssetFileLimitsMock = vi.mocked(listAssetFileLimits);
const renameAssetFileMock = vi.mocked(renameAssetFile);
const reorderAssetFilesMock = vi.mocked(reorderAssetFiles);

const NO_FILE_LIMITS = {
  count: 0,
  total_bytes: 0,
  max_count: 0,
  max_file_bytes: 0,
  max_total_bytes: 0,
};

/** Chip requests are asserted in the mode-aware filter tests; default them to none. */
beforeEach(() => {
  listTagsMock.mockReset();
  listTagsMock.mockResolvedValue([]);
  // The bulk-delete dialog always asks for a preview; default it to "no snapshot".
  getAssetDeletePreviewMock.mockReset();
  getAssetDeletePreviewMock.mockResolvedValue({ assets: 0, files: 0, bytes: 0, snapshot: null });
});

/** The toast stack, scoped so `BulkActionBar`'s own `role="alert"` is never hit. */
function toaster() {
  return within(screen.getByTestId("toaster"));
}

function renderWithToaster(ui: ReactElement) {
  return render(
    <>
      {ui}
      <Toaster />
    </>
  );
}

/** Status payload of an idle library scan, as the API reports it. */
function idleScanStatus(): Awaited<ReturnType<typeof getLibraryScanStatus>> {
  return {
    running: false,
    started_at: null,
    finished_at: null,
    scope: "",
    registered: 0,
    known: 0,
    ignored: 0,
    missing: 1,
    failed: 0,
    errors: [],
  };
}

/** Query arguments of the `index`th `listAssets` call, with paging made explicit. */
function callQuery(index: number) {
  const params = listAssetsMock.mock.calls[index]?.[0];
  if (!params || params.limit === undefined || params.offset === undefined) {
    throw new Error(`listAssets call ${index} was missing an explicit paging window`);
  }
  const { limit, offset } = params;
  return { ...params, limit, offset };
}

/**
 * The per-card selectors only. Each card's checkbox is named "Select <asset>"
 * (3b), and the selection bar's tri-state box is named "Select all" (S3), so
 * the bar is excluded explicitly rather than by the name regex.
 */
function cardCheckboxes(): HTMLInputElement[] {
  return (screen.getAllByRole("checkbox", { name: /^Select / }) as HTMLInputElement[]).filter(
    checkbox => checkbox.closest('[data-testid="bulk-action-bar"]') === null,
  );
}

/** Cards are the only nodes carrying the asset id, so this is never ambiguous. */
function cardFor(assetId: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(`[data-asset-id="${assetId}"]`);
  if (!card) throw new Error(`card ${assetId} is not rendered`);
  return card;
}

/**
 * Opens a card's kebab and returns the menu.
 *
 * The menu is portalled to `document.body` (the card is `overflow-hidden`, so
 * an in-flow menu would be clipped), which means it is NEVER inside the card
 * and must always be queried at screen scope.
 */
function openCardMenu(card: HTMLElement): HTMLElement {
  fireEvent.click(within(card).getByRole("button", { name: "More actions" }));
  return screen.getByRole("menu");
}

/** Closes the open menu through its own keyboard path, as a user would. */
function closeCardMenu(menu: HTMLElement): void {
  fireEvent.keyDown(menu, { key: "Escape" });
}

/** Menu item labels in DOM order, which is the order the card built them in. */
function menuItemLabels(menu: HTMLElement): string[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map(item => item.textContent ?? "");
}

/**
 * The rendered row window implied by the shipped geometry for `offset`.
 *
 * Derived from `computeVirtualWindow` rather than from `ceil(viewport/stride)`:
 * the visible row count depends on the offset's phase inside a row, so a naive
 * ceiling silently under-counts whenever the estimate changes.
 */
function expectedCardsAt(offset: number, rowCount: number, viewportHeight = 768): number {
  const tops = rowOffsets(new Array<number>(rowCount).fill(0));
  const total = rowsTotal(new Array<number>(rowCount).fill(0));
  const range = computeVirtualWindow({ offset, viewportHeight, tops, total });
  return (range.endRow - range.startRow + 1) * colsForWidth(window.innerWidth);
}

const assets: Asset[] = [
  {
    id: "a1",
    name: "Calibration cube",
    filename: "calibration-cube.stl",
    mime: "model/stl",
    size: 1200,
    tags: ["pla"],
    url: "/api/assets/a1/file",
    thumb_url: "/api/assets/a1/thumb",
    supporting_file_count: 0,
  },
  {
    id: "b2",
    name: "Spool holder",
    filename: "spool-holder.stl",
    mime: "model/stl",
    size: 3400,
    tags: [],
    url: "/api/assets/b2/file",
    thumb_url: "/api/assets/b2/thumb",
    supporting_file_count: 1,
  },
  {
    id: "c3",
    name: "Engraved sign",
    filename: "engraved-sign.png",
    mime: "image/png",
    size: 900,
    tags: ["sign"],
    url: "/api/assets/c3/file",
    thumb_url: "/api/assets/c3/thumb",
    supporting_file_count: 0,
  },
];

/** Asset whose backing file is gone from storage but whose entry still exists. */
const missingAsset: Asset = {
  id: "m4",
  name: "Lost model",
  filename: "lost-model.stl",
  mime: "model/stl",
  size: 2200,
  tags: [],
  url: "/api/assets/m4/file",
  thumb_url: "/api/assets/m4/thumb",
  supporting_file_count: 0,
  missing_since: "2026-10-27T11:31:34+00:00",
};

/** Fixture asset for paged batches: no 3D extensions and a thumb, so no WebGL path. */
function makeAsset(batch: number, index: number): Asset {
  const id = `page${batch}-item${index}`;
  return {
    id,
    name: `Page ${batch} item ${index}`,
    filename: `${id}.png`,
    mime: "image/png",
    size: 1000 + index,
    tags: [],
    url: `/api/assets/${id}/file`,
    thumb_url: `/api/assets/${id}/thumb`,
    supporting_file_count: 0,
  };
}

function makeBatch(batch: number, size: number): Asset[] {
  return Array.from({ length: size }, (_, i) => makeAsset(batch, i + 1));
}

/** Flat fixture order: the server sorts name ascending and the client keeps it. */
const flatAssets = [...assets].sort((a, b) => a.name.localeCompare(b.name));

/**
 * `fileUrl` call counts per asset URL: a faithful card-body render counter.
 * `renderPreviewContent` runs on every card render and unconditionally calls
 * `fileUrl(asset.url)`.
 */
function cardBodyCounts(): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const asset of assets) {
    counts[asset.id] = fileUrlMock.mock.calls.filter(([url]) => url === asset.url).length;
  }
  return counts;
}

/**
 * Guards the probe itself: a count of zero for any asset would let a
 * "did not re-render" assertion pass because nothing was ever rendered.
 */
function expectProbeCovered(counts: Record<string, number>): void {
  for (const asset of assets) {
    expect(counts[asset.id], `fileUrl was never called for ${asset.id}`).toBeGreaterThan(0);
  }
  const mountedCardCount = cardCheckboxes().length;
  expect(fileUrlMock.mock.calls.length).toBeGreaterThanOrEqual(mountedCardCount);
}

async function renderFirstBatch(): Promise<HTMLInputElement> {
  render(<AssetGrid canContribute canDelete theme="dark" />);
  await waitFor(() => expect(listAssets).toHaveBeenCalledTimes(1));
  await screen.findByText("Calibration cube");
  await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
  return screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
}

function sortSelect(): HTMLSelectElement {
  const found = screen
    .getAllByRole("combobox")
    .find(el =>
      Array.from((el as HTMLSelectElement).options).some(o => o.value === "folder"),
    );
  if (!found) throw new Error("sort control not rendered");
  return found as HTMLSelectElement;
}

/**
 * jsdom has no layout, so a `DOMRect`-shaped value has to be supplied by hand.
 * Only `top` (offset math) and `height` (scroll extent) are meaningful.
 */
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

type HarnessProps = {
  folderId?: string | null;
  unfiled?: boolean;
  foldersVersion?: number;
  assetsVersion?: number;
  onNavigateFolder?: (id: string | null) => void;
  onAssetsFiled?: () => void;
  counts?: { total: number; unfiled: number; missing: number } | null;
};

/** Whether `later` comes after `earlier` in document order. */
function isFollowedBy(earlier: Node, later: Node): boolean {
  return (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/**
 * Renders the grid inside a real scroll container and gives jsdom the two
 * numbers a browser would provide: a 768px-tall scroller (`clientHeight`) and
 * an emulated scroll position. `stubGridRect` supplies the grid wrapper's rect
 * so `offset` is derived purely from `scrollTop`.
 */
function renderHarness(initialProps: HarnessProps = {}) {
  const scrollerRef = createRef<HTMLDivElement>();
  const tree = (props: HarnessProps) => (
    <div ref={scrollerRef} data-testid="asset-scroller">
      <AssetGrid canContribute canDelete theme="dark" scrollElementRef={scrollerRef} {...props} />
    </div>
  );
  const utils = render(tree(initialProps));
  const scroller = scrollerRef.current;
  if (!scroller) throw new Error("scroll harness did not mount");
  Object.defineProperty(scroller, "clientHeight", { value: 768, configurable: true });
  vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(rectOf(0, 768));
  return {
    ...utils,
    scroller,
    rerenderGrid: (props: HarnessProps) => utils.rerender(tree(props)),
  };
}

/**
 * Makes the grid wrapper's rect track the scroller's `scrollTop`, which is
 * exactly what the browser reports for a real scroll (and what jsdom cannot
 * do by itself). Call after the first paint.
 */
function stubGridRect(scroller: HTMLDivElement): HTMLElement {
  const gridWrap = document.querySelector<HTMLElement>("[data-virtual-grid]");
  if (!gridWrap) throw new Error("virtual grid wrapper not rendered");
  vi.spyOn(gridWrap, "getBoundingClientRect").mockImplementation(() =>
    rectOf(-scroller.scrollTop, 0),
  );
  return gridWrap;
}

function scrollGrid(scroller: HTMLElement, top: number) {
  scroller.scrollTop = top;
  fireEvent.scroll(scroller);
}

function mountedRowIndexes(): number[] {
  return Array.from(document.querySelectorAll("[data-row-index]")).map(el =>
    Number(el.getAttribute("data-row-index")),
  );
}

function checkboxCount(): number {
  // Card selectors only: each is named "Select <asset>". The selection bar's
  // tri-state box is named "Select all", so the bar is excluded explicitly.
  return screen
    .queryAllByRole("checkbox", { name: /^Select / })
    .filter(checkbox => checkbox.closest('[data-testid="bulk-action-bar"]') === null).length;
}

/** Observers still observing `target` (a `disconnect` empties the target list). */
function liveObserversFor(target: Element): FakeResizeObserver[] {
  return FakeResizeObserver.instances.filter(entry => entry.targets.includes(target));
}

/** Cards rendered inside the row wrapper at `rowIndex` (0 when unmounted). */
function rowCardCount(rowIndex: number): number {
  const row = document.querySelector(`[data-row-index="${rowIndex}"]`);
  if (!row) return 0;
  return row.querySelectorAll('input[type="checkbox"]').length;
}

/** Vendor-free, WebGL-free fixture: a png with a thumbnail. */
function makeSyntheticAsset(index: number, overrides: Partial<Asset> = {}): Asset {
  const id = `asset-${index}`;
  return {
    id,
    name: `Asset ${index}`,
    filename: `asset-${String(index).padStart(5, "0")}.png`,
    mime: "image/png",
    size: 10_000_000 - index,
    tags: [],
    url: `/api/assets/${id}/file`,
    thumb_url: `/api/assets/${id}/thumb`,
    supporting_file_count: 0,
    ...overrides,
  };
}

function makeSyntheticBatch(count: number, namePrefix = "Asset"): Asset[] {
  return Array.from({ length: count }, (_, i) => {
    const asset = makeSyntheticAsset(i + 1);
    const label = `${namePrefix} ${i + 1}`;
    return { ...asset, name: label };
  });
}

/**
 * Minimal stand-in for `ResizeObserver` (absent in jsdom). Tests drive it by
 * hand, mirroring the `FakeIntersectionObserver` in LightBurnPreview.test.tsx.
 */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  targets: Element[] = [];
  constructor(private readonly callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.targets.push(target);
  }
  unobserve(target: Element) {
    this.targets = this.targets.filter(entry => entry !== target);
  }
  disconnect() {
    this.targets = [];
  }
  takeRecords(): ResizeObserverEntry[] {
    return [];
  }
  static trigger(target: Element, sizes: { height?: number; width?: number }) {
    const observer = FakeResizeObserver.instances.find(entry => entry.targets.includes(target));
    if (!observer) throw new Error("target is not observed");
    observer.callback(
      [
        {
          target,
          contentRect: { height: sizes.height ?? 0, width: sizes.width ?? 0 },
        } as ResizeObserverEntry,
      ],
      observer as unknown as ResizeObserver,
    );
  }
}

describe("AssetGrid asset refresh", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({
      items: [...assets].sort((a, b) => a.name.localeCompare(b.name)),
      hasMore: false,
    });
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  it("keeps search, sort and selection and refetches exactly once when assets change", async () => {
    const { rerender } = render(<AssetGrid canContribute canDelete theme="dark" />);

    await waitFor(() => expect(listAssets).toHaveBeenCalledTimes(1));
    await screen.findByText("Calibration cube");
    expect(screen.getByText("Spool holder")).toBeTruthy();

    const firstCall = callQuery(0);
    expect(firstCall.offset).toBe(0);

    const searchInput = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "cube" } });
    expect(searchInput.value).toBe("cube");

    // The sort setting is the `Select` labelled `Sort` (3b): one control, and
    // the direction lives on its own `Sort ascending/descending` button.
    const sort = sortSelect();
    fireEvent.change(sort, { target: { value: "size" } });
    expect(sort.value).toBe("size");
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).sort).toBe("size");
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());

    const selection = cardCheckboxes()[0];
    fireEvent.click(selection);
    expect(selection.checked).toBe(true);

    const callsBefore = listAssetsMock.mock.calls.length;

    rerender(<AssetGrid canContribute canDelete theme="dark" assetsVersion={1} />);

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1));
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1);

    const refreshCall = callQuery(callsBefore);
    expect(refreshCall.q).toBe("cube");
    expect(refreshCall.sort).toBe("size");
    expect(refreshCall.offset).toBe(0);
    expect(refreshCall.limit).toBe(Math.max(firstCall.limit, assets.length));

    // The selection survives the refetch of the SAME listing.
    const selectionAfter = cardCheckboxes().find(el => el === selection);
    expect(selectionAfter).toBe(selection);
    expect(selection.isConnected).toBe(true);
    expect(selection.checked).toBe(true);

    // 3b: the selection bar takes the toolbar's place in the sticky slot (they
    // cross-fade, §7 row 5, so the toolbar is mounted-but-inert while it is up),
    // so clearing the selection is what brings the sort control back into reach.
    // Its value is the grid's `sortKey` state, which the refetch could not reset.
    fireEvent.click(
      within(screen.getByTestId("bulk-action-bar")).getByRole("button", { name: "Clear" }),
    );
    expect(sortSelect().value).toBe("size");
  });

  it("refetches both loaded pages in one call when assets change after loading more", async () => {
    let pageSize = 0;
    let callCount = 0;
    let firstBatch: Asset[] = [];
    let secondBatch: Asset[] = [];

    listAssetsMock.mockImplementation(async params => {
      callCount += 1;
      const limit = params?.limit ?? 0;
      const offset = params?.offset ?? 0;
      if (callCount === 1) {
        // Page size is derived from the viewport, so take it from the request.
        pageSize = limit;
        firstBatch = makeBatch(1, pageSize);
        return { items: firstBatch, hasMore: true };
      }
      if (callCount === 2) {
        secondBatch = makeBatch(2, pageSize);
        return { items: secondBatch, hasMore: false };
      }
      const loaded = [...firstBatch, ...secondBatch];
      return { items: loaded.slice(offset, offset + limit), hasMore: false };
    });

    const { scroller, rerenderGrid } = renderHarness();

    await waitFor(() => expect(listAssets).toHaveBeenCalledTimes(1));
    await screen.findByText("Page 1 item 1");
    expect(pageSize).toBeGreaterThan(1);
    const firstCall = callQuery(0);
    expect(firstCall.offset).toBe(0);
    expect(firstCall.limit).toBe(pageSize);

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    const loadMoreCall = callQuery(1);
    expect(loadMoreCall.offset).toBe(pageSize);
    expect(loadMoreCall.limit).toBe(pageSize);

    const callsBefore = listAssetsMock.mock.calls.length;

    rerenderGrid({ assetsVersion: 1 });

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1));
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1);

    const refreshCall = callQuery(callsBefore);
    expect(refreshCall.offset).toBe(0);
    expect(refreshCall.limit).toBe(pageSize * 2);

    // The grid is virtualized, so "both pages survived" is proven by their
    // contents: page 1 is mounted at the top, and page 2 is reachable by
    // scrolling to the end of the (now two-page tall) content.
    expect(screen.getByText("Page 1 item 1")).toBeTruthy();
    expect(screen.queryByText(`Page 2 item ${pageSize}`)).toBeNull();
    expect(checkboxCount()).toBeLessThan(pageSize * 2);

    const cols = colsForWidth(window.innerWidth);
    const rows = Math.ceil((pageSize * 2) / cols);
    const contentHeight = rows * ESTIMATED_ROW_HEIGHT + (rows - 1) * GRID_GAP_PX;

    stubGridRect(scroller);
    scrollGrid(scroller, contentHeight);

    await screen.findByText(`Page 2 item ${pageSize}`);
    expect(screen.queryByText("Page 1 item 1")).toBeNull();
  });

  // `renderPreviewContent` runs on every card render and unconditionally calls
  // `fileUrl(asset.url)`, so a per-URL call count is a faithful render counter
  // for a card's body. The helpers live at module scope because the interaction
  // and Profiler probes below need exactly the same fixture and baseline.
  describe("card render probe", () => {
    it("does not re-render existing cards while typing in the search box", async () => {
      const searchInput = await renderFirstBatch();
      const before = cardBodyCounts();
      expectProbeCovered(before);

      fireEvent.change(searchInput, { target: { value: "c" } });
      fireEvent.change(searchInput, { target: { value: "cu" } });

      expect(searchInput.value).toBe("cu");
      expect(cardBodyCounts()).toEqual(before);
      // Typing alone never refetches, same as before.
      expect(listAssets).toHaveBeenCalledTimes(1);
    });

    it("re-renders only the card whose selection changed", async () => {
      await renderFirstBatch();
      const checkboxes = cardCheckboxes();
      expect(checkboxes.length).toBe(flatAssets.length);

      // The first click flips `hasSelection` false -> true, which may legally
      // re-render every card; take the baseline after it settles.
      fireEvent.click(checkboxes[0]);
      expect(checkboxes[0].checked).toBe(true);
      const baseline = cardBodyCounts();
      expectProbeCovered(baseline);

      fireEvent.click(checkboxes[1]);
      expect(checkboxes[1].checked).toBe(true);

      const after = cardBodyCounts();
      expect(after[flatAssets[1].id]).toBe(baseline[flatAssets[1].id] + 1);
      expect(after[flatAssets[0].id]).toBe(baseline[flatAssets[0].id]);
      expect(after[flatAssets[2].id]).toBe(baseline[flatAssets[2].id]);
    });

    it("search still refetches with the typed query", async () => {
      const searchInput = await renderFirstBatch();
      expectProbeCovered(cardBodyCounts());

      fireEvent.change(searchInput, { target: { value: "cube" } });
      fireEvent.keyDown(searchInput, { key: "Enter" });

      await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
      const enterCall = callQuery(1);
      expect(enterCall.q).toBe("cube");
      expect(enterCall.offset).toBe(0);

      // The old toolbar's `Search` button is gone (3b: `SearchField` commits on
      // Enter only), so the second query is committed the same way.
      fireEvent.change(searchInput, { target: { value: "spool" } });
      fireEvent.keyDown(searchInput, { key: "Enter" });

      await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(3));
      const secondCall = callQuery(2);
      expect(secondCall.q).toBe("spool");
      expect(secondCall.offset).toBe(0);
    });
  });

  // The card body is the expensive subtree: if an interaction re-executes it,
  // every card's preview work is repeated. `fileUrl` call counts pin that.
  describe("card-body executions", () => {
    it("pins card-body executions per interaction", async () => {
      await renderFirstBatch();
      const checkboxes = cardCheckboxes();

      // Selection toggle: the clicked card repaints itself (+1); its neighbours
      // must not be re-executed at all (0).
      fireEvent.click(checkboxes[0]);
      const baseline = cardBodyCounts();
      fireEvent.click(checkboxes[1]);
      expect(cardBodyCounts()[flatAssets[1].id]).toBe(baseline[flatAssets[1].id] + 1);
      expect(cardBodyCounts()[flatAssets[0].id]).toBe(baseline[flatAssets[0].id]);
      expect(cardBodyCounts()[flatAssets[2].id]).toBe(baseline[flatAssets[2].id]);
      // The bar has taken the toolbar's place, so the search box is out of the
      // accessibility tree (it stays mounted, inert, so the swap can cross-fade).
      expect(screen.queryByRole("searchbox", { name: "Search" })).toBeNull();

      // Opening a kebab menu: the open state lives inside `CardMenu`, so the
      // card body is NOT re-executed (0). The plan for this ticket anticipated
      // 1 (a card-local open flag); 0 is the stronger result and is what the
      // measured probe reports.
      const beforeMenu = cardBodyCounts();
      const menu = openCardMenu(cardFor("a1"));
      expect(cardBodyCounts()).toEqual(beforeMenu);
      closeCardMenu(menu);

      // Clearing the selection is what makes the search box reachable again (it
      // was mounted and inert, never gone). Typing in it owns its draft in the DOM
      // (the field is uncontrolled), so no card body runs (0) and no refetch is
      // issued.
      fireEvent.click(
        within(screen.getByTestId("bulk-action-bar")).getByRole("button", { name: "Clear" }),
      );
      const beforeTyping = cardBodyCounts();
      const searchInput = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
      fireEvent.change(searchInput, { target: { value: "c" } });
      fireEvent.change(searchInput, { target: { value: "cu" } });
      expect(cardBodyCounts()).toEqual(beforeTyping);
      expect(listAssetsMock.mock.calls.length).toBe(1);
    });
  });

  // Commit counts are asserted; durations are only logged. jsdom has no layout,
  // so `actualDuration`/`baseDuration` there are timing noise, not a budget.
  describe("render commits", () => {
    it("commits at most once per interaction, durations logged only", async () => {
      const commits: { phase: string; actualDuration: number; baseDuration: number }[] = [];
      render(
        <Profiler
          id="asset-grid"
          onRender={(_id, phase, actualDuration, baseDuration) => {
            commits.push({ phase, actualDuration, baseDuration });
          }}
        >
          <AssetGrid canContribute canDelete theme="dark" />
        </Profiler>,
      );
      await waitFor(() => expect(listAssets).toHaveBeenCalledTimes(1));
      await screen.findByText("Calibration cube");
      await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());

      const logDurations = (label: string) => {
        console.log(
          `[AssetGrid profiler] ${label}:`,
          commits.map(c => ({ phase: c.phase, actual: c.actualDuration, base: c.baseDuration })),
        );
      };

      // The mount/fetch settle is not an interaction: measure from a clean slate.
      commits.length = 0;

      fireEvent.click(cardCheckboxes()[0]);
      logDurations("selection toggle");
      expect(commits).toHaveLength(1);

      commits.length = 0;
      const menu = openCardMenu(cardFor("a1"));
      logDurations("open kebab");
      expect(commits).toHaveLength(1);
      commits.length = 0;
      closeCardMenu(menu);
      commits.length = 0;

      // Two characters arriving in one input event do not commit a card or a
      // grid state: the field is uncontrolled, so only the DOM text changes (the
      // `card-body executions` test pins that too). Clearing the selection first
      // brings the toolbar (and its search box) back after the bar replaced it.
      fireEvent.click(
        within(screen.getByTestId("bulk-action-bar")).getByRole("button", { name: "Clear" }),
      );
      commits.length = 0;
      const searchInput = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
      fireEvent.change(searchInput, { target: { value: "cu" } });
      logDurations("typing");
      expect(commits.length).toBeLessThanOrEqual(1);
    });
  });

  // `img.loading` / `img.decoding` are undefined in jsdom 26, so only the
  // serialized attributes can be asserted here.
  describe("thumbnail loading hints", () => {
    it("marks card thumbnails lazy and async", async () => {
      render(<AssetGrid canContribute canDelete theme="dark" />);
      await screen.findByText("Calibration cube");
      await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());

      for (const asset of assets) {
        const img = screen.getByAltText(asset.filename);
        expect(img.getAttribute("loading")).toBe("lazy");
        expect(img.getAttribute("decoding")).toBe("async");
      }
    });

    it("marks svg fallback images lazy and async", async () => {
      const svgAsset: Asset = {
        id: "s4",
        name: "Logo",
        filename: "logo.svg",
        mime: "image/svg+xml",
        size: 10,
        tags: [],
        url: "/api/assets/s4/file",
        thumb_url: null,
        supporting_file_count: 0,
      };
      listAssetsMock.mockResolvedValue({ items: [svgAsset], hasMore: false });

      render(<AssetGrid canContribute canDelete theme="dark" />);

      const img = await screen.findByAltText("logo.svg");
      expect(img.getAttribute("loading")).toBe("lazy");
      expect(img.getAttribute("decoding")).toBe("async");
    });

    // "keeps the modal preview image eager with async decoding" pinned the
    // `<img>` the deleted modal drew - the shared renderer's `modal` variant,
    // which is exactly what the asset page mounts. The claim survives as "the
    // page's own image is eager with async decoding" in
    // `asset-page/AssetPage.test.tsx`; the card's own `loading="lazy"` is the
    // two cases above.
  });
});


describe("AssetGrid creator facet and server sort", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    listCreatorsMock.mockReset();
    listCreatorsMock.mockResolvedValue(["Ada", "Bob"]);
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  it("filters by creator through the exact server filter and shows the facet", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");

    // 3b: the creator select lives behind the `Creator` chip, and only exists
    // once the facet has loaded a name.
    fireEvent.click(await screen.findByRole("button", { name: "Creator" }));
    const creator = screen.getByRole("combobox", { name: "Creator" });
    expect(screen.getByRole("option", { name: "All creators" })).toBeTruthy();

    fireEvent.change(creator, { target: { value: "Ada" } });

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    const call = callQuery(1);
    expect(call.creator).toBe("Ada");
    expect(call.offset).toBe(0);
    expect(listCreatorsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ folder_id: undefined }),
    );
  });

  it("sends name/size/creator sorts to the server and resets the creator filter", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");
    expect(callQuery(0).sort).toBe("name");
    expect(callQuery(0).order).toBe("asc");

    fireEvent.change(sortSelect(), { target: { value: "creator" } });
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).sort).toBe("creator");

    fireEvent.click(await screen.findByRole("button", { name: "Creator" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Creator" }), {
      target: { value: "Ada" },
    });
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(3));
    expect(callQuery(2).creator).toBe("Ada");

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(4));
    expect(callQuery(3).creator).toBeUndefined();
    expect(callQuery(3).sort).toBe("creator");
  });

  it("keeps type and folder sorting client-side and sends no server sort key", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");

    fireEvent.change(sortSelect(), { target: { value: "type" } });
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).sort).toBeUndefined();
  });
});

// Attribution left the card in 3b: a grid reads by picture and name, so the
// designer ("By …") and uploader ("Added by …") lines are stated by the asset
// page's facts panel instead - `asset-page/AssetFacts.test.tsx`.
describe("files-mode \"not in any project\" filter", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  /** 3b: the filter is a `Chip` (a pressed button), not a checkbox. */
  function notInProjectChip(): HTMLButtonElement {
    return screen.getByRole("button", { name: "Not in any project" }) as HTMLButtonElement;
  }

  it("narrows the grid and the tag chips to unassigned assets when checked", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");
    const callsBefore = listAssetsMock.mock.calls.length;

    fireEvent.click(notInProjectChip());

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1));
    const refreshCall = callQuery(callsBefore);
    expect(refreshCall.not_in_project).toBe(true);
    // A filter change resets the paging window rather than keeping loaded pages.
    expect(refreshCall.offset).toBe(0);

    await waitFor(() =>
      expect(listTagsMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ not_in_project: true }),
      ),
    );
  });

  it("drops the flag from both requests when unchecked again", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");

    fireEvent.click(notInProjectChip());
    await waitFor(() => expect(notInProjectChip().getAttribute("aria-pressed")).toBe("true"));

    const callsBefore = listAssetsMock.mock.calls.length;
    fireEvent.click(notInProjectChip());

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1));
    expect(callQuery(callsBefore).not_in_project).toBeFalsy();
    expect(listTagsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ not_in_project: false }),
    );
  });

  it("sends no unassigned filter on first load", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");

    expect(notInProjectChip().getAttribute("aria-pressed")).toBe("false");
    expect(callQuery(0).not_in_project).toBeFalsy();
    expect(listTagsMock).toHaveBeenCalledTimes(1);
    expect(listTagsMock.mock.calls[0][0]).toEqual(
      expect.objectContaining({ not_in_project: false }),
    );
  });
});

describe("files-mode Unfiled pile", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    listCreatorsMock.mockReset();
    listCreatorsMock.mockResolvedValue([]);
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  it("scopes the grid, the tag chips and the creators to the library root", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" unfiled />);
    await screen.findByText("Calibration cube");

    await waitFor(() => expect(listCreatorsMock).toHaveBeenCalled());
    const params = callQuery(0);
    expect(params.unfiled).toBe(true);
    expect(params.folder_id).toBeUndefined();
    expect(listTagsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ unfiled: true, folder_id: undefined }),
    );
    expect(listCreatorsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ unfiled: true, folder_id: undefined }),
    );
  });

  it("sends neither an unfiled flag nor a folder id for All files", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");

    await waitFor(() => expect(listCreatorsMock).toHaveBeenCalled());
    const params = callQuery(0);
    expect(params.unfiled).not.toBe(true);
    expect(params.folder_id).toBeUndefined();
    expect(listTagsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ unfiled: false, folder_id: undefined }),
    );
    expect(listCreatorsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ unfiled: false, folder_id: undefined }),
    );
  });

  it("says the pile is empty honestly instead of leaving the page blank", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });

    render(<AssetGrid canContribute canDelete theme="dark" unfiled />);

    expect(await screen.findByText("Nothing unfiled")).toBeTruthy();
    expect(screen.getByText("Every asset is in a folder.")).toBeTruthy();
  });

  it("does not call an empty filtered result an empty pile", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    // One chip is enough to exercise the tag branch without any asset to tag.
    listTagsMock.mockResolvedValue(["pla"]);

    render(<AssetGrid canContribute canDelete theme="dark" unfiled />);
    await screen.findByText("Nothing unfiled");

    // A tag filter that matches nothing is an empty result, not an empty pile.
    // 3b: the tag chips only exist once the `Tag` chip reveals the panel.
    fireEvent.click(await screen.findByRole("button", { name: "Tag" }));
    fireEvent.click(await screen.findByRole("button", { name: "pla" }));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).tags).toEqual(["pla"]);
    expect(screen.queryByText("Nothing unfiled")).toBeNull();
    expect(screen.queryByText("Every asset is in a folder.")).toBeNull();
    expect(document.querySelector("[data-unfiled-empty-filter]")).toBeTruthy();

    // The same holds for a search: the pile is only "empty" when nothing narrows it.
    const searchInput = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "cube" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(3));
    expect(callQuery(2).q).toBe("cube");
    expect(screen.queryByText("Nothing unfiled")).toBeNull();
    expect(screen.queryByText("Every asset is in a folder.")).toBeNull();
  });
});

/**
 * The Files scopes and their labels (Mf-qmhx). Each scope has exactly one empty
 * state, and a filter that emptied the view is never described as an empty set.
 */
describe("Files-scope labels and empty states (Mf-qmhx)", () => {
  const scopeFolders: Folder[] = [
    { id: "p", name: "Parts", tags: [] },
    { id: "c1", name: "Brackets", tags: [], parent_id: "p" },
    { id: "c2", name: "Clamps", tags: [], parent_id: "p" },
  ];

  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    listTagsMock.mockReset();
    listTagsMock.mockResolvedValue([]);
    listCreatorsMock.mockReset();
    listCreatorsMock.mockResolvedValue([]);
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue(scopeFolders);
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  /** Types into the toolbar search and submits it, which is what narrows the grid. */
  async function searchFor(text: string): Promise<void> {
    const input = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    const callsBefore = listAssetsMock.mock.calls.length;
    fireEvent.change(input, { target: { value: text } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1));
  }

  it("says the library itself is empty in the All-files scope", async () => {
    const { container } = renderHarness();

    const empty = await waitFor(() => {
      const found = container.querySelector<HTMLElement>("[data-all-files-empty]");
      if (!found) throw new Error("all-files empty state not rendered");
      return found;
    });
    expect(within(empty).getByText("The library is empty")).toBeTruthy();
    expect(
      within(empty).getByText("Upload to Unfiled or a folder to get started."),
    ).toBeTruthy();
  });

  it("calls a filtered All-files result a filter, never an empty library", async () => {
    const { container } = renderHarness();
    await waitFor(() => expect(container.querySelector("[data-all-files-empty]")).toBeTruthy());

    await searchFor("nothing-matches-this");

    await waitFor(() =>
      expect(container.querySelector("[data-all-files-empty-filter]")).toBeTruthy(),
    );
    expect(container.querySelector("[data-all-files-empty]")).toBeNull();
    expect(screen.queryByText("The library is empty")).toBeNull();
  });

  it("names the query, the hidden rows and the way out of a filtered All-files result", async () => {
    // §6.8: a filtered-empty names the query and the count it hides, and offers
    // the one control that removes the narrowing. The count comes from the same
    // library total the h1 uses, because the whole matching set is loaded.
    const { container } = renderHarness({ counts: { total: 5, unfiled: 2, missing: 0 } });
    await waitFor(() => expect(container.querySelector("[data-all-files-empty]")).toBeTruthy());

    await searchFor("nothing-matches-this");

    const empty = await waitFor(() => {
      const found = container.querySelector<HTMLElement>("[data-all-files-empty-filter]");
      if (!found) throw new Error("filtered-empty block not rendered");
      return found;
    });
    expect(empty.textContent).toContain("Nothing matched “nothing-matches-this”.");
    expect(empty.textContent).toContain("5 rows are hidden by the search and filters.");
    expect(
      within(empty).getByRole("button", { name: "Clear search and filters" }),
    ).toBeTruthy();
  });

  it("clears the search and every filter when the filtered-empty action is used", async () => {
    // The old toolbar "Reset" cleared the chips and left `queryRef` applied, so
    // the search kept narrowing the grid after the operator cleared it. The
    // filtered-empty's action removes both and issues one fully-cleared read.
    listTagsMock.mockResolvedValue(["pla"]);
    const { container } = renderHarness({ counts: { total: 5, unfiled: 5, missing: 0 } });
    await waitFor(() => expect(container.querySelector("[data-all-files-empty]")).toBeTruthy());

    fireEvent.click(await screen.findByRole("button", { name: "Tag" }));
    fireEvent.click(await screen.findByRole("button", { name: "pla" }));
    const empty = await waitFor(() => {
      const found = container.querySelector<HTMLElement>("[data-all-files-empty-filter]");
      if (!found) throw new Error("filtered-empty block not rendered");
      return found;
    });

    fireEvent.click(within(empty).getByRole("button", { name: "Clear search and filters" }));

    await waitFor(() => {
      const last = callQuery(listAssetsMock.mock.calls.length - 1);
      expect(last.q ?? "").toBe("");
      expect(last.tags ?? []).toEqual([]);
      expect(last.not_in_project).toBeFalsy();
    });
    // The unfiltered state is what came back: no longer a filtered result.
    expect(container.querySelector("[data-all-files-empty]")).toBeTruthy();
    expect(container.querySelector("[data-all-files-empty-filter]")).toBeNull();
  });

  it("says a folder's hidden rows are not counted instead of inventing a number", async () => {
    // A folder has no library-wide denominator, so an exact hidden count would
    // be a different question's answer. The block says the number is unknowable.
    const { container } = renderHarness({
      folderId: "c1",
      counts: { total: 5, unfiled: 2, missing: 0 },
    });
    await waitFor(() => expect(container.querySelector("[data-folder-empty]")).toBeTruthy());

    await searchFor("nothing-matches-this");

    const empty = await waitFor(() => {
      const found = container.querySelector<HTMLElement>("[data-folder-empty-filter]");
      if (!found) throw new Error("filtered-empty block not rendered");
      return found;
    });
    expect(empty.textContent).toContain("This scope's size is not known");
    expect(empty.textContent).toContain("Nothing matched “nothing-matches-this”.");
    // Never a fabricated exact figure, and never 0.
    expect(empty.textContent).not.toMatch(/\d+ rows? (?:is|are) hidden/);
  });

  it("says an empty folder lists only its own files, not its subfolders'", async () => {
    // `c1` has no children, so the folder really is the whole view.
    const { container } = renderHarness({ folderId: "c1" });

    const empty = await waitFor(() => {
      const found = container.querySelector<HTMLElement>("[data-folder-empty]");
      if (!found) throw new Error("folder empty state not rendered");
      return found;
    });
    expect(within(empty).getByText("Nothing in this folder yet")).toBeTruthy();
    expect(empty.textContent).toContain("not included");
    expect(container.querySelector("[data-all-files-empty]")).toBeNull();
  });

  it("points at the subfolder tiles when a folder holds only subfolders", async () => {
    const { container } = renderHarness({ folderId: "p" });

    expect(
      await screen.findByText("No files directly in this folder — pick a subfolder above."),
    ).toBeTruthy();
    // The hint is not the "empty folder" state: the files may live one level down.
    expect(container.querySelector("[data-folder-empty]")).toBeNull();
  });

  it("blames the filter, not the subfolders, when a filter empties a folder", async () => {
    const { container } = renderHarness({ folderId: "p" });
    await screen.findByText("No files directly in this folder — pick a subfolder above.");

    await searchFor("nothing-matches-this");

    await waitFor(() =>
      expect(container.querySelector("[data-folder-empty-filter]")).toBeTruthy(),
    );
    expect(
      screen.queryByText("No files directly in this folder — pick a subfolder above."),
    ).toBeNull();
    expect(container.querySelector("[data-folder-empty]")).toBeNull();
  });

  it("says an empty unfiled pile is filtered, never that every asset is filed", async () => {
    listTagsMock.mockResolvedValue(["pla"]);
    const { container } = renderHarness({ unfiled: true });
    await screen.findByText("Nothing unfiled");

    // 3b: the chips are behind the `Tag` disclosure chip.
    fireEvent.click(await screen.findByRole("button", { name: "Tag" }));
    fireEvent.click(await screen.findByRole("button", { name: "pla" }));

    await waitFor(() =>
      expect(container.querySelector("[data-unfiled-empty-filter]")).toBeTruthy(),
    );
    expect(screen.queryByText("Nothing unfiled")).toBeNull();
    expect(container.querySelector("[data-unfiled-empty]")).toBeNull();
  });

  it("names the All-files scope as the current one", async () => {
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    const current = nav.querySelectorAll<HTMLElement>('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toBe("Library");
    expect(current[0].tagName).toBe("SPAN");
    expect(current[0].getAttribute("href")).toBeNull();
    // The result scope is the page itself, so there is no self-link back to it.
    expect(within(nav).queryAllByRole("link")).toEqual([]);
  });

  it("says the Unfiled scope's note describes the library root", async () => {
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    render(<AssetGrid canContribute canDelete theme="dark" unfiled />);
    await screen.findByText("Calibration cube");

    const nav = screen.getByRole("navigation", { name: "Breadcrumb" });
    if (!nav) throw new Error("breadcrumbs not rendered");
    // 3b moved the note out of the trail's sibling and into the page head's
    // meta line; the trail still must never hold prose of its own.
    const note = document.querySelector<HTMLElement>("[data-scope-note]");
    expect(note).not.toBeNull();
    expect(note?.textContent).toMatch(/library root/);
    expect(nav.contains(note)).toBe(false);
  });

  it("clears the selection when the Library scope changes but not when the listing is refetched", async () => {
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    const { rerenderGrid } = renderHarness();
    await screen.findByText("Calibration cube");

    const box = cardCheckboxes()[0];
    fireEvent.click(box);
    expect(box.checked).toBe(true);

    // A refetch of the SAME listing is not a scope change: the selection stays.
    rerenderGrid({ assetsVersion: 1 });
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(cardCheckboxes()[0].checked).toBe(true);

    // Moving to another folder is: the rows on screen are a different listing,
    // even when the same assets appear in it, so the bar must start empty.
    rerenderGrid({ folderId: "p", assetsVersion: 1 });
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(cardCheckboxes().every(candidate => !candidate.checked)).toBe(true);
    // The bar is null at zero, so its absence is the cleared selection.
    expect(screen.queryByTestId("bulk-action-bar")).toBeNull();
  });

  it("keeps the Add files entry after the breadcrumbs and before the toolbar", async () => {
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    renderHarness();
    await screen.findByText("Calibration cube");

    const breadcrumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    const addFiles = document.querySelector("[data-add-files]");
    const toolbar = screen.getByRole("searchbox", { name: "Search" });
    if (!breadcrumbs || !addFiles) throw new Error("breadcrumbs or Add files not rendered");

    // DOM order is tab order: the location, then the one way to add to it, then
    // the listing's own controls.
    expect(isFollowedBy(breadcrumbs, addFiles)).toBe(true);
    expect(isFollowedBy(addFiles, toolbar)).toBe(true);
  });
});

describe("virtualized flat grid", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    fileUrlMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    FakeResizeObserver.instances = [];
    cleanup();
  });

  it("bounds the DOM to the visible rows for a 2000-asset library", async () => {
    const total = 2000;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    const { scroller } = renderHarness();

    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));
    await screen.findByText("Asset 1");
    stubGridRect(scroller);

    // Derive the expectation from the shipped constants instead of hardcoding:
    // the window never renders more than the rows a 768px viewport covers plus
    // overscan on the far side.
    const cols = colsForWidth(window.innerWidth);
    const stride = ESTIMATED_ROW_HEIGHT + GRID_GAP_PX;
    const visibleRows = Math.ceil(768 / stride);
    const expectedTopRows = Math.min(Math.ceil(total / cols), visibleRows + OVERSCAN_ROWS);

    expect(checkboxCount()).toBe(expectedTopRows * cols);
    expect(checkboxCount()).toBeLessThan(100);
    expect(mountedRowIndexes()).toEqual(
      Array.from({ length: expectedTopRows }, (_, i) => i),
    );

    // A row deep in the list is not in the DOM at all, yet the content below is
    // accounted for by the bottom spacer.
    expect(screen.queryByText("Asset 1000")).toBeNull();
    const bottomSpacer = document.querySelector<HTMLElement>('[data-virtual-spacer="bottom"]');
    expect(bottomSpacer).toBeTruthy();
    expect(Number.parseFloat(bottomSpacer?.style.height ?? "0")).toBeGreaterThan(0);

    // A deep offset, derived from the shipped stride so the row (and therefore
    // the first asset) under the viewport top is a fixture, not a guess.
    const middleOffset = stride * 100;
    scrollGrid(scroller, middleOffset);

    await waitFor(() => expect(screen.queryByText("Asset 1")).toBeNull());
    const firstVisibleRow = Math.floor(middleOffset / stride);
    expect(screen.getByText(`Asset ${firstVisibleRow * cols + 1}`)).toBeTruthy();
    expect(mountedRowIndexes()[0]).toBe(firstVisibleRow - OVERSCAN_ROWS);
    // Same bound in the middle: overscan on both sides, still nowhere near 2000.
    expect(checkboxCount()).toBe(expectedCardsAt(middleOffset, Math.ceil(total / cols)));
    expect(checkboxCount()).toBeLessThan(100);
  });

  it("keeps the scroll position across sort and search changes", async () => {
    const total = 60;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    const { scroller } = renderHarness();

    await screen.findByText("Asset 1");
    stubGridRect(scroller);

    const cols = colsForWidth(window.innerWidth);
    const stride = ESTIMATED_ROW_HEIGHT + GRID_GAP_PX;
    const totalRows = Math.ceil(total / cols);

    const offset = 1400;
    scrollGrid(scroller, offset);

    await waitFor(() => expect(screen.queryByText("Asset 1")).toBeNull());
    const firstVisibleRow = Math.floor(offset / stride);
    expect(screen.getByText(`Asset ${firstVisibleRow * cols + 1}`)).toBeTruthy();
    // The DOM is exactly the geometry's window at this offset; the visible row
    // count depends on the offset's phase inside a row, so it is derived rather
    // than ceiling the viewport/stride ratio.
    expect(checkboxCount()).toBe(expectedCardsAt(offset, totalRows));

    // A server-sorted key refetches, but the loaded page must not be re-sorted
    // client-side: the window stays at the same offset.
    fireEvent.change(sortSelect(), { target: { value: "size" } });

    await waitFor(() =>
      expect(screen.getByText(`Asset ${firstVisibleRow * cols + 1}`)).toBeTruthy(),
    );
    expect(scroller.scrollTop).toBe(offset);
    expect(screen.queryByText("Asset 60")).toBeNull();
    expect(screen.queryByText("Asset 1")).toBeNull();
    expect(checkboxCount()).toBe(expectedCardsAt(offset, totalRows));

    // A filtered result set of the same size must not snap the list back to the
    // top either.
    const filtered = makeSyntheticBatch(total, "Filtered").map((asset, index) => ({
      ...asset,
      id: `filtered-${index + 1}`,
      url: `/api/assets/filtered-${index + 1}/file`,
    }));
    listAssetsMock.mockResolvedValue({ items: filtered, hasMore: false });

    const searchInput = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "needle" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(3));
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    // The "size" sort is still active, so the window is unchanged: the same
    // mid-list position now holds the filtered set's same-index item.
    await waitFor(() =>
      expect(screen.getByText(`Filtered ${firstVisibleRow * cols + 1}`)).toBeTruthy(),
    );

    expect(scroller.scrollTop).toBe(offset);
    expect(screen.queryByText("Filtered 60")).toBeNull();
    expect(screen.queryByText(`Asset ${firstVisibleRow * cols + 1}`)).toBeNull();
    expect(checkboxCount()).toBeLessThan(100);
  });

  it("keeps selection when a selected card scrolls out of the window", async () => {
    const total = 60;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    const { scroller } = renderHarness();

    await screen.findByText("Asset 1");
    stubGridRect(scroller);

    const topRow = document.querySelector('[data-row-index="0"]');
    if (!topRow) throw new Error("first row was not rendered");
    const topBoxes = Array.from(
      topRow.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(topBoxes.length).toBeGreaterThanOrEqual(2);

    fireEvent.click(topBoxes[0]);
    // The first click flips `hasSelection`, which legally re-renders every card.
    fireEvent.click(topRow.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')[1]);
    expect(topBoxes[0].checked).toBe(true);
    expect(topBoxes[1].checked).toBe(true);

    scrollGrid(scroller, 1400);
    await waitFor(() => expect(screen.queryByText("Asset 1")).toBeNull());
    expect(screen.queryAllByText("Asset 2")).toHaveLength(0);

    scrollGrid(scroller, 0);
    await waitFor(() => expect(screen.getByText("Asset 1")).toBeTruthy());

    const restoredRow = document.querySelector('[data-row-index="0"]');
    if (!restoredRow) throw new Error("first row was not rendered after scrolling back");
    const restoredBoxes = Array.from(
      restoredRow.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(restoredBoxes[0].checked).toBe(true);
    expect(restoredBoxes[1].checked).toBe(true);
    expect(restoredBoxes[2].checked).toBe(false);
  });

  it("keeps the focused row mounted while the window moves", async () => {
    // Long enough that a far jump can leave the focused row behind without
    // clamping against the end of the content.
    const total = 300;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    const { scroller } = renderHarness();

    await screen.findByText("Asset 1");
    stubGridRect(scroller);

    const stride = ESTIMATED_ROW_HEIGHT + GRID_GAP_PX;
    const scrollOffset = 1400;
    scrollGrid(scroller, scrollOffset);
    await waitFor(() => expect(screen.queryByText("Asset 1")).toBeNull());

    // The first row the window renders is the overscan row just above the
    // first visible one; it is what a three-row scroll would leave behind.
    const firstVisibleRow = Math.floor(scrollOffset / stride);
    const bootRowIndex = firstVisibleRow - OVERSCAN_ROWS;
    const bootRow = document.querySelector(`[data-row-index="${bootRowIndex}"]`);
    if (!bootRow) throw new Error("overscan row was not rendered");
    const focused = bootRow.querySelector<HTMLButtonElement>("button");
    if (!focused) throw new Error("row has no button");
    focused.focus();
    expect(document.activeElement).toBe(focused);

    scrollGrid(scroller, scrollOffset + stride * 3);
    await waitFor(() => expect(mountedRowIndexes()[0]).toBe(bootRowIndex));
    const pinnedRow = document.querySelector(`[data-row-index="${bootRowIndex}"]`);
    expect(pinnedRow?.contains(document.activeElement)).toBe(true);

    // A long jump drops the pin (the DOM must stay bounded by the viewport) and
    // the row - with the focus inside it - is unmounted as usual.
    const jumpOffset = stride * 40;
    scrollGrid(scroller, jumpOffset);
    await waitFor(() =>
      expect(mountedRowIndexes()[0]).toBe(Math.floor(jumpOffset / stride) - OVERSCAN_ROWS),
    );
    expect(document.querySelector(`[data-row-index="${bootRowIndex}"]`)).toBeNull();
    expect(document.activeElement).not.toBe(focused);

    const cols = colsForWidth(window.innerWidth);
    expect(checkboxCount()).toBe(
      expectedCardsAt(jumpOffset, Math.ceil(total / cols)),
    );
  });

  it("measures rows, keeps the viewport anchored and keeps the spacers exact", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const total = 60;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    const { scroller } = renderHarness();

    await screen.findByText("Asset 1");
    stubGridRect(scroller);

    const offset = 1400;
    scrollGrid(scroller, offset);
    await waitFor(() => expect(screen.queryByText("Asset 1")).toBeNull());

    const rowIndexes = mountedRowIndexes();
    const firstVisibleRow = Math.floor(offset / (ESTIMATED_ROW_HEIGHT + GRID_GAP_PX));
    expect(rowIndexes[0]).toBe(firstVisibleRow - OVERSCAN_ROWS);

    // Every mounted row reports itself taller than the estimate. Rows above the
    // first visible row must be compensated by scrollTop so the content does
    // not jump; the spacers are then recomputed from the mixed heights.
    const measuredHeight = 500;
    act(() => {
      for (const rowIndex of rowIndexes) {
        const element = document.querySelector(`[data-row-index="${rowIndex}"]`);
        if (!element) throw new Error(`row ${rowIndex} is not rendered`);
        FakeResizeObserver.trigger(element, { height: measuredHeight });
      }
    });

    const rowsAboveViewport = firstVisibleRow - rowIndexes[0];
    expect(scroller.scrollTop).toBe(offset + rowsAboveViewport * (measuredHeight - ESTIMATED_ROW_HEIGHT));

    const cols = colsForWidth(window.innerWidth);
    const heights = new Array<number>(Math.ceil(total / cols)).fill(0);
    for (const rowIndex of rowIndexes) heights[rowIndex] = measuredHeight;
    const tops = rowOffsets(heights);
    const expectedTotal = rowsTotal(heights);
    const renderedRange = mountedRowIndexes();
    const lastRow = renderedRange[renderedRange.length - 1];

    const topSpacer = document.querySelector<HTMLElement>('[data-virtual-spacer="top"]');
    const bottomSpacer = document.querySelector<HTMLElement>('[data-virtual-spacer="bottom"]');
    expect(Number.parseFloat(topSpacer?.style.height ?? "-1")).toBe(
      tops[renderedRange[0]] - GRID_GAP_PX,
    );
    expect(Number.parseFloat(bottomSpacer?.style.height ?? "-1")).toBe(
      expectedTotal - (tops[lastRow] + heights[lastRow] + GRID_GAP_PX),
    );
  });

  it("re-observes the grid wrapper width after a grouped sort remounts it", async () => {
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const total = 12;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    const { scroller } = renderHarness();

    await screen.findByText("Asset 1");
    stubGridRect(scroller);

    // A 1200px wrapper fits SIX 176px tracks plus their gaps (3b), so 12 assets
    // chunk into two rows.
    const wideWidth = 1200;
    const wideCols = colsForWidth(wideWidth);
    expect(wideCols).toBe(6);
    const firstWrap = document.querySelector<HTMLElement>("[data-virtual-grid]");
    if (!firstWrap) throw new Error("virtual grid wrapper not rendered");
    const mountObservers = liveObserversFor(firstWrap);
    expect(mountObservers).toHaveLength(1);
    act(() => FakeResizeObserver.trigger(firstWrap, { width: wideWidth }));

    await waitFor(() => expect(rowCardCount(0)).toBe(wideCols));
    expect(mountedRowIndexes()).toEqual([0, 1]);

    // Grouped sorts never render `[data-virtual-grid]`, and the ref detaches...
    fireEvent.change(sortSelect(), { target: { value: "type" } });
    await waitFor(() => expect(document.querySelector("[data-virtual-grid]")).toBeNull());
    expect(liveObserversFor(firstWrap)).toHaveLength(0);

    // ...and switching back attaches the ref to the wrapper again (whether or
    // not React reuses the DOM node). That attachment must observe the width
    // afresh: a one-shot effect at mount would leave `cols` frozen at six.
    fireEvent.change(sortSelect(), { target: { value: "name" } });
    const remountedWrap = await waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-virtual-grid]");
      if (!element) throw new Error("virtual grid wrapper did not remount");
      return element;
    });
    const remountObservers = liveObserversFor(remountedWrap);
    expect(remountObservers).toHaveLength(1);
    expect(mountObservers).not.toContain(remountObservers[0]);

    const narrowWidth = 400;
    expect(colsForWidth(narrowWidth)).toBe(2);
    act(() => FakeResizeObserver.trigger(remountedWrap, { width: narrowWidth }));

    await waitFor(() => expect(rowCardCount(0)).toBe(2));
    expect(rowCardCount(1)).toBe(2);
    expect(screen.getByText("Asset 3")).toBeTruthy();
    expect(screen.getByText("Asset 4")).toBeTruthy();
  });

  it("caps each grouped row and expands it on demand", async () => {
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(30), hasMore: false });

    render(<AssetGrid canContribute canDelete theme="dark" />);

    await screen.findByText("Asset 1");
    fireEvent.change(sortSelect(), { target: { value: "type" } });

    const showAll = await screen.findByRole("button", { name: "Show all 30" });
    // 30 png assets collapse into one type group, capped at GROUP_CARD_CAP.
    expect(checkboxCount()).toBe(24);
    expect(screen.queryByText("Asset 30")).toBeNull();

    fireEvent.click(showAll);
    expect(await screen.findByRole("button", { name: "Show fewer" })).toBeTruthy();
    expect(screen.getByText("Asset 30")).toBeTruthy();
    expect(checkboxCount()).toBe(30);

    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(await screen.findByRole("button", { name: "Show all 30" })).toBeTruthy();
    expect(checkboxCount()).toBe(24);
  });
});

describe("AssetGrid missing assets", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: [missingAsset, ...assets], hasMore: false });
    deleteAssetMock.mockReset();
    startLibraryScanMock.mockReset();
    getLibraryScanStatusMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    cleanup();
  });

  it("shows a missing badge without hiding the asset", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);

    // 3b: the card's `File missing` banner is one danger `Badge` on the art; the
    // date lives in its `title`/`aria-label`, never in the visible word.
    await screen.findByLabelText(/^Missing since /);
    expect(screen.getByText(missingAsset.name)).toBeTruthy();
    expect(screen.getByText("Calibration cube")).toBeTruthy();

    const badge = within(cardFor(missingAsset.id)).getByLabelText(/^Missing since /);
    expect(badge.textContent).toBe("Missing");
    // The sentence that dates the loss is the asset page's ("says when the file
    // went missing, which the card has no room to say" in `AssetPage.test.tsx`).
    expect(within(cardFor(missingAsset.id)).queryByText(/since/)).toBeNull();
  });

  it("Forget entry opens the same delete dialog and requires the typed file name", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);

    await screen.findByLabelText(/^Missing since /);
    // `Forget entry` moved behind the card's kebab; the menu is portalled, so it
    // is queried at screen scope, never `within(card)`.
    const menu = openCardMenu(cardFor(missingAsset.id));
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Forget entry" }));

    const dialog = within(screen.getByRole("dialog", { name: /Forget/ }));
    expect(deleteAssetMock).not.toHaveBeenCalled();

    const forget = dialog.getByRole("button", { name: "Forget entry" }) as HTMLButtonElement;
    expect(forget.disabled).toBe(true);

    fireEvent.change(dialog.getByLabelText("Type the file name to confirm"), {
      target: { value: missingAsset.filename },
    });
    fireEvent.click(forget);

    await waitFor(() =>
      expect(deleteAssetMock).toHaveBeenCalledWith(missingAsset.id, missingAsset.filename),
    );
    for (const other of assets) {
      expect(deleteAssetMock).not.toHaveBeenCalledWith(other.id, other.filename);
    }
  });

  it("Re-scan starts a scan and refreshes when idle", async () => {
    startLibraryScanMock.mockResolvedValue(idleScanStatus());
    getLibraryScanStatusMock.mockResolvedValue(idleScanStatus());

    render(<AssetGrid canContribute canDelete theme="dark" />);

    await screen.findByLabelText(/^Missing since /);
    const callsBefore = listAssetsMock.mock.calls.length;

    fireEvent.click(
      within(openCardMenu(cardFor(missingAsset.id))).getByRole("menuitem", { name: "Re-scan" }),
    );

    await waitFor(() => expect(startLibraryScanMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1));
  });

  it("reports every status the card Re-scan reads", async () => {
    startLibraryScanMock.mockResolvedValue(idleScanStatus());
    getLibraryScanStatusMock.mockResolvedValue(idleScanStatus());
    const onScanStatus = vi.fn();

    render(<AssetGrid canContribute canDelete theme="dark" onScanStatus={onScanStatus} />);

    await screen.findByLabelText(/^Missing since /);
    fireEvent.click(
      within(openCardMenu(cardFor(missingAsset.id))).getByRole("menuitem", { name: "Re-scan" }),
    );

    // The POST's own return value and the status read that follows it.
    await waitFor(() => expect(onScanStatus).toHaveBeenCalledTimes(2));
    expect(onScanStatus).toHaveBeenCalledWith(idleScanStatus());
  });
});

describe("AssetGrid bulk actions", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue([]);
    batchDeleteAssetsMock.mockReset();
    batchMoveAssetsMock.mockReset();
    batchSetMetaMock.mockReset();
    batchSetTagsMock.mockReset();
    deleteAssetMock.mockReset();
    setTagsMock.mockReset();
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  /** Clicks the first `count` card checkboxes (flat grid order: filename asc). */
  function selectCards(count: number): HTMLInputElement[] {
    const boxes = cardCheckboxes().slice(0, count);
    for (const box of boxes) fireEvent.click(box);
    return boxes;
  }

  function bulkBar() {
    return within(screen.getByTestId("bulk-action-bar"));
  }

  /** The grid's asset-delete dialog (the bar's Delete opens it). */
  function deleteDialog() {
    return within(screen.getByRole("dialog", { name: /Delete/ }));
  }

  async function waitForGrid() {
    await screen.findByText("Calibration cube");
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
  }

  it("bulk delete issues one request for the whole selection", async () => {
    batchDeleteAssetsMock.mockImplementation(async ids => ({ deleted: ids, failed: [] }));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const callsBefore = listAssetsMock.mock.calls.length;

    selectCards(3);
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete…" }));
    fireEvent.click(deleteDialog().getByRole("button", { name: "Delete 3 items" }));

    await waitFor(() => expect(batchDeleteAssetsMock).toHaveBeenCalledTimes(1));
    const [requested, confirmCount] = batchDeleteAssetsMock.mock.calls[0];
    expect(requested).toHaveLength(3);
    expect(requested).toEqual(expect.arrayContaining(["a1", "b2", "c3"]));
    expect(confirmCount).toBe(3);
    expect(deleteAssetMock).not.toHaveBeenCalled();

    await waitFor(() => expect(screen.queryByText("Calibration cube")).toBeNull());
    expect(screen.queryByText("Spool holder")).toBeNull();
    expect(screen.queryByText("Engraved sign")).toBeNull();
    // The O(1) proof: no refetch, and no per-asset calls.
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
  });

  it("bulk delete sends the dialog's frozen snapshot when the selection shrinks", async () => {
    batchDeleteAssetsMock.mockImplementation(async ids => ({ deleted: ids, failed: [] }));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();

    const boxes = selectCards(3);
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete…" }));
    // The dialog is titled from the target snapshot, so a selection change must
    // not shrink the request behind it.
    fireEvent.click(boxes[0]);
    fireEvent.click(deleteDialog().getByRole("button", { name: "Delete 3 items" }));

    await waitFor(() => expect(batchDeleteAssetsMock).toHaveBeenCalledTimes(1));
    const [requested, confirmCount] = batchDeleteAssetsMock.mock.calls[0];
    expect(requested).toHaveLength(3);
    expect(requested).toEqual(expect.arrayContaining(["a1", "b2", "c3"]));
    expect(confirmCount).toBe(3);
  });

  it("bulk delete keeps the failed asset selected and reports it in the dialog and the bar", async () => {
    batchDeleteAssetsMock.mockResolvedValue({
      deleted: ["a1"],
      failed: [
        { id: "b2", code: "conflict", status: 409, error: "Storage path already exists: X" },
      ],
    });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const callsBefore = listAssetsMock.mock.calls.length;

    selectCards(3);
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete…" }));
    fireEvent.click(deleteDialog().getByRole("button", { name: "Delete 3 items" }));

    await waitFor(() => expect(screen.queryByText("Calibration cube")).toBeNull());
    expect(screen.getByText("Spool holder")).toBeTruthy();

    // The dialog does not claim success: it stays open and names the failed row.
    const dialog = within(screen.getByRole("dialog", { name: /Delete/ }));
    const dialogFailures = await dialog.findByTestId("asset-delete-failures");
    const dialogLines = within(dialogFailures).getAllByRole("listitem");
    expect(dialogLines).toHaveLength(1);
    expect(dialogLines[0].getAttribute("data-failed-id")).toBe("b2");
    expect(dialogLines[0].textContent).toBe("spool-holder.stl — Storage path already exists: X");

    // Closing it leaves the same report in the bar, with the failed row selected.
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(bulkBar().getByText("1 selected")).toBeTruthy();

    const failures = await screen.findByTestId("bulk-failures");
    const lines = within(failures).getAllByRole("listitem");
    expect(lines).toHaveLength(1);
    expect(lines[0].getAttribute("data-failed-id")).toBe("b2");
    expect(lines[0].textContent).toBe("spool-holder.stl — Storage path already exists: X");

    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
  });

  it("a rejected bulk delete restores the optimistic rows", async () => {
    batchDeleteAssetsMock.mockRejectedValue(new Error("Bulk delete failed: server exploded"));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const callsBefore = listAssetsMock.mock.calls.length;

    selectCards(3);
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete…" }));
    fireEvent.click(deleteDialog().getByRole("button", { name: "Delete 3 items" }));

    await waitFor(() => expect(batchDeleteAssetsMock).toHaveBeenCalledTimes(1));

    // The optimistic drop is undone: every row is back on screen.
    await waitFor(() => expect(screen.getByText("Calibration cube")).toBeTruthy());
    expect(screen.getByText("Spool holder")).toBeTruthy();
    expect(screen.getByText("Engraved sign")).toBeTruthy();

    // The whole-request failure is reported in the bar, not as a toast, and the
    // dialog stays open with it instead of closing as if the run had finished.
    await waitFor(() =>
      expect(bulkBar().getByRole("alert").textContent).toBe("Bulk delete failed: server exploded"),
    );
    await waitFor(() =>
      expect(deleteDialog().getByText("Bulk delete failed: server exploded")).toBeTruthy(),
    );

    // Rollback is local: no refetch, and no per-asset deletes.
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
    expect(deleteAssetMock).not.toHaveBeenCalled();
  });

  it("a bulk delete rewinds the paging cursor", async () => {
    const loaded = makeSyntheticBatch(5);
    listAssetsMock.mockImplementation(async params => {
      if ((params?.offset ?? 0) === 0) return { items: loaded, hasMore: true };
      return { items: [], hasMore: false };
    });
    batchDeleteAssetsMock.mockImplementation(async ids => ({ deleted: ids, failed: [] }));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Asset 1");
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(callQuery(0).offset).toBe(0);

    selectCards(2);
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete…" }));
    fireEvent.click(deleteDialog().getByRole("button", { name: "Delete 2 items" }));
    await waitFor(() => expect(batchDeleteAssetsMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("Asset 1")).toBeNull());

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).offset).toBe(3);
    expect(callQuery(1).limit).toBe(callQuery(0).limit);
  });

  it("bulk tag add is one request and updates rows in place", async () => {
    batchSetTagsMock.mockImplementation(async (ids, change) => ({
      updated: assets
        .filter(item => ids.includes(item.id))
        .map(item => ({ ...item, tags: [...item.tags, ...(change.add ?? [])] })),
      failed: [],
    }));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const callsBefore = listAssetsMock.mock.calls.length;

    selectCards(3);
    // 3b: the bar is verbs only - the tag fields moved into the
    // "Edit tags & details…" dialog, which sends both lists as ONE request.
    fireEvent.click(bulkBar().getByRole("button", { name: "Edit tags & details…" }));
    const dialog = within(screen.getByRole("dialog", { name: /Edit 3 selected files/ }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Add tags" }), {
      target: { value: "bulk" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(batchSetTagsMock).toHaveBeenCalledTimes(1));
    const [ids, change] = batchSetTagsMock.mock.calls[0];
    expect(ids).toHaveLength(3);
    expect(ids).toEqual(expect.arrayContaining(["a1", "b2", "c3"]));
    expect(change).toEqual({ add: ["bulk"], remove: [] });
    expect(setTagsMock).not.toHaveBeenCalled();

    // The card no longer draws a tag row (3b), so "rows updated in place" is
    // proven where the tag is still rendered: the facet chip appears because the
    // optimistic row update fed `allTags`, with no refetch. Close the dialog and
    // clear the selection first, so the toolbar (and its Tag chip) is back.
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    fireEvent.click(bulkBar().getByRole("button", { name: "Clear" }));
    fireEvent.click(screen.getByRole("button", { name: "Tag" }));
    const chips = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-tag-filter]");
      if (!found) throw new Error("tag filter did not open");
      return found;
    });
    expect(within(chips).getByRole("button", { name: "bulk" })).toBeTruthy();
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
  });


  it("bulk metadata edit is one request and replaces rows in place", async () => {
    batchSetMetaMock.mockImplementation(async (ids, change) => ({
      updated: assets
        .filter(item => ids.includes(item.id))
        .map(item => ({ ...item, creator: change.creator ?? null })),
      failed: [],
    }));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const callsBefore = listAssetsMock.mock.calls.length;

    selectCards(3);
    fireEvent.click(bulkBar().getByRole("button", { name: "Edit tags & details…" }));

    const dialog = within(screen.getByRole("dialog", { name: /Edit 3 selected files/ }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Creator" }), {
      target: { value: "  Ada   Lovelace " },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(batchSetMetaMock).toHaveBeenCalledTimes(1));
    const [ids, change] = batchSetMetaMock.mock.calls[0];
    expect(ids).toHaveLength(3);
    expect(ids).toEqual(expect.arrayContaining(["a1", "b2", "c3"]));
    expect(change).toEqual({ creator: "Ada Lovelace" });

    // Rows are reconciled from the server answer, so no refetch and no per-card
    // save. Attribution left the card in 3b, so the reconciled creator is not
    // painted here; the batch response is what proves the rows were replaced.
    expect(updateAssetMetaMock).not.toHaveBeenCalled();
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The reconciled rows are still on screen (they did not disappear).
    expect(screen.getByText("Calibration cube")).toBeTruthy();
  });

  it("a bulk creator edit drops rows that leave the active creator facet", async () => {
    const adaAssets: Asset[] = assets.map(item => ({ ...item, creator: "Ada" }));
    listCreatorsMock.mockReset();
    listCreatorsMock.mockResolvedValue(["Ada", "Grace"]);
    // The server scopes the window to the facet, so only the filtered request
    // returns the "Ada" rows.
    listAssetsMock.mockImplementation(async params =>
      params?.creator === "Ada"
        ? { items: adaAssets, hasMore: false }
        : { items: assets, hasMore: false },
    );
    batchSetMetaMock.mockImplementation(async (ids, change) => ({
      updated: adaAssets
        .filter(item => ids.includes(item.id))
        .map(item => ({ ...item, creator: change.creator ?? null })),
      failed: [],
    }));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();

    fireEvent.click(await screen.findByRole("button", { name: "Creator" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Creator" }), {
      target: { value: "Ada" },
    });
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).creator).toBe("Ada");
    const callsBefore = listAssetsMock.mock.calls.length;

    selectCards(3);
    fireEvent.click(bulkBar().getByRole("button", { name: "Edit tags & details…" }));
    const dialog = within(screen.getByRole("dialog", { name: /Edit 3 selected files/ }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Creator" }), {
      target: { value: "Grace" },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(batchSetMetaMock).toHaveBeenCalledTimes(1));
    expect(batchSetMetaMock.mock.calls[0][1]).toEqual({ creator: "Grace" });

    // The rows no longer match "Ada", so they leave the filtered window ...
    await waitFor(() => expect(screen.queryByText("Calibration cube")).toBeNull());
    expect(screen.queryByText("Spool holder")).toBeNull();
    expect(screen.queryByText("Engraved sign")).toBeNull();
    // ... reconciled locally, so no refetch was needed.
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
  });

  it("moving the selection out of the viewed folder hides the rows without a refetch", async () => {
    const folderAssets: Asset[] = [
      { ...assets[0], folder_id: "f1" },
      { ...assets[1], folder_id: "f1" },
    ];
    listAssetsMock.mockResolvedValue({ items: folderAssets, hasMore: false });
    listFoldersMock.mockResolvedValue([
      { id: "f1", name: "One", tags: [] },
      { id: "f2", name: "Two", tags: [] },
    ]);
    batchMoveAssetsMock.mockImplementation(async (ids, folderId) => ({
      updated: folderAssets
        .filter(item => ids.includes(item.id))
        .map(item => ({ ...item, folder_id: folderId })),
      failed: [],
    }));

    renderHarness({ folderId: "f1" });
    await screen.findByText("Calibration cube");
    await waitFor(() => expect(listFoldersMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    const callsBefore = listAssetsMock.mock.calls.length;

    selectCards(2);
    const bar = bulkBar();
    // 3b: the target picker lives in the `Move…` dialog, chosen and confirmed in
    // one act; the bar is only a row of verbs.
    fireEvent.click(bar.getByRole("button", { name: "Move…" }));
    const move = within(screen.getByRole("dialog", { name: /Move 2 selected files/ }));
    fireEvent.click(move.getByRole("button", { name: /^Target folder:/ }));
    const picker = within(screen.getByRole("dialog", { name: "Target folder" }));
    fireEvent.click(picker.getByRole("treeitem", { name: "Two" }));
    fireEvent.click(move.getByRole("button", { name: "Move here" }));

    await waitFor(() => expect(batchMoveAssetsMock).toHaveBeenCalledTimes(1));
    expect(batchMoveAssetsMock.mock.calls[0][1]).toBe("f2");
    expect(batchMoveAssetsMock.mock.calls[0][0]).toEqual(expect.arrayContaining(["a1", "b2"]));

    await waitFor(() => expect(screen.queryByText("Calibration cube")).toBeNull());
    expect(screen.queryByText("Spool holder")).toBeNull();
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
  });
});

describe("files-updated signal", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue([{ id: "f1", name: "Folder one", tags: [] }]);
    batchMoveAssetsMock.mockReset();
    updateAssetFolderMock.mockReset();
    fileUrlMock.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  // "reports a single-card move only after the server confirms it" and "does
  // not report a move the server refused" moved with the folder picker they
  // drive: a card has no folder control now, so the single-row move is the
  // asset page's, and both cases are pinned in `AssetPage.test.tsx` under the
  // same claim ("reports a folder move to App only after the server confirms
  // it" / "reports no move the server refused").
  it("reports a bulk move once its request lands", async () => {
    const onAssetsFiled = vi.fn();
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    batchMoveAssetsMock.mockImplementation(async (ids, folderId) => ({
      updated: assets
        .filter(item => ids.includes(item.id))
        .map(item => ({ ...item, folder_id: folderId })),
      failed: [],
    }));

    renderHarness({ onAssetsFiled });
    await screen.findByText("Calibration cube");
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());

    for (const box of cardCheckboxes().slice(0, 2)) fireEvent.click(box);
    const bar = within(screen.getByTestId("bulk-action-bar"));
    fireEvent.click(bar.getByRole("button", { name: "Move…" }));
    const move = within(screen.getByRole("dialog", { name: /Move 2 selected files/ }));
    fireEvent.click(move.getByRole("button", { name: /^Target folder:/ }));
    const picker = within(screen.getByRole("dialog", { name: "Target folder" }));
    fireEvent.click(picker.getByRole("treeitem", { name: "Folder one" }));
    fireEvent.click(move.getByRole("button", { name: "Move here" }));

    await waitFor(() => expect(batchMoveAssetsMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onAssetsFiled).toHaveBeenCalledTimes(1));
  });
});

describe("AssetGrid shared dialogs and toasts", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue([]);
    batchDeleteAssetsMock.mockReset();
    deleteAssetMock.mockReset();
    deleteAssetFileMock.mockReset();
    deletePreparedPrintMock.mockReset();
    listAssetFilesMock.mockReset();
    listAssetFilesMock.mockResolvedValue([]);
    listAssetFileLimitsMock.mockReset();
    listAssetFileLimitsMock.mockResolvedValue(NO_FILE_LIMITS);
    renameAssetFileMock.mockReset();
    reorderAssetFilesMock.mockReset();
    uploadAssetFileMock.mockReset();
    updateAssetMetaMock.mockReset();
    setTagsMock.mockReset();
    uploadAssetMock.mockReset();
    createFolderMock.mockReset();
    createFolderMock.mockImplementation(async (name: string) => ({ id: `folder-${name}` }));
    fileUrlMock.mockClear();
    // Failed requests are logged by design; keep the test output readable.
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    consoleError.mockRestore();
    cleanup();
  });

  async function waitForGrid() {
    await screen.findByText("Calibration cube");
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
  }

  /** The first card in flat grid order (the one a single-card test acts on). */
  function firstCard(): HTMLElement {
    const card = document.querySelector<HTMLElement>("[data-asset-id]");
    if (!card) throw new Error("no card rendered");
    return card;
  }

  /**
   * Opens a card's kebab and returns its `Delete` item.
   *
   * The bulk bar still renders an identically named `Delete` button, so the
   * menu is the only collision-free home for the card's own Delete. Asserting
   * exactly one menuitem keeps that anti-collision intent.
   */
  function cardDeleteItem(card: HTMLElement): HTMLElement {
    const menu = openCardMenu(card);
    const items = within(menu).getAllByRole("menuitem", { name: "Delete" });
    expect(items).toHaveLength(1);
    return items[0];
  }

  function makeDrop(files: File[]) {
    return { types: ["Files"], items: [], files, dropEffect: "copy" };
  }

  it("deleting a card opens the in-app dialog without calling deleteAsset", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[0]], hasMore: false });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();

    fireEvent.click(cardDeleteItem(firstCard()));

    // The dialog says what actually happens and gates the button on the file name.
    screen.getByRole("dialog", { name: /Delete/ });
    expect(screen.getAllByText(/\.trash/).length).toBeGreaterThan(0);
    expect(deleteAssetMock).not.toHaveBeenCalled();
  });

  it("cancelling the delete dialog makes no request and closes it", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[0]], hasMore: false });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();

    fireEvent.click(cardDeleteItem(firstCard()));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deleteAssetMock).not.toHaveBeenCalled();
  });

  it("confirming the delete dialog sends the typed file name and calls deleteAsset once", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[0]], hasMore: false });
    deleteAssetMock.mockResolvedValue({ ok: true, trash_path: ".trash/x", files: 1, bytes: 1200 });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();

    fireEvent.click(cardDeleteItem(firstCard()));
    const dialog = within(screen.getByRole("dialog", { name: /Delete/ }));
    fireEvent.change(dialog.getByLabelText("Type the file name to confirm"), {
      target: { value: assets[0].filename },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Delete asset" }));

    await waitFor(() =>
      expect(deleteAssetMock).toHaveBeenCalledWith(assets[0].id, assets[0].filename),
    );
    expect(deleteAssetMock).toHaveBeenCalledTimes(1);
    expect(batchDeleteAssetsMock).not.toHaveBeenCalled();
    // A clean delete closes the dialog without a second confirmation.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("a multi-select delete confirms once and uses the batch endpoint", async () => {
    batchDeleteAssetsMock.mockImplementation(async ids => ({ deleted: ids, failed: [] }));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();

    const boxes = cardCheckboxes();
    fireEvent.click(boxes[0]);
    fireEvent.click(boxes[1]);

    fireEvent.click(cardDeleteItem(firstCard()));
    const dialog = within(screen.getByRole("dialog", { name: "Delete 2 selected items?" }));
    // Several assets are confirmed by the step, never by typing N names.
    expect(dialog.queryByLabelText("Type the file name to confirm")).toBeNull();
    expect(batchDeleteAssetsMock).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button", { name: "Delete 2 items" }));

    await waitFor(() => expect(batchDeleteAssetsMock).toHaveBeenCalledTimes(1));
    const [ids, confirmCount] = batchDeleteAssetsMock.mock.calls[0];
    expect(ids).toHaveLength(2);
    expect(confirmCount).toBe(2);
    expect(deleteAssetMock).not.toHaveBeenCalled();
  });

  // "a failed rename emits exactly one toast and reverts the field" is the
  // page's editor's now (the card has no rename surface at all): the same name
  // and the same single-toast claim are pinned in `AssetPage.test.tsx`.
  // "renaming an item on a later page keeps the loaded window and paging cursor"
  // is no longer applicable and is deleted rather than re-pointed: the grid
  // cannot rename anything (its card title is a link to the asset page), and
  // the page that can has a one-row window with no paging cursor to keep.
  // "a single tag save updates the row in place without a refetch" follows the
  // tag editor to the page: `AssetPage.test.tsx`, "a tag save reconciles the
  // server row without re-reading the asset".
  // "a 401 on a single mutation keeps the optimistic row and signs the user
  // out" follows the same editor: `AssetPage.test.tsx`, "a 401 on a tag save
  // keeps the optimistic tag and signs the user out".
  it("a failed single delete restores the row and the paging cursor", async () => {
    const loaded = makeSyntheticBatch(5);
    listAssetsMock.mockImplementation(async params =>
      (params?.offset ?? 0) === 0
        ? { items: loaded, hasMore: true }
        : { items: [], hasMore: false },
    );
    deleteAssetMock.mockRejectedValue(new Error("storage exploded"));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Asset 1");
    const callsBefore = listAssetsMock.mock.calls.length;

    fireEvent.click(cardDeleteItem(firstCard()));
    const dialog = within(screen.getByRole("dialog", { name: /Delete/ }));
    fireEvent.change(dialog.getByLabelText("Type the file name to confirm"), {
      target: { value: loaded[0].filename },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Delete asset" }));

    await waitFor(() => expect(deleteAssetMock).toHaveBeenCalledTimes(1));
    // Rollback is local: the row returns without a refetch.
    await waitFor(() => expect(screen.getByText("Asset 1")).toBeTruthy());
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);

    const failures = await dialog.findByTestId("asset-delete-failures");
    expect(within(failures).getByText(/storage exploded/)).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Close" }));

    // The cursor was rewound optimistically and restored, so the next page still
    // starts where the loaded window ends.
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).offset).toBe(loaded.length);
  });

  it("a single delete of an already-deleted row keeps it gone and closes the dialog", async () => {
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    deleteAssetMock.mockRejectedValue(new AssetNotFoundError("Asset not found"));

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const callsBefore = listAssetsMock.mock.calls.length;

    fireEvent.click(cardDeleteItem(firstCard()));
    const dialog = within(screen.getByRole("dialog", { name: /Delete/ }));
    fireEvent.change(dialog.getByLabelText("Type the file name to confirm"), {
      target: { value: assets[0].filename },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Delete asset" }));

    await waitFor(() => expect(deleteAssetMock).toHaveBeenCalledTimes(1));
    // Already gone server-side: the optimistic drop is the correct end state.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByText("Calibration cube")).toBeNull();
    expect(screen.getByText("Spool holder")).toBeTruthy();
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
  });

  it("a failed drop toasts the filename with a retry that re-uploads only that file", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    uploadAssetMock.mockRejectedValue(new Error("disk full"));

    // Unfiled is an upload destination; the All-files scope refuses drops by design.
    const { container } = renderWithToaster(<AssetGrid canContribute canDelete theme="dark" unfiled />);
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());

    const dropped = new File(["content"], "sample.stl", { type: "application/octet-stream" });
    fireEvent.drop(container.firstChild as Element, { dataTransfer: makeDrop([dropped]) });

    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalledTimes(1));
    const toast = toaster();
    expect(toast.getByText(/Failed to upload 1 file/)).toBeTruthy();
    expect(toast.getByText(/sample\.stl/)).toBeTruthy();

    fireEvent.click(toast.getByRole("button", { name: /retry/i }));

    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalledTimes(2));
    expect(uploadAssetMock.mock.calls[1][0].name).toBe("sample.stl");
  });

  it("the All-files scope refuses a drop and names where to drop instead", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });

    const { container } = renderWithToaster(<AssetGrid canContribute canDelete theme="dark" />);
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());

    const dropped = new File(["content"], "sample.stl", { type: "application/octet-stream" });
    const root = container.firstChild as Element;
    fireEvent.dragEnter(root, { dataTransfer: makeDrop([dropped]) });

    // The overlay explains the refusal and names a destination that accepts one.
    const refusal = await screen.findByText(/All files is a result scope\./);
    expect(refusal.textContent).toContain("Unfiled");

    // A refusal cancels nothing: an uncancelled dragover is what keeps a drop
    // illegal, so `fireEvent` reporting the events as not default-prevented is
    // the whole of the evidence here. jsdom dispatches whatever we fire, so this
    // cannot show what a browser then does - only that no handler cancelled and
    // that nothing was uploaded.
    expect(fireEvent.dragOver(root, { dataTransfer: makeDrop([dropped]) })).toBe(true);
    await act(async () => {
      expect(fireEvent.drop(root, { dataTransfer: makeDrop([dropped]) })).toBe(true);
    });
    expect(uploadAssetMock).not.toHaveBeenCalled();
  });

  // The supporting-file console is the asset page's now (`SupportingFilesPanel`
  // mounts there expanded), so every case that drove it through the dialog's
  // `Supporting files (N)…` item lives in `AssetPage.test.tsx` instead, each
  // under the name that says what it pins: "cancelling the supporting-file
  // remove dialog makes no request", "renames a supporting file inline and
  // shows the new name", "reorders supporting files with the up/down buttons",
  // "opens a PDF supporting file in an inline preview dialog", "fetches and
  // renders a text supporting file in the preview dialog", "shows the support
  // count against its ceiling and keeps Add enabled below it", "disables Add
  // files once the support count limit is reached" and "surfaces a 413
  // supporting-file upload message in a toast".
  it("cancelling the prepared-print clear dialog makes no request", async () => {
    listAssetsMock.mockResolvedValue({
      items: [
        {
          ...assets[0],
          prepared_print: {
            printer: "Prusa",
            material: "PLA",
            estimated_seconds: 3600,
            removable: true,
          },
        },
      ],
      hasMore: false,
    });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");

    // "Clear prepared print" is a kebab item now; the confirmation it asks for
    // is still the shared `ConfirmDialog`.
    fireEvent.click(
      within(openCardMenu(cardFor("a1"))).getByRole("menuitem", { name: "Clear prepared print" }),
    );

    const dialog = screen.getByRole("dialog", {
      name: "Clear the attached prepared print from this model?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(deletePreparedPrintMock).not.toHaveBeenCalled();
  });

  // The details editor is the page's, so "the details editor offers no
  // Collection field and saves only notes and creator" and "clearing creator
  // and notes sends empty strings so the server clears them" are pinned there
  // under those names.
});

// The card face is preview + name + fact line + filename + attribution + tags +
// the `Select` checkbox + one kebab trigger. Everything rare moved behind that
// kebab or onto the asset page; these tests pin where each control landed.
// Measured (M1) for an editor-privileged bare card: 39 -> 14 nodes and 11 -> 2
// interactive controls per card; tagged 47->19, prepared 44->18, missing 45->16
// (all 11 -> 2), and `select` 2->0 / `input[type=file]` 1->0 everywhere.
describe("AssetGrid card surface", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue([{ id: "f1", name: "Folder one", tags: [] }]);
    // Nothing on a card opens a file list any more: the console is the page's.
    listAssetFilesMock.mockReset();
    listAssetFilesMock.mockResolvedValue([]);
    listAssetFileLimitsMock.mockReset();
    listAssetFileLimitsMock.mockResolvedValue(NO_FILE_LIMITS);
    deleteAssetMock.mockReset();
    deletePreparedPrintMock.mockReset();
    updateAssetFolderMock.mockReset();
    fileUrlMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    // The navigation case moves the address bar; put it back so no later case
    // can pass (or fail) because of where this one left it.
    window.history.replaceState(null, "", "/");
    cleanup();
  });

  async function renderCards(items: Asset[]) {
    listAssetsMock.mockResolvedValue({ items, hasMore: false });
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText(items[0].name);
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
  }

  it("the card face offers no file-management control", async () => {
    await renderCards(assets);

    const management =
      /Add files|Supporting files|Move .* up|Rename|Edit tags|Edit details|Add to project/;
    for (const asset of assets) {
      const card = cardFor(asset.id);
      // None of the retired console survives on the card face...
      expect(within(card).queryByRole("button", { name: management })).toBeNull();
      // ...and neither do the controls it was built from.
      expect(card.querySelectorAll("select, textarea, input[type=file]")).toHaveLength(0);
      // The only named controls are the selection checkbox and the kebab.
      expect(within(card).getByRole("checkbox", { name: /^Select / })).toBeTruthy();
      expect(
        within(card).getAllByRole("button").map(button => button.getAttribute("aria-label")),
      ).toEqual(["More actions"]);
    }
  });

  it("opening a card is a push, not a replace", async () => {
    // The card is the grid's only door. A replace would cost the operator their
    // Back press to the folder they browsed from, so the title link is a
    // history STEP: the same claim `App.routes.test.tsx` makes for the shell,
    // asserted here at the grid's own surface.
    await renderCards([assets[0]]);
    window.history.replaceState(null, "", "/library/folders/7");
    // Spied after the address is set, so a replace in an assertion below can
    // only come from the click under test.
    const pushState = vi.spyOn(window.history, "pushState");
    const replaceState = vi.spyOn(window.history, "replaceState");

    fireEvent.click(within(cardFor(assets[0].id)).getByRole("link", { name: assets[0].name }));

    expect(window.location.pathname).toBe(assetHref(assets[0].id));
    // The new entry records the folder it left, which is what lets the asset
    // page's Back button return HERE rather than to the library (Mf-tr3i).
    expect(pushState).toHaveBeenCalledWith(
      { mvFrom: "/library/folders/7" },
      "",
      assetHref(assets[0].id),
    );
    expect(replaceState).not.toHaveBeenCalled();
    pushState.mockRestore();
    replaceState.mockRestore();
  });

  it("every former card control has a home", async () => {
    const variants: Asset[] = [
      {
        ...assets[0],
        id: "v-bare",
        name: "Bare asset",
        filename: "bare.stl",
        tags: [],
        supporting_file_count: 1,
      },
      {
        ...assets[0],
        id: "v-tagged",
        name: "Tagged asset",
        filename: "tagged.stl",
        tags: ["pla", "strong"],
        supporting_file_count: 1,
      },
      {
        ...assets[0],
        id: "v-prepared",
        name: "Prepared asset",
        filename: "prepared.stl",
        tags: [],
        supporting_file_count: 1,
        prepared_print: { printer: "X1C", removable: true },
      },
      {
        ...assets[0],
        id: "v-missing",
        name: "Missing asset",
        filename: "missing.stl",
        tags: [],
        supporting_file_count: 1,
        missing_since: "2026-10-27T11:31:34+00:00",
      },
    ];
    await renderCards(variants);

    // The card's one door is `Open` (the asset page), and no variant carries a
    // section jump: there is no dialog for `Rename…`, `Edit tags…`, `Edit
    // details…` or `Supporting files (N)…` to open any more.
    const tools = ["Open", "Download", "Add to project…"];

    const bare = openCardMenu(cardFor("v-bare"));
    expect(menuItemLabels(bare)).toEqual([...tools, "Delete"]);
    closeCardMenu(bare);

    // Tags add the download-by-tag group between Download and the tools.
    const tagged = openCardMenu(cardFor("v-tagged"));
    expect(menuItemLabels(tagged)).toEqual([
      "Open",
      "Download",
      "Download tag: pla",
      "Download tag: strong",
      ...tools.slice(2),
      "Delete",
    ]);
    expect(within(tagged).getByRole("group", { name: "Download by tag" })).toBeTruthy();
    closeCardMenu(tagged);

    // A removable prepared print keeps its clear action, just behind the kebab.
    const prepared = openCardMenu(cardFor("v-prepared"));
    expect(menuItemLabels(prepared)).toEqual([...tools, "Clear prepared print", "Delete"]);
    closeCardMenu(prepared);

    // The missing variant keeps its repair actions, both canDelete-gated.
    const missing = openCardMenu(cardFor("v-missing"));
    expect(menuItemLabels(missing)).toEqual([...tools, "Re-scan", "Forget entry", "Delete"]);
    closeCardMenu(missing);

    // The second home is the asset PAGE, not a dialog: the tag editor, the
    // creator/notes editor, the folder picker and the supporting-file console
    // are all pinned there, in `AssetPage.test.tsx`'s "is the home of every
    // control the card face left behind".
  });

  // "moves the asset through the dialog's folder picker" moved with the picker
  // it drives: `AssetPage.test.tsx`, "moves the asset through its folder picker
  // and relabels the trigger".
  // "the detail dialog traps focus, closes on Escape and returns focus to the
  // trigger" is no longer applicable and is deleted rather than re-pointed:
  // there is no detail dialog at all, and its trigger was a menu item inside a
  // portalled kebab that no longer offers the item. The focus trap that remains
  // belongs to the shared dialog components (`AssetDeleteDialog`,
  // `ConfirmDialog`, `ProjectPickerDialog`), each pinned in its own suite.
  // "keeps the dialog open when an inline editor consumes Escape" had two
  // halves. The field-local one - Escape reverts the draft and sends no rename -
  // survives on the page, and is pinned there as "Escape in the name field
  // reverts the draft and sends no rename". The "the dialog stays open" half
  // died with the dialog.
  // "closes only the nested supporting-file preview on Escape" survives as the
  // preview's own claim, on the page that mounts it: `AssetPage.test.tsx`,
  // "closes only the supporting-file preview on Escape". The host dialog it
  // used to leave standing is gone.
});

describe("folder cards", () => {
  const folderFixtures: Folder[] = [
    { id: "p", name: "Parts", tags: [] },
    { id: "c1", name: "Brackets", tags: [], parent_id: "p" },
    { id: "c2", name: "Clamps", tags: [], parent_id: "p" },
    { id: "x", name: "Elsewhere", tags: [] },
  ];

  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(2), hasMore: false });
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue(folderFixtures);
    fileUrlMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    FakeResizeObserver.instances = [];
    cleanup();
  });

  it("shows the breadcrumb trail and the direct subfolders of the open folder", async () => {
    renderHarness({ folderId: "p" });

    const nav = await waitFor(() => screen.getByRole("navigation", { name: "Breadcrumb" }));
    // The page is the open folder, so only its ancestor is a link.
    const links = within(nav).getAllByRole("link");
    expect(links.map(link => link.textContent)).toEqual(["Library"]);
    expect(links[0].getAttribute("href")).toBe("/library");
    const current = nav.querySelector<HTMLElement>('[aria-current="page"]');
    expect(current?.tagName).toBe("SPAN");
    expect(current?.textContent).toBe("Parts");
    expect(current?.getAttribute("href")).toBeNull();
    expect(within(nav).queryAllByRole("button")).toEqual([]);

    // 3b: the scope note moved into the page head's meta line; the trail still
    // holds links, never prose.
    const note = document.querySelector<HTMLElement>("[data-scope-note]");
    expect(note).not.toBeNull();
    expect(nav.contains(note)).toBe(false);

    // 3b replaced the subfolder tiles with ONE disclosure row. Its links are
    // real addresses, so navigating is a push to the folder's own href.
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-subfolder-row="p"]');
      if (!found) throw new Error("subfolder row not rendered");
      return found;
    });
    const disclosure = within(row).getByRole("button", { name: /^Subfolders/ });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");
    expect(row.querySelector("ul")).toBeNull();

    fireEvent.click(disclosure);
    expect(disclosure.getAttribute("aria-expanded")).toBe("true");
    expect(
      Array.from(row.querySelectorAll("[data-subfolder-item]")).map(el =>
        el.getAttribute("data-subfolder-item"),
      ),
    ).toEqual(["c1", "c2"]);
    const brackets = within(row).getByRole("link", { name: "Brackets" });
    const clamps = within(row).getByRole("link", { name: "Clamps" });
    expect(brackets.getAttribute("href")).toBe(folderHref("c1"));
    expect(clamps.getAttribute("href")).toBe(folderHref("c2"));
    // Direct children only: a sibling root is not a subfolder of "Parts".
    expect(within(row).queryByRole("link", { name: /Elsewhere/ })).toBeNull();

    fireEvent.click(brackets);
    expect(window.location.pathname).toBe(folderHref("c1"));
    fireEvent.click(clamps);
    expect(window.location.pathname).toBe(folderHref("c2"));
  });

  it("keeps the virtualizer intact with the subfolder row above the grid", async () => {
    const total = 60;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    const { scroller } = renderHarness({ folderId: "p" });

    await screen.findByText("Asset 1");
    await waitFor(() =>
      expect(document.querySelector("[data-subfolder-row]")).toBeTruthy(),
    );
    const gridWrap = stubGridRect(scroller);

    // The row is its own block above the grid: never inside the wrapper the
    // virtualizer measures, or the offset math would be wrong.
    const row = document.querySelector("[data-subfolder-row]");
    expect(row).toBeTruthy();
    expect(gridWrap.contains(row)).toBe(false);

    const rows = mountedRowIndexes();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toBe(0);
    expect(rows).toEqual(Array.from({ length: rows.length }, (_, index) => index));
    expect(screen.getByText("Asset 1")).toBeTruthy();

    const bottomSpacer = document.querySelector<HTMLElement>('[data-virtual-spacer="bottom"]');
    expect(bottomSpacer).toBeTruthy();
    expect(Number.parseFloat(bottomSpacer?.style.height ?? "0")).toBeGreaterThan(0);
  });
});

/**
 * The pinned "missing files" queue (Mf-1tx3).
 *
 * `missing` is a prop of `useAssetList`, deliberately absent from `RefreshOpts`,
 * so no toolbar control can drop it: the controls may only narrow the pinned
 * set. These tests pin that scope (listing AND facets), the grid's honest
 * non-results (a failed fetch is not an empty queue, a failed scan is not a
 * clean disk), and the behaviour that must survive the new scope
 * (virtualisation, the grouped cap, selection and the card actions).
 */
describe("missing files queue (Mf-1tx3)", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: [missingAsset, ...assets], hasMore: false });
    listTagsMock.mockReset();
    listTagsMock.mockResolvedValue(["pla", "sign"]);
    listCreatorsMock.mockReset();
    listCreatorsMock.mockResolvedValue(["Ada"]);
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue([]);
    startLibraryScanMock.mockReset();
    getLibraryScanStatusMock.mockReset();
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  const pinnedProps = {
    canContribute: true,
    canDelete: true,
    theme: "dark" as const,
    missingOnly: true,
    missingScan: "unknown" as const,
  };

  function renderQueue() {
    return render(<AssetGrid {...pinnedProps} />);
  }

  /**
   * The last `listAssets` argument, read straight off the mock. `callQuery`
   * throws when a call omits explicit paging, and facet-only assertions do not
   * always involve a fresh listing window.
   */
  function lastAssetsParams() {
    return listAssetsMock.mock.calls[listAssetsMock.mock.calls.length - 1]?.[0];
  }

  /** Last argument of each facet request, i.e. the request the last control triggered. */
  function lastFacetParams() {
    return {
      tagCall: listTagsMock.mock.calls[listTagsMock.mock.calls.length - 1]?.[0],
      creatorCall: listCreatorsMock.mock.calls[listCreatorsMock.mock.calls.length - 1]?.[0],
    };
  }

  /** Waits until neither the toolbar nor the queue is mid-fetch. */
  async function settleGrid() {
    await waitFor(() => expect(screen.queryAllByText("Loading...")).toHaveLength(0));
  }

  /** The retryable error panel: the failure lands a tick after mount. */
  async function errorPanel(): Promise<HTMLElement> {
    return waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-grid-error]");
      if (!found) throw new Error("error panel not rendered");
      return found;
    });
  }

  /** The missing empty-state block for a scan outcome. */
  async function missingEmptyBlock(outcome: string): Promise<HTMLElement> {
    return waitFor(() => {
      const found = document.querySelector<HTMLElement>(`[data-missing-empty="${outcome}"]`);
      if (!found) throw new Error(`${outcome} empty-state not rendered`);
      return found;
    });
  }

  async function expectPinned(control: string, opts: { facets?: boolean } = {}) {
    const facets = opts.facets ?? true;
    await settleGrid();
    expect(lastAssetsParams()?.missing, `${control} dropped the pin from the listing`).toBe(true);
    if (!facets) return;
    const { tagCall, creatorCall } = lastFacetParams();
    expect(tagCall?.missing, `${control} dropped the pin from the tag chips`).toBe(true);
    expect(creatorCall?.missing, `${control} dropped the pin from the creators`).toBe(true);
  }

  /** Runs one toolbar control and pins the requests it issues. */
  async function runControl(
    control: string,
    action: () => void,
    opts: { facets?: boolean } = {},
  ) {
    const before = listAssetsMock.mock.calls.length;
    action();
    await waitFor(() =>
      expect(
        listAssetsMock.mock.calls.length,
        `${control} did not refetch the listing`,
      ).toBe(before + 1),
    );
    await expectPinned(control, opts);
  }

  it("pins missing on the first page with a server limit and offset", async () => {
    renderQueue();

    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));
    const first = lastAssetsParams();
    expect(first?.missing).toBe(true);
    expect(typeof first?.limit).toBe("number");
    expect(typeof first?.offset).toBe("number");
    expect(first?.offset).toBe(0);
  });

  it("names the missing scope in the toolbar, not the Library's All files", async () => {
    renderQueue();

    const search = await screen.findByRole("searchbox", { name: "Search" });
    expect(search.getAttribute("placeholder")).toBe(
      "Search Missing files — names, filenames, notes",
    );
    // `not_in_project` is still sent in this mode (only a project listing drops
    // it), so the chip is offered here rather than withheld.
    expect(screen.getByRole("button", { name: "Not in any project" })).toBeTruthy();
  });

  it("keeps the pin on the facets and the listing through every toolbar control", async () => {
    // A unique page per offset so "Load more" cannot append duplicate rows.
    listAssetsMock.mockImplementation(async params => {
      const offset = params?.offset ?? 0;
      const page = makeSyntheticBatch(4, `Page${offset}`).map((asset, index) => {
        const id = `${asset.id}-${offset}-${index}`;
        return { ...asset, id, url: `/api/assets/${id}/file`, thumb_url: `/api/assets/${id}/thumb` };
      });
      return { items: page, hasMore: offset === 0 };
    });

    renderQueue();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));
    await expectPinned("first load");

    const search = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    await runControl("search submit", () => {
      fireEvent.change(search, { target: { value: "lost" } });
      fireEvent.keyDown(search, { key: "Enter" });
    });

    await runControl("sort key change", () => {
      fireEvent.change(sortSelect(), { target: { value: "size" } });
    });

    // 3b: the asc/desc text button is one `IconButton` whose name is what it
    // will DO, so at ascending it reads "Sort descending".
    await runControl("sort direction toggle", () => {
      fireEvent.click(screen.getByRole("button", { name: "Sort descending" }));
    });

    await runControl("creator select", () => {
      // The select lives behind the `Creator` chip (revealing it refetches nothing).
      fireEvent.click(screen.getByRole("button", { name: "Creator" }));
      fireEvent.change(screen.getByRole("combobox", { name: "Creator" }), { target: { value: "Ada" } });
    });

    await runControl("tag chip", () => {
      // Likewise, the tag chips only exist once the `Tag` chip reveals the panel.
      fireEvent.click(screen.getByRole("button", { name: "Tag" }));
      fireEvent.click(screen.getByRole("button", { name: "pla" }));
    });

    await runControl("not in any project", () => {
      fireEvent.click(screen.getByRole("button", { name: "Not in any project" }));
    });

    // `loadMore` fetches no facets on purpose: only the listing extends.
    await runControl(
      "Load more",
      () => {
        fireEvent.click(screen.getByRole("button", { name: "Load more" }));
      },
      { facets: false },
    );

    await runControl("Reset", () => {
      fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    });
  });

  it("cannot be escaped with Reset", async () => {
    renderQueue();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));
    await settleGrid();

    // 3b: tags and the creator live behind their chips.
    fireEvent.click(screen.getByRole("button", { name: "Tag" }));
    fireEvent.click(screen.getByRole("button", { name: "pla" }));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    await settleGrid();

    fireEvent.click(screen.getByRole("button", { name: "Creator" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Creator" }), { target: { value: "Ada" } });
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(3));
    await settleGrid();

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(4));
    await settleGrid();

    const last = lastAssetsParams();
    expect(last?.missing).toBe(true);
    // `Reset` clears tags and the creator; it cannot reach the pinned scope.
    expect(last?.tags ?? []).toEqual([]);
    expect(last?.creator ?? null).toBeNull();
  });

  it("keeps the pin when the grid is refetched by a scan or by App", async () => {
    const view = renderQueue();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));
    await screen.findByText(missingAsset.name);

    const callsBeforeBump = listAssetsMock.mock.calls.length;
    view.rerender(<AssetGrid {...pinnedProps} assetsVersion={1} />);
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(callsBeforeBump + 1));
    await settleGrid();
    expect(lastAssetsParams()?.missing).toBe(true);

    startLibraryScanMock.mockResolvedValue(idleScanStatus());
    getLibraryScanStatusMock.mockResolvedValue(idleScanStatus());
    const callsBeforeScan = listAssetsMock.mock.calls.length;

    fireEvent.click(
      within(openCardMenu(cardFor(missingAsset.id))).getByRole("menuitem", { name: "Re-scan" }),
    );

    await waitFor(() => expect(startLibraryScanMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBeGreaterThan(callsBeforeScan));
    // Every refetch the scan triggers is still the pinned queue.
    for (const [params] of listAssetsMock.mock.calls.slice(callsBeforeScan)) {
      expect(params?.missing).toBe(true);
    }
  });

  it("stays virtualised in the flat branch under the pin", async () => {
    const total = 2000;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    renderQueue();

    await screen.findByText("Asset 1");
    expect(document.querySelector("[data-virtual-grid]")).toBeTruthy();

    const rowCount = Math.ceil(total / colsForWidth(window.innerWidth));
    expect(checkboxCount()).toBe(expectedCardsAt(0, rowCount));
    expect(checkboxCount()).toBeLessThan(100);

    // Deep in the list is not in the DOM at all; the spacer carries the rest.
    expect(screen.queryByText("Asset 1000")).toBeNull();
    const bottomSpacer = document.querySelector<HTMLElement>('[data-virtual-spacer="bottom"]');
    expect(bottomSpacer).toBeTruthy();
    expect(Number.parseFloat(bottomSpacer?.style.height ?? "0")).toBeGreaterThan(0);
  });

  it("keeps the grouped branch a cap, not a virtualised list", async () => {
    // This preserves HEAD behaviour: only the flat branch is virtualised.
    // Retrofitting virtualisation into the grouped branch is a different
    // ticket; the pin must not change that.
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(30), hasMore: false });

    renderQueue();
    await screen.findByText("Asset 1");
    fireEvent.change(sortSelect(), { target: { value: "type" } });

    const header = await screen.findByRole("button", { name: /30 items/ });
    expect(within(header).getByText("PNG")).toBeTruthy();
    expect(document.querySelector("[data-virtual-grid]")).toBeNull();
    expect(checkboxCount()).toBe(GROUP_CARD_CAP);
    expect(screen.queryByText("Asset 30")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show all 30" }));
    await screen.findByRole("button", { name: "Show fewer" });
    expect(screen.getByText("Asset 30")).toBeTruthy();
    expect(checkboxCount()).toBe(30);
  });

  it("keeps selection, the bulk bar, the preview and the card actions under the pin", async () => {
    renderQueue();
    await screen.findByText(missingAsset.name);
    await settleGrid();

    // Select-all fills the bar with exactly the loaded rows.
    fireEvent.click(cardCheckboxes()[0]);
    const bar = within(screen.getByTestId("bulk-action-bar"));
    fireEvent.click(bar.getByRole("button", { name: /^Select all/ }));
    expect(bar.getByText("4 selected")).toBeTruthy();

    // A missing file is not a place: the folder chrome is gone entirely.
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(document.querySelector("[data-subfolder-row]")).toBeNull();

    // The card opens the ASSET, not a preview: its one door is the title link,
    // and the missing-file sentence the old preview carried is the page's
    // (`AssetPage.test.tsx`). What the pin must not change is that the card
    // still offers the asset at all under it.
    expect(
      within(cardFor(missingAsset.id))
        .getByRole("link", { name: missingAsset.name })
        .getAttribute("href"),
    ).toBe(assetHref(missingAsset.id));

    // The card's actions survive the pin: both missing-file items are offered.
    const menu = openCardMenu(cardFor(missingAsset.id));
    expect(menuItemLabels(menu)).toEqual(expect.arrayContaining(["Re-scan", "Forget entry"]));
    closeCardMenu(menu);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    // Keyboard path: the trigger opens the menu, which focuses its first
    // enabled item; arrows walk it. jsdom does not synthesise a browser's
    // Enter->click activation on a focused native button, so the choice is
    // driven by clicking the item the keyboard actually focused.
    const card = cardFor(missingAsset.id);
    const trigger = within(card).getByRole("button", { name: "More actions" });
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    fireEvent.click(trigger);

    const keyboardMenu = screen.getByRole("menu");
    expect((document.activeElement as HTMLElement).getAttribute("role")).toBe("menuitem");
    fireEvent.keyDown(keyboardMenu, { key: "End" });
    // "Delete" is the last enabled item; "Forget entry" sits just above it.
    fireEvent.keyDown(keyboardMenu, { key: "ArrowUp" });
    const focused = document.activeElement as HTMLElement;
    expect(focused.getAttribute("role")).toBe("menuitem");
    expect(focused.textContent).toBe("Forget entry");

    fireEvent.click(focused);
    expect(screen.getByRole("dialog", { name: /Forget/ })).toBeTruthy();
    expect(deleteAssetMock).not.toHaveBeenCalled();
  });

  it("renders the on-disk copy only for a clean scan", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });

    render(<AssetGrid canContribute canDelete theme="dark" missingOnly missingScan="clean" />);

    const block = await missingEmptyBlock("clean");
    expect(within(block).getByText("Every file an asset points at is on disk.")).toBeTruthy();
    expect(document.querySelector("[data-grid-error]")).toBeNull();
  });

  it("keeps an unknown scan flag-truth", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });

    render(<AssetGrid canContribute canDelete theme="dark" missingOnly missingScan="unknown" />);
    expect(
      within(await missingEmptyBlock("unknown")).getByText("No missing files flagged"),
    ).toBeTruthy();
    expect(screen.queryByText(/is on disk/)).toBeNull();
    cleanup();

    // An omitted scan prop is not evidence of a clean disk either.
    render(<AssetGrid canContribute canDelete theme="dark" missingOnly />);
    expect(
      within(await missingEmptyBlock("unknown")).getByText("No missing files flagged"),
    ).toBeTruthy();
    expect(screen.queryByText(/is on disk/)).toBeNull();
  });

  it("does not call a failed scan a clean disk", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });

    render(<AssetGrid canContribute canDelete theme="dark" missingOnly missingScan="failed" />);

    const block = await missingEmptyBlock("failed");
    expect(within(block).getByText(/did not finish/)).toBeTruthy();
    expect(screen.queryByText(/is on disk/)).toBeNull();
  });

  it("claims only what a folder-scoped scan walked in the empty queue", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });

    render(
      <AssetGrid
        canContribute
        canDelete
        theme="dark"
        missingOnly
        missingScan="partial"
        missingEmptyAction={<button type="button">whole library</button>}
      />,
    );

    const block = await missingEmptyBlock("partial");
    expect(block.textContent).toMatch(/one folder/);
    expect(block.textContent).toMatch(/not checked/);
    // A folder-scoped run never claims the whole library is accounted for, and
    // the grid is not handed the scope, so it must not name one either.
    expect(document.body.textContent).not.toMatch(/Every file an asset points at/);
    expect(document.body.textContent).not.toMatch(/is on disk/);
    expect(document.body.textContent).not.toMatch(/Walked:/);
    expect(document.body.textContent).not.toMatch(/import\//);
    // The whole-library door is still mounted beside the honest copy.
    expect(within(block).getByRole("button", { name: "whole library" })).toBeTruthy();
  });

  it("calls an empty pinned result with a filter an empty result, not an empty queue", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });

    // A search that matched nothing.
    renderQueue();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));
    await settleGrid();
    const search = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;
    fireEvent.change(search, { target: { value: "nothing-matches" } });
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(document.querySelector("[data-missing-empty-filter]")).toBeTruthy());
    expect(screen.queryByText(/is on disk/)).toBeNull();
    expect(screen.queryByText("No missing files flagged")).toBeNull();
    cleanup();

    // A creator filter that matched nothing.
    renderQueue();
    await settleGrid();
    fireEvent.click(screen.getByRole("button", { name: "Creator" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Creator" }), { target: { value: "Ada" } });
    await waitFor(() => expect(document.querySelector("[data-missing-empty-filter]")).toBeTruthy());
    expect(screen.queryByText(/is on disk/)).toBeNull();
    cleanup();

    // "Not in any project" on an empty queue.
    renderQueue();
    await settleGrid();
    fireEvent.click(screen.getByRole("button", { name: "Not in any project" }));
    await waitFor(() => expect(document.querySelector("[data-missing-empty-filter]")).toBeTruthy());
    expect(screen.queryByText(/is on disk/)).toBeNull();
  });

  it("shows a retryable error instead of an empty queue when the listing fails", async () => {
    listAssetsMock.mockRejectedValueOnce(new Error("boom"));

    renderWithToaster(<AssetGrid {...pinnedProps} />);

    const panel = await errorPanel();
    expect(within(panel).getByText("Could not load the files")).toBeTruthy();
    expect(within(panel).getByText("Failed to load assets.")).toBeTruthy();
    // The empty-state copy must never be painted over a failed request.
    expect(document.querySelector("[data-missing-empty]")).toBeNull();
    expect(screen.queryByText("No missing files flagged")).toBeNull();

    fireEvent.click(within(panel).getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(2));
    expect(lastAssetsParams()?.missing).toBe(true);
    await screen.findByText(missingAsset.name);
  });

  it("clears the error once a retry succeeds", async () => {
    listAssetsMock.mockRejectedValueOnce(new Error("boom"));

    renderWithToaster(<AssetGrid {...pinnedProps} />);

    fireEvent.click(within(await errorPanel()).getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(document.querySelector("[data-grid-error]")).toBeNull());
    await screen.findByText(missingAsset.name);
  });

  it("keeps the rows under the error banner when a refresh fails", async () => {
    // A failed refresh used to be a toast only: the grid looked healthy. The
    // banner now stands ABOVE the rows and says they are the last good read,
    // rather than replacing them or hiding the failure.
    const view = renderWithToaster(<AssetGrid {...pinnedProps} />);
    await screen.findByText(missingAsset.name);

    listAssetsMock.mockRejectedValueOnce(new Error("boom"));
    view.rerender(<AssetGrid {...pinnedProps} assetsVersion={1} />);

    const panel = await errorPanel();
    expect(
      within(panel).getByText("The rows below are the last ones we could read."),
    ).toBeTruthy();
    // The row that already landed is still there, below the banner.
    expect(screen.getByText(missingAsset.name)).toBeTruthy();
  });

  it("shows a loading line on first load in the pinned mode", async () => {
    listAssetsMock.mockReturnValue(new Promise<never>(() => {}));

    renderQueue();

    const line = await screen.findByText("Loading missing files…");
    expect(line.getAttribute("data-missing-loading")).not.toBeNull();
  });
});

// S4 (batch 86 fix-forward): an upload changed the listing but not the library
// totals, so the toolbar could print "1–27 of 24" while the h1 said 24. Both
// numbers come from `counts.total`; the missing link was the counts BUMP, which
// `onAssetsFiled` is the one door to.
describe("upload bumps the counts so the denominator follows the h1", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue([]);
    uploadAssetMock.mockReset();
    uploadAssetMock.mockResolvedValue({ id: "uploaded" });
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  function h1Count(): string {
    const heading = screen.getByRole("heading", { level: 1 });
    return heading.querySelector(".count")?.textContent?.trim() ?? "";
  }

  function summaryDenominator(): string {
    const summary = document.querySelector("[data-range-summary]")?.textContent ?? "";
    return summary.split(" of ")[1] ?? "";
  }

  it("bumps `onAssetsFiled` after an upload, and the two totals stay one number", async () => {
    const onAssetsFiled = vi.fn();
    const counts = (total: number) => ({ total, unfiled: total, missing: 0 });
    const view = render(
      <AssetGrid
        canContribute
        canDelete
        theme="dark"
        counts={counts(2)}
        onAssetsFiled={onAssetsFiled}
      />,
    );
    await screen.findByText("Calibration cube");

    // Before the upload: the h1 count and the toolbar's denominator agree.
    expect(h1Count()).toBe("2");
    expect(summaryDenominator()).toBe("2");

    // Upload one file through the Library's own Add files dialog.
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const input = document.querySelector<HTMLInputElement>(
      'input[type="file"][accept^=".3mf"]',
    );
    if (!input) throw new Error("the files picker is not rendered");
    fireEvent.change(input, { target: { files: [new File(["x"], "new-model.stl")] } });
    fireEvent.click(
      await screen.findByRole("button", { name: "Add 1 file to the library root" }),
    );

    // The regression: an upload must bump the app's counts generation.
    await waitFor(() => expect(onAssetsFiled).toHaveBeenCalled());

    // App's refetch lands with the new total; both numbers move together.
    view.rerender(
      <AssetGrid
        canContribute
        canDelete
        theme="dark"
        counts={counts(3)}
        onAssetsFiled={onAssetsFiled}
      />,
    );
    await waitFor(() => expect(h1Count()).toBe("3"));
    expect(summaryDenominator()).toBe("3");
  });
});
