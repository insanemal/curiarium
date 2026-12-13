// The ONE outcome button a bundle row offers, in the inspector's primary slot.
//
// The row state decides which door exists - never more than one - and two states
// offer none at all: they render the sentence that explains why instead. A
// disabled PRIMARY is not allowed (DESIGN-SYSTEM §6.1), so a state that cannot
// act has no door here rather than a dead one.

import { useRef, useState, type ReactElement } from "react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import OperationPanel from "../operations/OperationPanel";
import { disabledWithReason } from "../primitives/disabled";
import { bundleCreateParams } from "./bundleCreate";
import {
  actableMode,
  activeShape,
  extractPathFor,
  importMatches,
  isEnactable,
} from "./bundleRows";
import { PRIMARY_LABELS, stateSentence } from "./bundleQueueCopy";
import { rowState } from "./bundleSegments";
import ExtractAndCreatePanel from "./ExtractAndCreatePanel";
import ScanDialog from "./ScanDialog";
import ScanStorageAction from "./ScanStorageAction";
import type { LibraryScanState } from "./useLibraryScan";
import { useScanDoor } from "./useScanDoor";

type Props = {
  row: BundleDetectItem;
  /** The write gate: a viewer is offered no door at all. */
  canContribute: boolean;
  /** The `library-scan` workflow's own level, so a mount can withhold a scan. */
  canScan: boolean;
  /** The shell's single read-only scan state, for the scan door and its lines. */
  scan: LibraryScanState;
  /** A write already owns the queue, so the create door is a BUSY door. */
  actionsLocked: boolean;
  /** The operator's typed name, already trimmed. */
  name: string;
  /** The operator's shape override, or undefined when the recommendation stands. */
  shape: string | undefined;
  /** The groups the operator took out of a compound project. */
  excluded: string[];
  onCreated: (projectId: string | null) => void;
  onArranged: () => void;
  onArchiveCreated: () => void;
  onScanChanged?: () => void;
  onUnauthorized?: () => void;
};

/** The sentence a `ready` row speaks when its chosen reading cannot be enacted. */
const UNENACTABLE_FALLBACK = "This match needs its files arranged first.";

export default function BundlePrimaryAction({
  row,
  canContribute,
  canScan,
  scan,
  actionsLocked,
  name,
  shape,
  excluded,
  onCreated,
  onArranged,
  onArchiveCreated,
  onScanChanged,
  onUnauthorized,
}: Props): ReactElement {
  const state = rowState(row);
  // The chosen reading, and whether the server can enact it. A chosen shape it
  // refuses is not a create: the split door beside this one is the remedy, and
  // the server's own note says why.
  const shapeName = activeShape(row, shape);
  const match = importMatches(row).find(entry => entry.shape === shapeName);
  const unenactable = match !== undefined && !isEnactable(match);
  const extractPath = extractPathFor(row);

  // The scan door and its dialog are HOOKS, so they run for every row state; the
  // `enabled` gate is what stops a `ready` row reading the scan ledger. Only the
  // `not-scanned` row has a scan surface to feed.
  const scanDoor = useScanDoor({
    state: scan,
    canContribute: canScan,
    scope: row.key,
    enabled: state === "not-scanned",
    onUnauthorized,
  });
  const [scanOpen, setScanOpen] = useState(false);
  const scanTriggerRef = useRef<HTMLButtonElement | null>(null);

  let door: ReactElement | null;
  switch (state) {
    case "ready":
      door = unenactable ? (
        <p className="review-primary-reason">{match.note ?? UNENACTABLE_FALLBACK}</p>
      ) : (
        <OperationPanel
          workflow="create-project"
          target={row.key}
          params={
            bundleCreateParams(row, {
              name,
              shape,
              excludeGroups: excluded,
              auto: actableMode(row) === "auto",
            }) as unknown as Record<string, unknown>
          }
          canContribute={canContribute}
          variant="trigger"
          triggerLabel={PRIMARY_LABELS.ready ?? "Create project"}
          dataPrefix="create"
          // The row's own sentence rather than a bare boolean: a shut door has
          // to name what shut it. `actionsLocked` is a busy state, not a
          // precondition, and the panel keeps its primary look for it.
          gate={disabledWithReason(actionsLocked ? "Another write is in progress" : null)}
          onResult={operation => {
            const step = operation.steps.find(entry => entry.op === "create-project");
            const projectId = step?.result?.project_id;
            onCreated(typeof projectId === "string" && projectId ? projectId : null);
          }}
          onUndo={onArranged}
          onUnauthorized={onUnauthorized}
          // The row's ONE outcome must be visible WITHOUT scrolling past the
          // plan it approves (the archive row measured y=1419, ~650px of
          // narration under a 900px fold). The split, guided and project-page
          // doors deliberately keep the narration-first order.
          reviewActionFirst
        />
      );
      break;
    case "extract-first":
      door =
        extractPath !== null ? (
          <ExtractAndCreatePanel
            archivePath={extractPath}
            canContribute={canContribute}
            name={name}
            onChanged={onArchiveCreated}
            onUnauthorized={onUnauthorized}
            // Same reason as the ready door above: this row's ONE action is the
            // outcome, so it sits above the narration it approves.
            actionFirst
          />
        ) : null;
      break;
    case "not-scanned":
      door = canScan ? (
        <ScanStorageAction
          canContribute={canScan}
          surface="detail"
          door={scanDoor}
          open={scanOpen}
          onOpen={() => setScanOpen(true)}
          buttonRef={scanTriggerRef}
        />
      ) : (
        // A viewer is offered no door (a disabled primary is not allowed, §6.1)
        // and the row states no read of its own any more, so the surface marker is
        // all that is left - and it must stay, because `BundleReviewView.test`
        // pins that this pane still carries its scan surface for a viewer.
        <div className="flex items-center gap-3 flex-wrap" data-scan-surface="detail" />
      );
      break;
    case "already-project":
    case "dismissed": {
      const sentence = stateSentence(row);
      door = sentence !== null ? <p className="review-primary-reason">{sentence}</p> : null;
      break;
    }
  }

  return (
    <>
      <div className="review-primary" data-bundle-primary={state}>
        {door}
      </div>
      {/* Beside the primary slot, never inside its sentence flow: the plan's
          narration is a dialog's business, and the slot is a single control
          (Mf-6olg). */}
      {scanOpen && state === "not-scanned" && (
        <ScanDialog
          scope={row.key}
          canContribute={canScan}
          opener={scanTriggerRef}
          onClose={() => setScanOpen(false)}
          onChanged={onScanChanged}
          onSubmitted={() => {
            scanDoor.markSubmitted();
            onScanChanged?.();
          }}
          onUnauthorized={onUnauthorized}
        />
      )}
    </>
  );
}
