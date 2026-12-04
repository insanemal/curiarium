import { useState } from "react";

import type { BatchMetaChange } from "../lib/api";
import { normaliseCreator, normaliseNotes } from "../lib/metadataValidation";
import Button from "./primitives/Button";
import Dialog from "./primitives/Dialog";
import Field from "./primitives/Field";
import SectionLabel from "./primitives/SectionLabel";
import { disabledWithReason } from "./primitives/disabled";

type Props = {
  open: boolean;
  /** How many selected rows the change applies to. */
  count: number;
  busy: boolean;
  /** Request-level failure (network, sign-out); per-asset failures stay in the bar. */
  requestError?: string | null;
  onCancel: () => void;
  onSubmit: (change: BatchMetaChange) => void;
  /**
   * The tag half, as ONE request: `bulkSetTags(add, remove)` sends both lists in
   * a single call. The bar used to offer "Add tags" and "Remove tags" as two
   * buttons over one text field, which meant the operator had to know which
   * verb their comma-separated list wanted before they typed it.
   */
  onSubmitTags: (change: { add: string[]; remove: string[] }) => void;
};

/** Normalises a comma-separated tag draft the same way `TagInput` does. */
export function parseTagList(raw: string): string[] {
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const tag = part.trim().replace(/\s+/g, " ");
    if (!tag) continue;
    if (out.some(existing => existing.toLowerCase() === tag.toLowerCase())) continue;
    out.push(tag);
  }
  return out;
}

/**
 * The in-app batch "tags & details" editor: add tags, remove tags, set a creator
 * and set notes, for exactly the current selection.
 *
 * Every non-tag field starts "leave unchanged": only fields the user actually
 * edited (or explicitly cleared) appear in the payload, so an absent key can
 * never overwrite a value the user did not see. The two tag lists are the same
 * contract in a different shape - an empty list means "none of this", and only
 * a non-empty one is sent.
 */
export default function BulkMetaDialog({
  open,
  count,
  busy,
  requestError,
  onCancel,
  onSubmit,
  onSubmitTags,
}: Props) {
  const [addTags, setAddTags] = useState("");
  const [removeTags, setRemoveTags] = useState("");
  const [creatorValue, setCreatorValue] = useState("");
  const [notesValue, setNotesValue] = useState("");
  const [creatorTouched, setCreatorTouched] = useState(false);
  const [notesTouched, setNotesTouched] = useState(false);
  const [clearCreator, setClearCreator] = useState(false);
  const [clearNotes, setClearNotes] = useState(false);

  if (!open) return null;

  const add = parseTagList(addTags);
  const remove = parseTagList(removeTags);
  const creator = normaliseCreator(creatorValue);
  const notes = normaliseNotes(notesValue);
  const creatorError = !clearCreator && creatorTouched ? creator.error : null;
  const notesError = !clearNotes && notesTouched ? notes.error : null;

  const creatorChanged = clearCreator || (creatorTouched && creator.value !== null);
  const notesChanged = clearNotes || (notesTouched && notes.value !== null);
  const tagsChanged = add.length > 0 || remove.length > 0;
  // A tag that would be both added and removed is a contradiction the operator
  // can see and fix; sending it would let the server pick a winner.
  const tagConflict = add.some(tag => remove.some(other => other.toLowerCase() === tag.toLowerCase()));

  const canSave =
    !busy && (tagsChanged || creatorChanged || notesChanged) && !creatorError && !notesError && !tagConflict;

  // Why the Save button cannot act, in the one place that decides it.
  const saveBlockedReason = tagConflict
    ? "A tag cannot be added and removed in the same change"
    : creatorError ?? notesError ?? "Change at least one field first";

  const submit = () => {
    if (!canSave) return;
    if (tagsChanged) onSubmitTags({ add, remove });
    if (creatorChanged || notesChanged) {
      const change: BatchMetaChange = {};
      if (clearCreator) change.creator = null;
      else if (creatorChanged) change.creator = creator.value;
      if (clearNotes) change.notes = null;
      else if (notesChanged) change.notes = notes.value;
      onSubmit(change);
    }
  };

  return (
    <Dialog
      labelledBy="bulk-meta-title"
      busy={busy}
      onClose={onCancel}
      head={
        <h2 id="bulk-meta-title">
          Edit {count} selected file{count === 1 ? "" : "s"}
        </h2>
      }
      bodyClassName="flex flex-col gap-3 text-sm"
      foot={
        <>
          <Button
            variant="secondary"
            onClick={onCancel}
            {...disabledWithReason(busy ? "A batch change is already running" : null)}
          >
            Cancel
          </Button>
          {canSave || busy ? (
            <Button variant="primary" onClick={submit} loading={busy}>
              Save
            </Button>
          ) : (
            <Button variant="secondary" onClick={submit} {...disabledWithReason(saveBlockedReason)}>
              Save
            </Button>
          )}
        </>
      }
    >
      <p className="opacity-80">
        Leave a field blank to leave it unchanged. Tick &quot;Clear&quot; to remove the
        stored value.
      </p>

      <SectionLabel>Tags</SectionLabel>
      <Field
        label="Add tags"
        hint="Comma-separated. Every selected file gains these tags."
        value={addTags}
        onChange={event => setAddTags(event.target.value)}
        disabled={busy}
        placeholder="resin, gift"
      />
      <Field
        label="Remove tags"
        hint="Comma-separated. Every selected file loses these tags."
        value={removeTags}
        onChange={event => setRemoveTags(event.target.value)}
        disabled={busy}
        placeholder="draft"
      />
      {tagConflict && (
        <p role="alert" className="text-xs text-danger">
          A tag cannot be added and removed in the same change. Remove it from one of
          the two fields.
        </p>
      )}

      <Field
        label="Creator"
        value={creatorValue}
        onChange={event => {
          setCreatorValue(event.target.value);
          setCreatorTouched(true);
        }}
        disabled={busy || clearCreator}
        placeholder="Designer or source"
      />
      {creatorError && (
        <p role="alert" className="text-xs text-danger">
          {creatorError}
        </p>
      )}
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={clearCreator}
          onChange={event => setClearCreator(event.target.checked)}
          disabled={busy}
          className="check"
        />
        <span>Clear creator</span>
      </label>

      <label className="flex flex-col gap-1">
        <SectionLabel>Notes</SectionLabel>
        <textarea
          aria-label="Notes"
          value={notesValue}
          onChange={event => {
            setNotesValue(event.target.value);
            setNotesTouched(true);
          }}
          disabled={busy || clearNotes}
          placeholder="Add some details about these files"
          className="field min-h-[80px] p-2"
        />
        {notesError && (
          <p role="alert" className="text-xs text-danger">
            {notesError}
          </p>
        )}
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={clearNotes}
          onChange={event => setClearNotes(event.target.checked)}
          disabled={busy}
          className="check"
        />
        <span>Clear notes</span>
      </label>

      {requestError && (
        <p role="alert" className="text-sm text-danger">
          {requestError}
        </p>
      )}
    </Dialog>
  );
}
