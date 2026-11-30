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

/** The four sources, in the order the panel offers them. */
const SOURCE_BUTTONS = ["File...", "Folder...", "ZIP...", "Link..."];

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

function openPanel(): void {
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

/** The URL import door's own control, inside the open source group. */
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
  it("shows the whole write panel, URL import included, to an editor", () => {
    render(<AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />);
    openPanel();

    for (const name of SOURCE_BUTTONS) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    // The URL-import family that left with three routes is back (Mf-x65b), in
    // the same panel the local sources live in, behind its own source button.
    fireEvent.click(screen.getByRole("button", { name: "Link..." }));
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
    for (const name of [...SOURCE_BUTTONS, "Add files"]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    expect(importLinkInput()).toBeNull();
  });
});

describe("AddFilesControl sources", () => {
  it("offers exactly one Add files entry with the four sources, and nothing at all to a viewer", () => {
    const contributor = render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />,
    );

    expect(screen.getAllByRole("button", { name: "Add files" })).toHaveLength(1);
    // Closed: no panel, no source, no hidden picker is in the DOM.
    expect(contributor.container.querySelector("[data-add-files-panel]")).toBeNull();
    expect(contributor.container.querySelectorAll('input[type="file"]')).toHaveLength(0);

    openPanel();
    for (const name of SOURCE_BUTTONS) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    contributor.unmount();

    const viewer = render(
      <AddFilesControl
        canContribute={false}
        destination={ENGINEERING}
        uploader={stubUploader()}
        onUploaded={vi.fn()}
      />,
    );
    expect(viewer.container.innerHTML).toBe("");
    expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
    expect(viewer.container.querySelectorAll('input[type="file"]')).toHaveLength(0);
  });

  it("names the current location as the destination in all three scopes", () => {
    // The destination is the SAME derived value AssetGrid passes, so this case
    // also proves the trail and the entry agree on where bytes land.
    const scopes = [
      {
        destination: uploadDestination(
          filesScope({ folderId: "folder-12", unfiled: false, folders: [{ id: "folder-12", name: "Engineering" }] }),
        ),
        expected: "Add to: Engineering",
      },
      {
        destination: uploadDestination(filesScope({ folderId: null, unfiled: true, folders: [] })),
        expected: "Add to: Unfiled",
      },
      {
        destination: uploadDestination(filesScope({ folderId: null, unfiled: false, folders: [] })),
        expected: "Add to: the library root",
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
      openPanel();
      expect(
        view.container.querySelector("[data-add-files-destination]")?.textContent,
      ).toBe(scope.expected);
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
    openPanel();

    pickFiles(container, makeFiles(12));

    // Picking stages. Nothing has been transferred, and the row says exactly
    // what pressing it will do - not "Upload".
    expect(uploader.upload).not.toHaveBeenCalled();
    const action = within(container.querySelector<HTMLElement>("[data-add-files-staged]")!).getByRole(
      "button",
    );
    expect(action.textContent).toBe("Add 12 files to Engineering");

    fireEvent.click(action);

    await waitFor(() => expect(uploader.upload).toHaveBeenCalledTimes(1));
    expect((uploader.upload as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(12);
    // The staged row clears once the batch is handed over.
    await waitFor(() =>
      expect(container.querySelector("[data-add-files-staged]")).toBeNull(),
    );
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
    openPanel();
    pickFiles(container, makeFiles(12));

    fireEvent.click(
      within(container.querySelector<HTMLElement>("[data-add-files-staged]")!).getByRole("button"),
    );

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
    openPanel();

    pickFiles(container, makeFiles(1, () => "bundle.zip"), "zip");

    const action = within(container.querySelector<HTMLElement>("[data-add-files-staged]")!).getByRole(
      "button",
    );
    // The members are chosen later in the shared prompt, so the label promises a
    // choice rather than a total.
    expect(action.textContent).toBe("Add 1 ZIP to Engineering . choose files");

    fireEvent.click(action);
    await waitFor(() => expect(uploader.upload).toHaveBeenCalledTimes(1));
    expect((uploader.upload as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0]).toHaveLength(1);
  });

  it("says how many zips still need a choice", () => {
    const { container } = render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />,
    );
    openPanel();

    const files = makeFiles(12);
    files[4] = new File(["x"], "bundle.zip");
    pickFiles(container, files);

    expect(
      within(container.querySelector<HTMLElement>("[data-add-files-staged]")!).getByRole("button")
        .textContent,
    ).toBe("Add 12 files to Engineering . 1 ZIP to choose");
  });

  it("shows the server plan's own label for a link and never a count of its own", () => {
    const { container } = render(
      <AddFilesControl canContribute destination={ENGINEERING} uploader={stubUploader()} onUploaded={vi.fn()} />,
    );
    openPanel();

    fireEvent.click(screen.getByRole("button", { name: "Link..." }));

    // The shipped door, mounted only while its source is open, told where to land.
    expect(urlPanelProps).toHaveLength(1);
    expect(urlPanelProps[0]).toMatchObject({ folderId: "folder-12", canContribute: true });
    expect(within(controlRegion()).getByRole("textbox", { name: "Import link" })).toBeTruthy();

    // Nothing of the control's own invents a count while the plan is pending: a
    // link's numbers come from review.members through the operation's label.
    const own = controlRegion().cloneNode(true) as HTMLElement;
    own.querySelectorAll('[data-url-import="true"]').forEach(node => node.remove());
    expect(own.textContent).not.toMatch(/\d/);
    expect(container.querySelector("[data-add-files-staged]")).toBeNull();

    // Closing the source unmounts it, so a stale plan can never be submitted.
    fireEvent.click(screen.getByRole("button", { name: "Link..." }));
    expect(importLinkInput()).toBeNull();
  });
});

describe("AddFilesControl keyboard contract", () => {
  it("sits between the breadcrumbs and the toolbar in the tab order, opens with Enter, closes with Escape and gives focus back to its trigger, and renders no control at all while closed", () => {
    const { container } = render(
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

    // Closed: the trigger is the entry's only tab stop, and no source exists.
    const trigger = within(control).getByRole("button", { name: "Add files" });
    expect(within(control).getAllByRole("button")).toEqual([trigger]);
    expect(screen.queryByRole("button", { name: "File..." })).toBeNull();
    expect(container.querySelectorAll('input[type="file"]')).toHaveLength(0);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");

    // A plain click is what Enter does to a button; the sources appear in place.
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    for (const name of SOURCE_BUTTONS) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    const panel = container.querySelector<HTMLElement>("[data-add-files-panel]")!;
    expect(panel.getAttribute("role")).toBe("group");
    expect(panel.getAttribute("aria-label")).toBe("Add files");
    expect(panel.getAttribute("aria-modal")).toBeNull();
    // Not modal, so there is no focus trap to own and no roving tabindex.
    expect(panel.querySelectorAll('[tabindex="-1"]')).toHaveLength(0);

    fireEvent.keyDown(panel, { key: "Escape" });

    expect(container.querySelector("[data-add-files-panel]")).toBeNull();
    expect(screen.queryByRole("button", { name: "File..." })).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Opening does not move focus, so the first Escape a keyboard user presses
    // lands on the trigger; it must close the panel and keep focus there.
    trigger.focus();
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(container.querySelector("[data-add-files-panel]")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
