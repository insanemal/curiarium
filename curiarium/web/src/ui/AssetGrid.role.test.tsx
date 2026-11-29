// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef } from "react";

import type { Asset, AssetFile } from "../lib/api";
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
import Toaster from "./Toaster";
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
  startLibraryScan,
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

const supportingFile: AssetFile = {
  id: "sf1",
  filename: "notes.pdf",
  mime: "application/pdf",
  size: 120,
  position: 0,
  url: "/api/assets/a1/files/sf1",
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
 * The dialog's folder picker, identified by its `Folder:` trigger. Folder
 * chrome is dialog-only now: the card face has no folder control at all.
 */
function folderPickerTriggerIn(scope: HTMLElement): HTMLButtonElement | null {
  return within(scope).queryByRole("button", { name: /^Folder:/ });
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

/** Opens a card's dialog through a named menu item and returns the dialog. */
function openCardDialog(card: HTMLElement, item: string): HTMLElement {
  const menu = openCardMenu(card);
  fireEvent.click(within(menu).getByRole("menuitem", { name: item }));
  return screen.getByRole("dialog");
}

/**
 * The supporting-file list only loads once the panel is expanded, and only the
 * `Supporting files (N)…` menu item opens it expanded. Returns the dialog.
 */
async function expandSupportingFiles(card: HTMLElement): Promise<HTMLElement> {
  const dialog = openCardDialog(card, `Supporting files (1)…`);
  await within(dialog).findByText("notes.pdf");
  return dialog;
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
    vi.clearAllMocks();
    // `handleApiError` reports through console.error; keep the test output clean.
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    listAssetsMock.mockResolvedValue({ items: assets, hasMore: false });
    listFoldersMock.mockResolvedValue([{ id: "f1", name: "Folder one", tags: [] }]);
    listTagsMock.mockResolvedValue([]);
    listCreatorsMock.mockResolvedValue([]);
    listAssetFilesMock.mockResolvedValue([supportingFile]);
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
      expect(within(card).getByRole("checkbox", { name: "Select" })).toBeTruthy();
      expect(within(card).getByRole("button", { name: "More actions" })).toBeTruthy();
      expect(within(card).getByText("By Ada")).toBeTruthy();
      expect(within(card).getByText("pla")).toBeTruthy();

      // Reads stay in the menu (the download select it replaced is gone from
      // every surface); every write item a viewer must not see is absent, not
      // disabled.
      const menu = openCardMenu(card);
      expect(within(menu).getByRole("menuitem", { name: "Open preview" })).toBeTruthy();
      expect(within(menu).getByRole("menuitem", { name: "Download" })).toBeTruthy();
      expect(within(menu).getByRole("menuitem", { name: "Supporting files (1)…" })).toBeTruthy();
      for (const name of [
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
      closeCardMenu(menu);

      const dialog = await expandSupportingFiles(card);
      const dialogScope = within(dialog);
      // The dialog's editors are gated too: no save routes and no folder axis.
      for (const name of ["Save name", "Save tags", "Save details", "Add files"]) {
        expect(dialogScope.queryByRole("button", { name })).toBeNull();
      }
      expect(folderPickerTriggerIn(dialog)).toBeNull();
      // The file list itself is a read: preview and download stay, the
      // reorder/rename/remove controls do not.
      expect(dialogScope.getByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
      // The asset download and the per-file download are both anchors.
      expect(dialogScope.getAllByRole("link", { name: "Download" })).toHaveLength(2);
      for (const name of [/Move notes.pdf up/, /Move notes.pdf down/, "Rename", "Remove"]) {
        expect(dialogScope.queryByRole("button", { name })).toBeNull();
      }

      // The read-only creator/notes display survives; its editor trigger does not.
      // `By Ada` appears twice (dialog header + read-only block), so count it.
      expect(dialogScope.getAllByText("By Ada").length).toBeGreaterThan(0);
      expect(dialogScope.getByText("Strong print")).toBeTruthy();
    });

    it("shows the read-only Not set / Add notes block on an undocumented asset", async () => {
      renderGrid(VIEWER);
      await screen.findByText("Prepared spool");

      const dialog = openCardDialog(cardFor("b2"), "Open preview");
      // Neither has a creator nor notes, so the viewer's read-only block is the
      // only place these placeholders can come from.
      expect(within(dialog).getByText("Not set")).toBeTruthy();
      expect(within(dialog).getByText("Add notes")).toBeTruthy();
    });

    it("keeps the missing-file banner but not its repair controls", async () => {
      renderGrid(VIEWER);
      await screen.findByText("Lost model");

      const card = cardFor("m3");
      expect(within(card).getByText("File missing")).toBeTruthy();
      const menu = openCardMenu(card);
      expect(within(menu).queryByRole("menuitem", { name: "Re-scan" })).toBeNull();
      expect(within(menu).queryByRole("menuitem", { name: "Forget entry" })).toBeNull();
    });

    it("keeps the prepared-print summary but drops its clear action", async () => {
      renderGrid(VIEWER);
      await screen.findByText("Prepared spool");

      const card = cardFor("b2");
      expect(within(card).getByText("Prepared for X1C")).toBeTruthy();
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

      const boxes = screen.getAllByRole("checkbox", { name: "Select" });
      fireEvent.click(boxes[0]);
      fireEvent.click(boxes[1]);

      const bar = within(screen.getByTestId("bulk-action-bar"));
      expect(bar.getByText("2 selected")).toBeTruthy();
      for (const name of [
        "Move",
        "Add tags",
        "Remove tags",
        "Edit metadata…",
        "Add to project…",
        "Delete",
      ]) {
        expect(bar.queryByRole("button", { name })).toBeNull();
      }
      expect(bar.queryByRole("button", { name: /^Target folder:/ })).toBeNull();
      expect(bar.queryByRole("textbox", { name: "Tags" })).toBeNull();

      for (const name of ["Download zip", "Select all", "Clear"]) {
        expect(bar.getByRole("button", { name })).toBeTruthy();
      }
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
      for (const name of [
        "Add to project…",
        "Rename…",
        "Edit tags…",
        "Edit details…",
        "Supporting files (1)…",
        "Delete",
      ]) {
        expect(within(menu).getByRole("menuitem", { name })).toBeTruthy();
      }
      closeCardMenu(menu);

      const dialog = await expandSupportingFiles(card);
      const dialogScope = within(dialog);
      // `Add files` and the folder picker live in the dialog, not on the card.
      expect(dialogScope.getByRole("button", { name: "Add files" })).toBeTruthy();
      expect(folderPickerTriggerIn(dialog)).toBeTruthy();
      for (const name of [/Move notes.pdf up/, /Move notes.pdf down/, "Rename", "Remove"]) {
        expect(dialogScope.getByRole("button", { name })).toBeTruthy();
      }
      // The details editor is interactive inside the dialog, not just visible.
      expect(dialogScope.getByRole("button", { name: "Save details" })).toBeTruthy();
      expect(dialogScope.getByPlaceholderText("Designer or source")).toBeTruthy();
      expect(dialogScope.getByRole("button", { name: "Save tags" })).toBeTruthy();
      fireEvent.click(dialogScope.getAllByRole("button", { name: "Close" })[0]);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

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
    });

    it("drops the open tag editor when the role is demoted mid-edit", async () => {
      const { rerender } = renderGrid(EDITOR);
      await screen.findByText("Calibration cube");

      const card = cardFor("a1");
      const dialog = openCardDialog(card, "Edit tags…");
      // The tag editor is open: its Save button is the marker (the placeholder
      // is empty for an asset that already carries tags).
      expect(within(dialog).getByRole("button", { name: "Save tags" })).toBeTruthy();

      rerender(
        <>
          <AssetGrid canContribute={false} canDelete={false} theme="dark" />
          <Toaster />
        </>,
      );

      // The editor cannot outlive the capability that opened it.
      await waitFor(() =>
        expect(within(dialog).queryByRole("button", { name: "Save tags" })).toBeNull(),
      );
      // Nor can the menu offer a way back in.
      const menu = openCardMenu(card);
      expect(within(menu).queryByRole("menuitem", { name: "Edit tags…" })).toBeNull();
    });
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

    it("keeps the upload, tag, details and project surfaces an editor has", async () => {
      renderGrid(CONTRIBUTOR);
      await screen.findByText("Calibration cube");

      const card = cardFor("a1");
      const menu = openCardMenu(card);
      for (const name of ["Add to project…", "Edit tags…", "Edit details…"]) {
        expect(within(menu).getByRole("menuitem", { name })).toBeTruthy();
      }
      // Renaming the asset itself is a delete-gated write, so a contributor
      // gets no `Rename…` item.
      expect(within(menu).queryByRole("menuitem", { name: "Rename…" })).toBeNull();
      closeCardMenu(menu);

      const dialog = await expandSupportingFiles(card);
      const dialogScope = within(dialog);
      // The upload surface lives in the dialog now.
      expect(dialogScope.getByRole("button", { name: "Add files" })).toBeTruthy();
      // Opening the list and its preview is a read, so both stay.
      expect(dialogScope.getByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
      // Reorder and the display-only rename are contribute in the API matrix
      // (`PUT /asset/{id}/files/order`, `PATCH /asset/{id}/files/{file_id}`):
      // they never touch the bytes, so a contributor keeps them.
      for (const name of [/Move notes.pdf up/, /Move notes.pdf down/, "Rename"]) {
        expect(dialogScope.getByRole("button", { name })).toBeTruthy();
      }

      // The details editor is interactive, not just visible.
      expect(dialogScope.getByRole("button", { name: "Save details" })).toBeTruthy();
      expect(dialogScope.getByPlaceholderText("Designer or source")).toBeTruthy();
      // One Cancel per editor block (tags and details).
      expect(dialogScope.getAllByRole("button", { name: "Cancel" })).toHaveLength(2);

      // The tag editor is open in the same dialog: its Save button only exists
      // while the capability that renders it holds.
      expect(dialogScope.getByRole("button", { name: "Save tags" })).toBeTruthy();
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
      fireEvent.click(screen.getAllByRole("checkbox", { name: "Select" })[0]);
      const bar = await screen.findByTestId("bulk-action-bar");
      expect(within(bar).queryByRole("button", { name: "Move" })).toBeNull();
      expect(within(bar).queryByRole("button", { name: "Delete" })).toBeNull();
    });

    it("loses the Forget control and keeps the Re-scan, which scans the card's folder", async () => {
      renderGrid(CONTRIBUTOR);
      await screen.findByText("Calibration cube");

      const card = cardFor("a1");
      const menu = openCardMenu(card);
      expect(within(menu).queryByRole("menuitem", { name: "Delete" })).toBeNull();
      expect(within(menu).queryByRole("menuitem", { name: "Rename…" })).toBeNull();
      closeCardMenu(menu);

      const dialog = await expandSupportingFiles(card);
      const dialogScope = within(dialog);
      // Moving an asset between folders is asset-level and delete-gated.
      expect(folderPickerTriggerIn(dialog)).toBeNull();
      // `DELETE /asset/{id}/files/{file_id}` is WRITE, so Remove goes even
      // though the reorder and rename buttons beside it stay.
      expect(dialogScope.queryByRole("button", { name: "Remove" })).toBeNull();
      fireEvent.click(dialogScope.getAllByRole("button", { name: "Close" })[0]);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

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

    it("reaches no destructive endpoint from the surface it is offered", async () => {
      renderGrid(CONTRIBUTOR);
      await screen.findByText("Calibration cube");

      const card = cardFor("a1");
      // `Add files` is a contribute surface in the dialog; clicking it opens the
      // OS picker, never a request.
      const dialog = await expandSupportingFiles(card);
      const dialogScope = within(dialog);
      fireEvent.click(dialogScope.getByRole("button", { name: "Add files" }));
      fireEvent.click(dialogScope.getAllByRole("button", { name: "Close" })[0]);
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

      fireEvent.click(
        within(openCardMenu(card)).getByRole("menuitem", { name: "Add to project…" }),
      );
      // The project picker is a contribute route; close it so the bar below is
      // the only open surface.
      const picker = within(screen.getByRole("dialog", { name: "Add to project" }));
      fireEvent.click(picker.getByRole("button", { name: "Cancel" }));

      const boxes = screen.getAllByRole("checkbox", { name: "Select" });
      fireEvent.click(boxes[0]);
      fireEvent.click(boxes[1]);

      const bar = within(screen.getByTestId("bulk-action-bar"));
      for (const name of ["Add tags", "Remove tags", "Edit metadata…", "Add to project…"]) {
        expect(bar.getByRole("button", { name })).toBeTruthy();
      }
      for (const name of ["Move", "Delete"]) {
        expect(bar.queryByRole("button", { name })).toBeNull();
      }
      expect(bar.queryByRole("button", { name: /^Target folder:/ })).toBeNull();

      // A contribute route, so the batch tag call is allowed to fire; the
      // destroy routes are not.
      fireEvent.click(bar.getByRole("button", { name: "Add tags" }));

      for (const mock of destructiveMocks) {
        expect(mock).not.toHaveBeenCalled();
      }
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
      const cols = colsForWidth(window.innerWidth);
      expect(cols).toBe(3);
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
