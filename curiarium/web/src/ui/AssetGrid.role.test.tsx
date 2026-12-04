// @vitest-environment jsdom
//
// The GRID's half of the capability split: which items a viewer, an editor and
// a contributor get in a card's kebab, and what the bar offers a role that
// cannot destroy. The card has ONE door (its title link) and no detail dialog,
// so the editors, the folder axis and the supporting-file console are the asset
// page's and are pinned in `asset-page/AssetPage.role.test.tsx`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";

import type { Asset } from "../lib/api";
import { startLibraryScan } from "../lib/api/settings";
import {
  ESTIMATED_ROW_HEIGHT,
  GRID_GAP_PX,
  OVERSCAN_ROWS,
  colsForWidth,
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

import AssetGrid from "./asset-grid/AssetGrid";
import Toaster from "./Toaster";
import { VIEW_MODE_STORAGE_KEY } from "./asset-grid/useViewMode";
import { resetToasts } from "../lib/toast";
import {
  addProjectAssets,
  batchDeleteAssets,
  batchMoveAssets,
  batchSetMeta,
  batchSetTags,
  createFolder,
  deleteAsset,
  deleteAssetFile,
  deletePreparedPrint,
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
const listFoldersMock = vi.mocked(listFolders);
const listTagsMock = vi.mocked(listTags);
const listCreatorsMock = vi.mocked(listCreators);
const listAssetFilesMock = vi.mocked(listAssetFiles);
const listAssetFileLimitsMock = vi.mocked(listAssetFileLimits);
const startLibraryScanMock = vi.mocked(startLibraryScan);
const getLibraryScanStatusMock = vi.mocked(getLibraryScanStatus);

/** A finished scan, so a card's Re-scan poll exits on its first read instead of
 *  waiting out `RESCAN_TIMEOUT_MS`. */
function idleScanStatus() {
  return {
    running: false,
    started_at: 1_700_000_000,
    finished_at: 1_700_000_010,
    scope: "",
    registered: 0,
    known: 1,
    ignored: 0,
    missing: 1,
    failed: 0,
    errors: [],
  };
}

/** Every endpoint that writes. No viewer interaction may reach one of them. */
const writeMocks = [
  setTags,
  updateAssetMeta,
  deleteAsset,
  uploadAsset,
  uploadAssetFile,
  renameAssetFile,
  reorderAssetFiles,
  deleteAssetFile,
  deletePreparedPrint,
  batchSetTags,
  batchMoveAssets,
  batchDeleteAssets,
  batchSetMeta,
  updateAssetFolder,
  startLibraryScan,
  createFolder,
  addProjectAssets,
].map(api => vi.mocked(api));

const NO_FILE_LIMITS = {
  count: 0,
  total_bytes: 0,
  max_count: 0,
  max_file_bytes: 0,
  max_total_bytes: 0,
};

/** png-with-thumb fixtures only: no WebGL, no vendor preview path. */
const assets: Asset[] = [
  {
    id: "a1",
    name: "Calibration cube",
    filename: "calibration-cube.png",
    mime: "image/png",
    size: 1200,
    tags: ["pla"],
    url: "/api/assets/a1/file",
    thumb_url: "/api/assets/a1/thumb",
    supporting_file_count: 1,
    creator: "Ada",
    notes: "Strong print",
  },
  {
    id: "b2",
    name: "Prepared spool",
    filename: "prepared-spool.png",
    mime: "image/png",
    size: 3400,
    tags: [],
    url: "/api/assets/b2/file",
    thumb_url: "/api/assets/b2/thumb",
    supporting_file_count: 0,
    prepared_print: { printer: "X1C", removable: true },
  },
  {
    id: "m3",
    name: "Lost model",
    filename: "lost-model.png",
    mime: "image/png",
    size: 2200,
    tags: [],
    url: "/api/assets/m3/file",
    thumb_url: "/api/assets/m3/thumb",
    supporting_file_count: 0,
    // Library-relative and nested, so a card's Re-scan has a folder to scope to.
    storage_path: "some/folder/lost-model.png",
    missing_since: "2026-10-27T11:31:34+00:00",
  },
];

type Capabilities = { canContribute: boolean; canDelete: boolean };

/**
 * A contributor may upload, tag, organise, reorder and relabel supporting
 * files, but may destroy nothing and cannot rename or move the asset itself.
 */
const CONTRIBUTOR: Capabilities = { canContribute: true, canDelete: false };
/** An editor holds both capabilities. */
const EDITOR: Capabilities = { canContribute: true, canDelete: true };
/** A viewer holds neither. */
const VIEWER: Capabilities = { canContribute: false, canDelete: false };

function renderGrid(
  { canContribute, canDelete }: Capabilities,
  { unfiled = false }: { unfiled?: boolean } = {},
) {
  const utils = render(
    <>
      <AssetGrid
        canContribute={canContribute}
        canDelete={canDelete}
        theme="dark"
        unfiled={unfiled}
      />
      <Toaster />
    </>,
  );
  return utils;
}

/** Cards are the only elements carrying the asset id. */
function cardFor(assetId: string): HTMLElement {
  const card = document.querySelector<HTMLElement>(`[data-asset-id="${assetId}"]`);
  if (!card) throw new Error(`card ${assetId} is not rendered`);
  return card;
}

/**
 * Opens a card's kebab and returns the menu.
 *
 * The menu is portalled to `document.body` (the card is `overflow-hidden`), so
 * it is never inside the card: always query it at screen scope.
 */
function openCardMenu(card: HTMLElement): HTMLElement {
  fireEvent.click(within(card).getByRole("button", { name: "More actions" }));
  return screen.getByRole("menu");
}

function closeCardMenu(menu: HTMLElement): void {
  fireEvent.keyDown(menu, { key: "Escape" });
}

/** Clicks every control a viewer can reach, skipping hidden inputs. */
function clickEveryVisibleControl(): void {
  // Every card control lives behind its kebab now: open each trigger first so
  // the portalled menu items are in `document` for the sweep below.
  for (const trigger of screen.queryAllByRole("button", { name: "More actions" })) {
    fireEvent.click(trigger);
  }
  const controls = Array.from(
    document.querySelectorAll<HTMLElement>("button, select, input, a"),
  );
  for (const control of controls) {
    if (control instanceof HTMLInputElement) {
      if (control.type === "file" || control.hidden) continue;
      fireEvent.click(control);
      continue;
    }
    if (control instanceof HTMLSelectElement) {
      const option = Array.from(control.options).find(
        entry => !entry.disabled && entry.value !== "",
      );
      if (option) fireEvent.change(control, { target: { value: option.value } });
      continue;
    }
    if (control instanceof HTMLAnchorElement) {
      // A download link is a read: assert the target instead of navigating.
      expect(control.getAttribute("href")).toBeTruthy();
      continue;
    }
    fireEvent.click(control);
  }
}

function fileDrag() {
  return { dataTransfer: { types: ["Files"], items: [], files: [], dropEffect: "copy" } };
}

/** jsdom has no layout, so a `DOMRect`-shaped value has to be supplied by hand. */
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

/** Real scroll container with the one measurement jsdom cannot provide. */
function renderVirtualHarness({ canContribute, canDelete }: Capabilities): HTMLDivElement {
  const scrollerRef = createRef<HTMLDivElement>();
  render(
    <div ref={scrollerRef} data-testid="asset-scroller">
      <AssetGrid
        canContribute={canContribute}
        canDelete={canDelete}
        theme="dark"
        scrollElementRef={scrollerRef}
      />
    </div>,
  );
  const scroller = scrollerRef.current;
  if (!scroller) throw new Error("scroll harness did not mount");
  Object.defineProperty(scroller, "clientHeight", { value: 768, configurable: true });
  vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(rectOf(0, 768));
  return scroller;
}

function stubGridRect(scroller: HTMLDivElement): HTMLElement {
  const gridWrap = document.querySelector<HTMLElement>("[data-virtual-grid]");
  if (!gridWrap) throw new Error("virtual grid wrapper not rendered");
  vi.spyOn(gridWrap, "getBoundingClientRect").mockImplementation(() =>
    rectOf(-scroller.scrollTop, 0),
  );
  return gridWrap;
}

function mountedRowIndexes(): number[] {
  return Array.from(document.querySelectorAll("[data-row-index]")).map(el =>
    Number(el.getAttribute("data-row-index")),
  );
}

function cardCount(): number {
  return document.querySelectorAll("[data-asset-id]").length;
}

function makeSyntheticAsset(index: number): Asset {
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
  };
}

function makeSyntheticBatch(count: number): Asset[] {
  return Array.from({ length: count }, (_, index) => makeSyntheticAsset(index + 1));
}

describe("AssetGrid role capability", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetToasts();
    // The view toggle persists in sessionStorage; a sweep that clicked "List"
    // in an earlier case must not leave this one rendering the list.
    sessionStorage.removeItem(VIEW_MODE_STORAGE_KEY);
    vi.clearAllMocks();
    // `handleApiError` reports through console.error; keep the test output clean.
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    listFoldersMock.mockResolvedValue([{ id: "f1", name: "Folder one", tags: [] }]);
    listTagsMock.mockResolvedValue([]);
    listCreatorsMock.mockResolvedValue([]);
    // A card's kebab no longer opens anything that lists a file: the console
    // and its nested preview live on the asset page.
    listAssetFilesMock.mockResolvedValue([]);
    listAssetFileLimitsMock.mockResolvedValue({ ...NO_FILE_LIMITS, count: 1 });
    startLibraryScanMock.mockResolvedValue(idleScanStatus());
    getLibraryScanStatusMock.mockResolvedValue(idleScanStatus());
  });

  afterEach(() => {
    cleanup();
    consoleError.mockRestore();
  });

  describe("viewer", () => {
    it("hides every per-card write control and keeps the read surfaces", async () => {
      renderGrid(VIEWER);
      await screen.findByText("Calibration cube");

      const card = cardFor("a1");
      // The card face is exactly two controls now.
      expect(
        within(card).getByRole("checkbox", { name: "Select Calibration cube" }),
      ).toBeTruthy();
      expect(within(card).getByRole("button", { name: "More actions" })).toBeTruthy();
      // The name is a link and the fact line is the card's one read line; the
      // attribution, tag row and filename moved to the asset page with the
      // redesign, so they are no longer read here.
      expect(within(card).getByRole("link", { name: "Calibration cube" })).toBeTruthy();
      const facts = card.querySelector<HTMLElement>("[data-card-facts]");
      if (!facts) throw new Error("the card's fact line is missing");
      expect(within(facts).getByText("Image · PNG")).toBeTruthy();
      expect(within(facts).getByText("1 supporting file")).toBeTruthy();

      // Reads stay in the menu (the download select it replaced is gone from
      // every surface): the card's one door and the download. Every write item
      // a viewer must not see is absent, not disabled - and the four
      // section-jump items that named a field in the deleted dialog are absent
      // for every role, because there is no dialog left to open.
      const menu = openCardMenu(card);
      expect(within(menu).getByRole("menuitem", { name: "Open" })).toBeTruthy();
      expect(within(menu).getByRole("menuitem", { name: "Download" })).toBeTruthy();
      for (const name of [
        "Open preview",
        "Rename…",
        "Edit tags…",
        "Edit details…",
        "Delete",
        "Add to project…",
        "Clear prepared print",
        "Re-scan",
        "Forget entry",
      ]) {
        expect(within(menu).queryByRole("menuitem", { name })).toBeNull();
      }
      expect(within(menu).queryByRole("menuitem", { name: /^Supporting files/ })).toBeNull();
      closeCardMenu(menu);

      // The dialog half of this case - the editors, the folder axis and the
      // supporting-file console's read/write split - moved with the surface it
      // pins: `asset-page/AssetPage.role.test.tsx`, "a viewer keeps the
      // supporting files' read surfaces and loses every write one".
    });

    // The read-only `Not set` / `Add notes` block lived in the detail dialog and
    // is now on the asset page, so it is pinned there:
    // `asset-page/AssetPage.role.test.tsx`, "shows the read-only Not set / Add
    // notes block on an undocumented asset".

    it("keeps the missing-file badge but not its repair controls", async () => {
      renderGrid(VIEWER);
      await screen.findByText("Lost model");

      const card = cardFor("m3");
      // `missing_since` is a danger Badge whose visible word is "Missing" and
      // whose full "Missing since …" line is its accessible name.
      expect(within(card).getByText("Missing")).toBeTruthy();
      expect(within(card).getByLabelText(/^Missing since /)).toBeTruthy();
      const menu = openCardMenu(card);
      expect(within(menu).queryByRole("menuitem", { name: "Re-scan" })).toBeNull();
      expect(within(menu).queryByRole("menuitem", { name: "Forget entry" })).toBeNull();
    });

    it("keeps the prepared-print summary but drops its clear action", async () => {
      renderGrid(VIEWER);
      await screen.findByText("Prepared spool");

      const card = cardFor("b2");
      // `prepared_print` is ONE neutral Badge: the word "Prepared", with the
      // full "Prepared for …" line as its accessible name.
      expect(within(card).getByText("Prepared")).toBeTruthy();
      expect(within(card).getByLabelText(/^Prepared for X1C/)).toBeTruthy();
      const menu = openCardMenu(card);
      expect(within(menu).queryByRole("menuitem", { name: "Clear prepared print" })).toBeNull();
    });

    it("leaves the card name as plain text when it is double-clicked", async () => {
      renderGrid(VIEWER);
      const name = await screen.findByText("Calibration cube");

      fireEvent.doubleClick(name);

      // No rename mode: the text stays, and no input appears in its place.
      expect(screen.getByText("Calibration cube")).toBeTruthy();
      expect(screen.queryByDisplayValue("Calibration cube")).toBeNull();
      expect(writeMocks.some(mock => mock.mock.calls.length > 0)).toBe(false);
    });

    it("shows the bulk bar without any of its write actions", async () => {
      renderGrid(VIEWER);
      await screen.findByText("Calibration cube");

      const boxes = screen.getAllByRole("checkbox", { name: /^Select / });
      fireEvent.click(boxes[0]);
      fireEvent.click(boxes[1]);

      const bar = within(screen.getByTestId("bulk-action-bar"));
      expect(bar.getByText("2 selected")).toBeTruthy();
      // The bar's grammar is verbs only: the destructive and contribute
      // actions a viewer loses are absent, not disabled.
      for (const name of ["Move…", "Edit tags & details…", "Add to project…", "Delete…"]) {
        expect(bar.queryByRole("button", { name })).toBeNull();
      }
      // The target picker and tag field now live in the Move / Edit dialogs.
      expect(bar.queryByRole("button", { name: /^Target folder:/ })).toBeNull();
      expect(bar.queryByRole("textbox", { name: "Tags" })).toBeNull();

      // What a viewer keeps: the read actions.
      expect(bar.getByRole("button", { name: "Download" })).toBeTruthy();
      expect(bar.getByRole("button", { name: /^Select all / })).toBeTruthy();
      expect(bar.getByRole("button", { name: "Clear" })).toBeTruthy();
    });

    it("gives a viewer no Add files entry and no drop overlay", async () => {
      const { container } = renderGrid(VIEWER);
      await screen.findByText("Calibration cube");

      // Scoped to the grid's own entry: the supporting-files dialog also has an
      // "Add files" button, so an unscoped role query would be ambiguous.
      expect(container.querySelector("[data-add-files]")).toBeNull();
      expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();

      // The drop overlay is contributor-gated too, so a viewer is offered no
      // byte path at all - not even a refused one.
      fireEvent.dragEnter(container.firstElementChild as HTMLElement, fileDrag());
      expect(screen.queryByText(/Drop files or folders to upload/)).toBeNull();
      expect(screen.queryByText(/result scope/)).toBeNull();
    });
  });

  describe("editor", () => {
    it("offers every write control a viewer loses", async () => {
      renderGrid(EDITOR);
      await screen.findByText("Calibration cube");

      const card = cardFor("a1");
      const menu = openCardMenu(card);
      // The contribute tools, the one destroy, and the read pair in front of
      // them. The four section jumps are absent for an editor too: the dialog
      // they opened was deleted with the modal, and the page's editors are the
      // surface now.
      for (const name of ["Open", "Download", "Add to project…", "Delete"]) {
        expect(within(menu).getByRole("menuitem", { name })).toBeTruthy();
      }
      for (const name of ["Open preview", "Rename…", "Edit tags…", "Edit details…"]) {
        expect(within(menu).queryByRole("menuitem", { name })).toBeNull();
      }
      expect(within(menu).queryByRole("menuitem", { name: /^Supporting files/ })).toBeNull();
      closeCardMenu(menu);

      // Repair actions are kebab items on the missing variant...
      const missingMenu = openCardMenu(cardFor("m3"));
      expect(within(missingMenu).getByRole("menuitem", { name: "Re-scan" })).toBeTruthy();
      expect(within(missingMenu).getByRole("menuitem", { name: "Forget entry" })).toBeTruthy();
      closeCardMenu(missingMenu);

      // ...and the prepared-print clear is the last destructive item.
      const preparedMenu = openCardMenu(cardFor("b2"));
      expect(
        within(preparedMenu).getByRole("menuitem", { name: "Clear prepared print" }),
      ).toBeTruthy();

      // The dialog half of this case (the editors, `Add files`, the folder
      // trigger, the supporting-file controls) is page-shaped now:
      // `asset-page/AssetPage.role.test.tsx`, "an editor gets every write
      // control a viewer loses".
    });

    // "drops the open tag editor when the role is demoted mid-edit" was about a
    // dialog editor the grid no longer has. The editor that survives is the
    // page's, so the case is pinned there: `asset-page/AssetPage.role.test.tsx`,
    // same name.

  });

  // The persona this ticket exists for, and the only one that proves the split:
  // an editor holds both capabilities and a viewer holds neither, so both pass
  // whatever the gate does; a contributor is where contribute and delete differ.
  describe("contributor", () => {
    /**
     * Destroys and asset-level moves stay WRITE in the API matrix, so no
     * contributor path may reach one of these; `createFolder`, tags, metadata
     * and supporting-file reorder/rename are contribute and may fire. The
     * rescan is CONTRIBUTE too, but none of the clicks below is one, so it must
     * stay uncalled here.
     */
    const destructiveMocks = [
      deleteAsset,
      batchDeleteAssets,
      batchMoveAssets,
      updateAssetFolder,
      deleteAssetFile,
      deletePreparedPrint,
      startLibraryScan,
    ].map(api => vi.mocked(api));

    it("keeps the contribute items an editor has and loses the delete-gated ones", async () => {
      renderGrid(CONTRIBUTOR);
      await screen.findByText("Calibration cube");

      const card = cardFor("a1");
      const menu = openCardMenu(card);
      // Adding the row to a project is contribute and stays.
      expect(within(menu).getByRole("menuitem", { name: "Add to project…" })).toBeTruthy();
      // The card's own Delete is destroy, and renaming the asset is a
      // delete-gated write, so a contributor gets neither. The section jumps
      // that used to lead into the dialog are gone for every role.
      expect(within(menu).queryByRole("menuitem", { name: "Delete" })).toBeNull();
      for (const name of ["Rename…", "Edit tags…", "Edit details…"]) {
        expect(within(menu).queryByRole("menuitem", { name })).toBeNull();
      }
      closeCardMenu(menu);

      // The dialog half of this case - `Add files`, the preview, the reorder
      // and display rename, and the details/tags editors - is page-shaped now:
      // `asset-page/AssetPage.role.test.tsx`, "a contributor keeps the upload,
      // tag, details and supporting-file controls".
    });

    it("gives a contributor the Add files entry and still no delete", async () => {
      const { container } = renderGrid(CONTRIBUTOR);
      await screen.findByText("Calibration cube");

      // The grid-level control, queried by its own hook so the dialog's "Add
      // files" button cannot satisfy the assertion.
      const addFiles = container.querySelector<HTMLElement>("[data-add-files]");
      if (!addFiles) throw new Error("the contributor's Add files entry is missing");
      expect(within(addFiles).getByRole("button", { name: "Add files" })).toBeTruthy();

      // Selecting reveals the bar: the entry exists for a contributor, the
      // destructive half of the bar still does not.
      fireEvent.click(screen.getAllByRole("checkbox", { name: /^Select / })[0]);
      const bar = await screen.findByTestId("bulk-action-bar");
      expect(within(bar).queryByRole("button", { name: "Move…" })).toBeNull();
      expect(within(bar).queryByRole("button", { name: "Delete…" })).toBeNull();
    });

    it("loses the Forget control and keeps the Re-scan, which scans the card's folder", async () => {
      renderGrid(CONTRIBUTOR);
      await screen.findByText("Calibration cube");

      const card = cardFor("a1");
      const menu = openCardMenu(card);
      expect(within(menu).queryByRole("menuitem", { name: "Delete" })).toBeNull();
      expect(within(menu).queryByRole("menuitem", { name: "Rename…" })).toBeNull();
      closeCardMenu(menu);

      // The folder axis and the supporting-file `Remove` are asserted on the
      // page, where those controls live now: `asset-page/AssetPage.role.test.tsx`,
      // "gives a contributor no folder axis, no Remove and no delete door".

      // The rescan is the `library-scan` workflow at CONTRIBUTE, so a
      // contributor sees it; Forget entry is the missing card's delete and is
      // still WRITE, so it does not.
      const missingMenu = openCardMenu(cardFor("m3"));
      expect(within(missingMenu).getByRole("menuitem", { name: "Re-scan" })).toBeTruthy();
      expect(within(missingMenu).queryByRole("menuitem", { name: "Forget entry" })).toBeNull();

      fireEvent.click(within(missingMenu).getByRole("menuitem", { name: "Re-scan" }));

      // The scope is the missing card's own folder, not the whole root: a
      // folder walk picks up a restocked file and is never rate-limited.
      await waitFor(() => expect(startLibraryScanMock).toHaveBeenCalledWith("some/folder"));

      const preparedMenu = openCardMenu(cardFor("b2"));
      expect(
        within(preparedMenu).queryByRole("menuitem", { name: "Clear prepared print" }),
      ).toBeNull();
    });

    it("leaves the card name as plain text when it is double-clicked", async () => {
      renderGrid(CONTRIBUTOR);
      const name = await screen.findByText("Calibration cube");

      fireEvent.doubleClick(name);

      // Renaming the asset is a write: no rename mode, no input in place of
      // the text. (The supporting-file display rename is contribute and is
      // covered by the surface test above.)
      expect(screen.getByText("Calibration cube")).toBeTruthy();
      expect(screen.queryByDisplayValue("Calibration cube")).toBeNull();
    });

    it("reaches no destroy route from the bulk surface it is offered", async () => {
      // The card-face and page sweeps live where those surfaces do; what is left
      // here is the bar, whose destructive half a contributor must not see.
      renderGrid(CONTRIBUTOR);
      await screen.findByText("Calibration cube");

      const boxes = screen.getAllByRole("checkbox", { name: /^Select / });
      fireEvent.click(boxes[0]);
      fireEvent.click(boxes[1]);

      const bar = within(screen.getByTestId("bulk-action-bar"));
      // Contribute verbs stay; move and destroy are delete-gated.
      for (const name of ["Edit tags & details…", "Add to project…"]) {
        expect(bar.getByRole("button", { name })).toBeTruthy();
      }
      for (const name of ["Move…", "Delete…"]) {
        expect(bar.queryByRole("button", { name })).toBeNull();
      }
      expect(bar.queryByRole("button", { name: /^Target folder:/ })).toBeNull();

      // A contribute route: the dialog opens, and no destroy route may fire.
      fireEvent.click(bar.getByRole("button", { name: "Edit tags & details…" }));

      for (const mock of destructiveMocks) {
        expect(mock).not.toHaveBeenCalled();
      }
      // The page-shaped sweep, which clicks every control the page offers a
      // contributor, is `asset-page/AssetPage.role.test.tsx`, "reaches no
      // destructive endpoint from the surface it is offered".
    });
  });

  describe("no write is reachable", () => {
    it("calls no write endpoint for any click or file drop a viewer can make", async () => {
      const { container } = renderGrid(VIEWER);
      await screen.findByText("Calibration cube");
      const root = container.firstElementChild as HTMLElement;

      clickEveryVisibleControl();
      // Second pass: the first selection revealed the bulk bar.
      clickEveryVisibleControl();

      for (const name of ["Calibration cube", "Prepared spool", "Lost model"]) {
        fireEvent.doubleClick(screen.getByText(name));
      }

      fireEvent.dragEnter(root, fileDrag());
      fireEvent.dragOver(root, fileDrag());
      fireEvent.drop(root, fileDrag());

      await waitFor(() =>
        expect(screen.queryByText(/Drop files or folders to upload/)).toBeNull(),
      );
      expect(screen.queryByText(/Uploading to/)).toBeNull();
      // The read-only viewer gets no rename input either.
      expect(screen.queryByDisplayValue("Calibration cube")).toBeNull();

      for (const mock of writeMocks) {
        expect(mock).not.toHaveBeenCalled();
      }
    });

    it("still shows the upload overlay to an editor in the Unfiled scope, so a destination is not broken", async () => {
      // The All-files scope refuses by design, so the upload example moved to a
      // scope that really accepts a drop.
      const { container } = renderGrid(EDITOR, { unfiled: true });
      await screen.findByText("Calibration cube");

      fireEvent.dragEnter(container.firstElementChild as HTMLElement, fileDrag());

      expect(await screen.findByText(/Drop files or folders to upload/)).toBeTruthy();
    });

    it("shows the All-files refusal to a contributor and nothing to a viewer", async () => {
      // The refusal text is neither the upload copy nor gated by role alone: the
      // overlay is contributor-gated, so a viewer sees no refusal either.
      const viewer = renderGrid(VIEWER);
      await screen.findByText("Calibration cube");
      fireEvent.dragEnter(viewer.container.firstElementChild as HTMLElement, fileDrag());
      expect(screen.queryByText(/result scope/)).toBeNull();
      cleanup();

      const contributor = renderGrid(CONTRIBUTOR);
      await screen.findByText("Calibration cube");
      fireEvent.dragEnter(
        contributor.container.firstElementChild as HTMLElement,
        fileDrag(),
      );
      expect(await screen.findByText(/result scope/)).toBeTruthy();
    });
  });

  describe("virtualization", () => {
    it("renders a viewer's shorter cards inside exactly the editor's row window", async () => {
      const total = 2000;
      listAssetsMock.mockResolvedValue({ items: makeSyntheticBatch(total), hasMore: false });

      const editorScroller = renderVirtualHarness(EDITOR);
      await screen.findByText("Asset 1");
      stubGridRect(editorScroller);
      const editorRows = mountedRowIndexes();
      const editorCards = cardCount();
      cleanup();

      const viewerScroller = renderVirtualHarness(VIEWER);
      await screen.findByText("Asset 1");
      stubGridRect(viewerScroller);
      const viewerRows = mountedRowIndexes();
      const viewerCards = cardCount();

      // Expectations derived from the shipped constants, never hardcoded.
      // jsdom reports a 1024 px innerWidth, which the comfortable 176 px track
      // (min + 12 px gap = 188 stride) splits into five columns:
      // floor((1024 + 12) / 188) === 5.
      const cols = colsForWidth(window.innerWidth);
      expect(cols).toBe(5);
      const stride = ESTIMATED_ROW_HEIGHT + GRID_GAP_PX;
      const visibleRows = Math.ceil(768 / stride);
      const expectedTopRows = Math.min(Math.ceil(total / cols), visibleRows + OVERSCAN_ROWS);
      const expectedWindow = Array.from({ length: expectedTopRows }, (_, index) => index);

      expect(viewerRows).toEqual(expectedWindow);
      // The gated action row must not move the window: a viewer mounts the same
      // rows, and therefore the same number of cards, as an editor.
      expect(viewerRows).toEqual(editorRows);
      expect(viewerCards).toBe(editorCards);
      expect(viewerCards).toBe(expectedTopRows * cols);
      expect(viewerCards).toBeLessThan(100);

      const bottomSpacer = document.querySelector<HTMLElement>('[data-virtual-spacer="bottom"]');
      expect(bottomSpacer).toBeTruthy();
      expect(Number.parseFloat(bottomSpacer?.style.height ?? "0")).toBeGreaterThan(0);
    });
  });
});
