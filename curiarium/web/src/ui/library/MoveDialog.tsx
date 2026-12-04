import { useEffect, useRef, useState } from "react";

import type { Folder } from "../../lib/api";
import Dialog from "../primitives/Dialog";
import FolderPicker from "../FolderPicker";

type Props = {
  folders: readonly Folder[];
  count: number;
  busy: boolean;
  /** The dialog's own heading. Defaults to the bulk wording ("Move 2 selected
   *  files"); the asset page moves exactly one row and nothing is selected. */
  headline?: string;
  onCancel: () => void;
  onConfirm: (folderId: string | null) => void;
};

/**
 * "Move 3 files to…", as a dialog.
 *
 * The selection bar used to carry an inline folder picker and a Move button, so
 * the bar held a form: a tree that opened under the buttons, a target that could
 * be set and forgotten, and a control whose meaning changed with the picker's
 * own state. The design moves the picker here, behind one verb, where the
 * target is chosen and confirmed in the same act and the bar is only ever a row
 * of verbs.
 *
 * It reuses the shipping `FolderPicker` rather than a flat dropdown: the
 * library is 805 folders deep, and a flat one was the reason the picker was
 * built (`FolderPicker.test.tsx` is the ratchet that keeps it that way).
 */
export default function MoveDialog({ folders, count, busy, headline, onCancel, onConfirm }: Props) {
  const [target, setTarget] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  // A modal owns the first thing the operator can act on: `Dialog` traps Tab but
  // deliberately does not choose an initial focus, and this dialog is opened
  // from a title-row menu whose own close returns focus to its trigger. Measured
  // on the asset page before this effect: focus stayed on the `⋯` button, so
  // Escape never reached the scrim and Tab walked into the page behind. The
  // picker's trigger is the subject here, so it takes the focus.
  useEffect(() => {
    rootRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  }, []);

  return (
    <Dialog
      labelledBy="move-dialog-title"
      rootRef={rootRef}
      busy={busy}
      onClose={onCancel}
      head={
        <h2 id="move-dialog-title">
          {headline ?? `Move ${count} selected file${count === 1 ? "" : "s"}`}
        </h2>
      }
      bodyClassName="flex flex-col gap-3 text-sm"
      foot={
        <>
          <button
            type="button"
            className="px-3 py-2 rounded-md border border-panel-strong text-sm disabled:opacity-60"
            onClick={onCancel}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            type="button"
            className="rounded-md bg-accent px-3 py-2 text-sm disabled:opacity-60"
            onClick={() => onConfirm(target)}
            disabled={busy}
          >
            {busy ? "Moving…" : "Move here"}
          </button>
        </>
      }
    >
      <FolderPicker
        id="move-target"
        label="Target folder"
        folders={folders}
        value={target}
        onChange={setTarget}
        rootLabel="Unassigned (top level)"
        disabled={busy}
      />
      <p className="text-xs opacity-80">
        {target === null
          ? "The files will be moved out of every folder, to the library root."
          : "The files will be moved into the folder named above."}
      </p>
    </Dialog>
  );
}
