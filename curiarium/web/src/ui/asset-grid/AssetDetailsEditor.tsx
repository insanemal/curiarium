import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { Pencil } from "lucide-react";

import type { Asset } from "../../lib/api/assets";
import {
  normaliseCreator,
  normaliseName,
  normaliseNotes,
} from "../../lib/metadataValidation";
import { useStableCallback } from "../../lib/useStableCallback";
import TagBadge from "../TagBadge";
import TagInput from "../TagInput";
import Button from "../primitives/Button";
import Field from "../primitives/Field";
import TextArea from "../primitives/TextArea";
import { formatUnknown } from "../primitives/unknown";

type Props = {
  asset: Asset;
  canContribute: boolean;
  canDelete: boolean;
  onSaveTags: (id: string, tags: string[]) => Promise<void>;
  onSaveDetails: (id: string, payload: { notes: string; creator: string }) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  /** Bumped by the title row's Rename… item: open the form and focus Name. */
  renameSignal?: number;
};

/**
 * The page's one Details surface: a read-only list and, behind one Edit, a
 * single form that writes every field it is allowed to write.
 *
 * It used to be three competing forms (name, tags, details) with a save button
 * each, so a reader had to know which of the three owned the field they were
 * looking at - and the same surface carried the inline `FolderPicker`. A folder
 * move now happens in the title row's Move… dialog, which is the grid's write
 * path too, so this component has exactly one write verb and no folder control:
 * two places that can move a row is two places that can disagree.
 *
 * Nothing is focused on mount: the page's heading owns the route-change focus
 * contract, and the form only takes focus when a person asks for it (Edit, or
 * the title row's Rename… bumping `renameSignal`).
 */
export default function AssetDetailsEditor({
  asset,
  canContribute,
  canDelete,
  onSaveTags,
  onSaveDetails,
  onRename,
  renameSignal = 0,
}: Props): ReactElement {
  const headingId = useId();
  const formRef = useRef<HTMLFormElement | null>(null);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);

  const [nameValue, setNameValue] = useState(asset.name);
  const [creatorValue, setCreatorValue] = useState(asset.creator || "");
  const [notesValue, setNotesValue] = useState(asset.notes || "");
  const [tagList, setTagList] = useState<string[]>(asset.tags);
  const [nameError, setNameError] = useState<string | null>(null);
  const [creatorError, setCreatorError] = useState<string | null>(null);
  const [notesError, setNotesError] = useState<string | null>(null);

  const previousAssetId = useRef(asset.id);
  useEffect(() => {
    // A different asset is a different edit session: drop every draft, and never
    // leave the previous row's form open over the new one.
    if (previousAssetId.current !== asset.id) {
      previousAssetId.current = asset.id;
      setEditing(false);
      setSaving(false);
      setNameValue(asset.name);
      setCreatorValue(asset.creator || "");
      setNotesValue(asset.notes || "");
      setTagList(asset.tags);
      setNameError(null);
      setCreatorError(null);
      setNotesError(null);
      return;
    }
    // A server-side update is mirrored into a closed form, so the next Edit
    // starts from the row as it is now. An open form is the operator's draft and
    // is never overwritten under their hands.
    if (editing) return;
    setNameValue(asset.name);
    setCreatorValue(asset.creator || "");
    setNotesValue(asset.notes || "");
    setTagList(asset.tags);
  }, [asset.id, asset.name, asset.creator, asset.notes, asset.tags, editing]);

  // A demotion mid-edit removes the write surface that opened this form: a
  // viewer must not be left holding a Save that can write nothing, and the
  // drafts go with it (no field it could still write is left).
  const canWrite = canContribute || canDelete;
  useEffect(() => {
    if (!canWrite) setEditing(false);
  }, [canWrite]);

  /**
   * Every draft is seeded from the row, so a cancelled edit cannot leak into the
   * next one. A form that has just mounted cannot be focused in this click (the
   * element does not exist yet), so Name takes focus on the next frame.
   */
  const openForm = useStableCallback(() => {
    setNameValue(asset.name);
    setCreatorValue(asset.creator || "");
    setNotesValue(asset.notes || "");
    setTagList(asset.tags);
    setNameError(null);
    setCreatorError(null);
    setNotesError(null);
    setEditing(true);
    requestAnimationFrame(() => {
      formRef.current?.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.focus();
    });
  });

  // The title row's Rename… is the only caller: a bump is a request to edit the
  // name, and `0` is the initial value rather than one. A ref makes the request
  // fire once per bump, so a re-render cannot reopen a form the operator closed.
  const handledRename = useRef(renameSignal);
  useEffect(() => {
    if (handledRename.current === renameSignal) return;
    handledRename.current = renameSignal;
    if (renameSignal) openForm();
  }, [renameSignal, openForm]);

  const cancel = () => {
    setEditing(false);
    setNameValue(asset.name);
    setCreatorValue(asset.creator || "");
    setNotesValue(asset.notes || "");
    setTagList(asset.tags);
    setNameError(null);
    setCreatorError(null);
    setNotesError(null);
  };

  const onFormKey = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    cancel();
  };

  const submit = async () => {
    const name = normaliseName(nameValue);
    const creator = normaliseCreator(creatorValue);
    const notes = normaliseNotes(notesValue);
    setNameError(name.error);
    setCreatorError(creator.error);
    setNotesError(notes.error);
    if (name.error || creator.error || notes.error) return;
    const nextName = name.value ?? "";
    const nextCreator = creator.value ?? "";
    const nextNotes = notes.value ?? "";
    // Tags are compared as the ordered list the API stores, so a re-order is a
    // change and an untouched list costs no request.
    const tagsDiffer =
      tagList.length !== asset.tags.length || tagList.some((tag, index) => tag !== asset.tags[index]);

    setSaving(true);
    try {
      // Only what changed, and only what this role may write: the API gates a
      // rename behind WRITE while designer/notes/tags ride CONTRIBUTE, so one
      // submit can write anything from zero to three fields.
      if (canDelete && nextName !== asset.name) {
        await onRename(asset.id, nextName);
      }
      if (canContribute && tagsDiffer) {
        await onSaveTags(asset.id, tagList);
      }
      if (
        canContribute &&
        (nextCreator !== (asset.creator || "") || nextNotes !== (asset.notes || ""))
      ) {
        await onSaveDetails(asset.id, { creator: nextCreator, notes: nextNotes });
      }
      setEditing(false);
    } catch {
      // `useAssetActions` already toasted the failure once. Closing the form here
      // would throw away a draft the operator can still retry, so it stays open.
    } finally {
      setSaving(false);
    }
  };

  const noteText = (asset.notes || "").trim();

  return editing ? (
    <form
      ref={formRef}
      className="inspector-sec"
      onSubmit={event => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={onFormKey}
    >
      <div className="sec-head">
        <h2 id={headingId}>Details</h2>
      </div>
      <div className="flex flex-col gap-2">
        {canDelete && (
          <div className="flex flex-col gap-1">
            <Field
              label="Name"
              aria-label="Name"
              value={nameValue}
              onChange={event => {
                setNameValue(event.target.value);
                setNameError(null);
              }}
              autoFocus
            />
            {nameError && (
              <p role="alert" className="text-xs text-danger">
                {nameError}
              </p>
            )}
          </div>
        )}
        {canContribute && (
          <>
            <div className="flex flex-col gap-1">
              <Field
                label="Designer"
                placeholder="Designer or source"
                value={creatorValue}
                onChange={event => {
                  setCreatorValue(event.target.value);
                  setCreatorError(null);
                }}
              />
              {creatorError && (
                <p role="alert" className="text-xs text-danger">
                  {creatorError}
                </p>
              )}
            </div>
            <div className="flex flex-col gap-1">
              <TextArea
                label="Notes"
                placeholder="Add some details about this asset"
                value={notesValue}
                onChange={event => {
                  setNotesValue(event.target.value);
                  setNotesError(null);
                }}
              />
              {notesError && (
                <p role="alert" className="text-xs text-danger">
                  {notesError}
                </p>
              )}
            </div>
            <TagInput
              value={tagList}
              onChange={setTagList}
              placeholder="Type and press comma/Enter"
            />
          </>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" type="submit" loading={saving}>
            Save
          </Button>
          <Button variant="secondary" onClick={cancel}>
            Cancel
          </Button>
        </div>
      </div>
    </form>
  ) : (
    <section className="inspector-sec" aria-labelledby={headingId}>
      <div className="sec-head">
        <h2 id={headingId}>Details</h2>
        {(canDelete || canContribute) && (
          <Button variant="ghost" size="sm" onClick={openForm}>
            <Pencil aria-hidden="true" />
            Edit
          </Button>
        )}
      </div>
      <dl className="kv">
        <dt>Name</dt>
        <dd data-asset-fact="">{asset.name}</dd>
        <dt>Designer</dt>
        <dd data-asset-fact="">{formatUnknown(asset.creator)}</dd>
        <dt>Notes</dt>
        <dd data-asset-fact="" className={noteText ? "whitespace-pre-wrap" : undefined}>
          {noteText || formatUnknown(null)}
        </dd>
        <dt>Tags</dt>
        <dd data-asset-fact="">
          {asset.tags.length ? (
            <span className="flex flex-wrap gap-1">
              {asset.tags.map(tag => (
                <TagBadge key={tag} tag={tag} />
              ))}
            </span>
          ) : (
            "None"
          )}
        </dd>
      </dl>
    </section>
  );
}
