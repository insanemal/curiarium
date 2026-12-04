// The bundle queue's detail pane: everything about the active row, and the
// controls that act on it.
//
// The pane owns the controls on purpose. The listbox keeps exactly ONE tab stop
// and nothing focusable inside a `role="option"`, so every control a row needs -
// the shape chooser, the group checkboxes, the name field, the create door - has
// to live here. It replaces the two-state card the row used to open.
//
// There is no direct write anywhere in this pane. A create is the shared
// operation surface: the door is a TRIGGER, so the plan is asked for on PRESS
// (never on a row change), the review is shown, and the only request that
// writes is the operation submit.

import React from "react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import type { ResolvedTheme } from "../../lib/settings";
import ArchiveExtractAction from "../archive/ArchiveExtractAction";
import OperationPanel from "../operations/OperationPanel";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import Radio from "../primitives/Radio";
import { type BundleCreateParams, bundleCreateParams } from "./bundleCreate";
import {
  BLOCKED_REASON_ARCHIVE_ONLY,
  BLOCKED_REASON_LABELS,
  SHAPE_COMPOUND,
  actableMode,
  actableReason,
  activeShape,
  archiveLine,
  canExtractAndCreate,
  countLabel,
  countsLine,
  coverLine,
  createdProjectLine,
  enrichUnavailableLine,
  enrichmentLine,
  extractPathFor,
  importMatches,
  isArrangable,
  isCreatable,
  isEnactable,
  needsStorageScan,
  newPartsLine,
  shapeLabel,
  statusLine,
} from "./bundleRows";
import { CREATE_TRIGGER_LABEL, enrichActionLabel, shapeCountsLine } from "./bundleQueueCopy";
import { CoverThumb } from "./BundleQueueChrome";
import ExtractAndCreatePanel from "./ExtractAndCreatePanel";
import GuidedImportPanel from "./GuidedImportPanel";
import ScanStorageAction from "./ScanStorageAction";
import SplitAndCreatePanel from "./SplitAndCreatePanel";
import type { LibraryScanState } from "./useLibraryScan";

type Props = {
  /** The row the list says is active, or null when the queue has none. */
  row: BundleDetectItem | null;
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
  /** One extraction landed; the host owns the settle and the refetch. */
  onExtracted: (results: ArchiveExtractResult[]) => void;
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
  onExtracted,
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
  // A chosen reading the server cannot enact is not a create: the door refuses
  // it and the split door beside it is the only way to make it true. The reason
  // is the server's own note, the same one the radio carries, so the client
  // still invents no copy.
  const unenactable = match !== undefined && !isEnactable(match);

  // Why a door on this row is shut, in the sentence the operator can read, or
  // null when it can act. `actionsLocked` is a busy state and outranks every
  // precondition (the queue already says a write owns it), then the two ways a
  // create is refused: a shape the server cannot enact yet, and a row it cannot
  // create at all. The third sentence is the row's OWN blocked reason - already
  // printed in the facts above - not `actableReason(row)`, which is a positive
  // sentence for an ENABLED guided door and is null exactly for a blocked row:
  // using it here would leave the create door open on a row that cannot be
  // created.
  const createReason =
    actionsLocked
      ? "Another write is in progress"
      : unenactable
        ? "This match needs its files extracted first"
        : !isCreatable(row)
          ? BLOCKED_REASON_LABELS[BLOCKED_REASON_ARCHIVE_ONLY]
          : null;
  // The two doors beside the create door answer to the busy state alone.
  const lockedReason = actionsLocked ? "Another write is in progress" : null;

  const archive = archiveLine(row);
  const extractPath = extractPathFor(row);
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

  // The create body is built by the ONE shaping module, from the row and the
  // operator's decisions alone. `auto` rides only on a row the server's own band
  // says it can do in one step.
  const params: BundleCreateParams = bundleCreateParams(row, {
    name,
    shape,
    excludeGroups: excluded,
    auto: mode === "auto",
  });

  return (
    <>
      <h2 className="review-detail-title">{row.title}</h2>
      <div className="review-detail-facts">
        <span>{statusLine(row)}</span>
        <span className="font-mono">{row.rel_path}</span>
        <span>{countsLine(row)}</span>
        <CoverThumb cover={row.cover} theme={theme} />
        <span>{coverLine(row)}</span>
        {archive && <span>{archive}</span>}
        {row.creator && <span>{`Creator ${row.creator}`}</span>}
        {row.licence && <span>{`Licence ${row.licence}`}</span>}
        {row.source_url && <span>{`Source ${row.source_url}`}</span>}
        <span>{`Detected by ${row.detector} (${row.metadata_shape})`}</span>
        {/* What the vendor's page supplied, set apart from the detector's own
            verdict above so a reader can tell the two apart. */}
        {enrichment && <span data-bundle-enrichment="true">{enrichment}</span>}
        {row.description_excerpt && (
          <span className="review-detail-excerpt">{row.description_excerpt}</span>
        )}
        {createdLine && <span>{createdLine}</span>}
        {newParts && <span data-bundle-new-parts="true">{newParts}</span>}
      </div>
      {/* An unregistered folder is the one verdict a scan can change, so this
          row's action lives in the detail pane: the option in the list must keep
          NO focusable control, and the listbox keeps exactly one tab stop - like
          the import-shape chooser. */}
      {canScan && needsStorageScan(row) && (
        <ScanStorageAction
          state={scan}
          canContribute={canScan}
          surface="detail"
          scope={row.key}
          onChanged={onScanChanged}
        />
      )}
      {/* What this row may be imported as, when there is a choice to make. One
          chooser, in the detail pane: the option in the list must stay free of
          focusable controls, and the choice belongs beside the facts it changes.
          A row the server offers one shape for is not a question, so nothing
          renders at all - not an empty wrapper. */}
      {importMatches(row).length > 1 && (
        <div className="review-detail-facts">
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
        </div>
      )}
      {/* The compound row's breakdown. Only a row imported AS compound has
          groups to decide about - a manual import takes the whole folder, so the
          chooser above is the only control that applies then - and only a row
          with groups renders it, so every other pane is exactly as it was; the
          checkboxes are the operator's only say in what the project contains,
          and they exist solely for a group the server will let us exclude. */}
      {shapeName === SHAPE_COMPOUND && groups.length > 0 && (
        <div className="review-detail-facts" role="group" aria-label="Groups in this bundle">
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
        </div>
      )}
      {canContribute && (
        <>
          {/* An already-created row has nothing to create, so the name field and
              the door go rather than sitting disabled. */}
          {!row.existing_project_id && (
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
          <div className="review-detail-actions">
            {!row.existing_project_id && (
              <>
                {/* The ONE create door. Trigger, not inline: the plan is asked
                    for on PRESS, so moving the active row never posts a plan the
                    operator did not ask for, and the review is the only place the
                    action appears. */}
                <OperationPanel
                  workflow="create-project"
                  target={row.key}
                  params={params as unknown as Record<string, unknown>}
                  canContribute={canContribute}
                  variant="trigger"
                  triggerLabel={CREATE_TRIGGER_LABEL}
                  dataPrefix="create"
                  // The row's own sentence rather than a bare boolean: F13 was a
                  // dead primary with no tooltip and no adjacent reason.
                  gate={disabledWithReason(createReason)}
                  // ONE completion signal, read off the operation's own step
                  // result: a landing and a bump are alternatives, never both.
                  // `onChanged` is deliberately not wired here - it fires for any
                  // terminal row, and a create that landed would then refetch the
                  // list it just navigated to.
                  onResult={operation => {
                    const step = operation.steps.find(entry => entry.op === "create-project");
                    const projectId = step?.result?.project_id;
                    onCreated(typeof projectId === "string" && projectId ? projectId : null);
                  }}
                  onUndo={onArranged}
                  onUnauthorized={onUnauthorized}
                />
                {mode !== null &&
                  (lockedReason === null ? (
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
                  ))}
              </>
            )}
            {lockedReason === null ? (
              <Button size="sm" onClick={onDismiss}>
                {dismissLabel}
              </Button>
            ) : (
              <Button size="sm" disabled reason={lockedReason} onClick={onDismiss}>
                {dismissLabel}
              </Button>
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
          {/* The extract-and-create door: ONE server-computed plan and one
              action, exactly as the split door beside it. Keyed by the archive
              path so a row change remounts the panel and plans the new archive
              rather than painting the old one's preview. */}
          {canExtractAndCreate(row) && extractPath !== null && (
            <ExtractAndCreatePanel
              key={extractPath}
              archivePath={extractPath}
              canContribute={canContribute}
              name={name}
              onChanged={onArchiveCreated}
              onUnauthorized={onUnauthorized}
            />
          )}
          {/* The guided door, mounted below the action row beside the split door
              so one read can finish the import. A stale key never matches, so a
              row or shape change unmounts it. Its own Import project is the SAME
              create door. */}
          {guidedOpen && (
            <GuidedImportPanel
              key={guidedKey}
              row={row}
              canContribute={canContribute}
              initialName={name}
              onChanged={onArranged}
              onUnauthorized={onUnauthorized}
            />
          )}
        </>
      )}
      {/* The zip-only door. The queue passes the real capability through, unlike
          the settings card, which sat behind an editor-only gate; the component
          hides itself below contributor and the route enforces `require_contribute`. */}
      {extractPath !== null && (
        <ArchiveExtractAction
          // React reuses this instance across a row change, so a mid-stage
          // `stage`/`entries` would survive while `path` and `label` move on - the
          // operator would confirm one archive and extract another. Keying remounts
          // back to idle, and the mount-time focus skip keeps the caret.
          key={extractPath}
          canContribute={canContribute}
          path={extractPath}
          label={row.title}
          variant="detail"
          // A second extract landing while the run's settle is pending would run a
          // second settle and a second refetch, so this action refuses at every
          // stage while the run owns the queue's writes.
          disabled={actionsLocked}
          // The two doors - this AT-safe button and the dialog the
          // blocked-reason cell / Enter / bulk bar open - share the host's
          // handler, so neither can refresh differently.
          onExtracted={result => {
            onExtracted([result]);
          }}
        />
      )}
    </>
  );
}
