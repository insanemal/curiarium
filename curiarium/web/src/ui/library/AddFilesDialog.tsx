import { useEffect, useRef, useState, type ChangeEvent, type ReactElement } from "react";
import { FolderUp, Link2, File as FileIcon, FileArchive } from "lucide-react";

import { entriesFromFileList, type UploadEntry } from "../../lib/uploadTree";
import { isZipFile } from "../../lib/zipUtils";
import UrlImportPanel from "../operations/UrlImportPanel";
import Button from "../primitives/Button";
import Dialog from "../primitives/Dialog";
import type { Uploader } from "../useUpload";
import { disabledWithReason } from "../primitives/disabled";
import { UPLOAD_ACCEPT, ZIP_ACCEPT, applyDirectoryAttributes } from "./uploadInputs";

/** The four doors the design's split button offers. */
export type AddSource = "files" | "folder" | "zip" | "link";

type Staged = { entries: UploadEntry[]; mode: "files" | "zip" };

type Props = {
  /** Which door the trigger asked for; the dialog opens on it. */
  source: AddSource;
  destination: { folderId: string | null; label: string };
  uploader: Uploader;
  canContribute: boolean;
  onClose: () => void;
  onUploaded: () => void;
  onUnauthorized?: () => void;
};

/** The staged row's label: what will be uploaded, said before it happens. */
function stagedLabel(staged: Staged, destinationLabel: string): string {
  if (staged.mode === "zip") return `Add 1 ZIP to ${destinationLabel} — choose files`;
  // The count is upload tasks, which is what the queue will show - a zip's
  // members are chosen later, so they are named, not counted.
  const count = staged.entries.length;
  const zipCount = staged.entries.filter(entry => isZipFile(entry.file.name)).length;
  const base = `Add ${count} ${count === 1 ? "file" : "files"} to ${destinationLabel}`;
  if (zipCount === 0) return base;
  return `${base} — ${zipCount} ${zipCount === 1 ? "ZIP" : "ZIPs"} to choose`;
}

const SOURCES: { id: AddSource; label: string; icon: typeof FileIcon }[] = [
  { id: "files", label: "Files…", icon: FileIcon },
  { id: "folder", label: "Folder…", icon: FolderUp },
  { id: "zip", label: "ZIP…", icon: FileArchive },
  { id: "link", label: "From a link…", icon: Link2 },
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
  onClose,
  onUploaded,
  onUnauthorized,
}: Props): ReactElement | null {
  const [staged, setStaged] = useState<Staged | null>(null);
  const [linkOpen, setLinkOpen] = useState(source === "link");
  const filesRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const zipRef = useRef<HTMLInputElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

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

  function pick(mode: Staged["mode"]) {
    return (event: ChangeEvent<HTMLInputElement>): void => {
      const input = event.currentTarget;
      const entries = entriesFromFileList(input.files || []);
      // Cleared before staging so picking the same file again fires `change`.
      input.value = "";
      if (!entries.length) return;
      setStaged({ entries, mode });
    };
  }

  async function submit(): Promise<void> {
    if (!staged) return;
    await uploader.upload(staged.entries);
    setStaged(null);
    onClose();
  }

  return (
    <Dialog
      labelledBy="add-files-title"
      busy={uploader.busy}
      onClose={onClose}
      rootRef={rootRef}
      head={<h2 id="add-files-title">Add files</h2>}
      bodyClassName="flex flex-col gap-3 text-sm"
      foot={
        <>
          <Button
            variant="secondary"
            onClick={onClose}
            {...disabledWithReason(uploader.busy ? "An upload is already in progress" : null)}
          >
            Cancel
          </Button>
          {/* A primary that cannot act must not look like the page's outcome
              (§6.1), so the empty state is a secondary button that says what is
              missing and the real primary appears only once there is a batch. */}
          {staged ? (
            <Button variant="primary" onClick={() => void submit()} loading={uploader.busy}>
              {stagedLabel(staged, destination.label)}
            </Button>
          ) : (
            <Button
              variant="secondary"
              onClick={() => void submit()}
              {...disabledWithReason("Choose at least one file first")}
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
          onChange={pick("files")}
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
        {SOURCES.map(entry => {
          const Icon = entry.icon;
          return (
            <Button
              key={entry.id}
              variant="secondary"
              aria-pressed={entry.id === "link" ? linkOpen : undefined}
              onClick={() => {
                if (entry.id === "link") {
                  setLinkOpen(current => !current);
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

      {linkOpen && (
        <UrlImportPanel
          canContribute={canContribute}
          folderId={destination.folderId}
          onChanged={onUploaded}
          onUnauthorized={onUnauthorized}
        />
      )}

      {staged && (
        <p data-add-files-staged className="text-xs opacity-80">
          {stagedLabel(staged, destination.label)}
        </p>
      )}
    </Dialog>
  );
}
