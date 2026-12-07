// The bundle queue's inspector: everything about the active row, and the controls
// that act on it, in sections.
//
// The pane owns the controls on purpose. The queue table keeps one tab stop per
// row and nothing focusable inside a data row, so every control a row needs - the
// name field, the shape chooser, the group checkboxes, the ONE outcome button -
// has to live here. It replaces the two-state card the row used to open.
//
// There is no direct write anywhere in this pane. A create is the shared
// operation surface: the door is a TRIGGER, so the plan is asked for on PRESS
// (never on a row change), the review is shown, and the only request that writes
// is the operation submit. The primary slot holds exactly one door for the row's
// state (see `BundlePrimaryAction`); every other control here is a remedy beside
// it.

import React from "react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import type { ResolvedTheme } from "../../lib/settings";
import Badge, { type BadgeTone } from "../primitives/Badge";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import Radio from "../primitives/Radio";
import {
  SHAPE_COMPOUND,
  actableMode,
  actableReason,
  activeShape,
  archiveLine,
  countLabel,
  countsLine,
  coverLine,
  confidenceLabel,
  createdProjectLine,
  enrichUnavailableLine,
  enrichmentLine,
  importMatches,
  isArrangable,
  isEnactable,
  newPartsLine,
  shapeLabel,
} from "./bundleRows";
import { enrichActionLabel, shapeCountsLine } from "./bundleQueueCopy";
import { rowState, rowStatusWords } from "./bundleSegments";
import { CoverThumb } from "./BundleQueueChrome";
import BundlePrimaryAction from "./BundlePrimaryAction";
import GuidedImportPanel from "./GuidedImportPanel";
import SplitAndCreatePanel from "./SplitAndCreatePanel";
import type { LibraryScanState } from "./useLibraryScan";

/** The state badge's tone, the same mapping the queue table's Status cell uses. */
function stateTone(state: ReturnType<typeof rowState>): BadgeTone {
  switch (state) {
    case "ready":
      return "success";
    case "extract-first":
      return "warning";
    case "already-project":
      return "accent";
    case "not-scanned":
    case "dismissed":
      return "neutral";
  }
}

type Props = {
  /** The row the list says is active, or null when the queue has none. */
  row: BundleDetectItem | null;
  /** The active row's place in the visible rows, 1-based, and their total. */
  position: number;
  total: number;
  /** The write gate: a viewer sees the facts and none of the doors. */
  canContribute: boolean;
  /** The `library-scan` workflow's own level, so a mount can withhold a scan. */
  canScan: boolean;
  /** The shell's single read-only scan state, for the scan door and its line. */
  scan: LibraryScanState;
  /** The typed name, as the input holds it. */
  nameValue: string;
  /** The same name trimmed, which is what a create and an extraction ask for. */
  name: string;
  /** The operator's shape override, or undefined when the recommendation stands. */
  shape: string | undefined;
  /** The groups the operator took out of a compound project. */
  excluded: string[];
  /** Whether this row's guided panel is open. */
  guidedOpen: boolean;
  /** A write already owns the queue, so every control here is refused. */
  actionsLocked: boolean;
  theme: ResolvedTheme;
  onNameChange: (value: string) => void;
  onChooseShape: (shape: string) => void;
  onToggleGroupExclusion: (name: string, include: boolean) => void;
  onOpenGuided: () => void;
  onDismiss: () => void;
  onEnrich: () => void;
  /** The split door or the guided panel changed the library. */
  onArranged: () => void;
  /** The extract-and-create panel made a project. */
  onArchiveCreated: () => void;
  /** A create finished: the project it made, or null when it made none (the
   *  server's name-collision skip answers that way). One signal, so a landing and
   *  a bump can never both fire for the same click. */
  onCreated: (projectId: string | null) => void;
  onScanChanged?: () => void;
  onUnauthorized?: () => void;
};

export default function BundleDetailPanel({
  row,
  position,
  total,
  canContribute,
  canScan,
  scan,
  nameValue,
  name,
  shape,
  excluded,
  guidedOpen,
  actionsLocked,
  theme,
  onNameChange,
  onChooseShape,
  onToggleGroupExclusion,
  onOpenGuided,
  onDismiss,
  onEnrich,
  onArranged,
  onArchiveCreated,
  onCreated,
  onScanChanged,
  onUnauthorized,
}: Props): React.ReactElement {
  if (row === null) {
    return <p className="review-empty">Select a bundle to see its details.</p>;
  }

  // The shape the pane is offering: the operator's choice when the row still
  // offers it, else the recommendation. The groups come from the CHOSEN shape's
  // own match, because a manual import has none - a payload from before
  // `matches` was served has no matches at all, and then the row's own groups
  // are the only ones there are.
  const shapeName = activeShape(row, shape);
  const match = importMatches(row).find(entry => entry.shape === shapeName);
  const groups = match?.groups ?? row.groups ?? [];
  // "This shape needs arranging first" is exactly when the split door is the
  // right door: the row offers the shape and the server cannot enact it. The
  // badge's `creatable: false` note, the panel behind it and the create doors'
  // refusal all read this one predicate (`isArrangable`), so they cannot
  // disagree about which shapes are in this state. It is a contribute door, so a
  // viewer is offered neither it nor the panel behind it.
  const arrangable = canContribute && isArrangable(row, shapeName);

  // The two doors beside the primary answer to the busy state alone.
  const lockedReason = actionsLocked ? "Another write is in progress" : null;

  const state = rowState(row);
  const words = rowStatusWords(row);
  const archive = archiveLine(row);
  const createdLine = createdProjectLine(row);
  const newParts = newPartsLine(row);
  const enrichment = enrichmentLine(row);
  const enrichLabel = enrichActionLabel(row);
  const enrichReason = enrichUnavailableLine(row);
  const mode = actableMode(row);
  const guidedKey = `${row.key}/${shapeName}`;
  // One const per two-arm door below, so its actable and its disabled arm
  // cannot drift apart. The enrich door's label is already `enrichLabel` above.
  const guidedLabel = mode === "auto" ? "Review first" : "Review and import";
  const dismissLabel = row.dismissed ? "Undo dismiss" : "Dismiss";

  return (
    <>
      <section className="inspector-sec">
        <div className="review-detail-position">{`${position} of ${total} \u00b7 j/k to move`}</div>
        <h2 className="review-detail-title">{row.title}</h2>
        <span className="review-detail-path font-mono">{row.rel_path}</span>
        <div className="review-detail-badges">
          {/* The cell's word is what both badges print, so a reader never sees
              two words for one state. `Badge` types `children: string`, which
              is why the state's own phrase is a SIBLING `sr-only` span inside
              this flex row rather than inside the badge. */}
          <Badge tone={stateTone(state)} title={words.statePhrase ?? undefined}>
            {words.visible}
          </Badge>
          {words.statePhrase && <span className="sr-only">{words.statePhrase}</span>}
          {/* The badge says how sure the match is; the rule that produced it is
              the tooltip's job, because the detector's raw token is the
              detector's own name for itself, not the operator's. */}
          <Badge tone="neutral" title={`Matched by the ${row.metadata_shape} rule`}>
            {confidenceLabel(row.confidence)}
          </Badge>
        </div>
      </section>

      <section className="inspector-sec">
        {canContribute && !row.existing_project_id && (
          <label className="review-detail-field">
            <span>Project name</span>
            <input
              type="text"
              aria-label={`Name for ${row.title}`}
              value={nameValue}
              onChange={event => onNameChange(event.target.value)}
            />
          </label>
        )}
        <dl className="kv">
          {row.source_url && (
            <>
              <dt>Source</dt>
              <dd>{row.source_url}</dd>
            </>
          )}
          <dt>In the archive</dt>
          <dd className="num">{countsLine(row)}</dd>
          <dt>Cover</dt>
          <dd>
            <CoverThumb cover={row.cover} theme={theme} />
            <span>{coverLine(row)}</span>
          </dd>
          {archive && (
            <>
              <dt>Archive</dt>
              <dd>{archive}</dd>
            </>
          )}
          {row.creator && (
            <>
              <dt>Creator</dt>
              <dd>{row.creator}</dd>
            </>
          )}
          {row.licence && (
            <>
              <dt>Licence</dt>
              <dd>{row.licence}</dd>
            </>
          )}
          {/* What the vendor's page supplied, set apart from the detector's own
              verdict in the first section so a reader can tell the two apart. */}
          {enrichment && (
            <>
              <dt>Enrichment</dt>
              <dd data-bundle-enrichment="true">{enrichment}</dd>
            </>
          )}
          {row.description_excerpt && (
            <>
              <dt>Excerpt</dt>
              <dd className="review-detail-excerpt">{row.description_excerpt}</dd>
            </>
          )}
          {createdLine && (
            <>
              <dt>Project</dt>
              <dd>{createdLine}</dd>
            </>
          )}
          {newParts && (
            <>
              <dt>New parts</dt>
              <dd data-bundle-new-parts="true">{newParts}</dd>
            </>
          )}
        </dl>
      </section>

      <section className="inspector-sec">
        <BundlePrimaryAction
          row={row}
          canContribute={canContribute}
          canScan={canScan}
          scan={scan}
          actionsLocked={actionsLocked}
          name={name}
          shape={shape}
          excluded={excluded}
          onCreated={onCreated}
          onArranged={onArranged}
          onArchiveCreated={onArchiveCreated}
          onScanChanged={onScanChanged}
          onUnauthorized={onUnauthorized}
        />
        {canContribute && (
          <div className="review-detail-actions">
            {!row.existing_project_id && mode !== null && (
              // The guided door beside the create: it reads the same parse the
              // one-step door would submit. It is a SECONDARY control, never a
              // second primary.
              lockedReason === null ? (
                <Button
                  size="sm"
                  data-guided-open="true"
                  title={actableReason(row) ?? undefined}
                  onClick={onOpenGuided}
                >
                  {guidedLabel}
                </Button>
              ) : (
                <Button
                  size="sm"
                  data-guided-open="true"
                  disabled
                  reason={lockedReason}
                  onClick={onOpenGuided}
                >
                  {guidedLabel}
                </Button>
              )
            )}
            {enrichLabel !== null &&
              (lockedReason === null ? (
                <Button
                  size="sm"
                  data-bundle-enrich="true"
                  title="Read the creator and licence from the bundle's source page (only empty fields are filled)"
                  onClick={onEnrich}
                >
                  {enrichLabel}
                </Button>
              ) : (
                <Button
                  size="sm"
                  data-bundle-enrich="true"
                  disabled
                  reason={lockedReason}
                  onClick={onEnrich}
                >
                  {enrichLabel}
                </Button>
              ))}
            <Button
              size="sm"
              variant="ghost"
              {...disabledWithReason(lockedReason)}
              onClick={onDismiss}
            >
              {dismissLabel}
            </Button>
            {enrichReason !== null && (
              // Deliberately NOT a live region and not `role=alert`: the queue
              // already speaks through exactly two polite regions (the selection
              // count and the notice, both outside this aside), and a third would
              // re-announce this same sentence on every ArrowDown. It lives inside
              // `canContribute` because it stands where the door would: a viewer
              // sees neither the door nor the reason why there is none.
              <span className="review-detail-reason" data-bundle-enrich-reason="true">
                {enrichReason}
              </span>
            )}
          </div>
        )}
        {arrangable && (
          // The whole door: a shape the server cannot enact yet needs its files
          // moved first. The door is ONE action and the moves are information -
          // nothing is written until the operator presses it. Keyed by row AND
          // shape so a row or shape change resets the door instead of painting
          // one bundle's moves under another's title.
          <SplitAndCreatePanel
            key={guidedKey}
            bundleKey={row.key}
            shape={shapeName}
            canContribute={canContribute}
            onChanged={onArranged}
            onUnauthorized={onUnauthorized}
          />
        )}
      </section>

      {/* What this row may be imported as, when there is a choice to make. One
          chooser, in the inspector: the option in the list must stay free of
          focusable controls, and the choice belongs beside the facts it changes.
          A row the server offers one shape for is not a question, so nothing
          renders at all - not an empty wrapper. */}
      {importMatches(row).length > 1 && (
        <section className="inspector-sec review-detail-facts">
          <div className="flex flex-wrap items-center gap-2" role="radiogroup" aria-label="Import as">
            {importMatches(row).map(entry => {
              const value = entry.shape;
              // A reading the server cannot enact is VISIBLE and SELECTABLE: the
              // operator may choose it precisely so the split door below can
              // approve the moves that make it true. Its radio stays a normal
              // control; only the create doors refuse while it stands, and the
              // server's own `note` says why.
              const blocked = !isEnactable(entry);
              return (
                <div
                  key={value}
                  className="flex flex-wrap items-center gap-2"
                  data-bundle-shape-blocked={blocked ? "true" : undefined}
                  title={blocked ? (entry.note ?? undefined) : undefined}
                >
                  <Radio
                    label={shapeLabel(value)}
                    name={`bundle-shape-${row.key}`}
                    value={value}
                    checked={value === shapeName}
                    onChange={() => onChooseShape(value)}
                    {...disabledWithReason(lockedReason)}
                  />
                  {blocked && entry.note && (
                    <span className="review-detail-reason">{entry.note}</span>
                  )}
                </div>
              );
            })}
          </div>
          {/* What the chosen shape would import, and the server's own note about
              it, so the operator can see WHY `manual` is on offer rather than
              only that it is. */}
          {match && <span data-bundle-shape-counts="true">{shapeCountsLine(match)}</span>}
          {match?.note && <span className="review-detail-reason">{match.note}</span>}
        </section>
      )}

      {/* The compound row's breakdown. Only a row imported AS compound has
          groups to decide about - a manual import takes the whole folder, so the
          chooser above is the only control that applies then - and only a row
          with groups renders it, so every other pane is exactly as it was; the
          checkboxes are the operator's only say in what the project contains,
          and they exist solely for a group the server will let us exclude. */}
      {shapeName === SHAPE_COMPOUND && groups.length > 0 && (
        <section className="inspector-sec review-detail-facts" role="group" aria-label="Groups in this bundle">
          {groups.map(group => (
            <div key={group.name} className="flex flex-wrap items-center gap-2">
              <span>{`${group.name} - ${countLabel(group.model_count, "part", "parts")}`}</span>
              {group.foreign && <span className="review-detail-reason">unrelated</span>}
              {/* Both gates, because the server refuses either refusal:
                  `not_a_foreign_group` for the row's own part and
                  `not_separable_group` for one that was never a row of its own. A
                  checkbox the server would reject is a trap. */}
              {group.foreign && group.separable && canContribute && (
                // Left as a raw control on purpose: its accessible name comes
                // from the `aria-label` (`Include {name}`) while its visible text
                // is a sibling, and `Checkbox`'s Labelling union refuses a label
                // and an `aria-label` at once - converting it would either move
                // the accessible name or nest a second label.
                <label className="review-toggle">
                  <input
                    type="checkbox"
                    aria-label={`Include ${group.name}`}
                    // Checked means "in the project": absence from the excluded
                    // list is the default, so a fresh row sends no
                    // `exclude_groups` at all.
                    checked={!excluded.includes(group.name)}
                    onChange={event => onToggleGroupExclusion(group.name, event.target.checked)}
                  />
                  <span>Include</span>
                </label>
              )}
            </div>
          ))}
        </section>
      )}

      {/* The guided door, mounted below the action row so one read can finish the
          import. A stale key never matches, so a row or shape change unmounts it.
          Its own Import project is the SAME create door. */}
      {guidedOpen && (
        <GuidedImportPanel
          key={guidedKey}
          row={row}
          canContribute={canContribute}
          name={nameValue}
          onNameChange={onNameChange}
          onChanged={onArranged}
          onUnauthorized={onUnauthorized}
        />
      )}
    </>
  );
}
