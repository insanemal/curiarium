// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Profiler, createRef, type ReactElement } from "react";

import { UnauthorizedError, type Asset, type AssetFile, type Folder } from "../lib/api";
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
  startLibraryScan: vi.fn(),
  updateAssetFolder: vi.fn(),
  updateAssetMeta: vi.fn(),
  uploadAsset: vi.fn(),
  uploadAssetFile: vi.fn(),
}));

vi.mock("./ModelViewer", () => ({
  default: () => null,
  ModelSnapshot: () => null,
}));

vi.mock("./LightBurnPreview", () => ({
  default: () => null,
}));

import AssetGrid from "./asset-grid/AssetGrid";
import { GROUP_CARD_CAP } from "./asset-grid/assetGridMeta";
import Toaster from "./Toaster";
import { resetToasts } from "../lib/toast";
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
  startLibraryScan,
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

/** The per-card selectors only: the toolbar filter is a checkbox too. */
function cardCheckboxes(): HTMLInputElement[] {
  return screen.getAllByRole("checkbox", { name: "Select" }) as HTMLInputElement[];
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

/** Opens a card's detail dialog through a named menu item and returns it. */
function openCardDialog(card: HTMLElement, item: string): HTMLElement {
  const menu = openCardMenu(card);
  fireEvent.click(within(menu).getByRole("menuitem", { name: item }));
  return screen.getByRole("dialog");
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
 * The dialog's folder picker, identified by its `Folder:` trigger. The card
 * face has no folder control at all any more.
 */
function folderPickerTriggerIn(scope: HTMLElement): HTMLButtonElement | null {
  return within(scope).queryByRole("button", { name: /^Folder:/ });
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
  return screen.getByPlaceholderText(
    "Search title, filename, notes...",
  ) as HTMLInputElement;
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
  // Card selectors only: the toolbar's "Not in any project" filter is a checkbox too.
  return screen.queryAllByRole("checkbox", { name: "Select" }).length;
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

    const searchInput = screen.getByPlaceholderText(
      "Search title, filename, notes...",
    ) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "cube" } });

    const selection = cardCheckboxes()[0];
    fireEvent.click(selection);
    expect(selection.checked).toBe(true);

    const sort = sortSelect();
    fireEvent.change(sort, { target: { value: "size" } });
    expect(sort.value).toBe("size");

    const callsBefore = listAssetsMock.mock.calls.length;

    rerender(<AssetGrid canContribute canDelete theme="dark" assetsVersion={1} />);

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1));
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1);

    const refreshCall = callQuery(callsBefore);
    expect(refreshCall.q).toBe("cube");
    expect(refreshCall.offset).toBe(0);
    expect(refreshCall.limit).toBe(Math.max(firstCall.limit, assets.length));

    const searchAfter = screen.getByPlaceholderText(
      "Search title, filename, notes...",
    ) as HTMLInputElement;
    expect(searchAfter).toBe(searchInput);
    expect(searchAfter.value).toBe("cube");

    const selectionAfter = cardCheckboxes().find(el => el === selection);
    expect(selectionAfter).toBe(selection);
    expect(selection.isConnected).toBe(true);
    expect(selection.checked).toBe(true);

    expect(sortSelect()).toBe(sort);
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

      fireEvent.change(searchInput, { target: { value: "spool" } });
      fireEvent.click(screen.getByRole("button", { name: "Search" }));

      await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(3));
      const buttonCall = callQuery(2);
      expect(buttonCall.q).toBe("spool");
      expect(buttonCall.offset).toBe(0);
    });
  });

  // The card body is the expensive subtree: if an interaction re-executes it,
  // every card's preview work is repeated. `fileUrl` call counts pin that.
  describe("card-body executions", () => {
    it("pins card-body executions per interaction", async () => {
      const searchInput = await renderFirstBatch();
      const checkboxes = cardCheckboxes();

      // Selection toggle: the clicked card repaints itself (+1); its neighbours
      // must not be re-executed at all (0).
      fireEvent.click(checkboxes[0]);
      const baseline = cardBodyCounts();
      fireEvent.click(checkboxes[1]);
      expect(cardBodyCounts()[flatAssets[1].id]).toBe(baseline[flatAssets[1].id] + 1);
      expect(cardBodyCounts()[flatAssets[0].id]).toBe(baseline[flatAssets[0].id]);
      expect(cardBodyCounts()[flatAssets[2].id]).toBe(baseline[flatAssets[2].id]);

      // Opening a kebab menu: the open state lives inside `CardMenu`, so the
      // card body is NOT re-executed (0). The plan for this ticket anticipated
      // 1 (a card-local open flag); 0 is the stronger result and is what the
      // measured probe reports.
      const beforeMenu = cardBodyCounts();
      const menu = openCardMenu(cardFor("a1"));
      expect(cardBodyCounts()).toEqual(beforeMenu);
      closeCardMenu(menu);

      // Typing in the search box owns its draft inside `AssetSearch`, so no
      // card body runs (0) and no refetch is issued.
      const beforeTyping = cardBodyCounts();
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

      // Two characters arriving in one input event are a single commit of the
      // search box's own draft state: `AssetSearch` owns it, so no card and no
      // grid state re-renders (the `card-body executions` test pins that too).
      const searchInput = screen.getByPlaceholderText(
        "Search title, filename, notes...",
      ) as HTMLInputElement;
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

    it("keeps the modal preview image eager with async decoding", async () => {
      render(<AssetGrid canContribute canDelete theme="dark" />);
      await screen.findByText("Engraved sign");

      // The double-click handler lives on the card's preview wrapper, so it bubbles.
      fireEvent.doubleClick(screen.getByAltText("engraved-sign.png"));

      const modalImage = await waitFor(() => {
        const img = document.querySelector("img.object-contain");
        if (!img) throw new Error("modal preview image not rendered");
        return img;
      });
      expect(modalImage.getAttribute("loading")).toBeNull();
      expect(modalImage.getAttribute("decoding")).toBe("async");
    });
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

    const creator = await screen.findByRole("combobox", { name: "Creator" });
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

    fireEvent.change(await screen.findByRole("combobox", { name: "Creator" }), {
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

describe("AssetGrid attribution", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  /** One card, so the assertions cannot accidentally match a neighbour. */
  async function renderCard(overrides: Partial<Asset>) {
    listAssetsMock.mockResolvedValue({
      items: [{ ...assets[0], ...overrides }],
      hasMore: false,
    });
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");
  }

  it("shows the uploader beside the designer, never instead of it", async () => {
    await renderCard({ creator: "Grace Hopper", created_by: "Ada", created_via: "upload" });

    expect(screen.getByText("By Grace Hopper")).toBeTruthy();
    expect(screen.getByText("Added by Ada")).toBeTruthy();
  });

  it("renders the uploader on a card with no designer", async () => {
    await renderCard({ created_by: "Ada", created_via: "zip-import" });

    expect(screen.queryByText(/^By /)).toBeNull();
    expect(screen.getByText("Added by Ada")).toBeTruthy();
  });

  it("renders nothing for an anonymous asset", async () => {
    await renderCard({ created_by: null, created_via: "upload" });

    expect(screen.queryByText(/Added by/)).toBeNull();
  });
});

describe("files-mode \"not in any project\" filter", () => {
  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    fileUrlMock.mockClear();
  });

  afterEach(cleanup);

  function notInProjectBox(): HTMLInputElement {
    return screen.getByRole("checkbox", { name: "Not in any project" }) as HTMLInputElement;
  }

  it("narrows the grid and the tag chips to unassigned assets when checked", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");
    const callsBefore = listAssetsMock.mock.calls.length;

    fireEvent.click(notInProjectBox());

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

    fireEvent.click(notInProjectBox());
    await waitFor(() => expect(notInProjectBox().checked).toBe(true));

    const callsBefore = listAssetsMock.mock.calls.length;
    fireEvent.click(notInProjectBox());

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(callsBefore + 1));
    expect(callQuery(callsBefore).not_in_project).toBeFalsy();
    expect(listTagsMock).toHaveBeenLastCalledWith(
      expect.objectContaining({ not_in_project: false }),
    );
  });

  it("sends no unassigned filter on first load", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Calibration cube");

    expect(notInProjectBox().checked).toBe(false);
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
    fireEvent.click(await screen.findByRole("button", { name: "pla" }));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).tags).toEqual(["pla"]);
    expect(screen.queryByText("Nothing unfiled")).toBeNull();
    expect(screen.queryByText("Every asset is in a folder.")).toBeNull();
    expect(document.querySelector("[data-unfiled-empty-filter]")).toBeTruthy();

    // The same holds for a search: the pile is only "empty" when nothing narrows it.
    const searchInput = screen.getByPlaceholderText(
      "Search title, filename, notes...",
    ) as HTMLInputElement;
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
    const input = screen.getByPlaceholderText(
      "Search title, filename, notes...",
    ) as HTMLInputElement;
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

    const current = document.querySelectorAll<HTMLElement>("[data-scope-current]");
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toBe("All files");
  });

  it("says the Unfiled scope's note describes the library root", async () => {
    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    render(<AssetGrid canContribute canDelete theme="dark" unfiled />);
    await screen.findByText("Calibration cube");

    const nav = document.querySelector<HTMLElement>("[data-folder-breadcrumbs]");
    if (!nav) throw new Error("breadcrumbs not rendered");
    const note = nav.nextElementSibling as HTMLElement | null;
    expect(note?.hasAttribute("data-scope-note")).toBe(true);
    expect(note?.textContent).toMatch(/library root/);
    // The note sits beside the link landmark, never inside it.
    expect(nav.querySelector("[data-scope-note]")).toBeNull();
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

    const breadcrumbs = document.querySelector("[data-folder-breadcrumbs]");
    const addFiles = document.querySelector("[data-add-files]");
    const toolbar = screen.getByPlaceholderText("Search title, filename, notes...");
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
    // a 768px viewport covers 3 rows of 360 + 16, and the window never renders
    // more than that plus overscan on the far side.
    const cols = colsForWidth(window.innerWidth);
    expect(cols).toBe(3);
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

    const middleOffset = 125_000;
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
    expect(firstVisibleRow).toBe(3);
    expect(screen.getByText(`Asset ${firstVisibleRow * cols + 1}`)).toBeTruthy();
    // The DOM is exactly the geometry's window at this offset; the visible row
    // count depends on the offset's phase inside a row, so it is derived rather
    // than ceiling the viewport/stride ratio.
    expect(checkboxCount()).toBe(expectedCardsAt(offset, totalRows));

    // A server-sorted key refetches, but the loaded page must not be re-sorted
    // client-side: the window stays at the same offset.
    fireEvent.change(sortSelect(), { target: { value: "size" } });

    await waitFor(() => expect(screen.getByText("Asset 10")).toBeTruthy());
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

    const searchInput = screen.getByPlaceholderText(
      "Search title, filename, notes...",
    ) as HTMLInputElement;
    fireEvent.change(searchInput, { target: { value: "needle" } });
    fireEvent.keyDown(searchInput, { key: "Enter" });

    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(3));
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());
    // The "size" sort is still active, so the window is unchanged: the same
    // mid-list position now holds the filtered set's 10th item.
    await waitFor(() => expect(screen.getByText("Filtered 10")).toBeTruthy());

    expect(scroller.scrollTop).toBe(offset);
    expect(screen.queryByText("Filtered 60")).toBeNull();
    expect(screen.queryByText("Asset 10")).toBeNull();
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
    const total = 60;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    const { scroller } = renderHarness();

    await screen.findByText("Asset 1");
    stubGridRect(scroller);

    const stride = ESTIMATED_ROW_HEIGHT + GRID_GAP_PX;
    scrollGrid(scroller, 1400);
    await waitFor(() => expect(screen.queryByText("Asset 1")).toBeNull());

    // Row 1 is rendered (overscan) but not visible; it is the first row that a
    // three-row scroll would leave behind.
    const bootRow = document.querySelector('[data-row-index="1"]');
    if (!bootRow) throw new Error("overscan row was not rendered");
    const focused = bootRow.querySelector<HTMLButtonElement>("button");
    if (!focused) throw new Error("row has no button");
    focused.focus();
    expect(document.activeElement).toBe(focused);

    scrollGrid(scroller, 1400 + stride * 3);
    await waitFor(() => expect(mountedRowIndexes()[0]).toBe(1));
    const pinnedRow = document.querySelector('[data-row-index="1"]');
    expect(pinnedRow?.contains(document.activeElement)).toBe(true);

    // A long jump drops the pin (the DOM must stay bounded by the viewport) and
    // the row - with the focus inside it - is unmounted as usual.
    scrollGrid(scroller, 6000);
    const jumpOffset = 6000;
    await waitFor(() =>
      expect(mountedRowIndexes()[0]).toBe(Math.floor(jumpOffset / stride) - OVERSCAN_ROWS),
    );
    expect(document.querySelector('[data-row-index="1"]')).toBeNull();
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

    // A 1200px wrapper fits four columns: 12 assets chunk into three rows.
    const fourColsWidth = 1200;
    expect(colsForWidth(fourColsWidth)).toBe(4);
    const firstWrap = document.querySelector<HTMLElement>("[data-virtual-grid]");
    if (!firstWrap) throw new Error("virtual grid wrapper not rendered");
    const mountObservers = liveObserversFor(firstWrap);
    expect(mountObservers).toHaveLength(1);
    act(() => FakeResizeObserver.trigger(firstWrap, { width: fourColsWidth }));

    await waitFor(() => expect(rowCardCount(0)).toBe(4));
    expect(mountedRowIndexes()).toEqual([0, 1, 2]);

    // Grouped sorts never render `[data-virtual-grid]`, and the ref detaches...
    fireEvent.change(sortSelect(), { target: { value: "type" } });
    await waitFor(() => expect(document.querySelector("[data-virtual-grid]")).toBeNull());
    expect(liveObserversFor(firstWrap)).toHaveLength(0);

    // ...and switching back attaches the ref to the wrapper again (whether or
    // not React reuses the DOM node). That attachment must observe the width
    // afresh: a one-shot effect at mount would leave `cols` frozen at four.
    fireEvent.change(sortSelect(), { target: { value: "name" } });
    const remountedWrap = await waitFor(() => {
      const element = document.querySelector<HTMLElement>("[data-virtual-grid]");
      if (!element) throw new Error("virtual grid wrapper did not remount");
      return element;
    });
    const remountObservers = liveObserversFor(remountedWrap);
    expect(remountObservers).toHaveLength(1);
    expect(mountObservers).not.toContain(remountObservers[0]);

    const twoColsWidth = 600;
    expect(colsForWidth(twoColsWidth)).toBe(2);
    act(() => FakeResizeObserver.trigger(remountedWrap, { width: twoColsWidth }));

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

  it("shows a missing-file banner without hiding the asset", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);

    await screen.findByText(/File missing/i);
    expect(screen.getByText(missingAsset.name)).toBeTruthy();
    expect(screen.getByText("Calibration cube")).toBeTruthy();

    // The card keeps only the headline now, so the date it lost moved into the
    // detail dialog, where there is room for the sentence.
    const dialog = openCardDialog(cardFor(missingAsset.id), "Open preview");
    expect(within(dialog).getByText(/File missing from storage since/)).toBeTruthy();
  });

  it("Forget entry opens the same delete dialog and requires the typed file name", async () => {
    render(<AssetGrid canContribute canDelete theme="dark" />);

    await screen.findByText(/File missing/i);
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

    await screen.findByText(/File missing/i);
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

    await screen.findByText(/File missing/i);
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
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete" }));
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
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete" }));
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
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete" }));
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
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete" }));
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
    fireEvent.click(bulkBar().getByRole("button", { name: "Delete" }));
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
    const bar = bulkBar();
    fireEvent.change(bar.getByRole("textbox", { name: "Tags" }), {
      target: { value: "bulk" },
    });
    fireEvent.click(bar.getByRole("button", { name: "Add tags" }));

    await waitFor(() => expect(batchSetTagsMock).toHaveBeenCalledTimes(1));
    const [ids, change] = batchSetTagsMock.mock.calls[0];
    expect(ids).toHaveLength(3);
    expect(ids).toEqual(expect.arrayContaining(["a1", "b2", "c3"]));
    expect(change).toEqual({ add: ["bulk"], remove: [] });
    expect(setTagsMock).not.toHaveBeenCalled();

    // One badge per card (the filter chip row also gains the new tag, so count
    // card badges only).
    await waitFor(() =>
      expect(screen.getAllByText("bulk").filter(el => el.tagName === "SPAN")).toHaveLength(3),
    );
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
    fireEvent.click(bulkBar().getByRole("button", { name: "Edit metadata…" }));

    const dialog = within(screen.getByRole("dialog", { name: /Edit metadata/ }));
    fireEvent.change(dialog.getByRole("textbox", { name: "Creator" }), {
      target: { value: "  Ada   Lovelace " },
    });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(batchSetMetaMock).toHaveBeenCalledTimes(1));
    const [ids, change] = batchSetMetaMock.mock.calls[0];
    expect(ids).toHaveLength(3);
    expect(ids).toEqual(expect.arrayContaining(["a1", "b2", "c3"]));
    expect(change).toEqual({ creator: "Ada Lovelace" });

    // Rows are reconciled from the server answer, so no refetch and no per-card save.
    await waitFor(() => expect(screen.getAllByText("By Ada Lovelace")).toHaveLength(3));
    expect(updateAssetMetaMock).not.toHaveBeenCalled();
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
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

    fireEvent.change(await screen.findByRole("combobox", { name: "Creator" }), {
      target: { value: "Ada" },
    });
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).creator).toBe("Ada");
    await waitFor(() => expect(screen.getAllByText("By Ada")).toHaveLength(3));
    const callsBefore = listAssetsMock.mock.calls.length;

    selectCards(3);
    fireEvent.click(bulkBar().getByRole("button", { name: "Edit metadata…" }));
    const dialog = within(screen.getByRole("dialog", { name: /Edit metadata/ }));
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
    expect(screen.queryByText("By Ada")).toBeNull();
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
    fireEvent.click(bar.getByRole("button", { name: /^Target folder:/ }));
    const picker = within(screen.getByRole("dialog", { name: "Target folder" }));
    fireEvent.click(picker.getByRole("treeitem", { name: "Two" }));
    fireEvent.click(bar.getByRole("button", { name: "Move" }));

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

  /** The bare asset, with its detail dialog's folder picker open. */
  async function openMovePicker(onAssetsFiled: () => void) {
    const bare = { ...assets[0], folder_id: null };
    updateAssetFolderMock.mockResolvedValue({ ...bare, folder_id: "f1" });
    listAssetsMock.mockResolvedValue({ items: [bare], hasMore: false });

    renderHarness({ onAssetsFiled });
    await screen.findByText("Calibration cube");
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());

    const dialog = openCardDialog(cardFor("a1"), "Edit details…");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Folder:/ }));
    return within(dialog).getByRole("treeitem", { name: "Folder one" });
  }

  it("reports a single-card move only after the server confirms it", async () => {
    const onAssetsFiled = vi.fn();
    const target = await openMovePicker(onAssetsFiled);

    fireEvent.click(target);

    await waitFor(() => expect(updateAssetFolderMock).toHaveBeenCalledWith("a1", "f1"));
    await waitFor(() => expect(onAssetsFiled).toHaveBeenCalledTimes(1));
  });

  it("does not report a move the server refused", async () => {
    const onAssetsFiled = vi.fn();
    updateAssetFolderMock.mockRejectedValue(new Error("nope"));
    listAssetsMock.mockResolvedValue({ items: [{ ...assets[0], folder_id: null }], hasMore: false });
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    renderHarness({ onAssetsFiled });
    await screen.findByText("Calibration cube");
    await waitFor(() => expect(screen.queryByText("Loading...")).toBeNull());

    const dialog = openCardDialog(cardFor("a1"), "Edit details…");
    fireEvent.click(within(dialog).getByRole("button", { name: /^Folder:/ }));
    fireEvent.click(within(dialog).getByRole("treeitem", { name: "Folder one" }));

    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(updateAssetFolderMock).toHaveBeenCalledWith("a1", "f1");
    expect(onAssetsFiled).not.toHaveBeenCalled();
  });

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
    fireEvent.click(bar.getByRole("button", { name: /^Target folder:/ }));
    const picker = within(screen.getByRole("dialog", { name: "Target folder" }));
    fireEvent.click(picker.getByRole("treeitem", { name: "Folder one" }));
    fireEvent.click(bar.getByRole("button", { name: "Move" }));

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

  /** One supporting-file record with the contract's `position` field filled in. */
  function supportingFile(
    id: string,
    filename: string,
    position: number,
    overrides: Partial<AssetFile> = {},
  ): AssetFile {
    return {
      id,
      filename,
      mime: "application/octet-stream",
      size: 12,
      position,
      url: `/files/${id}`,
      ...overrides,
    };
  }

  /**
   * Opens the card's kebab and its `Supporting files (N)…` item, then waits for
   * the dialog's list. Returns the dialog: everything that used to live on the
   * card now renders inside it, so assertions scope here, not `within(card)`.
   */
  async function expandSupportingFiles(card: HTMLElement): Promise<HTMLElement> {
    const menu = openCardMenu(card);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Supporting files/ }));
    const dialog = screen.getByRole("dialog");
    // Opening through the menu expands the panel, and only the expansion issues
    // the list request: wait for it to settle before touching the rows.
    await waitFor(() => expect(within(dialog).queryByText("Loading files...")).toBeNull());
    return dialog;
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

  /**
   * The dialog's tag textbox.
   *
   * TagInput only shows its placeholder while the list is empty, and an asset
   * with tags starts non-empty, so the field is identified semantically: every
   * other dialog textbox has an aria-label (Name) or a placeholder (Creator,
   * Notes) while this one is labelled by the tag list around it.
   */
  function tagTextbox(dialog: HTMLElement): HTMLInputElement {
    const input = within(dialog)
      .getAllByRole("textbox")
      .find(el => !el.getAttribute("aria-label") && !el.getAttribute("placeholder"));
    if (!input) throw new Error("tag textbox not found");
    return input as HTMLInputElement;
  }

  it("a failed rename emits exactly one toast and reverts the field", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[0]], hasMore: false });
    updateAssetMetaMock.mockRejectedValue(new Error("server says no"));

    renderWithToaster(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const card = firstCard();

    // Renaming moved into the detail dialog: the kebab's `Rename…` item opens it
    // focused on the Name field. Double-clicking the card name no longer starts
    // an edit.
    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Rename…" }));
    const dialog = within(screen.getByRole("dialog"));
    const input = dialog.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "Renamed cube" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save name" }));

    await waitFor(() => expect(screen.getByTestId("toaster")).toBeTruthy());
    const alerts = toaster().getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].textContent).toContain("server says no");

    // The field reverts to the server-side name (the catch only resets the
    // field); the card never shows the rejected draft.
    await waitFor(() => expect(input.value).toBe("Calibration cube"));
    expect(within(card).getByText("Calibration cube")).toBeTruthy();
    expect(within(card).queryByText("Renamed cube")).toBeNull();
  });

  it("renaming an item on a later page keeps the loaded window and paging cursor", async () => {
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
        return { items: secondBatch, hasMore: true };
      }
      // Paged fallback for every later request: an out-of-range offset (the
      // cursor is already at the end of the loaded window) yields an empty page.
      return {
        items: [...firstBatch, ...secondBatch].slice(offset, offset + limit),
        hasMore: false,
      };
    });

    const { scroller } = renderHarness();

    await waitFor(() => expect(listAssets).toHaveBeenCalledTimes(1));
    await screen.findByText("Page 1 item 1");
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    expect(callQuery(1).offset).toBe(pageSize);

    // The grid is virtualized, so scroll to the end to mount the second page.
    const cols = colsForWidth(window.innerWidth);
    const rows = Math.ceil((pageSize * 2) / cols);
    const contentHeight = rows * ESTIMATED_ROW_HEIGHT + (rows - 1) * GRID_GAP_PX;
    stubGridRect(scroller);
    scrollGrid(scroller, contentHeight);

    const targetName = `Page 2 item ${pageSize}`;
    const targetRow = secondBatch[pageSize - 1];
    expect(targetRow.name).toBe(targetName);
    const newName = `Renamed ${targetName}`;
    updateAssetMetaMock.mockResolvedValue({ ...targetRow, name: newName });

    const targetText = await screen.findByText(targetName);
    const card = targetText.closest("[data-asset-id]") as HTMLElement;

    // A page-2 card that is mounted right now must still be mounted after.
    const siblingName = screen
      .getAllByText(/^Page 2 item /)
      .map(element => element.textContent ?? "")
      .find(name => name !== targetName);
    if (!siblingName) throw new Error("no page-2 sibling was mounted");

    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Rename…" }));
    const dialog = within(screen.getByRole("dialog"));
    const input = dialog.getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: newName } });
    fireEvent.click(dialog.getByRole("button", { name: "Save name" }));

    await waitFor(() => expect(updateAssetMetaMock).toHaveBeenCalledTimes(1));
    expect(updateAssetMetaMock).toHaveBeenCalledWith(targetRow.id, { name: newName });

    // No refetch at all, and never a page-1 request after the load-more.
    expect(listAssetsMock.mock.calls.length).toBe(2);
    expect(
      listAssetsMock.mock.calls.slice(1).every(([params]) => (params?.offset ?? 0) !== 0),
    ).toBe(true);

    // The dialog repeats the asset name, so close it before asserting the card
    // face, where the reconciled row must show the new name.
    fireEvent.click(dialog.getAllByRole("button", { name: "Close" })[0]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const renamedCard = screen.getByText(newName).closest("[data-asset-id]") as HTMLElement;
    // The window did not reset: a page-2 sibling is still mounted beside it.
    expect(screen.getByText(siblingName)).toBeTruthy();
    expect(screen.queryByText("Page 1 item 1")).toBeNull();

    // A rename cannot change the row's filter membership, so `offsetDelta` is 0
    // and the cursor must still point at the end of the loaded window. Proving
    // it takes one more request: it starts at 2 * pageSize, never rewinded to 0.
    fireEvent.click(screen.getByRole("button", { name: "Load more" }));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(3));
    expect(callQuery(2).offset).toBe(pageSize * 2);
    await waitFor(() => expect(within(renamedCard).getByText(newName)).toBeTruthy());
  });

  it("a single tag save updates the row in place without a refetch", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[0]], hasMore: false });
    setTagsMock.mockResolvedValue({ ...assets[0], tags: ["pla", "strong"] });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const callsBefore = listAssetsMock.mock.calls.length;

    const card = cardFor("a1");
    // The tag editor is a dialog section now: the kebab's `Edit tags…` item
    // opens it focused on the tag field.
    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Edit tags…" }));
    const dialog = screen.getByRole("dialog");
    const tagInput = tagTextbox(dialog);
    fireEvent.change(tagInput, { target: { value: "strong" } });
    fireEvent.keyDown(tagInput, { key: "Enter" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save tags" }));

    await waitFor(() => expect(setTagsMock).toHaveBeenCalledTimes(1));
    expect(setTagsMock).toHaveBeenCalledWith("a1", ["pla", "strong"]);
    // The server row is reconciled into the loaded window: no page-1 refetch.
    await waitFor(() => expect(within(card).getAllByText("strong").length).toBeGreaterThan(0));
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
  });

  it("a 401 on a single mutation keeps the optimistic row and signs the user out", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[0]], hasMore: false });
    setTagsMock.mockRejectedValue(new UnauthorizedError());
    const onUnauthorized = vi.fn();

    renderWithToaster(<AssetGrid canContribute canDelete theme="dark" onUnauthorized={onUnauthorized} />);
    await waitForGrid();

    const card = cardFor("a1");
    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Edit tags…" }));
    const dialog = screen.getByRole("dialog");
    const tagInput = tagTextbox(dialog);
    fireEvent.change(tagInput, { target: { value: "strong" } });
    fireEvent.keyDown(tagInput, { key: "Enter" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save tags" }));

    await waitFor(() => expect(setTagsMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    // Bulk parity: a sign-out is not a rollback (the write may have landed) and
    // is not toasted, so the optimistic tag survives.
    expect(within(card).getAllByText("strong").length).toBeGreaterThan(0);
    // `Toaster` renders nothing at all until a toast exists, so this proves the
    // 401 was not reported as one.
    expect(screen.queryByTestId("toaster")).toBeNull();
  });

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

  it("cancelling the supporting-file remove dialog makes no request", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[1]], hasMore: false });
    listAssetFilesMock.mockResolvedValue([
      {
        id: "sf1",
        filename: "instructions.pdf",
        mime: "application/pdf",
        size: 10,
        position: 0,
        url: "/x",
      },
    ]);

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Spool holder");

    const dialog = await expandSupportingFiles(cardFor("b2"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));

    const confirm = screen.getByRole("dialog", { name: "Remove instructions.pdf from this model?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));

    // Only the confirmation closes; the detail dialog underneath stays open.
    expect(
      screen.queryByRole("dialog", { name: "Remove instructions.pdf from this model?" }),
    ).toBeNull();
    expect(deleteAssetFileMock).not.toHaveBeenCalled();
  });

  it("renames a supporting file inline and shows the new name", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[1]], hasMore: false });
    let files = [
      supportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
      supportingFile("sf2", "notes.txt", 1, { mime: "text/plain" }),
    ];
    listAssetFilesMock.mockImplementation(async () => files);
    renameAssetFileMock.mockImplementation(async (_assetId, fileId, filename) => {
      files = files.map(entry => (entry.id === fileId ? { ...entry, filename } : entry));
      return files.find(entry => entry.id === fileId)!;
    });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Spool holder");
    const dialog = within(await expandSupportingFiles(cardFor("b2")));

    fireEvent.click(dialog.getAllByRole("button", { name: "Rename" })[0]);
    const input = dialog.getByLabelText("Rename instructions.pdf");
    fireEvent.change(input, { target: { value: "guide.pdf" } });
    fireEvent.click(dialog.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(renameAssetFileMock).toHaveBeenCalledWith("b2", "sf1", "guide.pdf"),
    );
    await dialog.findByText("guide.pdf");
    expect(dialog.queryByText("instructions.pdf")).toBeNull();
  });

  it("reorders supporting files with the up/down buttons", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[1]], hasMore: false });
    let files = [
      supportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
      supportingFile("sf2", "notes.txt", 1, { mime: "text/plain" }),
    ];
    listAssetFilesMock.mockImplementation(async () => files);
    reorderAssetFilesMock.mockImplementation(async (_assetId, fileIds) => {
      files = fileIds.map((id, position) => ({
        ...files.find(entry => entry.id === id)!,
        position,
      }));
      return files;
    });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Spool holder");
    const dialog = within(await expandSupportingFiles(cardFor("b2")));

    fireEvent.click(dialog.getByRole("button", { name: "Move instructions.pdf down" }));
    await waitFor(() =>
      expect(reorderAssetFilesMock).toHaveBeenCalledWith("b2", ["sf2", "sf1"]),
    );
    await waitFor(() => {
      const names = dialog
        .getAllByRole("button", { name: /^Preview / })
        .map(button => button.textContent);
      expect(names).toEqual(["notes.txt", "instructions.pdf"]);
    });
  });

  it("opens a PDF supporting file in an inline preview dialog", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[1]], hasMore: false });
    listAssetFilesMock.mockResolvedValue([
      supportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
    ]);

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Spool holder");
    const details = within(await expandSupportingFiles(cardFor("b2")));

    fireEvent.click(details.getByRole("button", { name: "Preview instructions.pdf" }));
    const dialog = screen.getByRole("dialog", { name: "instructions.pdf" });
    const frame = within(dialog).getByTitle("instructions.pdf") as HTMLIFrameElement;
    expect(frame.getAttribute("src")).toBe("/files/sf1?inline=1");
  });

  it("fetches and renders text supporting files in the preview dialog", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[1]], hasMore: false });
    listAssetFilesMock.mockResolvedValue([
      supportingFile("sf2", "notes.txt", 0, { mime: "text/plain" }),
    ]);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => "assembly notes",
    }));
    vi.stubGlobal("fetch", fetchMock);

    try {
      render(<AssetGrid canContribute canDelete theme="dark" />);
      await screen.findByText("Spool holder");
      const details = within(await expandSupportingFiles(cardFor("b2")));

      fireEvent.click(details.getByRole("button", { name: "Preview notes.txt" }));
      const dialog = screen.getByRole("dialog", { name: "notes.txt" });
      await within(dialog).findByText("assembly notes");
      expect(fetchMock).toHaveBeenCalledWith(
        "/files/sf2?inline=1",
        expect.objectContaining({ signal: expect.anything() }),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows the support count against its ceiling and disables Add at the limit", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[1]], hasMore: false });
    listAssetFilesMock.mockResolvedValue([
      supportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
    ]);
    listAssetFileLimitsMock.mockResolvedValue({
      count: 1,
      total_bytes: 12,
      max_count: 2,
      max_file_bytes: 100,
      max_total_bytes: 1000,
    });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Spool holder");
    const dialog = within(await expandSupportingFiles(cardFor("b2")));

    expect(dialog.getByText("1 / 2")).toBeTruthy();
    expect((dialog.getByRole("button", { name: "Add files" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it("disables Add files once the support count limit is reached", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[1]], hasMore: false });
    listAssetFilesMock.mockResolvedValue([
      supportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
    ]);
    listAssetFileLimitsMock.mockResolvedValue({
      count: 1,
      total_bytes: 12,
      max_count: 1,
      max_file_bytes: 100,
      max_total_bytes: 1000,
    });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Spool holder");
    const dialog = within(await expandSupportingFiles(cardFor("b2")));

    const add = dialog.getByRole("button", { name: "Add files" }) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(true));
    expect(add.getAttribute("title")).toBe("Supporting file limit reached (1)");
    expect(dialog.getByText("1 / 1")).toBeTruthy();
  });

  it("surfaces a 413 supporting-file upload message in a toast", async () => {
    listAssetsMock.mockResolvedValue({ items: [assets[1]], hasMore: false });
    uploadAssetFileMock.mockRejectedValue(
      new Error("File is larger than the 10 MB per-file limit"),
    );

    const { container } = renderWithToaster(<AssetGrid canContribute canDelete theme="dark" />);
    await screen.findByText("Spool holder");
    const dialog = await expandSupportingFiles(cardFor("b2"));

    // The upload input lives in the dialog's supporting-files panel now, so the
    // query must be scoped there (the grid card ships no file input at all).
    const input = dialog.querySelector('input[type="file"]') as HTMLInputElement;
    expect(container.querySelector('input[type="file"]')).toBe(input);
    fireEvent.change(input, {
      target: { files: [new File(["x"], "huge.pdf", { type: "application/pdf" })] },
    });

    await waitFor(() => expect(uploadAssetFileMock).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(toaster().getByText(/File is larger than the 10 MB per-file limit/)).toBeTruthy(),
    );
  });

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

  it("the details editor offers no Collection field and saves only notes and creator", async () => {
    const row: Asset = {
      ...assets[0],
      notes: "Old notes",
      creator: "Old creator",
      collection: "Tabletop",
    };
    listAssetsMock.mockResolvedValue({ items: [row], hasMore: false });
    updateAssetMetaMock.mockResolvedValue({ ...row, notes: "New notes", creator: "New creator" });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const callsBefore = listAssetsMock.mock.calls.length;
    const card = cardFor("a1");

    // The details editor lives in the detail dialog; the kebab's `Edit details…`
    // item opens it focused on the Creator field.
    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Edit details…" }));
    const dialogScope = within(screen.getByRole("dialog"));

    // The retired field is neither offered nor echoed back into the form.
    expect(dialogScope.queryByPlaceholderText("Collection name")).toBeNull();
    expect(dialogScope.queryByLabelText(/collection/i)).toBeNull();
    expect(dialogScope.getByLabelText("Creator")).toBeTruthy();
    expect(dialogScope.getByLabelText("Notes")).toBeTruthy();

    fireEvent.change(dialogScope.getByPlaceholderText("Designer or source"), {
      target: { value: "New creator" },
    });
    fireEvent.change(dialogScope.getByPlaceholderText("Add some details about this asset"), {
      target: { value: "New notes" },
    });
    fireEvent.click(dialogScope.getByRole("button", { name: "Save details" }));

    await waitFor(() => expect(updateAssetMetaMock).toHaveBeenCalledTimes(1));
    const [id, payload] = updateAssetMetaMock.mock.calls[0];
    expect(id).toBe("a1");
    // The exact key set proves the client sends no `collection` at all, so a
    // stored legacy value can never be clobbered by an empty string.
    expect(Object.keys(payload as object).sort()).toEqual(["creator", "notes"]);
    expect(payload).toEqual({ notes: "New notes", creator: "New creator" });

    // The dialog's editor holds the reconciled server row...
    await waitFor(() =>
      expect(
        (dialogScope.getByPlaceholderText("Add some details about this asset") as HTMLTextAreaElement)
          .value,
      ).toBe("New notes"),
    );
    // ...and the card face shows the saved creator, so the row was reconciled in
    // place and the grid never refetched page 1.
    fireEvent.click(dialogScope.getAllByRole("button", { name: "Close" })[0]);
    await waitFor(() => expect(within(card).getByText("By New creator")).toBeTruthy());
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
  });

  it("clearing creator and notes sends empty strings so the server clears them", async () => {
    const row: Asset = { ...assets[0], notes: "Old notes", creator: "Old creator" };
    listAssetsMock.mockResolvedValue({ items: [row], hasMore: false });
    updateAssetMetaMock.mockResolvedValue({ ...row, notes: "", creator: "" });

    render(<AssetGrid canContribute canDelete theme="dark" />);
    await waitForGrid();
    const callsBefore = listAssetsMock.mock.calls.length;
    const card = cardFor("a1");

    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Edit details…" }));
    const dialogScope = within(screen.getByRole("dialog"));

    fireEvent.change(dialogScope.getByPlaceholderText("Designer or source"), {
      target: { value: "" },
    });
    fireEvent.change(dialogScope.getByPlaceholderText("Add some details about this asset"), {
      target: { value: "" },
    });
    fireEvent.click(dialogScope.getByRole("button", { name: "Save details" }));

    await waitFor(() => expect(updateAssetMetaMock).toHaveBeenCalledTimes(1));
    const payload = updateAssetMetaMock.mock.calls[0][1];
    // The single-asset endpoint treats null as "unchanged"; only a blank
    // string clears, so the card must not send null for an emptied field.
    expect(payload).toEqual({ notes: "", creator: "" });

    // The read-only `Not set` / `Add notes` block only renders for a
    // non-contributor, so a contributor proves the clear through the fields the
    // server row was reconciled into: both are empty, and the card face no
    // longer claims an attribution line. Still no refetch.
    await waitFor(() =>
      expect(
        (dialogScope.getByPlaceholderText("Designer or source") as HTMLInputElement).value,
      ).toBe(""),
    );
    expect(
      (dialogScope.getByPlaceholderText("Add some details about this asset") as HTMLTextAreaElement)
        .value,
    ).toBe("");
    fireEvent.click(dialogScope.getAllByRole("button", { name: "Close" })[0]);
    await waitFor(() => expect(within(card).queryByText(/^By /)).toBeNull());
    expect(listAssetsMock.mock.calls.length).toBe(callsBefore);
  });
});

// The card face is preview + name + fact line + filename + attribution + tags +
// the `Select` checkbox + one kebab trigger. Everything rare moved behind that
// kebab or into the detail dialog; these tests pin where each control landed.
// Measured (M1) for an editor-privileged bare card: 39 -> 14 nodes and 11 -> 2
// interactive controls per card; tagged 47->19, prepared 44->18, missing 45->16
// (all 11 -> 2), and `select` 2->0 / `input[type=file]` 1->0 everywhere.
describe("AssetGrid card surface", () => {
  const supportingFile: AssetFile = {
    id: "sf1",
    filename: "notes.pdf",
    mime: "application/pdf",
    size: 12,
    position: 0,
    url: "/files/sf1",
  };

  beforeEach(() => {
    resetToasts();
    listAssetsMock.mockReset();
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue([{ id: "f1", name: "Folder one", tags: [] }]);
    listAssetFilesMock.mockReset();
    listAssetFilesMock.mockResolvedValue([supportingFile]);
    listAssetFileLimitsMock.mockReset();
    listAssetFileLimitsMock.mockResolvedValue({ ...NO_FILE_LIMITS, count: 1, max_count: 5 });
    deleteAssetMock.mockReset();
    deletePreparedPrintMock.mockReset();
    updateAssetFolderMock.mockReset();
    fileUrlMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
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
      expect(within(card).getByRole("checkbox", { name: "Select" })).toBeTruthy();
      expect(
        within(card).getAllByRole("button").map(button => button.getAttribute("aria-label")),
      ).toEqual(["More actions"]);
    }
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

    // Every variant carries one supporting file, so the count in the menu item
    // label is 1.
    const tools = [
      "Open preview",
      "Download",
      "Add to project…",
      "Rename…",
      "Edit tags…",
      "Edit details…",
      "Supporting files (1)…",
    ];

    const bare = openCardMenu(cardFor("v-bare"));
    expect(menuItemLabels(bare)).toEqual([...tools, "Delete"]);
    closeCardMenu(bare);

    // Tags add the download-by-tag group between Download and the tools.
    const tagged = openCardMenu(cardFor("v-tagged"));
    expect(menuItemLabels(tagged)).toEqual([
      "Open preview",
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

    // The dialog is the second home: tag editor, notes/creator editor, the
    // folder picker and the supporting-file console all live there.
    const menu = openCardMenu(cardFor("v-bare"));
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Supporting files (1)…" }));
    const dialog = screen.getByRole("dialog", { name: "Bare asset" });
    const scope = within(dialog);

    expect(scope.getByRole("button", { name: "Save tags" })).toBeTruthy();
    expect(scope.getByPlaceholderText("Designer or source")).toBeTruthy();
    expect(scope.getByPlaceholderText("Add some details about this asset")).toBeTruthy();
    expect(folderPickerTriggerIn(dialog)).toBeTruthy();

    await scope.findByText("notes.pdf");
    expect(scope.getByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
    expect(scope.getByRole("button", { name: "Move notes.pdf down" })).toBeTruthy();
    expect(scope.getByRole("button", { name: "Rename" })).toBeTruthy();
    expect(scope.getByRole("button", { name: "Remove" })).toBeTruthy();
    // The asset download and the per-file download are both anchors.
    expect(scope.getAllByRole("link", { name: "Download" })).toHaveLength(2);

    // A plain preview opens the same dialog with the files panel collapsed, and
    // a collapsed panel issues no list request.
    fireEvent.click(scope.getAllByRole("button", { name: "Close" })[0]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    listAssetFilesMock.mockClear();

    fireEvent.click(within(openCardMenu(cardFor("v-bare"))).getByRole("menuitem", {
      name: "Open preview",
    }));
    screen.getByRole("dialog", { name: "Bare asset" });
    expect(listAssetFilesMock).not.toHaveBeenCalled();
  });

  it("moves the asset through the dialog's folder picker", async () => {
    const bare = { ...assets[0], folder_id: null };
    // `onMoveFolder` reconciles the RESOLVED row back into the open preview, so
    // an unset mock (undefined) would revert the optimistic change instead.
    updateAssetFolderMock.mockResolvedValue({ ...bare, folder_id: "f1" });
    await renderCards([bare]);

    const dialog = openCardDialog(cardFor("a1"), "Edit details…");
    expect(
      within(dialog).getByRole("button", { name: "Folder: Unassigned (top level)" }),
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: /^Folder:/ }));
    // `Folder one` is root-level in this describe's `listFolders`, so it is
    // visible without expanding a branch.
    fireEvent.click(within(dialog).getByRole("treeitem", { name: "Folder one" }));

    await waitFor(() => expect(updateAssetFolderMock).toHaveBeenCalledWith("a1", "f1"));
    // The commit, not merely the request: the trigger relabels only once the
    // resolved row is back in the open preview, and the picker closes itself.
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "Folder: Folder one" })).toBeTruthy(),
    );
    expect(within(dialog).queryByRole("dialog", { name: "Folder" })).toBeNull();
  });

  it("the detail dialog traps focus, closes on Escape and returns focus to the trigger", async () => {
    await renderCards([assets[0]]);

    const card = cardFor("a1");
    const trigger = within(card).getByRole("button", { name: "More actions" });
    fireEvent.click(within(openCardMenu(card)).getByRole("menuitem", { name: "Edit details…" }));

    const dialog = screen.getByRole("dialog", { name: "Calibration cube" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    // The item that opened the dialog names the field to land on.
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(
      within(dialog).getByPlaceholderText("Designer or source"),
    );

    // `aria-modal` promises containment, so Tab cycles inside the panel rather
    // than walking out into the grid behind the overlay.
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href]'),
    ).filter(element => !element.hasAttribute("disabled"));
    focusable[focusable.length - 1].focus();
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab" });
    expect(document.activeElement).toBe(focusable[0]);
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Focus returns to the control that opened the dialog, not to <body>.
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps the dialog open when an inline editor consumes Escape", async () => {
    updateAssetMetaMock.mockClear();
    await renderCards([assets[0]]);

    const dialog = openCardDialog(cardFor("a1"), "Rename…");
    const nameInput = within(dialog).getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(nameInput, { target: { value: "Draft name" } });

    // The field reverts its own draft and the dialog must survive the same key.
    fireEvent.keyDown(nameInput, { key: "Escape" });
    expect(nameInput.value).toBe("Calibration cube");
    expect(screen.getByRole("dialog")).toBe(dialog);
    // Escape reverted the draft, so no rename was ever sent.
    expect(updateAssetMetaMock).not.toHaveBeenCalled();
  });

  it("closes only the nested supporting-file preview on Escape", async () => {
    await renderCards([{ ...assets[0], supporting_file_count: 1 }]);

    const dialog = openCardDialog(cardFor("a1"), "Supporting files (1)…");
    fireEvent.click(await within(dialog).findByRole("button", { name: "Preview notes.pdf" }));
    const preview = await screen.findByRole("dialog", { name: "notes.pdf" });

    // The nested preview owns Escape; the host dialog must not close with it.
    fireEvent.keyDown(preview, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "notes.pdf" })).toBeNull(),
    );
    expect(screen.getByRole("dialog", { name: "Calibration cube" })).toBe(dialog);
  });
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
    const onNavigateFolder = vi.fn();
    renderHarness({ folderId: "p", onNavigateFolder });

    const nav = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-folder-breadcrumbs]");
      if (!found) throw new Error("breadcrumbs not rendered");
      return found;
    });
    // Every crumb is a real link, so the trail is inspectable and the current
    // one is a URL rather than a dead button.
    expect(within(nav).queryAllByRole("button")).toEqual([]);
    expect(within(nav).getByRole("link", { name: "All files" }).getAttribute("href")).toBe(
      "/library",
    );
    const current = within(nav).getByRole("link", { name: "Parts" });
    expect(current.getAttribute("href")).toBe("/library/folders/p");
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(within(nav).getAllByRole("link").map(link => link.textContent)).toEqual([
      "All files",
      "Parts",
    ]);

    // The scope note is the nav's sibling (a link landmark holds links, not
    // prose) and it names the open folder's direct contents.
    const note = nav.nextElementSibling as HTMLElement | null;
    expect(note?.hasAttribute("data-scope-note")).toBe(true);
    expect(nav.querySelector("[data-scope-note]")).toBeNull();

    const tiles = await waitFor(() => {
      const found = document.querySelector<HTMLElement>("[data-folder-tiles]");
      if (!found) throw new Error("folder tiles not rendered");
      return found;
    });
    expect(
      Array.from(tiles.querySelectorAll("[data-folder-tile]")).map(el =>
        el.getAttribute("data-folder-tile"),
      ),
    ).toEqual(["c1", "c2"]);
    expect(within(tiles).getByRole("button", { name: /Brackets/ })).toBeTruthy();
    expect(within(tiles).getByRole("button", { name: /Clamps/ })).toBeTruthy();
    // Direct children only: a sibling root is not a subfolder of "Parts".
    expect(within(tiles).queryByRole("button", { name: /Elsewhere/ })).toBeNull();

    fireEvent.click(within(tiles).getByRole("button", { name: /Brackets/ }));
    expect(onNavigateFolder).toHaveBeenLastCalledWith("c1");

    fireEvent.keyDown(within(tiles).getByRole("button", { name: /Clamps/ }), { key: "Enter" });
    expect(onNavigateFolder).toHaveBeenLastCalledWith("c2");
  });

  it("keeps the virtualizer intact with subfolder tiles above the grid", async () => {
    const total = 60;
    listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

    const { scroller } = renderHarness({ folderId: "p", onNavigateFolder: vi.fn() });

    await screen.findByText("Asset 1");
    await waitFor(() =>
      expect(document.querySelector("[data-folder-tiles]")).toBeTruthy(),
    );
    const gridWrap = stubGridRect(scroller);

    // The tiles are their own block above the grid: never inside the wrapper
    // the virtualizer measures, or the offset math would be wrong.
    const tiles = document.querySelector("[data-folder-tiles]");
    expect(tiles).toBeTruthy();
    expect(gridWrap.contains(tiles)).toBe(false);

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

    const search = screen.getByPlaceholderText(
      "Search title, filename, notes...",
    ) as HTMLInputElement;
    await runControl("search submit", () => {
      fireEvent.change(search, { target: { value: "lost" } });
      fireEvent.keyDown(search, { key: "Enter" });
    });

    await runControl("sort key change", () => {
      fireEvent.change(sortSelect(), { target: { value: "size" } });
    });

    await runControl("sort direction toggle", () => {
      fireEvent.click(screen.getByRole("button", { name: "Asc" }));
    });

    await runControl("creator select", () => {
      fireEvent.change(screen.getByLabelText("Creator"), { target: { value: "Ada" } });
    });

    await runControl("tag chip", () => {
      fireEvent.click(screen.getByRole("button", { name: "pla" }));
    });

    await runControl("not in any project", () => {
      fireEvent.click(screen.getByRole("checkbox", { name: "Not in any project" }));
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

    fireEvent.click(screen.getByRole("button", { name: "pla" }));
    await waitFor(() => expect(listAssetsMock.mock.calls.length).toBe(2));
    await settleGrid();

    fireEvent.change(screen.getByLabelText("Creator"), { target: { value: "Ada" } });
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
    fireEvent.click(bar.getByRole("button", { name: "Select all" }));
    expect(bar.getByText("4 selected")).toBeTruthy();

    // A missing file is not a place: the folder chrome is gone entirely.
    expect(document.querySelector("[data-folder-breadcrumbs]")).toBeNull();
    expect(document.querySelector("[data-folder-tiles]")).toBeNull();

    // The preview opens from the card's menu exactly as before.
    const preview = openCardDialog(cardFor(missingAsset.id), "Open preview");
    expect(within(preview).getByText(/File missing from storage since/)).toBeTruthy();
    fireEvent.keyDown(preview, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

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

  it("calls an empty pinned result with a filter an empty result, not an empty queue", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });

    // A search that matched nothing.
    renderQueue();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));
    await settleGrid();
    const search = screen.getByPlaceholderText(
      "Search title, filename, notes...",
    ) as HTMLInputElement;
    fireEvent.change(search, { target: { value: "nothing-matches" } });
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(document.querySelector("[data-missing-empty-filter]")).toBeTruthy());
    expect(screen.queryByText(/is on disk/)).toBeNull();
    expect(screen.queryByText("No missing files flagged")).toBeNull();
    cleanup();

    // A creator filter that matched nothing.
    renderQueue();
    await settleGrid();
    fireEvent.change(screen.getByLabelText("Creator"), { target: { value: "Ada" } });
    await waitFor(() => expect(document.querySelector("[data-missing-empty-filter]")).toBeTruthy());
    expect(screen.queryByText(/is on disk/)).toBeNull();
    cleanup();

    // "Not in any project" on an empty queue.
    renderQueue();
    await settleGrid();
    fireEvent.click(screen.getByRole("checkbox", { name: "Not in any project" }));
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

  it("shows a loading line on first load in the pinned mode", async () => {
    listAssetsMock.mockReturnValue(new Promise<never>(() => {}));

    renderQueue();

    const line = await screen.findByText("Loading missing files…");
    expect(line.getAttribute("data-missing-loading")).not.toBeNull();
  });
});
