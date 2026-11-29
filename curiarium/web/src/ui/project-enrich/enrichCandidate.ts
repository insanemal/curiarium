// Whether a project has anything for the vendor page to fill, and WHICH detail
// it is missing. Pure - no React, no requests - so the predicate that decides
// whether the enrichment control exists at all can be unit-tested without
// mounting, and `ui/` stays the only layer that knows about rendering.
//
// The predicate is deliberately not authorization: the server keeps that
// (`WORKFLOW_LEVELS["enrich"] = CONTRIBUTE`, `require_contribute` on the PATCH),
// and a 401 mid-flight is the host's news, not this module's.

import type { Project } from "../../lib/api/projects";

/** The three fields this control may write. `source_url` is NOT one of them:
 *  a gap there is why the control exists (the marker's page can be read), but
 *  `bundle_enrich.fills` never names it and this control never invents one. */
export type EnrichField = "creator" | "licence" | "licence_url";

/** The marker key to read, and the fields it may fill, in display order. */
export type EnrichCandidate = { key: string; empty: EnrichField[] };

/** The one order the fields are read, rendered and written in. */
export const ENRICH_FIELDS: readonly EnrichField[] = ["creator", "licence", "licence_url"];

/** Whether a value is a string with something in it. Untrusted JSON and wire
 *  values both pass through here, so a string is the type test. */
export function isNonBlankString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** Whether a field still needs a value; `null`/absent counts as blank. */
function isBlank(value: string | null | undefined): boolean {
  return !isNonBlankString(value);
}

/**
 * The marker's key: storage-root-relative, exactly as the server's
 * `_enrich_keys` demands, so nothing is transformed here. `metadata_json` is
 * untrusted, so a `_bundle` that is not an object - or a key that is not a
 * non-blank string - is simply no marker rather than a throw.
 */
function markerKey(project: Project): string | null {
  const bundle: unknown = project.metadata_json?._bundle;
  if (typeof bundle !== "object" || bundle === null || Array.isArray(bundle)) return null;
  const key = (bundle as Record<string, unknown>).key;
  return isNonBlankString(key) ? key.trim() : null;
}

/**
 * null when this project has nothing to fill, or no marker to fill it from, or
 * the viewer may not write. Non-null only when all three hold: the viewer may
 * contribute, the project carries a usable `_bundle.key`, and at least one of
 * `creator | licence | licence_url | source_url` is blank.
 */
export function enrichCandidate(project: Project, canContribute: boolean): EnrichCandidate | null {
  if (!canContribute) return null;
  const key = markerKey(project);
  if (key === null) return null;
  const empty = ENRICH_FIELDS.filter(field => isBlank(project[field]));
  // `source_url` is a gap too - it is the page the control would read - but it
  // is never written, so it never appears in `empty`.
  if (empty.length === 0 && !isBlank(project.source_url)) return null;
  return { key, empty };
}
