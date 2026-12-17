import React, { type ReactElement } from "react";

import type { Project } from "../../lib/api/projects";
import { fetchVocabulary, type VocabularyList } from "../../lib/api/vocabulary";
import { reviewHref } from "../../lib/route";
import Link from "../Link";
import OperationPanel from "../operations/OperationPanel";
import { PLACEMENT_ACTION_LABEL } from "../operations/operationView";
import Dialog from "../primitives/Dialog";
import { bulkMoveLabel } from "../review/placementRows";

type Props = {
  /** The library-relative scope: "" covers the whole library, a project's own
   *  root moves just that project. */
  target: string;
  /** Explicit library-relative paths to move. When given and non-empty the
   *  dialog skips the confirmed-maker preflight: the rows already say which
   *  folders move, so nothing here needs to ask about makers first. */
  paths?: readonly string[];
  canContribute: boolean;
  /** Fires when the queued operation completes (forwarded to the panel). */
  onChanged?: () => void;
  onClose: () => void;
};

/**
 * "Move projects under their makers", as a dialog: the operations workflow
 * `relocate` behind one verb, with the server's plan in it.
 *
 * It is the panel, not the panel plus a preview: `OperationPanel` already owns
 * the plan read, the review, the ONE action and the progress popup, so the
 * dialog adds a head and a way out and nothing else. A second step here would be
 * a second plan over one intent (the same mistake the project page's "What will
 * happen" dialog was built to avoid).
 *
 * It does NOT close itself on `onSubmitted`/`onChanged`: the operator must be
 * able to read what the run did, and the same panel is where the result stays
 * legible. Closing is `onClose`, i.e. the operator's own act.
 *
 * A dialog mounted without contribute is an empty card: every control in
 * `OperationPanel` writes, so it renders null below contributor and only the
 * close button is left. Hosts therefore gate the MOUNT on `canContribute` too -
 * the door does not exist for a viewer, and this dialog is never opened over
 * one.
 */
/** The one fact this dialog needs before it plans anything: does this library
 *  hold a CONFIRMED maker at all?
 *
 *  `relocate` moves files under maker folders, so on a library where nothing has
 *  been confirmed the server's plan is a review of nothing: the operator reads a
 *  dialog that offers an empty move and has to guess why. Asking the vocabulary
 *  queue once is the cheap answer - one read of rows the screen beside it already
 *  shows - and it turns the guess into a link to the screen that fixes it.
 *
 *  `reading` and `failed` are separate states, never "empty": a queue that could
 *  not be read must not be rendered as a queue with nothing in it, or a network
 *  failure would read as "you have no makers".
 *
 *  The question is asked ONLY for a library-wide move: when the dialog names the
 *  paths itself (`paths`), the operator's ticked rows already say what moves and
 *  no maker has to be confirmed first.
 */
type Preflight =
  | { state: "reading" }
  | { state: "failed"; message: string }
  | { state: "none" }
  | { state: "confirmed" };

const PREFLIGHT_FALLBACK = "Failed to load the vocabulary queue";

/** Whether this library has a maker placement can move files under. Confirmed
 *  MAKERS only: a confirmed system names a folder shape, not a maker folder, and
 *  a suggested maker is exactly the decision the server is not allowed to take.
 *
 *  The answer comes from `kind_counts`, the server's own per-kind tally, and NOT
 *  from `list.makers.some(...)`: the read asks for ONE row of one kind, so the page
 *  it gets back cannot answer "is there a confirmed maker" by inspection - an empty
 *  `makers` array is a one-row page that happened to be empty, not a library with
 *  no makers.
 */
function hasConfirmedMaker(list: VocabularyList): boolean {
  return list.kind_counts.maker.confirmed > 0;
}

export default function PlaceDialog({
  target,
  paths,
  canContribute,
  onChanged,
  onClose,
}: Props): ReactElement {
  // An explicit path list IS the answer to "what moves": the rows the operator
  // ticked already name the folders, so the maker question below has nothing to
  // ask and no read to issue.
  const explicit = paths && paths.length > 0 ? paths : null;
  // A viewer reads nothing and plans nothing: the vocabulary read is a CONTRIBUTE
  // door's preflight, and the host is expected not to mount this dialog over one.
  const [preflight, setPreflight] = React.useState<Preflight>(
    canContribute ? { state: "reading" } : { state: "confirmed" },
  );
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    if (explicit !== null || !canContribute) return undefined;
    let live = true;
    setPreflight({ state: "reading" });
    // The narrow question: the cheapest request that answers it. One kind and one
    // status, so the pager's totals are that kind's confirmed count, and one row,
    // because nothing here reads a row - only `kind_counts.maker.confirmed`.
    void fetchVocabulary({ kind: "maker", status: "confirmed", limit: 1 })
      .then(list => {
        if (!live) return;
        setPreflight({ state: hasConfirmedMaker(list) ? "confirmed" : "none" });
      })
      .catch((err: unknown) => {
        if (!live) return;
        setPreflight({
          state: "failed",
          message: err instanceof Error && err.message ? err.message : PREFLIGHT_FALLBACK,
        });
      });
    return () => {
      live = false;
    };
  }, [canContribute, attempt, explicit]);

  let title: string = PLACEMENT_ACTION_LABEL;
  let body: React.ReactNode;
  if (explicit !== null) {
    // The ticked rows move by path, so the panel is the one plan over exactly
    // those folders and nothing is asked about makers first.
    title = bulkMoveLabel(explicit.length);
    body = (
      <OperationPanel
        workflow="relocate"
        target=""
        params={{ paths: [...explicit] }}
        canContribute={canContribute}
        onChanged={onChanged}
        dataPrefix="place"
      />
    );
  } else if (preflight.state !== "confirmed") {
    // No plan is read until the answer is known: an operation panel mounted beside
    // a failed or still-running preflight would queue a relocate the operator has
    // not been told is empty.
    body = (
      <>
        {preflight.state === "failed" && (
          <div className="review-error" role="alert">
            <p>{preflight.message}</p>
            <button type="button" className="btn btn-secondary" onClick={() => setAttempt(n => n + 1)}>
              Try again
            </button>
          </div>
        )}
        {preflight.state === "none" && (
          <p className="flex flex-col gap-1">
            <Link to={reviewHref("vocabulary")}>Confirm makers first.</Link>
            <span className="text-muted">
              Moving projects under their makers needs at least one confirmed maker. The
              Curator proposes names; confirming one is your decision, and it is the step
              this dialog moves files under.
            </span>
          </p>
        )}
        {preflight.state === "reading" && (
          <p className="text-muted" aria-busy="true">
            Checking this library's confirmed makers…
          </p>
        )}
      </>
    );
  } else {
    body = (
      <OperationPanel
        workflow="relocate"
        target={target}
        canContribute={canContribute}
        onChanged={onChanged}
        dataPrefix="place"
      />
    );
  }

  return (
    <Dialog
      labelledBy="place-dialog-title"
      size="m"
      onClose={onClose}
      head={
        <h2
          id="place-dialog-title"
          data-place-paths={explicit !== null ? String(explicit.length) : undefined}
        >
          {title}
        </h2>
      }
      bodyClassName="flex flex-col gap-3 text-sm"
      foot={
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
      }
    >
      {body}
    </Dialog>
  );
}

/** Whether a value is a string with something in it. Untrusted JSON passes
 *  through here, so a string is the type test - the same rule
 *  `project-enrich/enrichCandidate.ts` states for its own marker read. */
function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/**
 * The folder a project's files live under, from its `_bundle` marker, or null
 * when it has none: the folder the server would move.
 *
 * The rule mirrors the server's own (Mf-jj3f Decision 26): `rel_dir` first, since
 * both doors record it and a zip-project may set it while its `key` is an
 * identity; then a marker carrying a `source` answers null, because its `key`
 * names a remote identity and no folder in this library; else the detection
 * door's `key`, which IS the storage-relative folder.
 *
 * `metadata_json` is untrusted JSON, so a `_bundle` that is not an object - or a
 * field that is not a non-blank string - is no folder rather than a throw. A
 * project with no folder cannot be moved by scope, and the door shows no button
 * for it.
 */
export function placeTargetFor(project: Project): string | null {
  const bundle: unknown = project.metadata_json?._bundle;
  if (typeof bundle !== "object" || bundle === null || Array.isArray(bundle)) return null;
  const marker = bundle as Record<string, unknown>;
  const relDir = marker.rel_dir;
  if (isNonBlankString(relDir)) return relDir.trim();
  if (marker.source) return null;
  const key = marker.key;
  return isNonBlankString(key) ? key.trim() : null;
}
