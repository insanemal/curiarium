import {
  useEffect,
  useId,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import { entriesFromFileList, type UploadEntry } from "../../lib/uploadTree";
import { isZipFile } from "../../lib/zipUtils";
import UrlImportPanel from "../operations/UrlImportPanel";
import type { Uploader } from "../useUpload";
import { UPLOAD_ACCEPT, ZIP_ACCEPT, applyDirectoryAttributes } from "./uploadInputs";

type Props = {
  /** Contribute capability: every source here writes. A viewer gets nothing at
   *  all - not even the wrapper - so the grid keeps its layout. */
  canContribute: boolean;
  /** Where a pick lands, and what the label calls it. */
  destination: { folderId: string | null; label: string };
  /** The grid's single uploader: this entry shares its queue and its prompt. */
  uploader: Uploader;
  onUploaded: () => void;
  onUnauthorized?: () => void;
};

/** One staged pick. `mode` only decides the label: a ZIP's members are chosen
 *  later, in the prompt the uploader already owns. */
type Staged = { entries: UploadEntry[]; mode: "files" | "zip" };

const FOCUS_VISIBLE =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
const BUTTON_SECONDARY = `rounded-md border border-panel-strong px-3 py-2 text-sm hover:bg-panel-soft disabled:opacity-60 ${FOCUS_VISIBLE}`;
const BUTTON_ACTION = `rounded-md bg-accent px-3 py-2 text-sm hover:bg-accent-strong disabled:opacity-60 ${FOCUS_VISIBLE}`;

/** The staged row's label: what will be uploaded, said before it happens. */
function stagedLabel(staged: Staged, destinationLabel: string): string {
  if (staged.mode === "zip") return `Add 1 ZIP to ${destinationLabel} . choose files`;
  // The count is upload tasks, which is what the queue will show - a zip's
  // members are chosen later, so they are named, not counted.
  const count = staged.entries.length;
  const zipCount = staged.entries.filter(entry => isZipFile(entry.file.name)).length;
  const base = `Add ${count} ${count === 1 ? "file" : "files"} to ${destinationLabel}`;
  if (zipCount === 0) return base;
  return `${base} . ${zipCount} ${zipCount === 1 ? "ZIP" : "ZIPs"} to choose`;
}

/**
 * The Library's one "Add files" entry: a single trigger, and an in-place,
 * non-modal panel of sources under it.
 *
 * Picking STAGES. Nothing is transferred until the operator presses the row
 * that names the batch and where it lands, so a mis-click costs a selection and
 * not an upload. Every source routes through the grid's own `useUpload`
 * instance, which owns the queue and the zip prompt; the URL import door is the
 * existing `UrlImportPanel`, mounted only while its source is open.
 *
 * It is not a menu: the panel has no focus trap and no roving tabindex (it is
 * not modal), Escape closes it and returns focus to the trigger, and while it
 * is closed the trigger is the entry's only tab stop.
 */
export default function AddFilesControl({
  canContribute,
  destination,
  uploader,
  onUploaded,
  onUnauthorized,
}: Props): ReactElement | null {
  const [open, setOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [staged, setStaged] = useState<Staged | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const filesRef = useRef<HTMLInputElement | null>(null);
  const folderRef = useRef<HTMLInputElement | null>(null);
  const zipRef = useRef<HTMLInputElement | null>(null);
  const panelId = useId();

  // The folder picker is only in the DOM while the panel is open, so the
  // attributes are applied each time it mounts.
  useEffect(() => {
    applyDirectoryAttributes(folderRef.current);
  }, [open]);

  // Every hook runs before the viewer gate, so the hook order never changes.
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

  function close(): void {
    setOpen(false);
    setLinkOpen(false);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    // Only an open panel consumes Escape: focus may still be on the trigger
    // (opening does not move it), so the handler sits on the wrapper, not on
    // the panel. A closed control lets the key through to whatever owns it.
    if (event.key !== "Escape" || !open) return;
    // The shell's global keys (and the drawer) must not also act on this press.
    event.stopPropagation();
    close();
    triggerRef.current?.focus();
  }

  async function submit(): Promise<void> {
    if (!staged) return;
    await uploader.upload(staged.entries);
    setStaged(null);
  }

  return (
    <div data-add-files className="flex flex-col gap-2" onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => (open ? close() : setOpen(true))}
        className={BUTTON_SECONDARY}
      >
        Add files
      </button>
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label="Add files"
          data-add-files-panel
          className="flex flex-col gap-2 rounded-lg border border-panel-strong bg-panel-soft p-3"
        >
          <p data-add-files-destination className="text-sm opacity-80">
            {`Add to: ${destination.label}`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={filesRef}
              type="file"
              multiple
              accept={UPLOAD_ACCEPT}
              onChange={pick("files")}
              className="hidden"
            />
            <input
              ref={folderRef}
              type="file"
              multiple
              onChange={pick("files")}
              className="hidden"
            />
            <input
              ref={zipRef}
              type="file"
              accept={ZIP_ACCEPT}
              onChange={pick("zip")}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => filesRef.current?.click()}
              className={BUTTON_SECONDARY}
            >
              File...
            </button>
            <button
              type="button"
              onClick={() => folderRef.current?.click()}
              className={BUTTON_SECONDARY}
            >
              Folder...
            </button>
            <button
              type="button"
              onClick={() => zipRef.current?.click()}
              className={BUTTON_SECONDARY}
            >
              ZIP...
            </button>
            <button
              type="button"
              aria-expanded={linkOpen}
              onClick={() => setLinkOpen(current => !current)}
              className={BUTTON_SECONDARY}
            >
              Link...
            </button>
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
            <div data-add-files-staged className="text-sm">
              <button
                type="button"
                disabled={uploader.busy}
                onClick={() => void submit()}
                className={BUTTON_ACTION}
              >
                {stagedLabel(staged, destination.label)}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
