// One storage-scan action, one wording, four surfaces: the Library toolbar,
// the missing queue's panel, that queue's empty state and an unresolved
// detection row. The `data-scan-surface` attribute is test-only metadata, not
// styling.
//
// The door is the shared operation surface now: `library-scan` is a workflow like
// any other, so a press asks for a plan, the plan is REVIEWED (its steps and the
// reasons files are left out), and the confirm queues the one operation. Nothing
// here starts a scan directly and no client-side poller is armed - the shell
// follows the queued row through the active-work chip.

import { type LibraryScanStatus } from "../../lib/api/settings";
import OperationPanel from "../operations/OperationPanel";
import type { LibraryScanState } from "./useLibraryScan";

/** Where a mount lives, so a test can tell the surfaces apart. Test-only
 *  metadata: no styling and no behaviour reads it. There is no `header` surface
 *  any more: the shell's page header is gone, and the one library-wide mount is
 *  the Library toolbar, beside Add files. */
type ScanSurface = "library-toolbar" | "panel" | "empty" | "detail";

type Props = {
  state: LibraryScanState;
  /** `contributor` and above: the `library-scan` workflow is CONTRIBUTE. The
   *  status line and the error line are reads and stay visible to a viewer - the
   *  error line is also how a refusal's sentence, a 429 cooldown included,
   *  reaches the operator. */
  canContribute: boolean;
  surface: ScanSurface;
  /**
   * What the scan walks: "" is the whole library, anything else is a
   * library-relative folder. The Library toolbar and the missing queue's
   * surfaces name no scope because they are library-wide entries; a detection
   * row passes its own folder key so the plan names what it will walk.
   */
  scope?: string;
  /**
   * Whether this surface states the last scan's own counters and what it
   * walked. The missing queue's panel passes `false`: its header already folds
   * both into one sentence, and a line that says the scope and the last scan a
   * second time is the same fact printed three ways. The error line is NOT
   * this flag's: a refusal's sentence must still reach the operator.
   */
  showStatus?: boolean;
  /**
   * Whether a run that FINISHES narrates the finish here. True by default, so a
   * surface that owns its own narration keeps the popup a finished scan leaves
   * behind; a host whose title row states the finish itself passes `false`, and
   * the popup steps aside rather than printing the same news twice.
   *
   * Done only: a failed or cancelled scan keeps its popup and its sentence
   * whatever this says, because a refusal is the one line the operator must never
   * have to hunt for.
   */
  inlineDone?: boolean;
  /**
   * The trigger's own weight in a title row: a secondary trigger is a queue
   * whose primary action is a row, not the scan. The Library toolbar keeps the
   * primary look it has always had.
   */
  triggerVariant?: "primary" | "secondary";
  /** The shell's one change signal, so a submitted scan is adopted by the
   *  active-work chip without a second poller. */
  onChanged?: () => void;
  onUnauthorized?: () => void;
};

/** What the last scan reported, in one line; the action never invents a number. */
function scanLine(scan: LibraryScanStatus): string {
  if (scan.running) return "Scan in progress";
  return `Last scan: ${scan.registered} new, ${scan.known} known, ${scan.missing} missing, ${scan.failed} failed`;
}

/** What the last scan covered. `null` while a run holds the slot or before one
 *  has recorded its finish: an unfinished run has not checked anything yet, so
 *  it may not claim coverage. `""` is the whole library.
 *
 * "Checked", not "walked": the operator asked for a scan and can see the files
 * it checked; the traversal is how the server does it. */
function scanScopeLine(scan: LibraryScanStatus): string | null {
  if (scan.running || scan.finished_at == null) return null;
  return scan.scope ? `Checked: ${scan.scope}` : "Checked: the whole library";
}

/** Whether this surface has anything to say: either the role may scan or there
 *  is a read to report - the status line (when `showStatus`) or the error line,
 *  which no flag removes. Exported so a host can gate its own row instead of
 *  mounting one around an empty action. */
export function hasScanSurface(
  state: LibraryScanState,
  canContribute: boolean,
  showStatus = true,
): boolean {
  return canContribute || (showStatus && state.scan !== null) || (state.error ?? null) !== null;
}

/** The trigger's own words, per surface. The Library toolbar is the library-wide
 *  entry point, so it names the library; a detection row walks its own folder,
 *  so it says so; the queue's panel surfaces keep the storage-folder wording. */
function triggerLabel(surface: ScanSurface, running: boolean): string {
  if (running) return "Scanning...";
  if (surface === "library-toolbar") return "Scan library";
  if (surface === "detail") return "Scan this folder";
  return "Rescan storage folder";
}

export default function ScanStorageAction({
  state,
  canContribute,
  surface,
  scope = "",
  showStatus = true,
  inlineDone = true,
  triggerVariant = "primary",
  onChanged,
  onUnauthorized,
}: Props) {
  const { scan } = state;
  const error = state.error ?? null;
  const coverage = scan ? scanScopeLine(scan) : null;

  // Nothing to say: no control for this role and no read to report.
  if (!hasScanSurface(state, canContribute, showStatus)) return null;

  return (
    <div className="flex items-center gap-3 flex-wrap" data-scan-surface={surface}>
      {canContribute && (
        <OperationPanel
          workflow="library-scan"
          target={scope}
          canContribute={canContribute}
          variant="trigger"
          triggerLabel={triggerLabel(surface, Boolean(scan?.running))}
          triggerVariant={triggerVariant}
          dataPrefix="scan"
          inlineDone={inlineDone}
          // A walk already holds the slot, so the door refuses rather than
          // queueing a second one the server would only refuse. That is a BUSY
          // state, not a precondition: the door keeps its label and turns the
          // spinner on.
          loading={Boolean(scan?.running)}
          onChanged={onChanged}
          onSubmitted={onChanged}
          onUnauthorized={onUnauthorized}
        />
      )}
      {showStatus && scan && <span className="text-xs opacity-80">{scanLine(scan)}</span>}
      {showStatus && scan && coverage && (
        <span className="text-xs opacity-80" data-scan-scope>
          {coverage}
        </span>
      )}
      {error && <span className="text-xs text-danger">{error}</span>}
    </div>
  );
}
