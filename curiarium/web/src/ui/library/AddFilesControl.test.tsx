// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// Only the network layer is mocked: `lib/uploadTree`/`lib/uploadQueue` and the
// real `useUpload` run for the queue case, exactly as a user would meet them.
vi.mock("../../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {
    constructor(message = "Unauthorized") {
      super(message);
      this.name = "UnauthorizedError";
    }
  },
  createFolder: vi.fn(),
  uploadAsset: vi.fn(),
}));

// `AddFilesDialog` creates the top-level library folder through the DOMAIN
// module, not the barrel; `uploadTree` (nested folders) still goes through the
// barrel's `createFolder` mocked above.
vi.mock("../../lib/api/folders", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/folders")>()),
  createFolder: vi.fn(),
}));

// The real URL-import door with a recorder in front of it: the props the control
// hands it are the claim ("the plan's own label, not a client count"), while the
// rendering stays the shipped one.
const urlPanelProps: { folderId?: string | null; canContribute: boolean }[] = [];
vi.mock("../operations/UrlImportPanel", async importOriginal => {
  const actual = await importOriginal<typeof import("../operations/UrlImportPanel")>();
  const react = await import("react");
  return {
    default: (props: { folderId?: string | null; canContribute: boolean }) => {
      urlPanelProps.push(props);
      return react.createElement(actual.default, props);
    },
  };
});

import { createFolder, uploadAsset } from "../../lib/api";
import { createFolder as createRootFolder } from "../../lib/api/folders";
import css from "../../index.css?raw";
import { DRAWER_TABBABLE_SELECTOR, tabbableIn } from "../../lib/focusTrap";
import { clearFinishedUploads, getUploadTasks } from "../../lib/uploadQueue";
import FolderBreadcrumbs from "../FolderNav";
import { filesScope, uploadDestination } from "../filesScope";
import { useUpload, type Uploader } from "../useUpload";
import type { AddDestination } from "./addDestination";
import AddFilesControl from "./AddFilesControl";

const uploadAssetMock = vi.mocked(uploadAsset);
const createFolderMock = vi.mocked(createFolder);
const createRootFolderMock = vi.mocked(createRootFolder);

const ENGINEERING: AddDestination = { folderId: "folder-12", label: "Engineering" };

/**
 * The four doors a LIBRARY destination offers, in order.
 *
 * `AddDestination` is the library's own `{ folderId, label }` shape plus an
 * optional `project`; the fifth door, "From the library…", is membership of a
 * project and must not appear where there is no project to join.
 */
const MENU_SOURCES = ["Files…", "Folder…", "ZIP…", "From a link…"];

/** A stub with the two behaviours label-only cases need: a spy to submit with
 *  and an idle `busy` so the action stays enabled. */
function stubUploader(): Uploader {
  return {
    upload: vi.fn(async () => ({ uploaded: 0, failed: [], failedEntries: [], cancelled: 0 })),
    promptZip: vi.fn(),
    modal: null,
    busy: false,
  };
}

/** The real transfer queue, on the grid's single uploader instance. */
function RealUploaderHarness({
  folderId,
  label,
}: {
  folderId: string | null;
  label: string;
}) {
  const uploader = useUpload({ folderId });
  return (
    <AddFilesControl
      canContribute
      destination={{ folderId, label }}
      uploader={uploader}
      onUploaded={() => {}}
    />
  );
}

function pickFiles(
  container: HTMLElement,
  files: File[],
  kind: "files" | "zip" = "files",
): void {
  // `UPLOAD_ACCEPT` is wire-rank ordered since 6.13.0 (`Mf-4yp4`), so the
  // files picker now starts `.3mf`; `.png` is still accepted, just later.
  const selector =
    kind === "zip"
      ? 'input[type="file"][accept=".zip"]'
      : 'input[type="file"][accept^=".3mf"]';
  const input = container.querySelector<HTMLInputElement>(selector);
  if (!input) throw new Error(`${kind} picker not rendered`);
  fireEvent.change(input, { target: { files } });
}

/** The primary half of the split button: opens the dialog on Files. */
function openDialog(): void {
  fireEvent.click(screen.getByRole("button", { name: "Add files" }));
}

function makeFiles(count: number, name = (index: number) => `model-${index}.stl`): File[] {
  return Array.from({ length: count }, (_, index) => new File(["x"], name(index)));
}

function controlRegion(): HTMLElement {
  const control = document.querySelector<HTMLElement>("[data-add-files]");
  if (!control) throw new Error("Add files control not rendered");
  return control;
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: "Add files" });
}

/** The URL import door's own control, inside the open dialog. */
function importLinkInput(): HTMLElement | null {
  return screen.queryByRole("textbox", { name: "Import link" });
}

/**
 * Opens the dialog and takes its Folder… door, returning the hidden directory
 * input the door clicks (its `webkitdirectory` attribute is applied by effect).
 */
function folderPicker(container: HTMLElement): HTMLInputElement {
  openDialog();
  fireEvent.click(within(dialog()).getByRole("button", { name: "Folder…" }));
  const input = container.querySelector<HTMLInputElement>(
    'input[type="file"][webkitdirectory]',
  );
  if (!input) throw new Error("folder picker not rendered");
  return input;
}

/** A file as a directory pick reports it: its tree path is relative to the pick. */
function folderFile(path: string): File {
  const file = new File(["x"], path.split("/").pop() ?? path);
  Object.defineProperty(file, "webkitRelativePath", { value: path });
  return file;
}

function pickFolder(container: HTMLElement, paths: string[]): void {
  const input = folderPicker(container);
  fireEvent.change(input, { target: { files: paths.map(folderFile) } });
}

beforeEach(() => {
  vi.clearAllMocks();
  urlPanelProps.length = 0;
  clearFinishedUploads();
  uploadAssetMock.mockResolvedValue({ id: "uploaded" });
  createFolderMock.mockResolvedValue({ id: "created", name: "created", tags: [] });
  createRootFolderMock.mockResolvedValue({ id: "folder-workshop", name: "Workshop", tags: [] });
});

afterEach(() => {
  cleanup();
  clearFinishedUploads();
});

describe("AddFilesControl role capability", () => {
  it("shows the whole dialog, URL import included, to an editor", () => {
    render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />,
    );
    openDialog();

    const panel = within(dialog());
    for (const name of MENU_SOURCES) {
      expect(panel.getByRole("button", { name })).toBeTruthy();
    }
    // A library destination has no project to join, so the membership door is
    // not offered: the four upload doors are the whole list.
    expect(panel.queryByRole("button", { name: "From the library…" })).toBeNull();
    expect(within(dialog()).queryByRole("menuitem", { name: "From the library…" })).toBeNull();
    // The URL-import door is in the same dialog the local sources live in,
    // behind its own source button.
    fireEvent.click(panel.getByRole("button", { name: "From a link…" }));
    expect(importLinkInput()).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check the link" })).toBeTruthy();
  });

  it("renders nothing at all for a viewer", () => {
    const { container } = render(
      <AddFilesControl
        canContribute={false}
        destination={ENGINEERING}
        uploader={stubUploader()}
        onUploaded={vi.fn()}
      />,
    );

    // No wrapper, no gap, no reserved space: not even an empty div.
    expect(container.innerHTML).toBe("");
    for (const name of [...MENU_SOURCES, "Add files", "More ways to add"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(importLinkInput()).toBeNull();
  });
});

describe("AddFilesControl sources", () => {
  it("is two wrapped halves whose split rules reach only their own button", () => {
    // 3b shipped `.split .btn:first-child` / `.btn:last-child`, but each half
    // is its wrapper's only child, so both matched both rules: all four corners
    // squared and a seam on the primary's outer edge. The structure is the
    // contract, so the stylesheet can target each wrapper's own button.
    const { container } = render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />,
    );

    const split = container.querySelector<HTMLElement>(".split");
    if (!split) throw new Error("the split button is not rendered");

    // The primary half: the span that holds the ref focus returns to.
    const primaryWrapper = split.firstElementChild as HTMLElement;
    expect(primaryWrapper.tagName).toBe("SPAN");
    const primary = within(primaryWrapper).getByRole("button", { name: "Add files" });

    // The chevron half: `Menu`'s own wrapper div, whose direct child is the
    // trigger. The dialog becomes a later sibling, so neither `:last-child` nor
    // a bare descendant selector is safe.
    const menuWrapper = Array.from(split.children).find(
      child => child.tagName === "DIV" && child.querySelector("button.btn"),
    ) as HTMLElement | undefined;
    expect(menuWrapper).toBeTruthy();
    const chevron = within(menuWrapper as HTMLElement).getByRole("button", {
      name: "More ways to add",
    });

    expect(primary.parentElement).toBe(primaryWrapper);
    expect(chevron.parentElement).toBe(menuWrapper);

    // Open the dialog: it is a third child of `.split`, which is exactly why a
    // `:last-child` selector would have hit the scrim instead of the chevron.
    openDialog();
    expect(split.children).toHaveLength(3);
    expect(split.lastElementChild?.className).toBe("scrim");
  });

  it("has split selectors that match that structure", () => {
    // No browser in this suite: the stylesheet is asserted as text, and the
    // rendered structure above is the other half of the same claim. Comments
    // are stripped so the explanatory prose cannot satisfy or break the check.
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).toContain(".split > span > .btn");
    expect(rules).toContain(".split > div > .btn");
    expect(rules).not.toContain(".split .btn:first-child");
    expect(rules).not.toContain(".split .btn:last-child");
  });

  it("is ONE split button: a primary entry and a menu of the other three sources", () => {
    const { container } = render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />,
    );

    expect(screen.getAllByRole("button", { name: "Add files" })).toHaveLength(1);
    const disclosure = screen.getByRole("button", { name: "More ways to add" });
    expect(disclosure.getAttribute("aria-expanded")).toBe("false");

    // Closed: no dialog, no source, no hidden picker is in the DOM.
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector("[data-add-files-panel]")).toBeNull();
    expect(container.querySelectorAll('input[type="file"]')).toHaveLength(0);

    fireEvent.click(disclosure);
    expect(screen.getByRole("button", { name: "More ways to add" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    for (const name of MENU_SOURCES) {
      expect(screen.getByRole("menuitem", { name })).toBeTruthy();
    }
    // The panel is in flow under the split button, so it opens downward and its
    // entry animation slides down from the trigger (§7 row 2).
    expect(screen.getByRole("group", { name: "More ways to add" }).getAttribute("data-side")).toBe(
      "below",
    );
    // Still four: a library destination cannot add a project's membership.
    expect(screen.queryByRole("menuitem", { name: "From the library…" })).toBeNull();
  });

  it("opens the dialog on the source the chevron's menu was asked for", () => {
    render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "More ways to add" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "From a link…" }));

    // "From a link…" that landed on a dialog the operator then has to click
    // again would be a wasted press, so the link panel is already open.
    expect(dialog()).toBeTruthy();
    expect(importLinkInput()).toBeTruthy();
  });

  it("names the current location as the destination in all three scopes", () => {
    // The destination is the SAME derived value AssetGrid passes, so this case
    // also proves the trail and the entry agree on where bytes land.
    const scopes = [
      {
        destination: uploadDestination(
          filesScope({
            folderId: "folder-12",
            unfiled: false,
            folders: [{ id: "folder-12", name: "Engineering" }],
          }),
        ),
        expected: "Engineering",
      },
      {
        destination: uploadDestination(filesScope({ folderId: null, unfiled: true, folders: [] })),
        expected: "Unfiled",
      },
      {
        destination: uploadDestination(filesScope({ folderId: null, unfiled: false, folders: [] })),
        expected: "the library root",
      },
    ];

    for (const scope of scopes) {
      const view = render(
        <AddFilesControl
          canContribute
          destination={scope.destination}
          uploader={stubUploader()}
          onUploaded={vi.fn()}
        />,
      );
      openDialog();
      expect(
        view.container.querySelector("[data-add-files-destination]")?.textContent,
      ).toBe(`Adding to ${scope.expected}.`);
      view.unmount();
    }
  });

  it("accepts every suffix the picker advertises, by name", () => {
    // `UPLOAD_ACCEPT` used to be pinned only structurally, which is how `.3dm`
    // drifted out of it while the folder door took the file. This is the by-name
    // pin: all 25 importable suffixes in wire-rank order since 6.13.0
    // (`Mf-4yp4`), so dropping an entry reds here.
    const { container } = render(
      <RealUploaderHarness folderId="folder-12" label="Engineering" />,
    );
    openDialog();
    const input =
      container.querySelector<HTMLInputElement>('input[type="file"][accept^=".3mf"]') ??
      document.querySelector<HTMLInputElement>('input[type="file"][accept^=".3mf"]');
    expect(input, "the Files picker is not rendered").not.toBeNull();
    const accepted = (input?.getAttribute("accept") ?? "").split(",");
    for (const ext of [
      ".3mf",
      ".stl",
      ".obj",
      ".step",
      ".stp",
      ".3dm",
      ".lbrn2",
      ".lbrn",
      ".ctb",
      ".pwmx",
      ".pwma",
      ".lys",
      ".sl1",
      ".sl1s",
      ".scad",
      ".zip",
      ".png",
      ".jpg",
      ".jpeg",
      ".webp",
      ".gif",
      ".bmp",
      ".tif",
      ".tiff",
      ".svg",
    ]) {
      expect(accepted, `the Files picker does not accept ${ext}`).toContain(ext);
    }
  });
});

describe("AddFilesControl staging", () => {
  it("labels the pick before it submits and uploads only when the label is pressed", async () => {
    const uploader = stubUploader();
    const { container } = render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={uploader} onUploaded={vi.fn()} />,
    );
    openDialog();

    // Before a pick the primary cannot act, and says so rather than looking
    // like the dialog's outcome (§6.1).
    expect(
      (screen.getByRole("button", { name: "Choose files" }) as HTMLButtonElement).disabled,
    ).toBe(true);

    pickFiles(container, makeFiles(12));

    // Picking stages. Nothing has been transferred, and the action says exactly
    // what pressing it will do - not "Upload".
    expect(uploader.upload).not.toHaveBeenCalled();
    expect(container.querySelector("[data-add-files-staged]")?.textContent).toBe(
      "Add 12 files to Engineering",
    );
    const action = screen.getByRole("button", { name: "Add 12 files to Engineering" });

    fireEvent.click(action);

    await waitFor(() => expect(uploader.upload).toHaveBeenCalledTimes(1));
    expect((uploader.upload as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(12);
    // The dialog closes once the batch is handed over.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("hands the labelled batch to the transfer queue", async () => {
    // One gate holds every transfer in flight, so the batch can be inspected
    // while the queue still owns it.
    let release: () => void = () => {};
    const gate = new Promise<void>(resolve => {
      release = resolve;
    });
    uploadAssetMock.mockImplementation((async () => {
      await gate;
      return { id: "uploaded" };
    }) as never);

    const { container } = render(<RealUploaderHarness folderId="folder-12" label="Engineering" />);
    openDialog();
    pickFiles(container, makeFiles(12));

    fireEvent.click(screen.getByRole("button", { name: "Add 12 files to Engineering" }));

    // The batch is on the app's ONE queue, one row per task, each carrying the
    // folder the label named.
    await waitFor(() => expect(getUploadTasks()).toHaveLength(12));

    for (const task of getUploadTasks()) {
      expect(task.job?.folderId).toBe("folder-12");
    }

    release();

    // The queue drains: every task reaches a terminal state and the 12 calls all
    // carried the folder the label named.
    await waitFor(
      () => expect(getUploadTasks().every(task => task.status === "done")).toBe(true),
      { timeout: 3000 },
    );
    expect(uploadAssetMock).toHaveBeenCalledTimes(12);
    for (const call of uploadAssetMock.mock.calls) {
      expect(call[1]).toEqual({ folder_id: "folder-12" });
    }
  });

  it("stages a ZIP with a choose-files label", async () => {
    const uploader = stubUploader();
    const { container } = render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={uploader} onUploaded={vi.fn()} />,
    );
    openDialog();

    pickFiles(container, makeFiles(1, () => "bundle.zip"), "zip");

    expect(container.querySelector("[data-add-files-staged]")?.textContent).toBe(
      "Add 1 ZIP to Engineering — choose files",
    );
    fireEvent.click(screen.getByRole("button", { name: "Add 1 ZIP to Engineering — choose files" }));
    await waitFor(() => expect(uploader.upload).toHaveBeenCalledTimes(1));
    expect((uploader.upload as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(1);
  });

  it("says how many zips still need a choice", () => {
    const { container } = render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />,
    );
    openDialog();

    const files = makeFiles(12);
    files[4] = new File(["x"], "bundle.zip");
    pickFiles(container, files);

    expect(container.querySelector("[data-add-files-staged]")?.textContent).toBe(
      "Add 12 files to Engineering — 1 ZIP to choose",
    );
  });

  it("shows the server plan's own label for a link and never a count of its own", () => {
    const { container } = render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />,
    );
    openDialog();

    fireEvent.click(within(dialog()).getByRole("button", { name: "From a link…" }));

    // The shipped door, mounted only while its source is open, told where to land.
    expect(urlPanelProps).toHaveLength(1);
    expect(urlPanelProps[0]).toMatchObject({ folderId: "folder-12", canContribute: true });
    expect(screen.getByRole("textbox", { name: "Import link" })).toBeTruthy();

    // Nothing of the control's own invents a count while the plan is pending: a
    // link's numbers come from review.members through the operation's label.
    const own = controlRegion().cloneNode(true) as HTMLElement;
    own.querySelectorAll('[data-url-import="true"]').forEach(node => node.remove());
    expect(own.textContent).not.toMatch(/\d/);
    expect(container.querySelector("[data-add-files-staged]")).toBeNull();

    // Closing the source unmounts it, so a stale plan can never be submitted.
    fireEvent.click(within(dialog()).getByRole("button", { name: "From a link…" }));
    expect(importLinkInput()).toBeNull();
  });
});

describe("AddFilesControl Folder… door (moved from Review)", () => {
  it("stages the directory and names the folder it will create, without uploading", () => {
    const { container } = render(<RealUploaderHarness folderId="folder-12" label="Engineering" />);

    pickFolder(container, ["Workshop/part.stl"]);

    // Picking stages: the row names the top-level folder the tree will become,
    // and no byte has moved yet.
    expect(container.querySelector("[data-add-files-staged]")?.textContent).toBe(
      "Add 1 file to Workshop",
    );
    expect(screen.getByRole("button", { name: "Add 1 file to Workshop" })).toBeTruthy();
    expect(uploadAssetMock).not.toHaveBeenCalled();
  });

  it("creates the top-level folder and uploads the stripped tree on the row press", async () => {
    const { container } = render(<RealUploaderHarness folderId="folder-12" label="Engineering" />);

    pickFolder(container, ["Workshop/part.stl"]);
    fireEvent.click(screen.getByRole("button", { name: "Add 1 file to Workshop" }));

    // The directory's own name becomes a TOP-LEVEL folder, created at the root.
    await waitFor(() =>
      expect(createRootFolderMock).toHaveBeenCalledWith("Workshop", [], undefined),
    );
    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalledTimes(1));
    expect(uploadAssetMock.mock.calls[0][1]).toEqual({ folder_id: "folder-workshop" });
    // The root segment is stripped: the file lands inside the folder, not in a
    // second `Workshop` folder beneath it.
    expect((uploadAssetMock.mock.calls[0][0] as File).name).toBe("part.stl");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("filters to supported files and names the supported extensions", async () => {
    const { container } = render(<RealUploaderHarness folderId="folder-12" label="Engineering" />);

    // `.3dm` joined the accepted set in 6.11.0 (Mf-56hi); the whole model ∪ image
    // list joined the vocabulary's wire-rank order in 6.13.0 (`Mf-4yp4`). This
    // hint is the by-name pin on that set: a suffix added to `SCAN_EXTS` without
    // the door actually taking the file reds here, and so does a drifted list.
    pickFolder(container, ["Workshop/part.stl", "Workshop/lid.3dm", "Workshop/readme.txt"]);

    // Only the supported files are counted and named; the unsupported one is skipped.
    expect(container.querySelector("[data-add-files-staged]")?.textContent).toBe(
      "Add 2 files to Workshop",
    );
    expect(container.querySelector("[data-folder-scan-hint]")?.textContent).toContain(
      "3mf, stl, obj, step, stp, 3dm, lbrn2, lbrn, ctb, pwmx, pwma, lys, sl1, sl1s, scad, png, jpg, jpeg, webp, gif, bmp, tif, tiff, svg",
    );

    fireEvent.click(screen.getByRole("button", { name: "Add 2 files to Workshop" }));

    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalledTimes(2));
    expect(uploadAssetMock.mock.calls.map(call => (call[0] as File).name)).toEqual([
      "part.stl",
      "lid.3dm",
    ]);
  });

  it("sends the tree into the current destination when the top-level name is skipped", async () => {
    const { container } = render(<RealUploaderHarness folderId="folder-12" label="Engineering" />);

    pickFolder(container, ["Workshop/part.stl"]);
    fireEvent.click(screen.getByLabelText("Skip the top-level folder name"));

    // The row now names the current library folder, not the directory's name.
    expect(container.querySelector("[data-add-files-staged]")?.textContent).toBe(
      "Add 1 file to Engineering",
    );
    fireEvent.click(screen.getByRole("button", { name: "Add 1 file to Engineering" }));

    // No folder is created: the stripped tree lands where the operator already is.
    await waitFor(() => expect(uploadAssetMock).toHaveBeenCalledTimes(1));
    expect(createRootFolderMock).not.toHaveBeenCalled();
    expect(uploadAssetMock.mock.calls[0][1]).toEqual({ folder_id: "folder-12" });
  });
});

describe("AddFilesControl keyboard contract", () => {
  it("never lets Tab or Shift+Tab reach the hidden file inputs, or leave the dialog", () => {
    render(
      <AddFilesControl
        canContribute
        destination={ENGINEERING}
        uploader={stubUploader()}
        onUploaded={vi.fn()}
      />,
    );
    openDialog();
    const panel = dialog();

    // The three pickers are `display:none` and opened with a programmatic
    // `.click()`, so they are not tab stops and the trap's ring excludes them.
    const fileInputs = Array.from(panel.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    expect(fileInputs).toHaveLength(3);
    for (const input of fileInputs) expect(input.tabIndex).toBe(-1);

    const members = tabbableIn(panel, DRAWER_TABBABLE_SELECTOR);
    expect(members.length).toBeGreaterThan(1);
    expect(members.some(member => member.getAttribute("type") === "file")).toBe(false);

    const first = members[0];
    const last = members[members.length - 1];

    // Tab from the last member wraps to the first; focus stays in the dialog.
    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute("type")).not.toBe("file");

    // Shift+Tab from the first wraps to the last, never out of the modal.
    first.focus();
    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(last);
    expect(panel.contains(document.activeElement)).toBe(true);
    expect(document.activeElement?.getAttribute("type")).not.toBe("file");
  });

  it("is one tab stop, opens a focus-trapped dialog, and gives focus back on Escape", () => {
    render(
      <>
        <FolderBreadcrumbs folders={[]} folderId={null} unfiled={false} />
        <AddFilesControl
          canContribute
          destination={ENGINEERING}
          uploader={stubUploader()}
          onUploaded={vi.fn()}
        />
        <button type="button">toolbar</button>
      </>,
    );

    const breadcrumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    const control = controlRegion();
    const toolbar = screen.getByRole("button", { name: "toolbar" });
    const follows = (earlier: Node, later: Node) =>
      (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(follows(breadcrumbs, control)).toBe(true);
    expect(follows(control, toolbar)).toBe(true);

    // Closed: two triggers (the entry and its disclosure) and no source at all.
    const trigger = within(control).getByRole("button", { name: "Add files" });
    expect(within(control).getAllByRole("button")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Files…" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(trigger);

    // It is a MODAL now: a dialog, focus-trapped, with `aria-modal`. The in-place
    // group the panel used to be could not hold Tab.
    const panel = dialog();
    expect(panel.getAttribute("aria-modal")).toBe("true");
    expect(within(panel).getByRole("button", { name: "Files…" })).toBeTruthy();
    // Focus starts on the dialog's first control, not on the page behind it.
    expect(panel.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(panel, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("button", { name: "Files…" })).toBeNull();
    // The operator lands back on the control they opened it with.
    expect(document.activeElement).toBe(trigger);
    expect(control.querySelectorAll('input[type="file"]')).toHaveLength(0);
  });
});
