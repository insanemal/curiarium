import { useId, type ReactElement, type ReactNode } from "react";

// Domain modules, never the `../../lib/api` barrel: App's own suites replace
// that barrel with a fixed object, and a named import the mock lacks throws
// "No export is defined on the mock" in files outside this ticket's touch-set.
import type { Asset } from "../../lib/api/assets";
import { formatBytes } from "../../lib/format";
import { projectsHref } from "../../lib/route";
import { formatMissingSince } from "../asset-grid/assetGridMeta";
import Link from "../Link";

/** The en dash a count that was never recorded renders as. Never `0`. */
const NO_COUNT = "\u2013";

/**
 * What a null attribution column renders as. The same words for `created_by`
 * and `created_via`, because the two columns can disagree with each other and
 * neither absence may be guessed at.
 */
const NOT_RECORDED = "Not recorded";

/** A trimmed string, or null when the server sent nothing usable. */
function recorded(value: string | null | undefined): string | null {
  const text = (value ?? "").trim();
  return text ? text : null;
}

/**
 * One labelled fact.
 *
 * `parsed` decides which half of the panel the row belongs to, and the marker
 * is an ATTRIBUTE rather than a class name: "what a person entered" and "what
 * the app read out of the file" are claims about provenance, so a test (or a
 * reader of the DOM) must be able to tell them apart without knowing this
 * file's styling.
 */
function FactRow({
  label,
  children,
  parsed = false,
}: {
  label: string;
  children: ReactNode;
  parsed?: boolean;
}): ReactElement {
  return (
    <div
      data-asset-fact={parsed ? undefined : ""}
      data-asset-parsed={parsed ? "" : undefined}
      className="flex justify-between gap-3 border-b border-panel-soft py-1 last:border-b-0"
    >
      <dt className="text-muted">{label}</dt>
      <dd className="text-right break-words">{children}</dd>
    </div>
  );
}

/**
 * The metadata panel the large-preview modal never had: one asset's facts, split
 * by who knows them.
 *
 * Three structurally distinct blocks, because the three answers are different
 * claims:
 *
 * 1. what a person entered - the name, the model's designer/source and the
 *    notes. Human-typed, editable in the editor below.
 * 2. what the app read out of the file - filename, type, size, attribution and
 *    counts. Subordinate and dashed, the shape
 *    `ui/review/GuidedImportPanel.tsx` uses for values the engine derived: a
 *    reader must not mistake them for something the operator wrote.
 * 3. where licence and source live. `Asset`/`AssetOut` have no
 *    licence/licence_url/source_url/description column at all - those are
 *    PROJECT columns, and there is no asset->projects reverse read - so the
 *    honest block says so and links to the Projects destination. It never
 *    invents a value and never renders a blank.
 *
 * Prepared print is deliberately absent: its one rendering is the page header's
 * `PreparedPrintSummary`, which owns that vocabulary (and the Clear action). A
 * second per-fact copy here would be the duplicate this panel exists to avoid,
 * so the page renders the summary and this panel lists no prepared-print fact.
 *
 * ATTRIBUTION IS THE SERVER'S, VERBATIM. `created_by` is rendered exactly as the
 * server sends it, and a null becomes the explicit `Not recorded`. It is never
 * the string `local`, and this component reads no session identity at all (no
 * `useSessionRole`, no stored username). With auth disabled `require_auth`
 * returns None, so an uploaded asset is written `created_by = NULL`
 * (`asset_service.py`), while an OPERATION is written `submitted_by = "local"`
 * from the audit context: the two attribution columns disagree, so a client
 * that guessed "local" for a file would be lying about who added it. The
 * operations queue's own `identity.username ?? ""` assumption is a separate bug
 * and must not be copied here. `created_via` gets the same discipline.
 */
export default function AssetFacts({ asset }: { asset: Asset }): ReactElement {
  const enteredHeadingId = useId();
  const parsedHeadingId = useId();
  const projectHeadingId = useId();

  const creator = recorded(asset.creator);
  const notes = recorded(asset.notes);
  const count = asset.supporting_file_count;
  const supportingFiles =
    typeof count === "number" && Number.isFinite(count) ? String(count) : NO_COUNT;

  return (
    <div className="flex flex-col gap-4 text-sm">
      <section aria-labelledby={enteredHeadingId} className="flex flex-col gap-2">
        <h2 id={enteredHeadingId} className="text-sm font-semibold">
          What a person entered
        </h2>
        <dl className="flex flex-col">
          <FactRow label="Name">{asset.name}</FactRow>
          <FactRow label="Designer or source">{creator ?? "Not set"}</FactRow>
          <FactRow label="Notes">
            {notes ? <span className="whitespace-pre-wrap">{notes}</span> : "No notes yet"}
          </FactRow>
        </dl>
      </section>

      <section
        aria-labelledby={parsedHeadingId}
        data-asset-parsed-block=""
        className="flex flex-col gap-2 rounded-md border border-dashed border-panel-strong bg-panel-soft/40 p-3 text-xs text-muted"
      >
        <h2 id={parsedHeadingId} className="text-sm font-semibold">
          What the app read out of the file
        </h2>
        {/* ONE provenance line, because every row under it makes the same
            claim: the app read this, the operator did not type it. */}
        <p>Parsed from the file</p>
        <dl className="flex flex-col">
          <FactRow parsed label="Filename">
            {asset.filename}
          </FactRow>
          <FactRow parsed label="Type">
            {asset.mime}
          </FactRow>
          <FactRow parsed label="Size">
            {formatBytes(asset.size)}
          </FactRow>
          <FactRow parsed label="Added by">
            {recorded(asset.created_by) ?? NOT_RECORDED}
          </FactRow>
          <FactRow parsed label="Added via">
            {recorded(asset.created_via) ?? NOT_RECORDED}
          </FactRow>
          {/* Only when the file IS missing: absence is the normal case, and a
              row reading "not missing" on every healthy asset would be noise. */}
          {asset.missing_since && (
            <FactRow parsed label="Missing since">
              {formatMissingSince(asset.missing_since)}
            </FactRow>
          )}
          <FactRow parsed label="Supporting files">
            {supportingFiles}
          </FactRow>
        </dl>
      </section>

      <section
        aria-labelledby={projectHeadingId}
        data-asset-project-facts=""
        className="flex flex-col gap-2 rounded-md border border-panel-strong p-3 text-xs text-muted"
      >
        <h2 id={projectHeadingId} className="text-sm font-semibold">
          Where licence and source live
        </h2>
        <p>
          Licence and source are recorded on a project, not on a file: the asset
          record has no licence or source of its own, and the library keeps no
          reverse read from a file to the projects that hold it. Open{" "}
          <Link to={projectsHref()} className="underline underline-offset-2">
            Projects
          </Link>{" "}
          to read or change them.
        </p>
      </section>
    </div>
  );
}
