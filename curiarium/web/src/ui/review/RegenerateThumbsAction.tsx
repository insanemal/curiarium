// The thumbnail fill's one door: the shared operation panel, and no status read.
//
// A missing thumbnail is not a missing file. `thumbs/` is app-owned derived data
// that a copied or restored library simply did not bring, so this door lives with
// the storage settings rather than in REVIEW -> Missing files, where a regenerate
// control would teach operators that it recovers lost bytes. Nothing here starts
// a fill directly: a press asks the server for a plan, the plan is reviewed (its
// per-kind dry-run sentence included) and the confirm queues the one operation.

import OperationPanel from "../operations/OperationPanel";

type Props = {
  /** `contributor` and above: the `regenerate-thumbs` workflow is CONTRIBUTE.
   *  A viewer gets no control AND no wrapper: the door renders nothing at all, so
   *  a host's layout never shifts for a role that cannot use it. */
  canContribute: boolean;
  /** The shell's one change signal, so a submitted fill is adopted by the
   *  active-work chip without a second poller. */
  onChanged?: () => void;
  onUnauthorized?: () => void;
};

export default function RegenerateThumbsAction({
  canContribute,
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
      triggerLabel="Fill missing thumbnails"
      dataPrefix="thumbs"
      onChanged={onChanged}
      onSubmitted={onChanged}
      onUnauthorized={onUnauthorized}
    />
  );
}
