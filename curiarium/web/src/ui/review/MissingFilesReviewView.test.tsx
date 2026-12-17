// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The queue renders the REAL AssetGrid, so this barrel mock has to carry every
// name that grid's import graph reaches (AssetGrid, useAssetActions,
// useAssetList, useBulkActions, SupportingFilesPanel, preview...). It is the
// same factory AssetGrid.test.tsx uses, kept in step with it.
vi.mock("../../lib/api", () => ({
  AssetNotFoundError: class AssetNotFoundError extends Error {},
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
  downloadAsset: vi.fn(),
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

vi.mock("../ModelViewer", () => ({
  default: () => null,
  ModelSnapshot: () => null,
}));

vi.mock("../LightBurnPreview", () => ({
  default: () => null,
}));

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

// `useAssetActions` starts a per-row Re-scan through the domain module.
const settingsApi = vi.hoisted(() => ({
  startLibraryScan: vi.fn(),
  getLibraryScanStatus: vi.fn(),
}));
vi.mock("../../lib/api/settings", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/settings")>()),
  startLibraryScan: settingsApi.startLibraryScan,
  getLibraryScanStatus: settingsApi.getLibraryScanStatus,
}));

import {
  getLibraryScanStatus,
  listAssets,
  listCreators,
  listTags,
  type Asset,
} from "../../lib/api";
import { planOperation, submitOperation } from "../../lib/api/operations";
import type { LibraryScanStatus } from "../../lib/api/settings";
import MissingFilesReviewView from "./MissingFilesReviewView";
import ReviewQueueTabs from "./ReviewQueueTabs";
import { describeQueueCount } from "./useReviewCounts";
import type { LibraryScanState } from "./useLibraryScan";

const listAssetsMock = vi.mocked(listAssets);
const planOperationMock = vi.mocked(planOperation);
const submitOperationMock = vi.mocked(submitOperation);
const listTagsMock = vi.mocked(listTags);
const listCreatorsMock = vi.mocked(listCreators);
const getLibraryScanStatusMock = vi.mocked(getLibraryScanStatus);
const startLibraryScanMock = settingsApi.startLibraryScan;

/** One flagged row: the file is gone but the library entry still points at it. */
const missingAsset: Asset = {
  id: "a1",
  name: "Lost bracket",
  filename: "lost-bracket.stl",
  mime: "model/stl",
  size: 2048,
  tags: [],
  url: "/api/x",
  thumb_url: null,
  supporting_file_count: 0,
  missing_since: "2026-10-27T11:31:34+00:00",
  storage_path: "import/part.stl",
  folder_id: null,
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
    missing: 0,
    failed: 0,
    errors: [],
    ...overrides,
  };
}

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

type ViewProps = ComponentProps<typeof MissingFilesReviewView>;

function viewProps(overrides: Partial<ViewProps> = {}): ViewProps {
  return {
    state: makeState(),
    canContribute: true,
    canDelete: true,
    missingCount: 0,
    assetsVersion: 0,
    foldersVersion: 0,
    onRefresh: vi.fn(),
    onAssetsFiled: vi.fn(),
    onScanChanged: vi.fn(),
    onFoldersChanged: vi.fn(),
    onUnauthorized: vi.fn(),
    ...overrides,
  };
}

function renderView(overrides: Partial<ViewProps> = {}) {
  return render(<MissingFilesReviewView {...viewProps(overrides)} />);
}

/** `listAssets` arguments of one call, with paging made explicit. */
function listCall(index: number) {
  const params = listAssetsMock.mock.calls[index]?.[0];
  if (!params || params.limit === undefined || params.offset === undefined) {
    throw new Error(`listAssets call ${index} was missing an explicit paging window`);
  }
  return { ...params, limit: params.limit, offset: params.offset };
}

/** The empty-state block and which outcome it claims, or null if there is none. */
function emptyStateMarker(container: HTMLElement): string | null {
  return container.querySelector("[data-missing-empty]")?.getAttribute("data-missing-empty") ?? null;
}

/** The header's "last refreshed" line, which is where the queue states what the
 *  last scan may claim. Queried on its own so a claim that only survived on a
 *  sibling surface cannot satisfy a header assertion. */
function headerLabel(): Promise<HTMLElement> {
  return waitFor(() => {
    const label = document.querySelector<HTMLElement>(".review-refreshed");
    if (!label) throw new Error("the header label is not rendered");
    return label;
  });
}

beforeEach(() => {
  listAssetsMock.mockReset();
  listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
  listTagsMock.mockReset();
  listTagsMock.mockResolvedValue([]);
  listCreatorsMock.mockReset();
  listCreatorsMock.mockResolvedValue([]);
  getLibraryScanStatusMock.mockReset();
  getLibraryScanStatusMock.mockResolvedValue(makeStatus());
  startLibraryScanMock.mockReset();
  startLibraryScanMock.mockResolvedValue(makeStatus());
  planOperationMock.mockReset();
  planOperationMock.mockResolvedValue({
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
  });
  submitOperationMock.mockReset();
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe("MissingFilesReviewView queue", () => {
  it("pins the grid to the missing set", async () => {
    renderView();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));

    // The pin is not an option the toolbar can drop: it travels in every
    // listing request the queue makes.
    const params = listCall(0);
    expect(params.missing).toBe(true);
    expect(typeof params.limit).toBe("number");
    expect(typeof params.offset).toBe("number");

    // The facets must describe the same pinned set as the listing, or the chips
    // and the creator dropdown would describe the rest of the library.
    await waitFor(() => expect(listTagsMock).toHaveBeenCalled());
    expect(listTagsMock).toHaveBeenLastCalledWith(expect.objectContaining({ missing: true }));
    expect(listCreatorsMock).toHaveBeenLastCalledWith(expect.objectContaining({ missing: true }));
  });

  it("heads the queue with the count App already fetched", async () => {
    const { container } = renderView({ missingCount: 12 });

    const count = container.querySelector(".review-queue-count");
    expect(count?.textContent).toBe("12");
    expect(count?.getAttribute("title")).toBe(describeQueueCount("missing", 12));
    expect(count?.getAttribute("title")).toBe("12 missing files awaiting a decision");

    // One wording in the sidebar row and in the queue header, or the same
    // number would be described two ways in two places.
    render(<ReviewQueueTabs role="viewer" counts={{ bundles: null, imports: null, missing: 12, trash: null, operations: null, vocabulary: null, placement: null, adoptions: null }} />);
    expect(screen.getByTestId("review-count-missing").getAttribute("title")).toBe(
      count?.getAttribute("title"),
    );
  });

  it("dashes the count while it is unknown", () => {
    const { container } = renderView({ missingCount: null });

    const count = container.querySelector(".review-queue-count");
    expect(count?.textContent).toBe("\u2013");
    expect(count?.getAttribute("title")).toBe("Count unavailable");
  });

  it("renders the scan panel and its status", async () => {
    renderView();

    expect(screen.getByText(/Files you copied into the storage folder/)).toBeTruthy();
    // The counters live in the header's one sentence now, not in a second line
    // beside it.
    expect((await headerLabel()).textContent).toMatch(
      /^Last scan .+ · 3 new · 1 known · 0 missing · 0 failed · checked the whole library; every check passed$/,
    );
  });
});

describe("MissingFilesReviewView scan sheet", () => {
  it("states the last scan once, counters and coverage in one header sentence", async () => {
    // A row keeps the empty state (and its own scan action) off screen, so the
    // counts below are the whole document's, not the header's.
    listAssetsMock.mockResolvedValue({ items: [missingAsset], hasMore: false });
    const { unmount } = renderView();

    const header = await headerLabel();
    expect(header.textContent).toMatch(
      /^Last scan .+ · 3 new · 1 known · 0 missing · 0 failed · checked the whole library; every check passed$/,
    );
    // The defect this guards: one scan stated three times became ONE sentence.
    expect(document.body.textContent?.match(/Last scan/g)).toHaveLength(1);
    // The scan action beside it prints its own `Checked: <scope>` coverage line,
    // so the header is read on its own: the sentence above owns the coverage and
    // must not borrow the action's line as a second statement.
    expect(header.textContent).not.toContain("Checked:");
    unmount();

    listAssetsMock.mockResolvedValue({ items: [missingAsset], hasMore: false });
    renderView({
      state: makeState({
        scan: makeStatus({ scope: "import/2-color_standing_cat_62536" }),
      }),
    });

    const scoped = await headerLabel();
    expect(scoped.textContent).toContain("import/2-color_standing_cat_62536");
    expect(scoped.textContent).toMatch(/files outside it were not checked/);
    expect(scoped.textContent).toMatch(/3 new · 1 known · 0 missing · 0 failed/);
    expect(document.body.textContent?.match(/Last scan/g)).toHaveLength(1);
    // As above: the action's own `Checked:` line is not part of the header's one
    // sentence, which is what keeps the scan from being stated twice.
    expect(scoped.textContent).not.toContain("Checked:");
  });

  it("weighs the panel's Rescan as secondary and the empty state's scan as primary", async () => {
    listAssetsMock.mockResolvedValue({ items: [missingAsset], hasMore: false });
    const { container, unmount } = renderView();

    const panel = container.querySelector<HTMLElement>('[data-scan-surface="panel"]');
    if (!panel) throw new Error("the scan panel is not rendered");
    const panelButton = within(panel).getByRole("button", { name: "Rescan storage folder" });
    expect(panelButton.className.split(" ")).toContain("btn-secondary");
    expect(panelButton.className.split(" ")).not.toContain("btn-primary");
    unmount();

    // The empty state is not in a title row: its scan stays the surface's own
    // primary action.
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    const second = renderView();
    await screen.findByText("Every file an asset points at is on disk.");
    const empty = second.container.querySelector<HTMLElement>('[data-scan-surface="empty"]');
    if (!empty) throw new Error("the empty-state scan action is not rendered");
    const emptyButton = within(empty).getByRole("button", { name: "Rescan storage folder" });
    expect(emptyButton.className.split(" ")).toContain("btn-primary");
    expect(emptyButton.className.split(" ")).not.toContain("btn-secondary");
  });
});

describe("MissingFilesReviewView scan ownership", () => {
  it("hands the panel's Rescan to the shared operation door, which opens the review in a dialog", async () => {
    renderView();

    const panel = document.querySelector<HTMLElement>('[data-scan-surface="panel"]');
    if (!panel) throw new Error("the scan panel is not rendered");
    const trigger = within(panel).getByRole("button", { name: "Rescan storage folder" });
    fireEvent.click(trigger);

    // One plan, asked for on press, and nothing written.
    await waitFor(() => expect(planOperation).toHaveBeenCalledTimes(1));
    expect(submitOperation).not.toHaveBeenCalled();

    // The plan's narration is the DIALOG's (Mf-6olg): the row that opened it stays
    // one control, and the confirmation is the panel's own.
    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    const review = await within(dialog).findByRole("group", { name: "Library scan review" });
    expect(within(review).getByText("What will happen")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Scan the whole library" })).toBeTruthy();
    expect(within(panel).getAllByRole("button")).toHaveLength(1);
    expect(panel.querySelector("[data-scan-plan]")).toBeNull();
  });

  it("hands the empty state's scan to the same door, never a hook's own run", async () => {
    const { container } = renderView();

    await screen.findByText("Every file an asset points at is on disk.");
    const empty = container.querySelector<HTMLElement>('[data-scan-surface="empty"]');
    if (!empty) throw new Error("the empty-state scan action is not rendered");
    fireEvent.click(within(empty).getByRole("button", { name: "Rescan storage folder" }));

    await waitFor(() => expect(planOperation).toHaveBeenCalledTimes(1));
    expect(submitOperation).not.toHaveBeenCalled();

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    expect(await within(dialog).findByRole("group", { name: "Library scan review" })).toBeTruthy();
    expect(within(empty).getAllByRole("button")).toHaveLength(1);
    expect(empty.querySelector("[data-scan-plan]")).toBeNull();
  });

  it("opens ONE dialog for both doors, whichever one was pressed", async () => {
    // Two doors onto two dialogs would be two plans over one intent. The empty
    // state's door is pressed second: the dialog is still the queue's one.
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    const { container } = renderView();

    const panel = container.querySelector<HTMLElement>('[data-scan-surface="panel"]');
    if (!panel) throw new Error("the scan panel is not rendered");
    fireEvent.click(within(panel).getByRole("button", { name: "Rescan storage folder" }));
    const first = await screen.findByRole("dialog", { name: "Scan the library" });
    fireEvent.click(within(first).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const empty = container.querySelector<HTMLElement>('[data-scan-surface="empty"]');
    if (!empty) throw new Error("the empty-state scan action is not rendered");
    fireEvent.click(within(empty).getByRole("button", { name: "Rescan storage folder" }));
    await screen.findByRole("dialog", { name: "Scan the library" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
  });

  it("hands the table the same onFoldersChanged", async () => {
    listAssetsMock.mockResolvedValue({ items: [missingAsset], hasMore: false });
    const onFoldersChanged = vi.fn();
    renderView({ onFoldersChanged });

    fireEvent.click(await screen.findByRole("button", { name: /^Re-scan/ }));

    await waitFor(() => expect(startLibraryScanMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onFoldersChanged).toHaveBeenCalledTimes(1));
  });
});

describe("MissingFilesReviewView loading and failure", () => {
  it("shows the loading line before the first page arrives", async () => {
    listAssetsMock.mockReturnValue(new Promise(() => {}));
    const { container } = renderView();

    expect(await screen.findByText("Loading missing files…")).toBeTruthy();
    expect(container.querySelector("[data-missing-loading]")).toBeTruthy();
    // A pending fetch is not an empty queue.
    expect(container.querySelector("[data-missing-empty]")).toBeNull();
  });

  it("shows a retryable error with Try again, not an empty queue", async () => {
    // The grid logs the swallowed fetch error; that noise is not an assertion.
    vi.spyOn(console, "error").mockImplementation(() => {});
    listAssetsMock.mockRejectedValueOnce(new Error("boom"));
    const { container } = renderView();

    expect(await screen.findByText("Could not load the files")).toBeTruthy();
    expect(container.querySelector("[data-grid-error]")).toBeTruthy();
    // A failed fetch must never be dressed up as "nothing is missing".
    expect(container.querySelector("[data-missing-empty]")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(2));
    expect(listCall(1).missing).toBe(true);
  });
});

describe("MissingFilesReviewView empty state", () => {
  it("says the disk is clean only for a clean scan", async () => {
    const { container } = renderView({ state: makeState({ scan: makeStatus({ failed: 0 }) }) });

    expect(await screen.findByText("Every file an asset points at is on disk.")).toBeTruthy();
    expect(emptyStateMarker(container)).toBe("clean");
  });

  it("the header claims every check passed only for a whole-library clean run", async () => {
    renderView({ state: makeState({ scan: makeStatus({ failed: 0, scope: "" }) }) });

    expect((await headerLabel()).textContent).toMatch(/every check passed/);
  });

  it("the header names the folder the last scan walked and does not claim every check passed", async () => {
    const { container } = renderView({
      state: makeState({ scan: makeStatus({ failed: 0, scope: "import/2-color_standing_cat_62536" }) }),
    });

    // The claim is read off the header's own line, not the document: the scan
    // action beside it prints `Checked: <scope>` too, and a header that dropped
    // the folder must fail this case on its own.
    const label = await headerLabel();
    expect(label.textContent).toContain("import/2-color_standing_cat_62536");
    expect(label.textContent).toMatch(/files outside it were not checked/);
    expect(label.textContent).not.toMatch(/every check passed/);
    expect(document.body.textContent).not.toMatch(/every check passed/);
    // The empty queue follows the same honesty: a scoped run never says the
    // whole library is on disk.
    await waitFor(() => expect(emptyStateMarker(container)).toBe("partial"));
    expect(screen.queryByText(/is on disk/)).toBeNull();
  });

  it("stays flag-truth when the scan status is unknown", async () => {
    const { container } = renderView({ state: makeState({ scan: null }) });

    expect(await screen.findByText("No missing files flagged")).toBeTruthy();
    expect(emptyStateMarker(container)).toBe("unknown");
    // An unknown scan is not evidence that nothing is missing.
    expect(screen.queryByText(/is on disk/)).toBeNull();
  });

  it("does not claim a clean disk after a failed scan", async () => {
    const { container } = renderView({ state: makeState({ scan: makeStatus({ failed: 1 }) }) });

    expect(await screen.findByText(/did not finish/)).toBeTruthy();
    expect(emptyStateMarker(container)).toBe("failed");
    expect(screen.queryByText(/is on disk/)).toBeNull();
  });

  it("has no filter toolbar: the queue is the table", async () => {
    listAssetsMock.mockResolvedValue({ items: [missingAsset], hasMore: false });
    renderView();

    // The columns are the queue's whole grammar; there is no search box that
    // could narrow the missing set a second way.
    expect(await screen.findByRole("button", { name: "Sort by Name" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sort by Size" })).toBeTruthy();
    expect(screen.getByText("Kind")).toBeTruthy();
    expect(screen.getByText("Last known path")).toBeTruthy();
    expect(screen.getByText("Folder")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});

describe("MissingFilesReviewView contribute permission", () => {
  // The rescan is the `library-scan` workflow at CONTRIBUTE; the queue itself is
  // a READ surface, so a viewer reads it and only loses the button.
  it("offers the rescan only to a contributor", async () => {
    const { container, rerender } = render(
      <MissingFilesReviewView {...viewProps({ canContribute: false })} />,
    );

    expect(screen.queryByRole("button", { name: "Rescan storage folder" })).toBeNull();
    expect(screen.getByText(/Files you copied into the storage folder/)).toBeTruthy();

    rerender(<MissingFilesReviewView {...viewProps({ canContribute: true })} />);

    // The empty state also carries an action now, so scope this to the panel:
    // the assertion is that the panel owns its own contribute-gated control.
    const panel = container.querySelector<HTMLElement>('[data-scan-surface="panel"]');
    if (!panel) throw new Error("the scan panel is not rendered");
    expect(within(panel).getByRole("button", { name: "Rescan storage folder" })).toBeTruthy();
  });

  it("shows a viewer the scan's failures and nothing to press but Copy", () => {
    const state = makeState({
      scan: makeStatus({
        failed: 2,
        errors: [
          "a.stl: IntegrityError: duplicate name",
          "b.stl: IntegrityError: duplicate name",
        ],
      }),
    });
    const { container } = render(
      <MissingFilesReviewView {...viewProps({ state, canContribute: false })} />,
    );

    // The failure report is a read on the newest `library-scan` row, so a viewer
    // keeps it; only the write disappears. The queue's panel is not mounted for
    // a viewer at all: it folds the status into the header, and a viewer has no
    // control to put there, so an empty wrapper would be a landmine with a
    // surface attribute and nothing in it.
    expect(screen.getByText("2 files failed")).toBeTruthy();
    expect(screen.getByText("a.stl: IntegrityError: duplicate name")).toBeTruthy();
    expect(screen.getByText("b.stl: IntegrityError: duplicate name")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();

    expect(container.querySelector('[data-scan-surface="panel"]')).toBeNull();
  });
});
