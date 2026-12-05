import { useEffect, useRef, useState, type ChangeEvent, type ReactElement } from "react";
import { FolderUp, Layers3, Link2, File as FileIcon, FileArchive } from "lucide-react";

import { entriesFromFileList, type UploadEntry } from "../../lib/uploadTree";
import { isZipFile } from "../../lib/zipUtils";
// The domain module, not the `../../lib/api` barrel: App's tests replace the
// barrel with a fixed object, so a new named import from it would throw.
import { createFolder } from "../../lib/api/folders";
import UrlImportPanel from "../operations/UrlImportPanel";
import Button from "../primitives/Button";
import Dialog from "../primitives/Dialog";
import type { Uploader } from "../useUpload";
import { disabledWithReason } from "../primitives/disabled";
import type { AddDestination } from "./addDestination";
import LibraryPickerPanel from "./LibraryPickerPanel";
import {
  SCAN_EXTS,
  UPLOAD_ACCEPT,
  ZIP_ACCEPT,
  applyDirectoryAttributes,
  findRootSegment,
  prepareScanEntries,
} from "./uploadInputs";

/**
 * The doors the one dialog offers.
 *
 * `library` is the fifth, and it is offered only for a PROJECT destination: the
 * design's IA is that a file reaches a project either as bytes (the four upload
 * doors) or as an existing library file (membership). It is the same dialog, not
 * a second one, because F15/F19 are about how many doors say "Add files", not
 * about how many ways there are to pick.
 */
export type AddSource = "files" | "folder" | "zip" | "link" | "library";

type Staged =
  | { mode: "files" | "zip"; entries: UploadEntry[] }
  | { mode: "folder"; raw: UploadEntry[]; root: string; stripRoot: boolean };

/** A project destination's library source: what the panel needs and where the
 *  tick set goes when it is submitted. */
export type LibrarySource = {
  projectId: string;
  projectName: string;
  /** Every id the project already holds, shown ticked and disabled. */
  memberIds: ReadonlySet<string>;
  /** Adds membership. Rejects on failure; the dialog reports the sentence. */
  onAdd: (assetIds: string[]) => Promise<void>;
};

type Props = {
  /** Which door the trigger asked for; the dialog opens on it. */
  source: AddSource;
  destination: AddDestination;
  uploader: Uploader;
  canContribute: boolean;
  /** Set for a project destination: enables the "From the library…" door. */
  library?: LibrarySource | null;
  onClose: () => void;
  onUploaded: () => void;
  onUnauthorized?: () => void;
};

/** The staged row's label: what will be uploaded, said before it happens. */
function stagedLabel(staged: Staged, destination: AddDestination): string {
  if (staged.mode === "zip") {
    return `Add 1 ZIP to ${destination.label} — choose files`;
  }
  if (staged.mode === "folder") {
    // A folder's files land inside the folder it becomes, unless the operator
    // asked to skip that top-level name.
    const { entries } = prepareScanEntries(staged.raw, staged.root, true);
    const count = entries.length;
    const target = staged.stripRoot || !staged.root ? destination.label : staged.root;
    return `Add ${count} ${count === 1 ? "file" : "files"} to ${target}`;
  }
  // The count is upload tasks, which is what the queue will show - a zip's
  // members are chosen later, so they are named, not counted.
  const count = staged.entries.length;
  const zipCount = staged.entries.filter(entry => isZipFile(entry.file.name)).length;
  const base = `Add ${count} ${count === 1 ? "file" : "files"} to ${destination.label}`;
  if (zipCount === 0) return base;
  return `${base} — ${zipCount} ${zipCount === 1 ? "ZIP" : "ZIPs"} to choose`;
}

const SOURCES: { id: AddSource; label: string; icon: typeof FileIcon }[] = [
  { id: "files", label: "Files…", icon: FileIcon },
  { id: "folder", label: "Folder…", icon: FolderUp },
  { id: "zip", label: "ZIP…", icon: FileArchive },
  { id: "link", label: "From a link…", icon: Link2 },
  { id: "library", label: "From the library…", icon: Layers3 },
];

/**
 * The Library's "Add files" dialog: four sources, one focus-trapped surface.
 *
 * It replaces an in-place panel that expanded under the trigger and pushed the
 * whole grid down while the operator was deciding - and that had no focus trap,
 * so Tab walked straight out of it into the cards behind. A dialog is modal
 * because the decision is ("which bytes, from where"), and nothing behind it is
 * relevant until it is made.
 *
 * Picking STILL stages. Nothing is transferred until the operator presses the row
 * that names the batch and where it lands, so a mis-click costs a selection and
 * not an upload. Every source routes through the grid's own `useUpload`
 * instance, which owns the queue and the zip prompt; the link door is the
 * existing `UrlImportPanel`.
 */
export default function AddFilesDialog({
  source,
  destination,
  uploader,
  canContribute,
  library = null,
  onClose,
  onUploaded,
  onUnauthorized,
}: Props): ReactElement | null {
  const [staged, setStaged] = useState<Staged | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [linkOpen, setLinkOpen] = useState(source === "link");
  const [libraryOpen, setLibraryOpen] = useState(source === "library" && library !== null);
  const [librarySelected, setLibrarySelected] = useState<string[]>([]);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const filesRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const zipRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // The library door exists only where there is a project to join.
  const sources = library === null ? SOURCES.filter(entry => entry.id !== "library") : SOURCES;
  // The top-level-folder rule is a LIBRARY rule: a project destination keeps
  // today's plain directory staging.
  const folderScan = destination.project == null;
  const busy = uploader.busy || libraryBusy || folderBusy;

  // The folder input only exists while this dialog is mounted, so the directory
  // attributes are applied each time it does.
  useEffect(() => {
    applyDirectoryAttributes(folderRef.current);
  }, []);

  // A modal owns the first thing the operator can act on. `Dialog` traps Tab but
  // deliberately does not choose an initial focus: that is the subject's, not the
  // surface's. The dialog's own root is the safest place to find it, because the
  // four source buttons are not the only controls a busy footer can add.
  useEffect(() => {
    rootRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, []);

  // The door the trigger asked for, opened for them: "ZIP…" that landed on a
  // dialog the operator then has to click again would be a wasted press.
  useEffect(() => {
    if (source === "zip") zipRef.current?.click();
    if (source === "folder") folderRef.current?.click();
    if (source === "files") filesRef.current?.click();
  }, [source]);

  if (!canContribute) return null;

  function pick(mode: "files" | "zip") {
    return (event: ChangeEvent<HTMLInputElement>): void => {
      const input = event.currentTarget;
      const entries = entriesFromFileList(input.files || []);
      // Cleared before staging so picking the same file again fires `change`.
      input.value = "";
      if (!entries.length) return;
      setStaged({ entries, mode });
    };
  }

  /**
   * The Folder… door for a LIBRARY destination. The pick only STAGES: the
   * directory's name is remembered as the top-level folder it will become, and
   * nothing is created or transferred until the row naming the batch is pressed.
   */
  function pickFolder(event: ChangeEvent<HTMLInputElement>): void {
    const input = event.currentTarget;
    const all = entriesFromFileList(input.files || []);
    input.value = "";
    if (!all.length) return;
    const root = findRootSegment(all);
    const { entries: supported } = prepareScanEntries(all, root, false);
    if (!supported.length) {
      setStaged(null);
      setFolderError("No supported files in that folder.");
      return;
    }
    setFolderError(null);
    setStaged({ mode: "folder", raw: all, root, stripRoot: false });
  }

  async function submit(): Promise<void> {
    if (!staged) return;
    if (staged.mode === "folder") {
      const { entries } = prepareScanEntries(staged.raw, staged.root, true);
      setFolderBusy(true);
      setFolderError(null);
      try {
        let folderId = destination.folderId;
        // Its name becomes a TOP-LEVEL library folder: create it at the root and
        // put the tree (root segment stripped, subfolders kept) inside it.
        if (!staged.stripRoot && staged.root) {
          const created = await createFolder(staged.root, [], undefined);
          folderId = (created as { id: string }).id;
        }
        await uploader.upload(entries, { folderId });
        setStaged(null);
        onClose();
      } catch (err) {
        setFolderError(
          err instanceof Error && err.message.trim() ? err.message : "Could not start the upload.",
        );
      } finally {
        setFolderBusy(false);
      }
      return;
    }
    await uploader.upload(staged.entries);
    setStaged(null);
    onClose();
  }

  /** The library door's submit: membership, not bytes. */
  async function submitLibrary(): Promise<void> {
    if (library === null || librarySelected.length === 0 || libraryBusy) return;
    setLibraryBusy(true);
    setLibraryError(null);
    try {
      await library.onAdd(librarySelected);
      setLibrarySelected([]);
      onUploaded();
      onClose();
    } catch (err) {
      setLibraryError(
        err instanceof Error && err.message ? err.message : "Failed to add the files.",
      );
    } finally {
      setLibraryBusy(false);
    }
  }

  return (
    <Dialog
      labelledBy="add-files-title"
      busy={busy}
      onClose={onClose}
      rootRef={rootRef}
      head={<h2 id="add-files-title">Add files</h2>}
      bodyClassName="flex flex-col gap-3 text-sm"
      foot={
        <>
          <Button
            variant="secondary"
            onClick={onClose}
            {...disabledWithReason(busy ? "An upload is already in progress" : null)}
          >
            Cancel
          </Button>
          {/* A primary that cannot act must not look like the page's outcome
              (§6.1), so the empty state is a secondary button that says what is
              missing and the real primary appears only once there is a batch. */}
          {libraryOpen && library !== null ? (
            librarySelected.length > 0 ? (
              <Button variant="primary" onClick={() => void submitLibrary()} loading={libraryBusy}>
                {libraryBusy
                  ? "Adding…"
                  : `Add ${librarySelected.length} ${librarySelected.length === 1 ? "file" : "files"}`}
              </Button>
            ) : (
              <Button
                variant="secondary"
                onClick={() => void submitLibrary()}
                {...disabledWithReason("Choose at least one file first")}
              >
                Choose files
              </Button>
            )
          ) : staged ? (
            <Button variant="primary" onClick={() => void submit()} loading={busy}>
              {stagedLabel(staged, destination)}
            </Button>
          ) : (
            <Button
              variant="secondary"
              onClick={() => void submit()}
              {...disabledWithReason(
                folderScan
                  ? "Choose a folder or at least one file first"
                  : "Choose at least one file first",
              )}
            >
              Choose files
            </Button>
          )}
        </>
      }
    >
      <p className="opacity-80" data-add-files-destination>
        Adding to <strong>{destination.label}</strong>.
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={filesRef}
          type="file"
          multiple
          accept={UPLOAD_ACCEPT}
          onChange={pick("files")}
          className="hidden"
          // Opened with a programmatic `.click()`, which does not need a tab
          // stop: a `display:none` file input that stayed in the Tab ring let
          // Shift+Tab walk out of this `aria-modal` dialog and Tab from the last
          // control call `.focus()` on a non-focusable input.
          tabIndex={-1}
        />
        <input
          ref={folderRef}
          type="file"
          multiple
          onChange={folderScan ? pickFolder : pick("files")}
          className="hidden"
          tabIndex={-1}
        />
        <input
          ref={zipRef}
          type="file"
          accept={ZIP_ACCEPT}
          onChange={pick("zip")}
          className="hidden"
          tabIndex={-1}
        />
        {sources.map(entry => {
          const Icon = entry.icon;
          return (
            <Button
              key={entry.id}
              variant="secondary"
              aria-pressed={
                entry.id === "link"
                  ? linkOpen
                  : entry.id === "library"
                    ? libraryOpen
                    : undefined
              }
              onClick={() => {
                if (entry.id === "link") {
                  setLinkOpen(current => !current);
                  return;
                }
                if (entry.id === "library") {
                  setLibraryOpen(current => !current);
                  return;
                }
                const input =
                  entry.id === "files" ? filesRef : entry.id === "folder" ? folderRef : zipRef;
                input.current?.click();
              }}
            >
              <Icon aria-hidden="true" />
              {entry.label}
            </Button>
          );
        })}
      </div>

      {libraryOpen && library !== null && (
        <LibraryPickerPanel
          projectId={library.projectId}
          memberIds={library.memberIds}
          selected={librarySelected}
          onSelectedChange={setLibrarySelected}
          onUnauthorized={onUnauthorized}
          busy={libraryBusy}
        />
      )}

      {libraryError !== null && (
        <p role="alert" className="text-danger" data-library-error>
          {libraryError}
        </p>
      )}

      {linkOpen && (
        <UrlImportPanel
          canContribute={canContribute}
          folderId={destination.folderId}
          onChanged={onUploaded}
          onUnauthorized={onUnauthorized}
        />
      )}

      {folderScan && (source === "folder" || staged?.mode === "folder") && (
        <p className="text-xs opacity-70" data-folder-scan-hint>
          The folder name becomes a top-level folder; subfolders stay nested. Supported:{" "}
          {SCAN_EXTS.join(", ")}.
        </p>
      )}

      {folderScan && staged?.mode === "folder" && staged.root && (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={staged.stripRoot}
            className="w-4 h-4"
            onChange={event =>
              setStaged(current =>
                current?.mode === "folder"
                  ? { ...current, stripRoot: event.target.checked }
                  : current,
              )
            }
          />
          <span>Skip the top-level folder name</span>
        </label>
      )}

      {folderError !== null && (
        <p role="alert" className="text-danger" data-folder-error>
          {folderError}
        </p>
      )}

      {staged && (
        <p data-add-files-staged className="text-xs opacity-80">
          {stagedLabel(staged, destination)}
        </p>
      )}
    </Dialog>
  );
}
