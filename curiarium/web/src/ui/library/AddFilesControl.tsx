import { ChevronDown } from "lucide-react";
import { useRef, useState, type ReactElement } from "react";

import Button from "../primitives/Button";
import { Menu } from "../primitives/Menu";
import type { Uploader } from "../useUpload";
import AddFilesDialog, { type AddSource } from "./AddFilesDialog";

type Props = {
  /** Contribute capability: every source here writes. A viewer gets nothing at
   *  all - not even the wrapper - so the header keeps its layout. */
  canContribute: boolean;
  /** Where a pick lands, and what the label calls it. */
  destination: { folderId: string | null; label: string };
  /** The grid's single uploader: this entry shares its queue and its prompt. */
  uploader: Uploader;
  onUploaded: () => void;
  onUnauthorized?: () => void;
};

const SOURCES: { id: AddSource; label: string }[] = [
  { id: "files", label: "Files…" },
  { id: "folder", label: "Folder…" },
  { id: "zip", label: "ZIP…" },
  { id: "link", label: "From a link…" },
];

/**
 * The Library's one "Add files" entry, as the design's split button: the primary
 * half opens the dialog on Files, the chevron half opens a menu of the other
 * three sources.
 *
 * The entry it replaces was a single trigger over an in-place panel. Two things
 * were wrong with that: the panel pushed the grid down while the operator was
 * choosing, and it offered all four sources as same-rank buttons under every
 * page, so the common case (pick files) had the same weight as the rare one.
 * The split button states the common case and hides the rest behind one
 * disclosure that keeps its own accessible name ("More ways to add").
 *
 * The dialog is modal and focus-trapped, so this entry holds the trigger's focus
 * and gives it back: Escape inside the dialog closes it and returns the operator
 * to the control they opened it with, which is where they were.
 */
export default function AddFilesControl({
  canContribute,
  destination,
  uploader,
  onUploaded,
  onUnauthorized,
}: Props): ReactElement | null {
  const [source, setSource] = useState<AddSource | null>(null);
  const primaryRef = useRef<HTMLButtonElement | null>(null);

  if (!canContribute) return null;

  const close = (): void => {
    setSource(null);
    // The dialog has already unmounted its own focus trap by the time this runs,
    // so the return is a plain focus and cannot be undone by a later wrap.
    primaryRef.current?.focus({ preventScroll: true });
  };

  return (
    <div data-add-files className="split">
      {/* `Button` renders no ref, so the wrapper keeps the node the return needs. */}
      <span
        ref={element => {
          primaryRef.current = element?.querySelector("button") ?? null;
        }}
      >
        <Button variant="primary" onClick={() => setSource("files")}>
          Add files
        </Button>
      </span>
      <Menu
        label="More ways to add"
        triggerClassName="btn btn-primary"
        panelClassName="pl-0"
        // The panel is in flow inside `.split`, under the buttons, so it opens
        // downward and its entry animation slides down from the trigger.
        side="below"
        triggerContent={<ChevronDown aria-hidden="true" />}
      >
        {SOURCES.map(entry => (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => setSource(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </Menu>
      {source && (
        <AddFilesDialog
          source={source}
          destination={destination}
          uploader={uploader}
          canContribute={canContribute}
          onClose={close}
          onUploaded={onUploaded}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}
