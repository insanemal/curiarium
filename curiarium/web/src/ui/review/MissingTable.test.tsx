// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// Every name `MissingTable`'s import graph reaches through the barrel:
// `useAssetList`, `useAssetActions`, `AssetDeleteDialog` and the table itself.
vi.mock("../../lib/api", () => ({
  AssetNotFoundError: class AssetNotFoundError extends Error {},
  UnauthorizedError: class UnauthorizedError extends Error {},
  deleteAsset: vi.fn(),
  deletePreparedPrint: vi.fn(),
  downloadAsset: vi.fn(),
  fileUrl: vi.fn((rel: string) => rel),
  getAssetDeletePreview: vi.fn(),
  getLibraryScanStatus: vi.fn(),
  listAssets: vi.fn(),
  listCreators: vi.fn(async () => []),
  listFolders: vi.fn(async () => []),
  listTags: vi.fn(async () => []),
  setTags: vi.fn(),
  updateAssetFolder: vi.fn(),
  updateAssetMeta: vi.fn(),
}));

// `useAssetActions` starts its per-row Re-scan through the domain module.
const settingsApi = vi.hoisted(() => ({
  startLibraryScan: vi.fn(),
  getLibraryScanStatus: vi.fn(),
}));
vi.mock("../../lib/api/settings", () => ({
  startLibraryScan: settingsApi.startLibraryScan,
  getLibraryScanStatus: settingsApi.getLibraryScanStatus,
}));

import {
  deleteAsset,
  getLibraryScanStatus,
  listAssets,
  listFolders,
  type Asset,
} from "../../lib/api";
import type { LibraryScanStatus } from "../../lib/api/settings";
import MissingTable from "./MissingTable";

const listAssetsMock = vi.mocked(listAssets);
const listFoldersMock = vi.mocked(listFolders);
const deleteAssetMock = vi.mocked(deleteAsset);
const getLibraryScanStatusMock = vi.mocked(getLibraryScanStatus);
const startLibraryScanMock = settingsApi.startLibraryScan;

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
    registered: 0,
    known: 0,
    ignored: 0,
    missing: 1,
    failed: 0,
    errors: [],
    ...overrides,
  };
}

type Props = ComponentProps<typeof MissingTable>;

function renderTable(overrides: Partial<Props> = {}) {
  const props: Props = {
    canContribute: true,
    canDelete: true,
    assetsVersion: 0,
    foldersVersion: 0,
    missingScan: "clean",
    onAssetsFiled: vi.fn(),
    onFoldersChanged: vi.fn(),
    ...overrides,
  };
  return render(<MissingTable {...props} />);
}

/** The table header labels, with the active sort's arrow removed. */
function headerLabels(): string[] {
  return Array.from(document.querySelectorAll("[data-missing-table] th")).map(th =>
    (th.textContent ?? "").replace(/\s*[\u2191\u2193]$/, ""),
  );
}

function row(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[data-missing-table] [data-asset-id="a1"]');
  if (!element) throw new Error("the missing row is not rendered");
  return element;
}

function cells(): HTMLElement[] {
  return Array.from(row().querySelectorAll("td"));
}

beforeEach(() => {
  listAssetsMock.mockReset();
  listAssetsMock.mockResolvedValue({ items: [missingAsset], hasMore: false });
  listFoldersMock.mockReset();
  listFoldersMock.mockResolvedValue([]);
  deleteAssetMock.mockReset();
  deleteAssetMock.mockResolvedValue({ ok: true, trash_path: null, files: 0, bytes: 0 });
  getLibraryScanStatusMock.mockReset();
  getLibraryScanStatusMock.mockResolvedValue(makeStatus());
  startLibraryScanMock.mockReset();
  startLibraryScanMock.mockResolvedValue(makeStatus());
});

afterEach(() => {
  cleanup();
});

describe("MissingTable columns", () => {
  it("renders the design's columns in order", async () => {
    renderTable();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));

    expect(headerLabels()).toEqual([
      "Name",
      "Kind",
      "Size",
      "Last known path",
      "Folder",
      "",
    ]);
  });

  it("paints six cells and the five data facts", async () => {
    renderTable();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));

    const rowCells = cells();
    expect(rowCells).toHaveLength(6);

    expect(within(rowCells[0]).getByRole("link", { name: "Lost bracket" }).getAttribute("href"))
      .toBe("/asset/a1");
    expect(rowCells[1].textContent).toBe("Model");
    expect(rowCells[2].textContent).toBe("2.0 KB");
    expect(rowCells[3].textContent).toBe("import/part.stl");
    expect(rowCells[3].querySelector(".font-mono.text-subtle")).toBeTruthy();
    expect(rowCells[4].textContent).toBe("Library root");
  });

  it("resolves a folder id to its name, and an unknown id to an en dash", async () => {
    listFoldersMock.mockResolvedValue([{ id: "f1", name: "Brackets", tags: [] }]);
    listAssetsMock.mockResolvedValue({
      items: [
        { ...missingAsset, id: "a1", folder_id: "f1" },
        { ...missingAsset, id: "a2", name: "Unknown folder", folder_id: "gone" },
      ],
      hasMore: false,
    });
    renderTable();

    await waitFor(() => expect(listFoldersMock).toHaveBeenCalled());
    await waitFor(() =>
      expect(
        document.querySelector('[data-asset-id="a1"] td:nth-child(5)')?.textContent,
      ).toBe("Brackets"),
    );
    expect(document.querySelector('[data-asset-id="a2"] td:nth-child(5)')?.textContent).toBe(
      "\u2013",
    );
  });
});

describe("MissingTable row actions", () => {
  it.each([
    ["import/part.stl", "import"],
    ["part.stl", ""],
  ])("re-scans the folder of storage path %s", async (storagePath, scope) => {
    listAssetsMock.mockResolvedValue({
      items: [{ ...missingAsset, storage_path: storagePath }],
      hasMore: false,
    });
    renderTable();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Re-scan Library root" }));

    await waitFor(() => expect(startLibraryScanMock).toHaveBeenCalledWith(scope));
  });

  it("forgets the entry through the typed confirmation", async () => {
    const onAssetsFiled = vi.fn();
    renderTable({ onAssetsFiled });
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Forget…" }));

    const dialog = within(screen.getByRole("dialog", { name: /^Forget/ }));
    const confirm = dialog.getByRole("button", { name: "Forget entry" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(dialog.getByLabelText("Type the file name to confirm"), {
      target: { value: missingAsset.filename },
    });
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(deleteAssetMock).toHaveBeenCalledWith(missingAsset.id, missingAsset.filename),
    );
    await waitFor(() => expect(onAssetsFiled).toHaveBeenCalledTimes(1));
  });

  it("gates Re-scan and Forget separately by role", async () => {
    const { rerender } = renderTable();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));

    expect(screen.getByRole("button", { name: /^Re-scan/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Forget…" })).toBeTruthy();

    rerender(
      <MissingTable
        canContribute={false}
        canDelete
        assetsVersion={0}
        foldersVersion={0}
        missingScan="clean"
        onAssetsFiled={vi.fn()}
        onFoldersChanged={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: /^Re-scan/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Forget…" })).toBeTruthy();

    rerender(
      <MissingTable
        canContribute
        canDelete={false}
        assetsVersion={0}
        foldersVersion={0}
        missingScan="clean"
        onAssetsFiled={vi.fn()}
        onFoldersChanged={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: /^Re-scan/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Forget…" })).toBeNull();

    rerender(
      <MissingTable
        canContribute={false}
        canDelete={false}
        assetsVersion={0}
        foldersVersion={0}
        missingScan="clean"
        onAssetsFiled={vi.fn()}
        onFoldersChanged={vi.fn()}
      />,
    );
    expect(cells()[5].querySelector("button")).toBeNull();
  });

  it("asks the server for the size sort when the header control is pressed", async () => {
    renderTable();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole("button", { name: "Sort by Size" }));

    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(2));
    expect(listAssetsMock.mock.calls[1][0]?.sort).toBe("size");
  });
});

describe("MissingTable empty and failed reads", () => {
  it("claims the disk is clean only from a clean empty listing", async () => {
    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    const { container } = renderTable();

    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(container.querySelector('[data-missing-empty="clean"]')).toBeTruthy());
    expect(screen.getByText("Every file an asset points at is on disk.")).toBeTruthy();
  });

  it("renders a retryable failure instead of an empty queue", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    listAssetsMock.mockRejectedValueOnce(new Error("boom"));
    const { container } = renderTable();

    await waitFor(() => expect(container.querySelector("[data-grid-error]")).toBeTruthy());
    expect(container.querySelector("[data-missing-empty]")).toBeNull();

    listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(2));
    expect(listAssetsMock.mock.calls[1][0]?.missing).toBe(true);
  });

  it("keeps the rows under a danger banner when a refresh fails", async () => {
    // §6.8: a failed refresh must not reduce a populated queue to a toast. The
    // last good row stays, and the banner says it is the last one we could read.
    vi.spyOn(console, "error").mockImplementation(() => {});
    const view = renderTable();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));
    expect(view.container.querySelector("[data-missing-table]")).toBeTruthy();

    listAssetsMock.mockRejectedValueOnce(new Error("boom"));
    view.rerender(
      <MissingTable
        canContribute
        canDelete
        assetsVersion={1}
        foldersVersion={0}
        missingScan="clean"
        onAssetsFiled={vi.fn()}
        onFoldersChanged={vi.fn()}
      />,
    );

    const banner = await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>("[data-grid-error]");
      if (!found) throw new Error("the failure banner is not rendered");
      return found;
    });
    expect(within(banner).getByText("The rows below are the last ones we could read.")).toBeTruthy();
    // The row that already landed is still there, under the banner.
    expect(row()).toBeTruthy();
    expect(listAssetsMock.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("MissingTable keyboard grammar", () => {
  it("keeps the table's Tab stops to links, sort controls and the two row actions", async () => {
    renderTable();
    await waitFor(() => expect(listAssetsMock).toHaveBeenCalledTimes(1));

    const table = document.querySelector("[data-missing-table]");
    if (!table) throw new Error("the missing table is not rendered");
    const stops = Array.from(
      table.querySelectorAll<HTMLElement>("a[href], button:not([disabled])"),
    ).map(element => element.getAttribute("aria-label") ?? element.textContent);

    expect(stops.sort()).toEqual(
      ["Forget…", "Lost bracket", "Re-scan Library root", "Sort by Name", "Sort by Size"].sort(),
    );
    expect(table.querySelectorAll("input")).toHaveLength(0);
  });
});
