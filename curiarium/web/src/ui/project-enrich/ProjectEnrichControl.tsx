// The project page's one enrichment control: read the vendor page the project's
// `_bundle` marker names, show what it said, and - only after a second, visible
// consent - write the blank fields it filled.
//
// It is a DOOR, not a second implementation: the run is one persisted `enrich`
// operation submitted through `enrichBundles`, so the global status chip and
// Review -> Operations narrate it. Nothing here plans or submits an operation
// itself, and nothing here composes progress ("2 of 3"): the operator sees the
// read button, then the answer.

import { useState, type ReactElement } from "react";

import { enrichBundles, type BundleEnrichItemResult } from "../../lib/api/bundles";
import { UnauthorizedError } from "../../lib/api/http";
import { updateProject, type Project, type ProjectPatch } from "../../lib/api/projects";
import { formatDate } from "../../lib/format";
import { notifyInfo } from "../../lib/toast";
import {
  ENRICH_FIELDS,
  enrichCandidate,
  isNonBlankString,
  type EnrichCandidate,
  type EnrichField,
} from "./enrichCandidate";

type Props = {
  /** The project on screen. Its current values decide what may be written. */
  project: Project;
  /** The page's contribute capability, required and never defaulted; the
   *  client's mirror of the server's own `require_contribute` on the PATCH. It
   *  is never authorization - the server stays the authority, and a 401
   *  mid-flight is reported through `onUnauthorized`. */
  canContribute: boolean;
  /** App splices the returned row into its project list. */
  onProjectUpdated: (project: Project) => void;
  /** Session expiry is the host's news, not this control's. */
  onUnauthorized?: () => void;
};

/** The read the control last completed, tied to the marker key it answered. */
type Answer = { key: string; result: BundleEnrichItemResult };

/** How each field is named in the preview. */
const FIELD_LABEL: Record<EnrichField, string> = {
  creator: "Creator",
  licence: "Licence",
  licence_url: "Licence URL",
};

/** How each field is named in an action label ("Save creator"). */
const SAVE_WORD: Record<EnrichField, string> = {
  creator: "creator",
  licence: "licence",
  licence_url: "licence URL",
};

/** The page answered, but every field it filled is already set here. */
const NOTHING_APPLICABLE = "The page answered, but this project is not missing any of what it said.";

const READ_FAILED = "Failed to read the source page.";
const WRITE_FAILED = "Failed to save the project details.";
/** `enrichBundles` reached no row for this key: the run answered nothing. */
const NO_ANSWER = "The source page answered nothing for this bundle.";

const FOCUS_VISIBLE =
  "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2";
const BUTTON_SECONDARY = `inline-flex items-center gap-1.5 rounded-md border border-panel-strong px-3 py-2 text-sm transition-colors hover:bg-panel-soft disabled:opacity-60 ${FOCUS_VISIBLE}`;

function isEnrichField(value: string): value is EnrichField {
  return value === "creator" || value === "licence" || value === "licence_url";
}

/** The server's sentence for a failure, or the caller's own fallback. */
function errorSentence(err: unknown, fallback: string): string {
  return err instanceof Error && err.message.trim() ? err.message : fallback;
}

/**
 * The fields this answer may write: what the page reported (`filled`), that
 * this project is still missing, and that the answer actually carries a value
 * for. Recomputed from the CURRENT project every time it is asked, so a field
 * the operator (or another tab) filled meanwhile is never overwritten.
 */
function applicableFields(
  candidate: EnrichCandidate,
  result: BundleEnrichItemResult,
): EnrichField[] {
  return result.filled.filter(
    (field): field is EnrichField =>
      isEnrichField(field) && candidate.empty.includes(field) && isNonBlankString(result[field]),
  );
}

/** The PATCH body: the applicable fields only, never `source_url`. */
function patchFor(fields: readonly EnrichField[], result: BundleEnrichItemResult): ProjectPatch {
  const patch: ProjectPatch = {};
  for (const field of fields) patch[field] = result[field];
  return patch;
}

/** The action's label, naming exactly what it will write. */
function applyLabel(fields: readonly EnrichField[]): string {
  if (fields.length === ENRICH_FIELDS.length) return "Save all three details";
  return `Save ${fields.map(field => SAVE_WORD[field]).join(" and ")}`;
}

/** The write's confirmation, naming the fields that were saved. */
function savedSentence(fields: readonly EnrichField[]): string {
  if (fields.length === ENRICH_FIELDS.length) return "Saved all three details.";
  return `Saved the ${fields.map(field => SAVE_WORD[field]).join(" and ")}.`;
}

/**
 * What a non-filling answer says, verbatim: a refusal names the env var the
 * site needs, `unavailable`/`unknown` name the bundle's own reason, and a status
 * this client does not know still says what the server said. `fetched` and
 * `cached` fill, so they answer null here - and `cached` is NOT a refusal:
 * `bundle_enrich.fills` applies the record whatever its freshness.
 */
function statusNote(result: BundleEnrichItemResult): string | null {
  switch (result.status) {
    case "fetched":
    case "cached":
      return null;
    case "refused":
      return isNonBlankString(result.reason)
        ? result.reason
        : "The source page refused to be read.";
    case "unavailable":
      return isNonBlankString(result.reason)
        ? result.reason
        : "This bundle names no vendor id, so there is no page to read.";
    case "unknown":
      return isNonBlankString(result.reason)
        ? result.reason
        : "This bundle is not a live folder any more.";
    default:
      return isNonBlankString(result.reason)
        ? result.reason
        : "The source page answered with a status this app does not know.";
  }
}

/**
 * Mounted in the project's Details panel. Renders null - no wrapper, no
 * reserved space, no request - for a viewer, for a project with every detail
 * set, and for a project with no `_bundle` marker: `enrichCandidate` is the one
 * predicate, and this control adds no second opinion about when it exists.
 */
export default function ProjectEnrichControl({
  project,
  canContribute,
  onProjectUpdated,
  onUnauthorized,
}: Props): ReactElement | null {
  const candidate = enrichCandidate(project, canContribute);
  const [answerState, setAnswerState] = useState<Answer | null>(null);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (candidate === null) return null;

  // A local `const` after the guard, because the two handlers below are hoisted
  // function declarations: TypeScript cannot carry the narrowing into them, and
  // this is the same value rather than a second opinion.
  const ready: EnrichCandidate = candidate;

  // An answer belongs to the marker key it was read for; a project switch
  // therefore shows nothing rather than the previous project's page.
  const answer = answerState !== null && answerState.key === ready.key ? answerState : null;
  const result = answer === null ? null : answer.result;
  const applicable = result === null ? [] : applicableFields(ready, result);
  // A refusal/unavailable/unknown answer says why; a filling one says what it
  // filled (`filled`), and only a filling answer can carry the write action.
  const note = result === null ? null : statusNote(result);
  const filled = note === null ? result : null;

  /** Consent 1: read the page the marker names. One request, no options. */
  async function readPage(): Promise<void> {
    if (reading || saving) return;
    setReading(true);
    setError(null);
    setAnswerState(null);
    try {
      const report = await enrichBundles([ready.key]);
      const result =
        report.results.find(entry => entry.key === ready.key) ?? report.results[0] ?? null;
      if (result === null) {
        setError(NO_ANSWER);
        return;
      }
      setAnswerState({ key: ready.key, result });
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setError(errorSentence(err, READ_FAILED));
    } finally {
      setReading(false);
    }
  }

  /** Consent 2: write the blank fields the page reported, and nothing else. */
  async function applyAnswer(): Promise<void> {
    if (answer === null || reading || saving) return;
    const fields = applicableFields(ready, answer.result);
    if (fields.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const fresh = await updateProject(project.id, patchFor(fields, answer.result));
      onProjectUpdated(fresh);
      notifyInfo(savedSentence(fields));
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setError(errorSentence(err, WRITE_FAILED));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div data-project-enrich-panel="true" className="mt-4 flex flex-col gap-2 text-sm">
      {answer === null && (
        <div>
          <button
            type="button"
            data-project-enrich="true"
            disabled={reading}
            onClick={() => void readPage()}
            className={BUTTON_SECONDARY}
          >
            {reading ? "Reading the source page..." : "Fill in project details"}
          </button>
        </div>
      )}

      {error !== null && (
        <p role="alert" data-project-enrich-error="true" className="text-red-500">
          {error}
        </p>
      )}

      {note !== null && (
        <p data-project-enrich-reason="true" className="text-muted">
          {note}
        </p>
      )}

      {filled !== null && applicable.length === 0 && (
        <p data-project-enrich-nothing="true" className="text-muted">
          {NOTHING_APPLICABLE}
        </p>
      )}

      {filled !== null && applicable.length > 0 && (
        <>
          <dl data-project-enrich-preview="true" className="grid gap-x-4 gap-y-1">
            {applicable.map(field => (
              <div key={field} className="min-w-0">
                <dt className="text-muted">{FIELD_LABEL[field]}</dt>
                <dd className="break-words">{filled[field]}</dd>
              </div>
            ))}
          </dl>
          {(filled.source_url || filled.fetched_at) && (
            <p className="break-all text-muted">
              Read
              {filled.source_url && (
                <a
                  href={filled.source_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={`ml-1 text-accent underline-offset-2 hover:underline ${FOCUS_VISIBLE}`}
                >
                  {filled.source_url}
                </a>
              )}
              {filled.fetched_at && (
                <span>
                  {filled.source_url ? " on " : " "}
                  {formatDate(filled.fetched_at)}
                </span>
              )}
            </p>
          )}
          <div>
            <button
              type="button"
              data-project-enrich-apply="true"
              disabled={saving}
              onClick={() => void applyAnswer()}
              className={BUTTON_SECONDARY}
            >
              {applyLabel(applicable)}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
