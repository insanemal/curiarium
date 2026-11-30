// The thumbnail workflow's doors: the shared operation panel, and no status read.
//
// A missing thumbnail is not a missing file. `thumbs/` is app-owned derived data
// that a copied or restored library simply did not bring, so this door lives with
// the storage settings rather than in REVIEW -> Missing files, where a regenerate
// control would teach operators that it recovers lost bytes. Nothing here starts
// a run directly: a press asks the server for a plan, the plan is reviewed (its
// per-kind dry-run sentence included) and the confirm queues the one operation.
//
// The card carries TWO doors because the two jobs are different: a missing thumb
// (the fill) and a thumb rendered below the current preview ceiling (the
// re-encode). They are one workflow and one step op - `regenerate-thumbs` with a
// `mode` - but two triggers sharing one label would be the same button twice, so
// each mode gets its own door and its own `data-thumbs-*` namespace.

import OperationPanel from "../operations/OperationPanel";

/** The two modes of the `regenerate-thumbs` workflow, as the server names them
 *  (`thumb_regenerate.MODES`). Spelled here rather than imported: this app talks
 *  to the server over HTTP and imports nothing from it. */
export type ThumbnailMode = "fill-gaps" | "regenerate-stale";

/** Each door's trigger. These two strings are ONE sentence with
 *  `thumb_regenerate.MODE_LABELS` and `operationView`'s mode table: all three say
 *  the same words for the same mode, so a reword moves them together. */
export const THUMB_DOOR_LABELS = {
  "fill-gaps": "Fill missing thumbnails",
  "regenerate-stale": "Re-encode small thumbnails",
} as const;

type Props = {
  /** `contributor` and above: the `regenerate-thumbs` workflow is CONTRIBUTE.
   *  A viewer gets no control AND no wrapper: the door renders nothing at all, so
   *  a host's layout never shifts for a role that cannot use it. */
  canContribute: boolean;
  /** Which of the workflow's two modes this door asks for. Default `"fill-gaps"`,
   *  the server's own default, so a door that names nothing keeps working. */
  mode?: ThumbnailMode;
  /** The shell's one change signal, so a submitted run is adopted by the
   *  active-work chip without a second poller. */
  onChanged?: () => void;
  onUnauthorized?: () => void;
};

export default function RegenerateThumbsAction({
  canContribute,
  mode = "fill-gaps",
  onChanged,
  onUnauthorized,
}: Props) {
  // Nothing to say: no control for this role, and this surface has no read of its
  // own (there is no thumbnail status route to report), so there is no wrapper to
  // leave behind and no layout to shift.
  if (!canContribute) return null;

  return (
    <OperationPanel
      workflow="regenerate-thumbs"
      // The whole library: this is a settings-level entry, not a per-folder one.
      target=""
      canContribute={canContribute}
      variant="trigger"
      triggerLabel={THUMB_DOOR_LABELS[mode]}
      // Two doors can sit in one card, so they must not share a namespace. The
      // fill door keeps `"thumbs"`: existing hosts and suites key on
      // `data-thumbs-*`, and a rename would break them for no gain.
      dataPrefix={mode === "regenerate-stale" ? "thumbs-stale" : "thumbs"}
      // The fill door submits exactly what it submitted before: no params, so the
      // server applies its own default. Only the second door names its mode.
      params={mode === "fill-gaps" ? undefined : { mode }}
      onChanged={onChanged}
      onSubmitted={onChanged}
      onUnauthorized={onUnauthorized}
    />
  );
}
