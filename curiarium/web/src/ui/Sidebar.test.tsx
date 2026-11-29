// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { Folder } from "../lib/api";

// Network calls are the only thing Sidebar touches on mount, so mock the API
// module; uploadTree/zipUtils/ZipImportModal are pure UI helpers and render
// without a browser/WebGL dependency.
vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  createFolder: vi.fn(),
  deleteFolder: vi.fn(async () => ({ ok: true })),
  downloadFolderZip: vi.fn(),
  getFolderDeletePreview: vi.fn(),
  listFolders: vi.fn(),
  updateFolder: vi.fn(),
}));

// A drop reads the DataTransfer and then hands the batch to the transport. Both
// are mocked so a rendered drop can be asserted without a browser or network.
vi.mock("../lib/uploadTree", async importOriginal => {
  const actual = await importOriginal<typeof import("../lib/uploadTree")>();
  return {
    ...actual,
    uploadEntriesToFolder: vi.fn(async () => ({
      uploaded: 1,
      failed: [],
      failedEntries: [],
      uploadedEntries: [],
      cancelled: 0,
    })),
  };
});

import Sidebar from "./Sidebar";
import Toaster from "./Toaster";
import { createFolder, deleteFolder, getFolderDeletePreview, listFolders, updateFolder } from "../lib/api";
import { uploadEntriesToFolder } from "../lib/uploadTree";
import { resetToasts } from "../lib/toast";

const listFoldersMock = vi.mocked(listFolders);
/** The two library rows' props; individual tests override what they assert. */
const navProps = {
  unfiled: false,
  totalCount: null,
  unfiledCount: null,
};

const createFolderMock = vi.mocked(createFolder);
const updateFolderMock = vi.mocked(updateFolder);
const deleteFolderMock = vi.mocked(deleteFolder);
const previewMock = vi.mocked(getFolderDeletePreview);
const uploadEntriesMock = vi.mocked(uploadEntriesToFolder);

const folders: Folder[] = [
  { id: "f1", name: "Keep", tags: [] },
  { id: "f2", name: "Victim", tags: [] },
];

/** Open the per-folder `<details>` menu and return its Delete button. */
function deleteButtonFor(folderName: string): HTMLElement {
  const summary = screen.getByLabelText(`Actions for ${folderName}`);
  fireEvent.click(summary);
  const details = summary.closest("details");
  if (!details) throw new Error(`No action menu for ${folderName}`);
  const label = within(details).getByText(/^Delete$/);
  const button = label.closest("button");
  if (!button) throw new Error(`Delete action for ${folderName} is not a button`);
  return button;
}

/** Click a folder's Delete action and wait for the confirmation dialog's preview. */
async function openDeleteDialog(folderName: string) {
  fireEvent.click(deleteButtonFor(folderName));
  const input = await screen.findByLabelText("Type the folder name to confirm");
  await screen.findByText(/tracked asset/);
  const button = screen.getByRole("button", { name: "Delete folder" }) as HTMLButtonElement;
  return { input, button };
}

/** The address bar, as the rows' links leave it. Reset before each click so a
 *  navigation is never suppressed by the path already being shown. */
function currentPath(): string {
  return window.location.pathname;
}

function resetPath(path = "/library"): void {
  window.history.replaceState(null, "", path);
}

describe("Sidebar folder deletion", () => {
  beforeEach(() => {
    resetToasts();
    resetPath();
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue(folders);
    deleteFolderMock.mockClear();
    previewMock.mockReset();
    previewMock.mockResolvedValue({
      folders: 2,
      assets: 3,
      files: 4,
      bytes: 2048,
      in_trash: false,
      would_move_bytes: true,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("opens the confirmation dialog without deleting, and only enables the button at the exact folder name", async () => {
    resetPath("/library/folders/f1");
    const onFoldersChanged = vi.fn();
    const onAssetsChanged = vi.fn();

    render(
      <Sidebar
        {...navProps}
        selectedId="f1"
        onFoldersChanged={onFoldersChanged}
        onAssetsChanged={onAssetsChanged}
        role="editor"
      />,
    );

    await screen.findByText("Victim");
    const { input, button } = await openDeleteDialog("Victim");

    expect(previewMock).toHaveBeenCalledWith("f2");
    expect(deleteFolderMock).not.toHaveBeenCalled();
    expect(button.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "Victim2" } });
    expect(deleteFolderMock).not.toHaveBeenCalled();
    expect(button.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "Victim" } });
    expect(button.disabled).toBe(false);

    fireEvent.click(button);

    await waitFor(() => expect(deleteFolderMock).toHaveBeenCalledWith("f2", "Victim"));
    await waitFor(() => expect(onAssetsChanged).toHaveBeenCalledTimes(1));
    // Deleting a folder that is not the open one leaves the destination alone.
    expect(currentPath()).toBe("/library/folders/f1");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("returns to the library root instead of signalling an asset refetch when the selected folder is deleted", async () => {
    resetPath("/library/folders/f2");
    const onFoldersChanged = vi.fn();
    const onAssetsChanged = vi.fn();

    render(
      <Sidebar
        {...navProps}
        selectedId="f2"
        onFoldersChanged={onFoldersChanged}
        onAssetsChanged={onAssetsChanged}
        role="editor"
      />,
    );

    await screen.findByText("Victim");
    const { input, button } = await openDeleteDialog("Victim");

    fireEvent.change(input, { target: { value: "Victim" } });
    fireEvent.click(button);

    await waitFor(() => expect(deleteFolderMock).toHaveBeenCalledWith("f2", "Victim"));
    // The URL is the selection now: leaving the deleted folder's scope is the
    // navigation the grid's folderId effect refetches on.
    await waitFor(() => expect(currentPath()).toBe("/library"));
    expect(onAssetsChanged).not.toHaveBeenCalled();
    expect(onFoldersChanged).toHaveBeenCalled();
  });
});

const treeFolders: Folder[] = [
  { id: "f1", name: "Keep", tags: [] },
  { id: "f2", name: "Victim", tags: [] },
  { id: "f3", name: "Nested", tags: [], parent_id: "f1" },
  { id: "f4", name: "Empty", tags: [], parent_id: "f2" },
];

/** The tree row element for a folder id. */
function treeRow(id: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`[data-tree-row="${id}"]`);
  if (!row) throw new Error(`Tree row ${id} is not rendered`);
  return row;
}

function treeRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-tree-row]"));
}

function rowIdsWithTabStop(): string[] {
  return treeRows()
    .filter(row => row.tabIndex === 0)
    .map(row => row.dataset.treeRow ?? "");
}

/**
 * Render the sidebar with the shared hierarchy and wait until root folders have
 * auto-expanded (Keep → Nested visible), i.e. the tree is in its stable order:
 * Keep, Nested, Victim, Empty.
 */
async function renderTree(selectedId: string | null = null) {
  listFoldersMock.mockReset();
  listFoldersMock.mockResolvedValue(treeFolders);
  const view = render(<Sidebar {...navProps} selectedId={selectedId} />);
  await screen.findByText("Nested");
  return view;
}

describe("Sidebar keyboard tree", () => {
  beforeEach(() => {
    resetPath();
  });

  afterEach(() => {
    cleanup();
  });

  it("gives exactly one visible row the tab stop, starting on the selected folder", async () => {
    await renderTree("f2");

    await waitFor(() => expect(rowIdsWithTabStop()).toEqual(["f2"]));
    expect(treeRows().map(row => row.dataset.treeRow)).toEqual(["f1", "f3", "f2", "f4"]);
    for (const row of treeRows()) {
      expect(row.tabIndex).toBe(row.dataset.treeRow === "f2" ? 0 : -1);
    }
  });

  it("falls back to the first row when nothing is selected", async () => {
    await renderTree(null);

    await waitFor(() => expect(rowIdsWithTabStop()).toEqual(["f1"]));
    expect(treeRow("f1").tabIndex).toBe(0);
    expect(treeRow("f3").tabIndex).toBe(-1);
    expect(treeRow("f2").tabIndex).toBe(-1);
    expect(treeRow("f4").tabIndex).toBe(-1);
  });

  it("moves focus and the tab stop with ArrowDown/ArrowUp, clamped at the ends", async () => {
    await renderTree(null);
    await waitFor(() => expect(rowIdsWithTabStop()).toEqual(["f1"]));

    treeRow("f1").focus();
    expect(document.activeElement).toBe(treeRow("f1"));

    fireEvent.keyDown(treeRow("f1"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(treeRow("f3"));
    expect(rowIdsWithTabStop()).toEqual(["f3"]);

    fireEvent.keyDown(treeRow("f3"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(treeRow("f2"));

    fireEvent.keyDown(treeRow("f2"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(treeRow("f4"));

    fireEvent.keyDown(treeRow("f4"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(treeRow("f4"));

    fireEvent.keyDown(treeRow("f4"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(treeRow("f2"));

    fireEvent.keyDown(treeRow("f2"), { key: "ArrowUp" });
    fireEvent.keyDown(treeRow("f3"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(treeRow("f1"));
    expect(rowIdsWithTabStop()).toEqual(["f1"]);

    fireEvent.keyDown(treeRow("f1"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(treeRow("f1"));
  });

  it("expands with ArrowRight, then focuses the child; ArrowLeft collapses or returns to the parent", async () => {
    await renderTree(null);
    await waitFor(() => expect(treeRow("f3")).toBeTruthy());

    treeRow("f1").focus();
    // Roots auto-expand, so collapse Keep first and reopen it with the keyboard.
    fireEvent.keyDown(treeRow("f1"), { key: "ArrowLeft" });
    expect(treeRow("f1").getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[data-tree-row="f3"]')).toBeNull();

    fireEvent.keyDown(treeRow("f1"), { key: "ArrowRight" });
    expect(treeRow("f1").getAttribute("aria-expanded")).toBe("true");
    await waitFor(() => expect(document.querySelector('[data-tree-row="f3"]')).not.toBeNull());
    // Expanding alone leaves focus on the parent row.
    expect(document.activeElement).toBe(treeRow("f1"));

    fireEvent.keyDown(treeRow("f1"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(treeRow("f3"));

    fireEvent.keyDown(treeRow("f3"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(treeRow("f1"));

    fireEvent.keyDown(treeRow("f1"), { key: "ArrowLeft" });
    expect(treeRow("f1").getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector('[data-tree-row="f3"]')).toBeNull();
  });

  it("opens the focused folder's URL with Enter and Space", async () => {
    await renderTree(null);
    await waitFor(() => expect(treeRow("f2")).toBeTruthy());

    treeRow("f2").focus();
    fireEvent.keyDown(treeRow("f2"), { key: "Enter" });
    expect(currentPath()).toBe("/library/folders/f2");

    resetPath();
    treeRow("f4").focus();
    const notPrevented = fireEvent.keyDown(treeRow("f4"), { key: " " });
    expect(notPrevented).toBe(false);
    expect(currentPath()).toBe("/library/folders/f4");
  });

  it("leaves Enter and Space to the folder action menu instead of navigating", async () => {
    await renderTree(null);
    await waitFor(() => expect(treeRow("f2")).toBeTruthy());

    // The row's action menu summary is a natively focusable control inside the
    // treeitem: Enter/Space must keep toggling the menu, not open the folder.
    const summary = screen.getByLabelText("Actions for Victim");
    summary.focus();

    const enterNotPrevented = fireEvent.keyDown(summary, { key: "Enter" });
    expect(enterNotPrevented).toBe(true);
    const spaceNotPrevented = fireEvent.keyDown(summary, { key: " " });
    expect(spaceNotPrevented).toBe(true);
    expect(currentPath()).toBe("/library");
  });

  it("moves from the All files link into the first tree row with ArrowDown", async () => {
    await renderTree(null);
    const allFiles = screen.getByRole("link", { name: /All files/ });

    fireEvent.keyDown(allFiles, { key: "ArrowDown" });

    expect(document.activeElement).toBe(treeRow("f1"));
    expect(rowIdsWithTabStop()).toEqual(["f1"]);
  });

  it("exposes tree/treeitem roles, levels, selection and non-tabbable inner controls", async () => {
    await renderTree("f3");
    await waitFor(() => expect(rowIdsWithTabStop()).toEqual(["f3"]));

    expect(screen.getByRole("tree", { name: "Folders" })).toBeTruthy();
    expect(treeRow("f1").getAttribute("role")).toBe("treeitem");
    expect(treeRow("f1").getAttribute("aria-level")).toBe("1");
    expect(treeRow("f1").getAttribute("aria-expanded")).toBe("true");
    expect(treeRow("f2").getAttribute("aria-level")).toBe("1");
    expect(treeRow("f3").getAttribute("aria-level")).toBe("2");
    expect(treeRow("f3").getAttribute("aria-selected")).toBe("true");
    expect(treeRow("f3").getAttribute("aria-current")).toBe("page");
    expect(treeRow("f3").hasAttribute("aria-expanded")).toBe(false);
    expect(treeRow("f2").getAttribute("aria-current")).toBeNull();
    expect(treeRow("f2").getAttribute("aria-selected")).toBe("false");

    expect(within(treeRow("f1")).getByRole("link", { name: "Keep" }).tabIndex).toBe(-1);
    expect(within(treeRow("f1")).getByRole("button", { name: "Collapse" }).tabIndex).toBe(-1);
  });
});

describe("Sidebar error reporting", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetToasts();
    // `handleError` logs before it toasts; keep test output clean.
    consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    consoleError.mockRestore();
  });

  it("raises a toast instead of a native alert when folders fail to load", async () => {
    listFoldersMock.mockReset();
    listFoldersMock.mockRejectedValue(new Error("nope"));

    render(
      <>
        <Sidebar {...navProps} selectedId={null} />
        <Toaster />
      </>,
    );

    await waitFor(() => {
      const toaster = within(screen.getByTestId("toaster"));
      expect(toaster.getAllByRole("alert")).toHaveLength(1);
      expect(toaster.getByText("Unable to load folders.")).toBeTruthy();
    });
  });
});

describe("Sidebar write controls by role", () => {
  beforeEach(() => {
    resetToasts();
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue(folders);
    uploadEntriesMock.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  function makeDrop(files: File[]) {
    return { types: ["Files"], items: [], files, dropEffect: "copy" };
  }

  /** The open `<details>` menu for a folder, so items can be queried inside it. */
  function folderMenu(folderName: string): HTMLElement {
    const summary = screen.getByLabelText(`Actions for ${folderName}`);
    fireEvent.click(summary);
    const details = summary.closest("details");
    if (!details) throw new Error(`No action menu for ${folderName}`);
    return details;
  }

  it("a viewer sees no write controls but keeps the read actions", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="viewer" />);
    await screen.findByText("Keep");

    expect(screen.queryByTitle("New folder")).toBeNull();

    const menu = folderMenu("Keep");
    expect(within(menu).getByText("Download ZIP")).toBeTruthy();
    expect(within(menu).queryByText("Subfolder")).toBeNull();
    expect(within(menu).queryByText(/Rename & edit/)).toBeNull();
    expect(within(menu).queryByText("Delete")).toBeNull();
  });

  it("an editor sees the create, rename and delete controls", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="editor" />);
    await screen.findByText("Keep");

    expect(screen.getByTitle("New folder")).toBeTruthy();

    const menu = folderMenu("Keep");
    expect(within(menu).getByText("Download ZIP")).toBeTruthy();
    expect(within(menu).getByText("Subfolder")).toBeTruthy();
    expect(within(menu).getByText(/Rename & edit/)).toBeTruthy();
    expect(within(menu).getByText("Delete")).toBeTruthy();
  });

  // The persona the split exists for: creating is a contribute while renaming
  // and destroying are not, so one flag cannot describe this role.
  it("a contributor keeps the create surfaces and loses rename and delete", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="contributor" />);
    await screen.findByText("Keep");

    expect(screen.getByTitle("New folder")).toBeTruthy();

    const menu = folderMenu("Keep");
    expect(within(menu).getByText("Download ZIP")).toBeTruthy();
    expect(within(menu).getByText("Subfolder")).toBeTruthy();
    expect(within(menu).queryByText(/Rename & edit/)).toBeNull();
    expect(within(menu).queryByText("Delete")).toBeNull();

    // The contribute action still works, and it never turns into the edit
    // dialog: that dialog's only trigger is gone from the menu.
    fireEvent.click(within(menu).getByText("Subfolder"));
    expect(await screen.findByRole("dialog", { name: "Create folder" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "Edit folder" })).toBeNull();
  });

  it("opens the create dialog for a contributor", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="contributor" />);
    await screen.findByText("Keep");

    fireEvent.click(screen.getByTitle("New folder"));

    const dialog = await screen.findByRole("dialog", { name: "Create folder" });
    expect(within(dialog).getByRole("button", { name: "Create" })).toBeTruthy();
  });

  it("offers the empty state's create button to every role that may contribute", async () => {
    listFoldersMock.mockResolvedValue([]);
    let { unmount } = render(<Sidebar {...navProps} selectedId={null} role="viewer" />);

    await screen.findByText("No folders yet");
    expect(screen.queryByRole("button", { name: "Create your first folder" })).toBeNull();

    unmount();
    ({ unmount } = render(<Sidebar {...navProps} selectedId={null} role="contributor" />));
    expect(await screen.findByRole("button", { name: "Create your first folder" })).toBeTruthy();

    unmount();
    render(<Sidebar {...navProps} selectedId={null} role="editor" />);
    expect(await screen.findByRole("button", { name: "Create your first folder" })).toBeTruthy();
  });

  it("a viewer's drop on a folder row starts no upload and shows no drop target", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="viewer" />);
    await screen.findByText("Keep");

    const row = treeRow("f1");
    expect(row.getAttribute("data-drop-destination")).toBe("folder");
    const dataTransfer = makeDrop([new File(["content"], "dropped.stl")]);
    fireEvent.dragOver(row, { dataTransfer });
    expect(row.className).not.toContain("is-drop-target");

    fireEvent.drop(row, { dataTransfer });

    expect(uploadEntriesMock).not.toHaveBeenCalled();
    expect(row.className).not.toContain("is-drop-target");
  });

  it("an editor's drop on a folder row shows the target and uploads there", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="editor" />);
    await screen.findByText("Keep");

    const row = treeRow("f1");
    expect(row.getAttribute("data-drop-destination")).toBe("folder");
    const dataTransfer = makeDrop([new File(["content"], "dropped.stl")]);
    fireEvent.dragOver(row, { dataTransfer });
    expect(row.className).toContain("is-drop-target");

    fireEvent.drop(row, { dataTransfer });

    await waitFor(() => expect(uploadEntriesMock).toHaveBeenCalledTimes(1));
    expect(uploadEntriesMock.mock.calls[0][1]).toBe("f1");
  });

  // Dropping files creates assets, which is a contribute: the contributor
  // persona must keep the drop target the editor has.
  it("a contributor's drop on a folder row shows the target and uploads there", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="contributor" />);
    await screen.findByText("Keep");

    const row = treeRow("f1");
    expect(row.getAttribute("data-drop-destination")).toBe("folder");
    const dataTransfer = makeDrop([new File(["content"], "dropped.stl")]);
    fireEvent.dragOver(row, { dataTransfer });
    expect(row.className).toContain("is-drop-target");

    fireEvent.drop(row, { dataTransfer });

    await waitFor(() => expect(uploadEntriesMock).toHaveBeenCalledTimes(1));
    expect(uploadEntriesMock.mock.calls[0][1]).toBe("f1");
  });

  it("All files is a result scope, so a drop there is not accepted", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="editor" />);
    await screen.findByText("Keep");

    const allFiles = screen.getByRole("link", { name: "All files" });
    const dataTransfer = makeDrop([new File(["content"], "dropped.stl")]);

    fireEvent.dragEnter(allFiles, { dataTransfer });
    expect(allFiles.className).not.toContain("is-drop-target");
    // `fireEvent` reports whether the DOM event ended up cancelled. An accepted
    // drop calls preventDefault, so an uncancelled dragover/drop is the refusal.
    expect(fireEvent.dragOver(allFiles, { dataTransfer })).toBe(true);
    expect(allFiles.className).not.toContain("is-drop-target");

    expect(fireEvent.drop(allFiles, { dataTransfer })).toBe(true);
    expect(uploadEntriesMock).not.toHaveBeenCalled();
    expect(allFiles.className).not.toContain("is-drop-target");
  });

  it.each(["contributor", "editor"] as const)(
    "Unfiled is the root upload destination and is highlighted before the drop (%s)",
    async role => {
      render(<Sidebar {...navProps} selectedId={null} role={role} />);
      await screen.findByText("Keep");

      const unfiled = screen.getByRole("link", { name: "Unfiled" });
      expect(unfiled.getAttribute("data-drop-destination")).toBe("unfiled");

      const dataTransfer = makeDrop([new File(["content"], "dropped.stl")]);
      fireEvent.dragOver(unfiled, { dataTransfer });
      // The highlight exists before any drop, so the user can see the target.
      expect(unfiled.className).toContain("is-drop-target");

      // An accepted drop cancels the event; this is the same signal the
      // All-files refusal case reads in the opposite direction.
      expect(fireEvent.drop(unfiled, { dataTransfer })).toBe(false);

      await waitFor(() => expect(uploadEntriesMock).toHaveBeenCalledTimes(1));
      // Unfiled uploads to the library root: a null folder id.
      expect(uploadEntriesMock.mock.calls[0][1]).toBeNull();
    },
  );

  it("a viewer's drop on Unfiled shows no target and uploads nothing", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="viewer" />);
    await screen.findByText("Keep");

    const unfiled = screen.getByRole("link", { name: "Unfiled" });
    const dataTransfer = makeDrop([new File(["content"], "dropped.stl")]);

    fireEvent.dragEnter(unfiled, { dataTransfer });
    fireEvent.dragOver(unfiled, { dataTransfer });
    expect(unfiled.className).not.toContain("is-drop-target");

    fireEvent.drop(unfiled, { dataTransfer });
    expect(uploadEntriesMock).not.toHaveBeenCalled();
    expect(unfiled.className).not.toContain("is-drop-target");
  });

  it("the ambiguous rail background refuses with a reason", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="editor" />);
    await screen.findByText("Keep");

    const aside = screen.getByRole("complementary", { name: "Main" });
    const dataTransfer = makeDrop([new File(["content"], "dropped.stl")]);

    fireEvent.dragEnter(aside, { dataTransfer });
    // Neither dragover nor drop is cancelled on the background: no destination.
    expect(fireEvent.dragOver(aside, { dataTransfer })).toBe(true);

    const hint = document.querySelector("[data-rail-drop-hint]");
    expect(hint).not.toBeNull();
    expect(hint?.textContent).toMatch(/Unfiled/);
    expect(hint?.textContent).toMatch(/folder/);

    expect(fireEvent.drop(aside, { dataTransfer })).toBe(true);
    expect(uploadEntriesMock).not.toHaveBeenCalled();
    // The refusal stands: the drop was not a destination, so the hint survives.
    expect(document.querySelector("[data-rail-drop-hint]")).not.toBeNull();

    // Leaving from a child (currentTarget is the aside, target is the child)
    // must not clear the hint; only leaving the rail itself does.
    const searchBox = within(aside).getByLabelText("Search folders");
    fireEvent.dragLeave(searchBox, { dataTransfer });
    expect(document.querySelector("[data-rail-drop-hint]")).not.toBeNull();

    fireEvent.dragLeave(aside, { dataTransfer });
    expect(document.querySelector("[data-rail-drop-hint]")).toBeNull();

    // Re-entering the background refuses again, and reaching a real
    // destination row replaces the hint instead of flashing it.
    fireEvent.dragEnter(aside, { dataTransfer });
    expect(document.querySelector("[data-rail-drop-hint]")).not.toBeNull();
    fireEvent.dragEnter(screen.getByRole("link", { name: "Unfiled" }), { dataTransfer });
    expect(document.querySelector("[data-rail-drop-hint]")).toBeNull();
    expect(screen.getByRole("link", { name: "Unfiled" }).className).toContain("is-drop-target");

    // A bare drop on the rail, with no row ever targeted, has no upload path.
    fireEvent.dragLeave(screen.getByRole("link", { name: "Unfiled" }), { dataTransfer });
    expect(fireEvent.drop(aside, { dataTransfer })).toBe(true);
    expect(uploadEntriesMock).not.toHaveBeenCalled();
  });

  it("a viewer never sees the rail refusal hint", async () => {
    render(<Sidebar {...navProps} selectedId={null} role="viewer" />);
    await screen.findByText("Keep");

    const aside = screen.getByRole("complementary", { name: "Main" });
    const dataTransfer = makeDrop([new File(["content"], "dropped.stl")]);

    fireEvent.dragEnter(aside, { dataTransfer });
    fireEvent.dragOver(aside, { dataTransfer });
    expect(document.querySelector("[data-rail-drop-hint]")).toBeNull();

    expect(fireEvent.drop(aside, { dataTransfer })).toBe(true);
    expect(uploadEntriesMock).not.toHaveBeenCalled();
  });
});

describe("Sidebar new folder parent", () => {
  beforeEach(() => {
    resetToasts();
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue(folders);
    createFolderMock.mockReset();
    createFolderMock.mockResolvedValue({ id: "new", name: "new", tags: [] });
    updateFolderMock.mockReset();
    updateFolderMock.mockResolvedValue({ id: "a", name: "Alpha", tags: [] });
  });

  afterEach(() => {
    cleanup();
  });

  /** The open `<details>` menu for a folder, so items can be queried inside it. */
  function folderMenu(folderName: string): HTMLElement {
    const summary = screen.getByLabelText(`Actions for ${folderName}`);
    fireEvent.click(summary);
    const details = summary.closest("details");
    if (!details) throw new Error(`No action menu for ${folderName}`);
    return details;
  }

  /** Fill the open create dialog and submit it. */
  function submitCreate(dialog: HTMLElement, name: string) {
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: name } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create" }));
  }

  it("creates three toolbar folders at the root even while a folder is selected", async () => {
    render(<Sidebar {...navProps} selectedId="f1" role="editor" />);
    await screen.findByText("Keep");

    for (const [i, name] of ["One", "Two", "Three"].entries()) {
      fireEvent.click(screen.getByTitle("New folder"));
      const dialog = await screen.findByRole("dialog", { name: "Create folder" });
      submitCreate(dialog, name);
      await waitFor(() => expect(createFolderMock).toHaveBeenCalledTimes(i + 1));
    }

    // The toolbar's New folder is always top level: no folder id, no nesting.
    expect(createFolderMock.mock.calls).toEqual([
      ["One", [], undefined],
      ["Two", [], undefined],
      ["Three", [], undefined],
    ]);
  });

  it("pre-selects the folder when a subfolder is created from its menu", async () => {
    render(<Sidebar {...navProps} selectedId="f1" role="editor" />);
    await screen.findByText("Keep");

    fireEvent.click(within(folderMenu("Keep")).getByText("Subfolder"));
    const dialog = await screen.findByRole("dialog", { name: "Create folder" });
    submitCreate(dialog, "Child");

    await waitFor(() => expect(createFolderMock).toHaveBeenCalledWith("Child", [], "f1"));
  });

  it("lets an explicit location in the picker override the default", async () => {
    render(<Sidebar {...navProps} selectedId="f1" role="editor" />);
    await screen.findByText("Keep");

    fireEvent.click(screen.getByTitle("New folder"));
    const dialog = await screen.findByRole("dialog", { name: "Create folder" });
    // The picker's trigger carries the current location, so the default is
    // readable before anything is opened.
    const trigger = within(dialog).getByRole("button", { name: /Root \(top level\)$/ });

    fireEvent.click(trigger);
    const picker = within(await screen.findByRole("dialog", { name: "Location" }));
    fireEvent.click(picker.getByRole("treeitem", { name: "Victim" }));
    submitCreate(dialog, "Elsewhere");

    await waitFor(() => expect(createFolderMock).toHaveBeenCalledWith("Elsewhere", [], "f2"));
  });

  it("keeps the Create folder dialog open when Escape closes the picker", async () => {
    render(<Sidebar {...navProps} selectedId="f1" role="editor" />);
    await screen.findByText("Keep");

    fireEvent.click(screen.getByTitle("New folder"));
    const dialog = await screen.findByRole("dialog", { name: "Create folder" });
    fireEvent.click(within(dialog).getByRole("button", { name: /^Location:/ }));

    const picker = await screen.findByRole("dialog", { name: "Location" });
    // Escape is handled (and swallowed) by the nested picker only.
    fireEvent.keyDown(within(picker).getByLabelText("Search folders in Location"), { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Location" })).toBeNull());
    expect(screen.getByRole("dialog", { name: "Create folder" })).toBeTruthy();
  });

  it("never offers the folder being moved or its descendants as a destination", async () => {
    const nested: Folder[] = [
      { id: "a", name: "Alpha", tags: [] },
      { id: "b", name: "Beta", tags: [], parent_id: "a" },
      { id: "c", name: "Gamma", tags: [], parent_id: "b" },
      { id: "d", name: "Delta", tags: [] },
    ];
    listFoldersMock.mockResolvedValue(nested);
    render(<Sidebar {...navProps} selectedId={null} role="editor" />);
    await screen.findByText("Alpha");

    fireEvent.click(within(folderMenu("Alpha")).getByText(/Rename & edit/));
    const editor = await screen.findByRole("dialog", { name: "Edit folder" });
    fireEvent.click(within(editor).getByRole("button", { name: /^Location:/ }));

    const picker = within(await screen.findByRole("dialog", { name: "Location" }));
    // Alpha is collapsed in the picker: expand it to expose the subtree.
    fireEvent.click(picker.getByRole("button", { name: "Expand" }));
    fireEvent.click(picker.getByRole("button", { name: "Expand" }));

    const alphaRow = picker.getByRole("treeitem", { name: /^Alpha/ });
    expect(alphaRow.getAttribute("aria-disabled")).toBe("true");
    expect(within(alphaRow).getByText("Can't move a folder into itself")).toBeTruthy();

    for (const name of [/^Beta/, /^Gamma/]) {
      const row = picker.getByRole("treeitem", { name });
      expect(row.getAttribute("aria-disabled")).toBe("true");
      expect(within(row).getByText("Inside the folder being moved")).toBeTruthy();
    }

    const deltaRow = picker.getByRole("treeitem", { name: /^Delta/ });
    expect(deltaRow.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(deltaRow);

    fireEvent.click(within(editor).getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(updateFolderMock).toHaveBeenCalledWith("a", "Alpha", [], "d"));
  });
});

describe("Sidebar library rows", () => {
  beforeEach(() => {
    resetPath();
    listFoldersMock.mockReset();
    listFoldersMock.mockResolvedValue(treeFolders);
  });

  afterEach(() => {
    cleanup();
  });

  it("names the two piles honestly and drops the old ROOT badge", async () => {
    render(<Sidebar {...navProps} selectedId={null} />);

    const allFiles = screen.getByRole("link", { name: "All files" });
    const unfiled = screen.getByRole("link", { name: "Unfiled" });

    expect(allFiles).not.toBe(unfiled);
    expect(allFiles.getAttribute("aria-label")).toBe("All files");
    expect(unfiled.getAttribute("aria-label")).toBe("Unfiled");
    // The old badge called "everything" the root; nothing may claim ROOT now.
    expect(screen.queryByText(/ROOT/)).toBeNull();
  });

  it("links All files to /library and Unfiled to /library/unfiled, and each click moves the URL", () => {
    resetPath("/library/unfiled");
    render(<Sidebar {...navProps} selectedId={null} />);

    const allFiles = screen.getByRole("link", { name: "All files" }) as HTMLAnchorElement;
    const unfiled = screen.getByRole("link", { name: "Unfiled" }) as HTMLAnchorElement;

    // A real `href`, so the destination is inspectable and openable elsewhere.
    expect(allFiles.getAttribute("href")).toBe("/library");
    expect(unfiled.getAttribute("href")).toBe("/library/unfiled");

    fireEvent.click(allFiles);
    expect(currentPath()).toBe("/library");

    fireEvent.click(unfiled);
    expect(currentPath()).toBe("/library/unfiled");
  });

  it("links each folder row to its own URL and clicking the label moves the URL", async () => {
    resetPath("/library/unfiled");
    render(<Sidebar {...navProps} selectedId={null} />);
    await screen.findByText("Keep");

    const label = within(treeRow("f1")).getByRole("link", { name: "Keep" }) as HTMLAnchorElement;
    expect(label.getAttribute("href")).toBe("/library/folders/f1");

    fireEvent.click(label);
    expect(currentPath()).toBe("/library/folders/f1");
  });

  it("marks exactly one row as the current pile", () => {
    const { unmount } = render(
      <Sidebar {...navProps} selectedId={null} />,
    );

    expect(screen.getByRole("link", { name: "All files" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("link", { name: "Unfiled" }).getAttribute("aria-current")).toBeNull();

    unmount();
    render(<Sidebar {...navProps} selectedId={null} unfiled />);

    expect(screen.getByRole("link", { name: "All files" }).getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("link", { name: "Unfiled" }).getAttribute("aria-current")).toBe("page");
  });

  it("leaves both rows unselected while a folder is open", () => {
    render(<Sidebar {...navProps} selectedId="f1" />);

    expect(screen.getByRole("link", { name: "All files" }).className).not.toContain("is-selected");
    expect(screen.getByRole("link", { name: "Unfiled" }).className).not.toContain("is-selected");
  });

  it("renders each count beside its own row", () => {
    render(
      <Sidebar
        {...navProps}
        selectedId={null}
        totalCount={42}
        unfiledCount={3}
      />,
    );

    const allFiles = screen.getByRole("link", { name: "All files" });
    const unfiled = screen.getByRole("link", { name: "Unfiled" });

    expect(within(allFiles).getByText("42")).toBeTruthy();
    expect(within(unfiled).getByText("3")).toBeTruthy();
    expect(within(allFiles).queryByText("3")).toBeNull();
  });

  it("shows no number at all until the counts arrive", () => {
    render(<Sidebar {...navProps} selectedId={null} />);

    expect(
      screen.getByRole("link", { name: "All files" }).querySelector(".sidebar-count"),
    ).toBeNull();
    expect(
      screen.getByRole("link", { name: "Unfiled" }).querySelector(".sidebar-count"),
    ).toBeNull();
  });
});
