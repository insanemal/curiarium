import { useEffect, useRef, useState, type ReactElement } from "react";

import type { Asset } from "../../lib/api";
import type { Project, ProjectPatch } from "../../lib/api/projects";
import { fileUrl } from "../../lib/api";
import Button from "../primitives/Button";
import Dialog from "../primitives/Dialog";
import MarkdownEditor from "../project-editor/MarkdownEditor";
import { useFileGrants } from "../../lib/useFileGrants";
import { PreviewThumb } from "../PreviewThumb";

type Props = {
  project: Project;
  /** The field the operator's entry point asked for. */
  focusField: "name" | "description";
  /** The project's image members, for the markdown editor's image picker. */
  imageMembers: Asset[];
  /** The cover strip: every image member in gallery order, cover first. */
  galleryMembers: Asset[];
  /** The member whose cover write is in flight, so its button says so. */
  coverSavingId: string | null;
  onSetCover: (asset: Asset) => void;
  saving: boolean;
  /** The page performs the write; `true` means it landed and the dialog closes. */
  onSave: (patch: ProjectPatch) => Promise<boolean>;
  onClose: () => void;
};

type Draft = {
  name: string;
  description: string;
  creator: string;
  licence: string;
  licence_url: string;
  source_url: string;
};

function draftFromProject(project: Project): Draft {
  return {
    name: project.name,
    description: project.description ?? "",
    creator: project.creator ?? "",
    licence: project.licence ?? "",
    licence_url: project.licence_url ?? "",
    source_url: project.source_url ?? "",
  };
}

function isDirty(draft: Draft, project: Project): boolean {
  return (
    draft.name !== project.name ||
    draft.description !== (project.description ?? "") ||
    draft.creator !== (project.creator ?? "") ||
    draft.licence !== (project.licence ?? "") ||
    draft.licence_url !== (project.licence_url ?? "") ||
    draft.source_url !== (project.source_url ?? "")
  );
}

const INPUT = "field";

/** Known `metadata_json` keys get pretty labels; everything else is shown as-is. */
const KNOWN_METADATA_LABELS: Record<string, string> = {
  filament: "Filament",
  layer_height: "Layer height (mm)",
  infill: "Infill",
  supports: "Supports",
  perimeters: "Perimeters",
};

type MetadataEntry = { key: string; label: string; value: string };

/**
 * Flattens `metadata_json` into display rows. Known keys get pretty labels,
 * unknown primitives become generic key/value rows, and arrays/objects are
 * stringified - nothing the API sent is silently dropped, except reserved import
 * markers (`_files` and friends): they are bookkeeping, not print settings, so
 * they never get a row.
 *
 * These are READ-ONLY parsed facts - the vendor page wrote them and no control on
 * this page may edit them - so they live at the bottom of the one edit surface
 * rather than in a card of their own. That is what lets the page drop the old
 * Details region (CRITIQUE F18) without losing the data it held.
 */
function metadataEntries(metadata: Record<string, unknown>): MetadataEntry[] {
  return Object.entries(metadata)
    .filter(([key]) => !key.startsWith("_"))
    .map(([key, raw]) => {
      const label = KNOWN_METADATA_LABELS[key] ?? key.replace(/_/g, " ");
      let value: string;
      if (typeof raw === "boolean") value = raw ? "Yes" : "No";
      else if (raw === null || raw === undefined) value = "\u2014";
      else if (typeof raw === "object") value = JSON.stringify(raw);
      else value = String(raw);
      return { key, label, value };
    });
}

/**
 * The project page's ONE edit surface.
 *
 * Everything editable about a project lives here, and nothing about it lives on
 * the page: the old screen put the name and creator in the hero, the licence and
 * source in a Details card, the description in its own section and the cover in a
 * gallery strip, so "edit the project" was five places (CRITIQUE F18). One
 * dialog, one Save, one Cancel.
 *
 * ## Two stages, one dialog
 *
 * Cancel and Escape with unsaved changes must not discard silently, and a second
 * `Dialog` stacked on this one would be a second focus trap (the app has no
 * nested-modal precedent, and `ConfirmDialog` is `aria-modal` itself).
 * So the SAME dialog swaps to a `Discard changes?` stage, whose heading becomes
 * the dialog's accessible name - which is also why the existing
 * `getByRole("dialog", { name: "Discard changes?" })` assertion still holds.
 */
export default function ProjectEditDialog({
  project,
  focusField,
  imageMembers,
  galleryMembers,
  coverSavingId,
  onSetCover,
  saving,
  onSave,
  onClose,
}: Props): ReactElement {
  const [draft, setDraft] = useState<Draft>(() => draftFromProject(project));
  const [stage, setStage] = useState<"edit" | "confirm-discard">("edit");
  const [nameError, setNameError] = useState("");
  const dirty = isDirty(draft, project);
  const metaEntries = metadataEntries(project.metadata_json ?? {});

  // The cover strip paints `<img src>` per image member, so it must keep those
  // rels' grants warm for as long as it is mounted: without this the strip goes
  // blank the moment the 60-second sig expires (ADR 0005 decision 10). Silent,
  // because a re-mint must not repaint a mounted `<img>`.
  useFileGrants(galleryMembers.map(asset => asset.thumb_url || asset.url));

  // The unsaved-changes guard exists only while there is something to lose.
  useEffect(() => {
    if (!dirty) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  // The dialog's first focus goes to the field the entry point named, once.
  const focusedRef = useRef(false);
  useEffect(() => {
    if (focusedRef.current) return;
    focusedRef.current = true;
    // `autoFocus` on the description's textarea is the editor's own; the name
    // field is a plain input, so it is focused here after the trap mounts.
    if (focusField === "name") {
      document.querySelector<HTMLInputElement>('[data-edit-field="name"]')?.focus();
    }
  }, [focusField]);

  const requestCancel = () => {
    if (!dirty) {
      onClose();
      return;
    }
    setStage("confirm-discard");
  };

  const submit = async () => {
    if (saving) return;
    const name = draft.name.trim();
    if (!name) {
      setNameError("A project needs a name.");
      return;
    }
    // Only changed fields go over the wire; emptied nullable fields become null.
    const patch: ProjectPatch = {};
    if (name !== project.name) patch.name = name;
    if (draft.description !== (project.description ?? "")) {
      patch.description = draft.description.trim() ? draft.description : null;
    }
    const creator = draft.creator.trim();
    if (creator !== (project.creator ?? "")) patch.creator = creator || null;
    const licence = draft.licence.trim();
    if (licence !== (project.licence ?? "")) patch.licence = licence || null;
    const licenceUrl = draft.licence_url.trim();
    if (licenceUrl !== (project.licence_url ?? "")) patch.licence_url = licenceUrl || null;
    const sourceUrl = draft.source_url.trim();
    if (sourceUrl !== (project.source_url ?? "")) patch.source_url = sourceUrl || null;
    const landed = await onSave(patch);
    if (landed) onClose();
  };

  if (stage === "confirm-discard") {
    return (
      <Dialog
        labelledBy="project-discard-title"
        size="s"
        onClose={() => setStage("edit")}
        head={<h2 id="project-discard-title">Discard changes?</h2>}
        bodyClassName="text-sm"
        foot={
          <>
            <Button variant="secondary" onClick={() => setStage("edit")}>
              Keep editing
            </Button>
            <Button variant="danger" onClick={onClose}>
              Discard
            </Button>
          </>
        }
      >
        <p>You have unsaved changes to this project. Discard them?</p>
      </Dialog>
    );
  }

  return (
    <Dialog
      labelledBy="project-edit-title"
      size="l"
      busy={saving}
      onClose={requestCancel}
      head={<h2 id="project-edit-title">Edit details</h2>}
      bodyClassName="flex flex-col gap-4 text-sm"
      foot={
        <>
          {saving ? (
            <Button variant="secondary" onClick={requestCancel} disabled reason="Saving…">
              Cancel
            </Button>
          ) : (
            <Button variant="secondary" onClick={requestCancel}>
              Cancel
            </Button>
          )}
          {dirty ? (
            <Button variant="primary" onClick={() => void submit()} loading={saving}>
              {saving ? "Saving…" : "Save changes"}
            </Button>
          ) : (
            // A primary that cannot act must not look like the page's outcome
            // (§6.1), so nothing-changed is a secondary control with its reason.
            <Button
              variant="secondary"
              onClick={() => void submit()}
              disabled
              reason="Nothing has changed yet"
            >
              Save changes
            </Button>
          )}
        </>
      }
    >
      <label className="flex flex-col gap-1">
        <span className="muted">Name</span>
        <input
          data-edit-field="name"
          aria-label="Project name"
          className={INPUT}
          value={draft.name}
          onChange={event => {
            setDraft({ ...draft, name: event.target.value });
            if (nameError) setNameError("");
          }}
        />
      </label>
      {nameError && (
        <p role="alert" className="text-danger">
          {nameError}
        </p>
      )}

      <label className="flex flex-col gap-1">
        <span className="muted">Creator</span>
        <input
          aria-label="Creator"
          placeholder="Creator"
          className={INPUT}
          value={draft.creator}
          onChange={event => setDraft({ ...draft, creator: event.target.value })}
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="muted">Licence</span>
        <input
          aria-label="Licence"
          placeholder="e.g. CC-BY-SA"
          className={INPUT}
          value={draft.licence}
          onChange={event => setDraft({ ...draft, licence: event.target.value })}
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="muted">Licence URL</span>
        <input
          aria-label="Licence URL"
          placeholder="https://…"
          className={INPUT}
          value={draft.licence_url}
          onChange={event => setDraft({ ...draft, licence_url: event.target.value })}
        />
      </label>

      <label className="flex flex-col gap-1">
        <span className="muted">Source URL</span>
        <input
          aria-label="Source URL"
          placeholder="https://…"
          className={INPUT}
          value={draft.source_url}
          onChange={event => setDraft({ ...draft, source_url: event.target.value })}
        />
      </label>

      <div className="flex flex-col gap-1">
        <span className="muted">Description</span>
        <MarkdownEditor
          value={draft.description}
          onChange={description => setDraft({ ...draft, description })}
          images={imageMembers}
          rows={10}
          autoFocus={focusField === "description"}
          placeholder="Describe the project — markdown is supported"
          textareaClassName={INPUT}
        />
      </div>

      {/* Print settings: read-only facts the vendor page wrote. They are here,
          and not in a Details card on the page, so the page can state each fact
          once and still keep what the parse found (F18). */}
      {metaEntries.length > 0 && (
        <div className="flex flex-col gap-1" data-print-settings>
          <span className="muted">Print settings</span>
          <table className="w-full text-sm">
            <tbody>
              {metaEntries.map(entry => (
                <tr key={entry.key} className="border-b border-panel last:border-0">
                  <th
                    scope="row"
                    className="whitespace-nowrap py-1.5 pr-4 text-left font-medium text-muted"
                  >
                    {entry.label}
                  </th>
                  <td className="break-words py-1.5">{entry.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* The cover strip: it is a property of the project, so it is edited here
          rather than occupying the page's hero (F18). Setting a cover is its own
          write, so it applies immediately and does not wait for Save. */}
      {galleryMembers.length > 0 && (
        <div className="flex flex-col gap-1" data-cover-strip>
          <span className="muted">Cover</span>
          <div className="flex flex-wrap gap-2">
            {galleryMembers.map(asset => (
              <div key={asset.id} className="w-24 shrink-0">
                <div className="relative">
                  <PreviewThumb
                    src={fileUrl(asset.thumb_url || asset.url)}
                    alt={asset.name}
                    loading="lazy"
                    className="h-24 w-24 rounded-md border border-panel object-cover"
                    fallback={
                      <span className="flex h-24 w-24 items-center justify-center rounded-md border border-panel bg-panel-strong text-xs text-subtle">
                        {asset.name}
                      </span>
                    }
                  />
                  {asset.id === project.cover_asset_id && (
                    <span className="absolute left-1 top-1 rounded bg-accent px-1.5 py-0.5 text-2xs font-semibold">
                      Cover
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  aria-label={`Use ${asset.name} as cover`}
                  disabled={coverSavingId === asset.id}
                  onClick={() => onSetCover(asset)}
                  className="mt-1 w-full truncate rounded border border-panel-strong px-1 py-0.5 text-2xs text-muted transition-colors hover:bg-panel-soft hover:text-foreground disabled:opacity-60"
                >
                  {coverSavingId === asset.id ? "Saving…" : "Set cover"}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </Dialog>
  );
}
