import {
  useEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type RefObject,
} from "react";

import OperationPanel from "../operations/OperationPanel";
import Dialog from "../primitives/Dialog";

type Props = {
  /** What the scan walks: `""` is the whole library, anything else is a
   *  library-relative folder. It names the dialog and it is the plan's target. */
  scope: string;
  canContribute: boolean;
  /** The control that opened this dialog, so focus goes back to the exact button
   *  the operator pressed (a detection row and the missing queue both have more
   *  than one door onto this one dialog). */
  opener?: RefObject<HTMLElement | null> | null;
  onClose: () => void;
  /** A submitted run is a change the shell refetches on. */
  onChanged?: () => void;
  onSubmitted?: () => void;
  onUnauthorized?: () => void;
};

/** The dialog's heading: the library's scan names the library, a folder's names
 *  the folder - the same words the confirmation button uses. */
function dialogTitle(scope: string): string {
  return scope === "" ? "Scan the library" : `Scan '${scope}'`;
}

/** How long a submitted POST can refuse Cancel. A POST is bounded by its round
 *  trip; past that the door is the server's 429, which stays readable in this
 *  dialog. The bound exists so a refusal can never leave the operator trapped
 *  behind a disabled Cancel. */
const SUBMIT_BOUND_MS = 2500;

/**
 * The scan's review, in a modal: "What will happen", its one step and every rule
 * the walk leaves files out by, behind a scrim and a Cancel.
 *
 * It exists because the review used to render INSIDE the Library page head's
 * `.page-actions`, a flex row with no width: measured, the head went 46 -> 226 px
 * with one review node in the action row, and the owner saw the header explode.
 * A plan's narration belongs in a surface that can lay it out, and the row behind
 * it is one control again.
 *
 * The panel is the whole body: `OperationPanel` owns the plan read, the review,
 * the ONE confirmation and the progress popup, so this dialog adds a heading and a
 * way out and nothing else - a second confirm button here would be a second
 * approval of one intent.
 *
 * Escape is the Dialog's own and goes nowhere near the submit, so Escape and
 * Cancel both close without writing. The dialog closes itself on `onSubmitted`
 * only: a 429 or any other refusal is a plan/submit FAILURE, not a submission, and
 * its sentence has to stay readable in the dialog that asked for it.
 *
 * Focus starts on Cancel, not on the confirm: the trigger behind the scrim goes
 * `loading` the instant this opens, so a dialog that performed no initial focus
 * could leave the caret on a disabled (or detached) element outside the trap,
 * where neither Escape nor Tab reaches it. Cancel is the safe button - a scan must
 * not be submitted by a stray Enter.
 *
 * While the POST is out, Escape and Cancel are refused rather than closing:
 * `useOperationRun.submit()` is not cancelled by unmount, so dismissing the dialog
 * now would drop the panel before its `onSubmitted` could fire - a scan queued
 * with no `markSubmitted()` and no `onScanChanged()`, and the row would offer the
 * same plan again. The refusal is bounded (see `SUBMIT_BOUND_MS`).
 */
export default function ScanDialog({
  scope,
  canContribute,
  opener,
  onClose,
  onChanged,
  onSubmitted,
  onUnauthorized,
}: Props): ReactElement {
  // The caret's home when the module unmounts: the opener, or whatever held focus
  // at mount. Captured in a lazy initialiser because mount is the last moment the
  // trigger still holds it.
  const [mountFocus] = useState<HTMLElement | null>(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body ? active : null;
  });
  // A cleanup effect, not a close handler: the host may unmount this dialog with
  // the route, and the focus return must survive that too.
  const openerRef = useRef(opener);
  openerRef.current = opener;

  // The panel's one confirmation was pressed and the POST has not answered yet.
  // It is read off the BODY's capture phase, because the panel owns the button
  // and this dialog may not change it.
  const [pending, setPending] = useState(false);

  // The safety valve, self-cancelling: a POST is bounded by its round trip; past
  // that the door is the server's 429, which stays readable in this dialog. It
  // exists so a refusal can never leave the operator trapped behind a disabled
  // Cancel.
  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(() => setPending(false), SUBMIT_BOUND_MS);
    return () => window.clearTimeout(timer);
  }, [pending]);

  useEffect(() => {
    return () => {
      const target = openerRef.current?.current ?? mountFocus;
      if (target !== null && target.isConnected) target.focus();
    };
  }, [mountFocus]);

  function handleSubmitted(): void {
    // The POST answered: the refusal ends with it, and the dialog closes anyway.
    setPending(false);
    // The door's optimistic bit first, so the control behind the dialog never
    // flashes its idle label while the ledger catches up.
    onSubmitted?.();
    onClose();
  }

  /** Capture phase: the panel's confirmation is the panel's, so the press is read
   *  on the way DOWN to it, before the POST starts. */
  function handleSubmitIntent(event: ReactMouseEvent<HTMLDivElement>): void {
    const target = event.target;
    if (target instanceof Element && target.closest("[data-scan-action-button]") !== null) {
      setPending(true);
    }
  }

  return (
    <Dialog
      size="m"
      labelledBy="scan-dialog-title"
      onClose={onClose}
      // A POST in flight: Escape is consumed and ignored rather than closing over
      // a request that outlives this dialog.
      busy={pending}
      head={<h2 id="scan-dialog-title">{dialogTitle(scope)}</h2>}
      foot={
        <button
          type="button"
          className="btn btn-secondary"
          onClick={onClose}
          disabled={pending}
          autoFocus
        >
          Cancel
        </button>
      }
    >
      <div
        className="flex flex-col gap-3 text-sm"
        data-scan-confirm
        onClickCapture={handleSubmitIntent}
      >
        <OperationPanel
          variant="always"
          workflow="library-scan"
          target={scope}
          canContribute={canContribute}
          dataPrefix="scan"
          onChanged={onChanged}
          onSubmitted={handleSubmitted}
          onUnauthorized={onUnauthorized}
        />
      </div>
    </Dialog>
  );
}
