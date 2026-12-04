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
import { clearFinishedUploads, getUploadTasks } from "../../lib/uploadQueue";
import FolderBreadcrumbs from "../FolderNav";
import { filesScope, uploadDestination } from "../filesScope";
import { useUpload, type Uploader } from "../useUpload";
import AddFilesControl from "./AddFilesControl";

const uploadAssetMock = vi.mocked(uploadAsset);
const createFolderMock = vi.mocked(createFolder);

const ENGINEERING = { folderId: "folder-12", label: "Engineering" };

/** The four sources the split button's menu offers, in order. */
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
  const selector =
    kind === "zip"
      ? 'input[type="file"][accept=".zip"]'
      : 'input[type="file"][accept^=".png"]';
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

beforeEach(() => {
  vi.clearAllMocks();
  urlPanelProps.length = 0;
  clearFinishedUploads();
  uploadAssetMock.mockResolvedValue({ id: "uploaded" });
  createFolderMock.mockResolvedValue({ id: "created", name: "created", tags: [] });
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

describe("AddFilesControl keyboard contract", () => {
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
