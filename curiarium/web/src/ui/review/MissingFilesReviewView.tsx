import { useRef, useState, type RefObject } from "react";

import type { LibraryScanStatus } from "../../lib/api/settings";
import type { MissingScanOutcome } from "../asset-grid/assetGridMeta";
import LibraryScanFailures from "./LibraryScanFailures";
import MissingTable from "./MissingTable";
import ReviewQueueView from "./ReviewQueueView";
import ScanDialog from "./ScanDialog";
import ScanStorageAction from "./ScanStorageAction";
import { describeQueueCount } from "./useReviewCounts";
import { scanOutcome, type LibraryScanState } from "./useLibraryScan";
import { useScanDoor } from "./useScanDoor";

type Props = {
  state: LibraryScanState;
  /** `contributor` and above: the rescan is the `library-scan` workflow at
   *  CONTRIBUTE, so a viewer gets no button while a contributor does. */
  canContribute: boolean;
  canDelete: boolean;
  /** App's `counts?.missing`: `null` until the whole-library counts land. */
  missingCount: number | null;
  assetsVersion: number;
  foldersVersion?: number;
  onRefresh: () => void;
  onAssetsFiled: () => void;
  /**
   * The shell's one change signal. Both doors in the queue (the header action
   * and the empty state) hand it to the shared scan action, so a submitted scan
   * is adopted by the active-work chip from any view.
   */
  onScanChanged?: () => void;
  /** App's `handleFoldersChanged`: a row's settled Re-scan creates folders, so
   *  the sidebar tree must refetch. */
  onFoldersChanged: () => void;
  onUnauthorized?: () => void;
  scrollElementRef?: RefObject<HTMLElement | null>;
};

/** The finish time of a completed scan, in the header's local wall-clock form. */
function scanWhen(scan: LibraryScanStatus | null): string | null {
  if (!scan || scan.finished_at == null) return null;
  return new Date(scan.finished_at * 1000).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * What the last completed scan counted, in the header's own grammar. A run with
 * no recorded finish counted nothing it can claim, so it contributes no
 * counters - an unfinished walk is not evidence about the disk.
 */
function scanCounters(scan: LibraryScanStatus | null): string | null {
  if (!scan || scan.finished_at == null) return null;
  return `${scan.registered} new · ${scan.known} known · ${scan.missing} missing · ${scan.failed} failed`;
}

/**
 * What the header may claim, per scan outcome. Only a whole-library run that
 * finished with no failures may claim completeness, so a folder-scoped run
 * names the folder it walked and says what that leaves out. A run without a
 * finish time is `unknown`, so no coverage claim is made for it.
 *
 * The counters are folded in here rather than printed beside the header: one
 * sentence states the scan once, and the scope of it once. An unfinished run
 * contributes no counters, so the middle segment is absent rather than empty.
 */
function scanLabel(scan: LibraryScanStatus | null, outcome: MissingScanOutcome): string {
  // A completed outcome always has a finish time (`scanOutcome` guarantees it);
  // the fallback only keeps the type honest without ever being reached.
  const when = scanWhen(scan) ?? "at an unknown time";
  const counters = scanCounters(scan);
  const counted = counters === null ? "" : `${counters} · `;
  switch (outcome) {
    // "Checked" is the operator's word for what a scan did; the walk is the
    // implementation's word for how, and the header states the result only.
    case "clean":
      return `Last scan ${when} · ${counted}checked the whole library; every check passed`;
    case "failed":
      return `Last scan ${when} · ${counted}checked ${scan?.scope || "the whole library"} but could not check every file`;
    case "partial":
      return `Last scan ${when} · ${counted}checked ${scan?.scope || "one folder"}; files outside it were not checked`;
    case "unknown":
      return "No completed scan is known for this session";
  }
}

/**
 * The Missing files queue: the scan surface plus the flagged rows as a real
 * table.
 *
 * The queue is a READ surface with two repairs per row. Re-scan and Forget come
 * from the shared action hook, so this view and the Library cannot drift; the
 * scan itself is the one `library-scan` operation, offered twice (the header
 * action and the empty-state action) through `ScanStorageAction`.
 *
 * Both doors share ONE `useScanDoor` and ONE `ScanDialog`: two doors onto two
 * dialogs would be two plans over one intent, and two doors onto two doors would
 * be two `listOperations` reads of the same ledger. The dialog is mounted AFTER
 * the table, never in the header's action slot - that slot is a flex row with no
 * width, and a plan's narration inside it measured the queue head 226 px tall
 * (Mf-6olg).
 *
 * The header says what the scan knows rather than when a fetch finished: the
 * table cannot report its own settle, and only a finished, failure-free,
 * whole-library run may read as an all-clear. A row's Re-scan reports its
 * statuses through `state.adopt`, so the header and the empty state follow the
 * scan that produced the rows.
 */
export default function MissingFilesReviewView({
  state,
  canContribute,
  canDelete,
  missingCount,
  assetsVersion,
  foldersVersion,
  onRefresh,
  onAssetsFiled,
  onScanChanged,
  onFoldersChanged,
  onUnauthorized,
  scrollElementRef,
}: Props) {
  const missingScan = scanOutcome(state.scan);
  const door = useScanDoor({ state, canContribute, scope: "", onUnauthorized });
  const [open, setOpen] = useState(false);
  // Two openers and the one that actually opened the dialog: focus must go back
  // to the control the operator pressed, not to a door they never touched.
  const panelTriggerRef = useRef<HTMLButtonElement | null>(null);
  const emptyTriggerRef = useRef<HTMLButtonElement | null>(null);
  const openerRef = useRef<HTMLButtonElement | null>(null);

  function openDialog(trigger: RefObject<HTMLButtonElement | null>): void {
    openerRef.current = trigger.current;
    setOpen(true);
  }

  return (
    <ReviewQueueView
      title="Missing files"
      explanation="Files an asset still points at that the last scan could not find. Nothing is deleted from here: re-scan once the file is back, or forget the entry to drop the row."
      count={missingCount}
      countTitle={describeQueueCount("missing", missingCount)}
      lastRefreshedLabel={scanLabel(state.scan, missingScan)}
      onRefresh={onRefresh}
      actions={
        <ScanStorageAction
          canContribute={canContribute}
          surface="panel"
          door={door}
          open={open}
          onOpen={() => openDialog(panelTriggerRef)}
          buttonRef={panelTriggerRef}
        />
      }
    >
      <p className="text-xs opacity-70" data-missing-scan-hint>
        Files you copied into the storage folder with another tool are registered by a scan;
        it never moves or deletes anything.
      </p>
      {state.scan && <LibraryScanFailures failed={state.scan.failed} errors={state.scan.errors} />}
      <MissingTable
        canContribute={canContribute}
        canDelete={canDelete}
        assetsVersion={assetsVersion}
        foldersVersion={foldersVersion}
        missingScan={missingScan}
        emptyAction={
          canContribute ? (
            <ScanStorageAction
              canContribute={canContribute}
              surface="empty"
              door={door}
              open={open}
              onOpen={() => openDialog(emptyTriggerRef)}
              buttonRef={emptyTriggerRef}
            />
          ) : undefined
        }
        onAssetsFiled={onAssetsFiled}
        onFoldersChanged={onFoldersChanged}
        onScanStatus={state.adopt}
        onUnauthorized={onUnauthorized}
        scrollElementRef={scrollElementRef}
      />
      {/* The last child of the queue, outside every action slot. */}
      {open && (
        <ScanDialog
          scope=""
          canContribute={canContribute}
          opener={openerRef}
          onClose={() => setOpen(false)}
          onChanged={onScanChanged}
          onSubmitted={() => {
            door.markSubmitted();
            onScanChanged?.();
          }}
          onUnauthorized={onUnauthorized}
        />
      )}
    </ReviewQueueView>
  );
}
