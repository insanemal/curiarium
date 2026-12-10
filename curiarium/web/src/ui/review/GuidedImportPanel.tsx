import React from "react";

// Imported from the domain module, not the `../../lib/api` barrel: several
// suites replace that barrel with a fixed object, so a named import from it
// would come back `undefined` there (`useBundleDetect.ts` documents the same
// rule).
import {
  type BundleCoverCandidate,
  type BundleDetectItem,
  type BundleSuggestion,
} from "../../lib/api/bundles";
import { loadSettings } from "../../lib/settings";
import OperationPanel from "../operations/OperationPanel";
import Badge from "../primitives/Badge";
import { disabledWithReason } from "../primitives/disabled";
import { type BundleCreateCover, bundleCreateParams } from "./bundleCreate";
import SplitAndCreatePanel from "./SplitAndCreatePanel";
import {
  METADATA_FIELDS,
  countsLine,
  coverLine,
  shapeLabel,
  suggestionFieldLabel,
  suggestionSourceLine,
} from "./bundleRows";

type Props = {
  /** The detected row the panel is reviewing: its facts, its offer and its fans. */
  row: BundleDetectItem;
  /** The write gate: a viewer renders nothing and issues no request. */
  canContribute: boolean;
  /** The project's name, as the detail pane's own input holds it. This panel
   *  keeps NO copy: a copy is a second name that can be seen disagreeing with
   *  the first, and the operator's own edit is the case that shows it. */
  name: string;
  /** A title edit, an accepted title and an undone title all rename through
   *  here, so the queue's input, both create doors and this panel's box can
   *  never plan two different names for one row. */
  onNameChange: (value: string) => void;
  /** The host's refetch signal. */
  onChanged?: () => void;
  /** Session expiry is the host's news. */
  onUnauthorized?: () => void;
};

const SECONDARY_BUTTON =
  "text-xs px-2.5 py-1.5 rounded-md border border-panel-strong disabled:opacity-60";
const SUGGESTION_BOX =
  "rounded-md border border-dashed border-panel-strong px-2 py-1 flex flex-col gap-1";

/**
 * The vendor cookie saved in Settings, read at CALL time.
 *
 * Exactly `ui/review/useBundleDetect.ts`'s `savedThingiverseCookie` rule and for
 * the same reason: `App` holds settings in React state, `saveSettings` is the
 * only origin, and this panel threads no settings prop through `App` - so the
 * one honest read is the store, at the moment the operation is offered. A value
 * captured at mount would miss a paste made since.
 */
function savedThingiverseCookie(): string | undefined {
  return loadSettings().thingiverse.cookie || undefined;
}

/**
 * The name a suggestion's field prints as.
 *
 * The cross-domain table in `bundleRows.ts` has no `systems` entry, and that
 * module is not this panel's to edit, so the one field only this panel renders is
 * named HERE. Everything else still comes from the shared table, so the two
 * cannot disagree about the fields they both know.
 */
function suggestionLabel(field: string): string {
  return field === "systems" ? "Systems" : suggestionFieldLabel(field);
}

/**
 * The guided import door: everything the engine parsed for one row, in the
 * operator's hands before anything is written. Self-contained on purpose - it
 * owns its own write, so the host supplies the row, the gate, its callbacks and
 * the project's name, which the panel deliberately does not own.
 *
 * Nothing is pre-accepted: `accepted`/`dismissed` start empty, and a create
 * writes only what this panel's map names. A shape the server cannot enact is
 * handed to `SplitAndCreatePanel`, the one door that can move the bytes, and the
 * Create button stays shut for it: the server refuses `needs-arrange` for a shape
 * it cannot enact, so only that door can make the shape true.
 */
export default function GuidedImportPanel({
  row,
  canContribute,
  name,
  onNameChange,
  onChanged,
  onUnauthorized,
}: Props): React.ReactElement | null {
  const [cover, setCover] = React.useState("engine");
  const [sources, setSources] = React.useState<string[]>(() => {
    const first = row.provenance?.candidates?.[0]?.url ?? row.source_url ?? "";
    return first ? [first] : [];
  });
  const [accepted, setAccepted] = React.useState<Record<string, string>>({});
  const [acceptedFields, setAcceptedFields] = React.useState<Set<string>>(() => new Set<string>());
  const [dismissed, setDismissed] = React.useState<Set<string>>(() => new Set<string>());
  // Systems are the panel's one MULTI-VALUED suggestion: `field` is always
  // "systems", so several rows share it and accepting one must not replace the
  // last - the values live in their own list and their own dismiss set, while
  // the scalar fields keep their per-field accept/edit state above.
  const [acceptedSystems, setAcceptedSystems] = React.useState<string[]>([]);
  const [dismissedSystems, setDismissedSystems] = React.useState<Set<string>>(
    () => new Set<string>(),
  );
  const [editing, setEditing] = React.useState<string | null>(null);
  const [editingValue, setEditingValue] = React.useState("");
  const [shape, setShape] = React.useState(row.matches?.[0]?.shape ?? row.metadata_shape);
  // Whether the enrichment door has been revealed. Mounting the shared panel is
  // deliberate lazily: it issues an in-flight lookup READ on mount, and a report
  // of a hundred rows must not cost a hundred reads. The click is the only thing
  // that opens it.
  const [enrichOpen, setEnrichOpen] = React.useState(false);

  if (!canContribute) return null;

  const images = row.images ?? [];
  const seenAssets = new Set(images.map(image => image.asset_id));
  const seenPaths = new Set(images.map(image => image.rel_path));
  const extraCovers: BundleCoverCandidate[] = [];
  const inertCovers: BundleCoverCandidate[] = [];
  // A face is offered only when it is a registered asset. The engine's own list
  // also carries unregistered files, which a create cannot set: those render as
  // inert spans rather than as radios that would do nothing.
  for (const candidate of row.cover_candidates ?? []) {
    if (candidate.asset_id === null) {
      if (seenPaths.has(candidate.rel_path)) continue;
      inertCovers.push(candidate);
      seenPaths.add(candidate.rel_path);
      continue;
    }
    if (seenAssets.has(candidate.asset_id) || seenPaths.has(candidate.rel_path)) continue;
    extraCovers.push(candidate);
    seenAssets.add(candidate.asset_id);
    seenPaths.add(candidate.rel_path);
  }

  const suggestions = row.metadata_suggestions ?? [];
  const systemsSuggestions = row.systems_suggestions ?? [];
  const matches = row.matches ?? [];
  const chosenMatch = matches.find(match => match.shape === shape);
  // The server's own verdict is the whole reason to arrange first: it refuses
  // the create with `needs-arrange` for a shape it cannot enact, so the Create
  // button must not fire for one. The split door beside it is the only thing that
  // can make the shape true.
  const needsArranging = chosenMatch?.creatable === false;
  const applyDisabled = chosenMatch?.creatable === false;

  /** A field the operator said yes to: it shows as accepted and is no longer
   *  dismissed, so the two markers never disagree. */
  function markAccepted(field: string): void {
    setAcceptedFields(prev => new Set(prev).add(field));
    setDismissed(prev => {
      if (!prev.has(field)) return prev;
      const next = new Set(prev);
      next.delete(field);
      return next;
    });
  }

  function unmarkAccepted(field: string): void {
    setAcceptedFields(prev => {
      if (!prev.has(field)) return prev;
      const next = new Set(prev);
      next.delete(field);
      return next;
    });
  }

  /** The ONE value a suggestion box shows. A title IS the project's name - the
   *  server refuses a `title` metadata key, so `accepted` never carries one - and
   *  every other field is what the operator accepted, or else what the server
   *  suggested. The accepted box, the unaccepted box and `startEdit` all read
   *  this, so no box can print a value the others disagree with. */
  function shownValue(suggestion: BundleSuggestion): string {
    if (suggestion.field === "title") return name;
    return accepted[suggestion.field] ?? suggestion.value;
  }

  function accept(suggestion: BundleSuggestion): void {
    // The project's name has its own field, and the server refuses a `title`
    // metadata key, so accepting a title renames the create instead.
    if (suggestion.field === "title") onNameChange(suggestion.value);
    else setAccepted(prev => ({ ...prev, [suggestion.field]: suggestion.value }));
    markAccepted(suggestion.field);
    if (editing === suggestion.field) setEditing(null);
  }

  /** The "Use this source" button is the accept: a typed URL is written only
   *  after the operator has said so, never on the strength of typing it. */
  function acceptSource(source: string): void {
    const value = source.trim();
    if (!value) return;
    setAccepted(prev => ({ ...prev, source_url: value }));
    markAccepted("source_url");
    if (editing === "source_url") setEditing(null);
  }

  /** Taking an accept back forgets the decision. A title has no metadata entry
   *  to delete: it goes back to the box's OWN suggestion through the one holder,
   *  which does overwrite a name typed in this panel - exactly what Undo already
   *  means for every other field. */
  function undoAccept(suggestion: BundleSuggestion): void {
    unmarkAccepted(suggestion.field);
    if (suggestion.field === "title") {
      onNameChange(suggestion.value);
      return;
    }
    setAccepted(prev => {
      if (prev[suggestion.field] === undefined) return prev;
      const next = { ...prev };
      delete next[suggestion.field];
      return next;
    });
  }

  function dismiss(field: string): void {
    setAccepted(prev => {
      if (prev[field] === undefined) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    unmarkAccepted(field);
    setDismissed(prev => new Set(prev).add(field));
    if (editing === field) setEditing(null);
  }

  function undoDismiss(field: string): void {
    setDismissed(prev => {
      const next = new Set(prev);
      next.delete(field);
      return next;
    });
  }

  /** Accepting a system APPENDS it: this is the first multi-valued suggestion,
   *  so a second accept adds a second system instead of overwriting the first. */
  function acceptSystem(value: string): void {
    setAcceptedSystems(prev => (prev.includes(value) ? prev : [...prev, value]));
    setDismissedSystems(prev => {
      if (!prev.has(value)) return prev;
      const next = new Set(prev);
      next.delete(value);
      return next;
    });
  }

  function undoAcceptSystem(value: string): void {
    setAcceptedSystems(prev => prev.filter(entry => entry !== value));
  }

  /** Dismissing a system takes back its accept (the two markers never disagree)
   *  and records the value, so no later accept can smuggle it back in. */
  function dismissSystem(value: string): void {
    setAcceptedSystems(prev => prev.filter(entry => entry !== value));
    setDismissedSystems(prev => new Set(prev).add(value));
  }

  function undoDismissSystem(value: string): void {
    setDismissedSystems(prev => {
      const next = new Set(prev);
      next.delete(value);
      return next;
    });
  }

  function startEdit(suggestion: BundleSuggestion): void {
    setEditing(suggestion.field);
    setEditingValue(shownValue(suggestion));
  }

  function saveEdit(field: string): void {
    if (field === "title") onNameChange(editingValue);
    else setAccepted(prev => ({ ...prev, [field]: editingValue }));
    markAccepted(field);
    setEditing(null);
  }

  function updateSource(index: number, value: string): void {
    setSources(prev => {
      const next = prev.length === 0 ? [""] : [...prev];
      while (next.length <= index) next.push("");
      next[index] = value;
      return next;
    });
  }

  function addSource(): void {
    setSources(prev => (prev.length === 0 ? ["", ""] : [...prev, ""]));
  }

  // Only what the operator accepted: an accepted edit is a value, a dismiss is
  // a null, and everything else is absent so it is never written.
  const metadata: Record<string, string | null> = {};
  for (const field of METADATA_FIELDS) {
    if (accepted[field] !== undefined) metadata[field] = accepted[field];
    else if (dismissed.has(field)) metadata[field] = null;
  }
  const chosenCover: BundleCreateCover | null =
    cover === "engine" ? null : cover === "none" ? { mode: "none" } : { mode: "asset", asset_id: cover };
  // The ONE create body: the same door, the same shaping module, as the queue's
  // own create. Nothing here builds a payload of its own. `systems` is the create
  // item's own key and is omitted entirely when nothing was accepted.
  const createParams = bundleCreateParams(row, {
    name,
    shape,
    cover: chosenCover,
    metadata,
    systems: acceptedSystems,
  });


  // The enrichment door's params, built at render so the cookie is read at CALL
  // time (see `savedThingiverseCookie`): an empty cookie is omitted rather than
  // sent blank, because a blank Cookie header is not "no cookie" to every
  // vendor.
  const cookie = savedThingiverseCookie();
  const enrichParams: Record<string, unknown> = {
    keys: [row.key],
    ...(cookie ? { thingiverse_cookie: cookie } : {}),
  };

  return (
    <div className="flex flex-col gap-3">
      <fieldset className="flex flex-col gap-1">
        <legend>Cover</legend>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={`guided-cover-${row.key}`}
            value="engine"
            checked={cover === "engine"}
            onChange={() => setCover("engine")}
            data-guided-cover-default="true"
          />
          {`Engine's choice - ${row.cover.rel_path ?? "none"}`}
        </label>
        <label className="flex items-center gap-2">
          <input
            type="radio"
            name={`guided-cover-${row.key}`}
            value="none"
            checked={cover === "none"}
            onChange={() => setCover("none")}
            data-guided-cover-none="true"
          />
          No cover
        </label>
        {images.map(image => (
          <label key={image.asset_id} className="flex items-center gap-2">
            <input
              type="radio"
              name={`guided-cover-${row.key}`}
              value={image.asset_id}
              checked={cover === image.asset_id}
              onChange={() => setCover(image.asset_id)}
              data-guided-cover-asset={image.asset_id}
            />
            {image.rel_path}
          </label>
        ))}
        {extraCovers.map(candidate => {
          const assetId = candidate.asset_id ?? "";
          return (
            <label key={assetId} className="flex items-center gap-2">
              <input
                type="radio"
                name={`guided-cover-${row.key}`}
                value={assetId}
                checked={cover === assetId}
                onChange={() => setCover(assetId)}
                data-guided-cover-asset={assetId}
              />
              {candidate.rel_path}
            </label>
          );
        })}
        {inertCovers.map(candidate => (
          <span
            key={candidate.rel_path}
            className="text-muted"
            data-guided-cover-candidate="true"
          >
            {`${candidate.rel_path} (not registered - cannot be chosen)`}
          </span>
        ))}
      </fieldset>

      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-1">
          <span>Metadata source</span>
          <div className="flex items-center gap-2">
            <input
              aria-label="Metadata source"
              className="rounded-md border border-panel-strong px-2 py-1"
              data-guided-source-url="true"
              value={sources[0] ?? ""}
              onChange={event => updateSource(0, event.target.value)}
            />
            <button
              type="button"
              className={SECONDARY_BUTTON}
              data-guided-accept-source="true"
              onClick={() => acceptSource(sources[0] ?? "")}
            >
              Use this source
            </button>
          </div>
          <span className="text-muted text-xs">
            Used as the project's Source URL when accepted.
          </span>
        </div>
        {sources.slice(1).map((source, index) => (
          <div key={index} className="flex flex-col gap-1">
            <span>Another source</span>
            <div className="flex items-center gap-2">
              <input
                aria-label={`Another source ${index + 1}`}
                className="rounded-md border border-panel-strong px-2 py-1"
                data-guided-source-url-extra="true"
                value={source}
                onChange={event => updateSource(index + 1, event.target.value)}
              />
              <button
                type="button"
                className={SECONDARY_BUTTON}
                data-guided-accept-source="true"
                onClick={() => acceptSource(source)}
              >
                Use this source
              </button>
            </div>
          </div>
        ))}
        <div className="review-detail-actions">
          <button type="button" className={SECONDARY_BUTTON} data-guided-add-source="true" onClick={addSource}>
            Add another source
          </button>
          {/* This button REVEALS the enrichment door; it writes nothing itself.
              The old handler hid a blocking plan+submit+poll inside
              `lib/api/bundles`, so it had no review, no narration and no undo.
              The operation door has all three. */}
          <button
            type="button"
            className={SECONDARY_BUTTON}
            data-guided-enrich="true"
            onClick={() => setEnrichOpen(true)}
          >
            Read the source page
          </button>
        </div>
        {enrichOpen && (
          <OperationPanel
            workflow="enrich"
            target=""
            params={enrichParams}
            canContribute={canContribute}
            onChanged={onChanged}
            onUnauthorized={onUnauthorized}
            dataPrefix="guided-enrich"
          />
        )}
      </div>

      <div className="flex flex-col gap-2">
        <span>What the app parsed</span>
        <div className="review-detail-facts" data-guided-facts="true">
          <span className="text-muted">{`The app measured: ${countsLine(row)}`}</span>
          <span className="text-muted">{coverLine(row)}</span>
        </div>
        {suggestions.map(suggestion => {
          const label = suggestionLabel(suggestion.field);
          if (dismissed.has(suggestion.field)) {
            return (
              <div
                key={suggestion.field}
                className="rounded-md border border-panel-strong px-2 py-1 flex items-center gap-2"
                data-suggestion-dismissed="true"
              >
                <span className="text-muted">{`${label} - Dismissed`}</span>
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  data-suggestion-undo="true"
                  onClick={() => undoDismiss(suggestion.field)}
                >
                  {`Undo ${label}`}
                </button>
              </div>
            );
          }
          if (acceptedFields.has(suggestion.field) && editing !== suggestion.field) {
            return (
              <div
                key={suggestion.field}
                data-suggestion="true"
                data-suggestion-field={suggestion.field}
                data-suggestion-accepted="true"
                className={SUGGESTION_BOX}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <Badge tone="warning" data-suggestion-tag="true">
                    Suggested
                  </Badge>{" "}
                  {label}
                  <Badge tone="success" data-suggestion-accepted-tag="true">
                    Accepted
                  </Badge>
                </span>
                <span data-suggestion-value="true">{shownValue(suggestion)}</span>
                <span data-suggestion-source="true" className="text-muted font-mono">
                  {suggestionSourceLine(suggestion)}
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    data-suggestion-undo-accept="true"
                    onClick={() => undoAccept(suggestion)}
                  >
                    Undo accept
                  </button>
                </span>
              </div>
            );
          }
          return (
            <div
              key={suggestion.field}
              data-suggestion="true"
              data-suggestion-field={suggestion.field}
              className={SUGGESTION_BOX}
            >
              <span>
                <Badge tone="warning" data-suggestion-tag="true">
                  Suggested
                </Badge>{" "}
                {label}
              </span>
              <span data-suggestion-value="true">{shownValue(suggestion)}</span>
              <span data-suggestion-source="true" className="text-muted font-mono">
                {suggestionSourceLine(suggestion)}
              </span>
              {editing === suggestion.field ? (
                <span className="flex flex-wrap items-center gap-2">
                  <input
                    className="rounded-md border border-panel-strong px-2 py-1"
                    data-suggestion-edit-input="true"
                    value={editingValue}
                    onChange={event => setEditingValue(event.target.value)}
                  />
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    data-suggestion-save="true"
                    onClick={() => saveEdit(suggestion.field)}
                  >
                    Save
                  </button>
                </span>
              ) : (
                <span className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    data-suggestion-accept="true"
                    onClick={() => accept(suggestion)}
                  >
                    {`Accept ${label}`}
                  </button>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    data-suggestion-edit="true"
                    onClick={() => startEdit(suggestion)}
                  >
                    {`Edit ${label}`}
                  </button>
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    data-suggestion-dismiss="true"
                    onClick={() => dismiss(suggestion.field)}
                  >
                    {`Dismiss ${label}`}
                  </button>
                </span>
              )}
            </div>
          );
        })}
        {/* Systems are MULTI-VALUED, so each row is keyed by its VALUE: several
            rows share `field === "systems"`, and the markup is the same
            suggestion row every scalar field uses, so a system reads like every
            other proposal. */}
        {systemsSuggestions.map(suggestion => {
          const label = suggestionLabel(suggestion.field);
          const value = suggestion.value;
          if (dismissedSystems.has(value)) {
            return (
              <div
                key={`systems-${value}`}
                className="rounded-md border border-panel-strong px-2 py-1 flex items-center gap-2"
                data-suggestion-dismissed="true"
              >
                <span className="text-muted">{`${label} ${value} - Dismissed`}</span>
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  data-suggestion-undo="true"
                  onClick={() => undoDismissSystem(value)}
                >
                  {`Undo ${value}`}
                </button>
              </div>
            );
          }
          if (acceptedSystems.includes(value)) {
            return (
              <div
                key={`systems-${value}`}
                data-suggestion="true"
                data-suggestion-field={suggestion.field}
                data-suggestion-accepted="true"
                className={SUGGESTION_BOX}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <Badge tone="warning" data-suggestion-tag="true">
                    Suggested
                  </Badge>{" "}
                  {label}
                  <Badge tone="success" data-suggestion-accepted-tag="true">
                    Accepted
                  </Badge>
                </span>
                <span data-suggestion-value="true">{value}</span>
                <span data-suggestion-source="true" className="text-muted font-mono">
                  {suggestionSourceLine(suggestion)}
                </span>
                <span className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    className={SECONDARY_BUTTON}
                    data-suggestion-undo-accept="true"
                    onClick={() => undoAcceptSystem(value)}
                  >
                    {`Undo accept ${value}`}
                  </button>
                </span>
              </div>
            );
          }
          return (
            <div
              key={`systems-${value}`}
              data-suggestion="true"
              data-suggestion-field={suggestion.field}
              className={SUGGESTION_BOX}
            >
              <span>
                <Badge tone="warning" data-suggestion-tag="true">
                  Suggested
                </Badge>{" "}
                {label}
              </span>
              <span data-suggestion-value="true">{value}</span>
              <span data-suggestion-source="true" className="text-muted font-mono">
                {suggestionSourceLine(suggestion)}
              </span>
              <span className="flex flex-wrap items-center gap-2">
                {/* The value is in each name because every systems row shares
                    one label: two controls named "Accept Systems" would be two
                    controls a reader cannot tell apart. */}
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  data-suggestion-accept="true"
                  onClick={() => acceptSystem(value)}
                >
                  {`Accept ${value}`}
                </button>
                <button
                  type="button"
                  className={SECONDARY_BUTTON}
                  data-suggestion-dismiss="true"
                  onClick={() => dismissSystem(value)}
                >
                  {`Dismiss ${value}`}
                </button>
              </span>
            </div>
          );
        })}
      </div>

      <fieldset className="flex flex-col gap-1">
        <legend>Shape</legend>
        {matches.map(match => (
          <label key={match.shape} className="flex items-center gap-2">
            <input
              type="radio"
              name={`guided-shape-${row.key}`}
              value={match.shape}
              checked={shape === match.shape}
              onChange={() => setShape(match.shape)}
              data-guided-shape={match.shape}
            />
            {shapeLabel(match.shape)}
          </label>
        ))}
        {chosenMatch?.note ? <span className="text-muted">{chosenMatch.note}</span> : null}
        {needsArranging && (
          <span className="text-muted" data-guided-needs-arranging="true">
            {`Needs arranging: ${chosenMatch?.note ?? "the server cannot create this shape yet"}`}
          </span>
        )}
      </fieldset>

      <div className="review-detail-actions">
        {/* The SAME create door the detail pane offers: a trigger that plans on
            press, shows the review the server computed, and submits only the
            plan id. Nothing here can write on its own. */}
        <OperationPanel
          workflow="create-project"
          target={row.key}
          params={createParams as unknown as Record<string, unknown>}
          canContribute={canContribute}
          variant="trigger"
          triggerLabel="Import project"
          dataPrefix="guided-import"
          // The sentence is the one already on screen two lines above
          // (`data-guided-needs-arranging`), not new copy: a shape the server
          // cannot create says so in both places, so the shut door explains
          // itself instead of failing silently.
          gate={disabledWithReason(
            applyDisabled
              ? `Needs arranging: ${chosenMatch?.note ?? "the server cannot create this shape yet"}`
              : null,
          )}
          onChanged={onChanged}
          onUnauthorized={onUnauthorized}
        />
      </div>
      {needsArranging && (
        <SplitAndCreatePanel
          bundleKey={row.key}
          shape={shape}
          canContribute={canContribute}
          onChanged={onChanged}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}
