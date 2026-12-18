import { useId, useState, type ReactElement } from "react";

import type {
  VocabularyAddListReport,
  VocabularyDecision,
  VocabularyDecisionResult,
  VocabularyKind,
} from "../../lib/api/vocabulary";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import Dialog from "../primitives/Dialog";
import Field from "../primitives/Field";
import TextArea from "../primitives/TextArea";
import {
  addListCountsLine,
  addListInvalidLine,
  addListRefusalReason,
  pasteLines,
} from "./vocabularyRows";

type Props = {
  /** Which vocabulary the paste adds to, and what the heading and the payload
   *  say: a maker is its own name, a system may name the maker that publishes it. */
  kind: VocabularyKind;
  /** The queue's own decision door. Resolves the server's answer, or null when
   *  the decision failed - `actionError` then carries the sentence. */
  onDecide: (decision: VocabularyDecision) => Promise<VocabularyDecisionResult | null>;
  /** The hook's decision failure. It is rendered INSIDE this dialog because the
   *  queue's own notice sits behind the scrim, where the operator cannot see it. */
  actionError: string | null;
  onClose: () => void;
};

/** Why the submit cannot act while the paste it sent is still out. */
const IN_FLIGHT_REASON = "Wait for this paste to finish";

/** The hint under the paste box: how the textarea is read, in one line. */
const PASTE_HINT = "One name per line. Blank lines are ignored.";

/**
 * The bulk door on the queue: a list of names, one per line, in one decision.
 *
 * The client SPLITS and the server does not: each element of `names` is one
 * physical line, posted raw and untrimmed, so the screen is not a normaliser and
 * the server's report is the one account of what happened to each line. A paste
 * is never all-or-nothing - the server adds what it can and counts the rest - so
 * the dialog STAYS OPEN after a send and reports the counts, with one line per
 * refused line by its number only (the wire carries tokens, never a name, and
 * the screen must not invent one).
 *
 * `submitting` is local, because the hook has no in-flight lock of its own on
 * this surface and the button must not be clickable twice for one paste. It is
 * also handed to `Dialog` as `busy` and to the Done door, so neither Escape nor
 * the footer can close the dialog while a paste is out and lose its report.
 */
export default function VocabularyAddListDialog({
  kind,
  onDecide,
  actionError,
  onClose,
}: Props): ReactElement {
  // One dialog can be open per kind and the id names it, so it is per-instance.
  const id = useId();
  const headingId = `${id}-heading`;
  const [text, setText] = useState("");
  const [maker, setMaker] = useState("");
  // The last send's answer, kept so the dialog can report it and stay open. An
  // answer that carries no report at all (an `add_list` always does) shows none.
  const [report, setReport] = useState<VocabularyAddListReport | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // Whether this dialog has tried to send anything yet: a stale failure from a
  // row decision made BEFORE the dialog opened must not be shown as this paste's.
  const [attempted, setAttempted] = useState(false);

  const lines = pasteLines(text);
  const refusal = addListRefusalReason(lines);
  const heading = kind === "maker" ? "Add a list of makers" : "Add a list of systems";

  /** One paste, one POST. The refusal gate is checked here as well as on the
   *  button, so a queued event cannot walk past a closed door. */
  async function submit(): Promise<void> {
    if (submitting || refusal !== null) return;
    setAttempted(true);
    setSubmitting(true);
    setReport(null);
    try {
      const result = await onDecide(buildDecision(kind, lines, maker));
      if (result !== null) setReport(result.add_list ?? null);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      labelledBy={headingId}
      size="l"
      onClose={onClose}
      busy={submitting}
      head={<h2 id={headingId}>{heading}</h2>}
      bodyClassName="flex min-h-0 flex-col gap-3 overflow-auto"
      foot={
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            data-vocabulary-add-list-done
            {...disabledWithReason(submitting ? IN_FLIGHT_REASON : null)}
            onClick={onClose}
          >
            Done
          </Button>
          {/* A disabled primary is not allowed (§6.1), and this door is closed
              until the paste can be sent, so it wears the secondary look with its
              reason instead - the OperationPanel TriggerButton precedent
              (OperationPanel.tsx), where a gate renders secondary with its
              reason and only a BUSY door keeps the primary look. */}
          <Button
            data-vocabulary-add-list-submit
            {...disabledWithReason(submitting ? IN_FLIGHT_REASON : refusal)}
            onClick={() => void submit()}
          >
            Add names
          </Button>
        </div>
      }
    >
      <TextArea
        label="Names, one per line"
        hint={PASTE_HINT}
        value={text}
        onChange={event => setText(event.target.value)}
      />
      {kind === "system" && (
        <Field
          label="Maker (optional)"
          value={maker}
          onChange={event => setMaker(event.target.value)}
        />
      )}
      {/* The reason is on screen, not only in the button's tooltip: the cap is
          the one refusal the operator has to act on to get anywhere. */}
      {refusal !== null && <p data-vocabulary-add-list-refusal>{refusal}</p>}
      {attempted && actionError !== null && (
        <p className="review-notice" role="alert">
          {actionError}
        </p>
      )}
      {report !== null && (
        <>
          <p role="status">{addListCountsLine(report)}</p>
          {report.invalid.length > 0 && (
            <ul data-vocabulary-add-list-invalid>
              {report.invalid.map(entry => (
                <li key={`${entry.line}-${entry.reason}`}>{addListInvalidLine(entry)}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </Dialog>
  );
}

/**
 * The one place the paste becomes a decision.
 *
 * For makers the `maker` key is NOT sent at all, and for systems a blank maker
 * box omits it too - the server's field is optional and an empty string would
 * claim a maker named "". The names go on the wire exactly as pasted.
 */
function buildDecision(
  kind: VocabularyKind,
  names: readonly string[],
  maker: string,
): VocabularyDecision {
  const publisher = maker.trim();
  if (kind === "system" && publisher !== "") {
    return { action: "add_list", kind, names: [...names], maker: publisher };
  }
  return { action: "add_list", kind, names: [...names] };
}
