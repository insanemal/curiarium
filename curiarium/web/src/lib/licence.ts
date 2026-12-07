/**
 * One licence verdict per stored value, so every surface that prints a licence
 * says the same thing about it.
 *
 * The stored value is messy because it arrives from four places: a Thingiverse
 * bundle import (vendor tokens like `cc-sa` and prose like "Creative Commons -
 * Attribution - Share Alike"), a hand-typed edit, a fill-in-from-source pass, and
 * `null` for the 62 of 152 projects that record nothing at all. Printing it raw
 * would make `cc-sa`, `CC BY-SA` and the long Thingiverse sentence look like
 * three different licences when they are one - and `"License unknown"`, `"n/a"`
 * and `""` look like three different answers when they are all "nothing".
 *
 * This module is DISPLAY ONLY. It never rewrites the stored value (Q11): the
 * editor still shows what was stored, and a save never round-trips this label
 * back into the database.
 *
 * The rule has three outcomes, and only three:
 *
 * 1. every spelling of NOTHING collapses to one {@link LicenceVerdict} of kind
 *    `unknown`, whatever case or punctuation it was written in;
 * 2. a recognised Creative Commons spelling canonicalises to ONE short label per
 *    licence (`cc`, `cc-sa` and the long Thingiverse forms all resolve);
 * 3. anything else that is not blank is a real value, and is printed as stored.
 *    A term this module does not recognise is NEVER blanked - that would be
 *    inventing data and would hide a licence the operator actually recorded.
 */

/** The one sentence a blank licence produces. */
export const UNKNOWN_LICENCE_LABEL = "Licence unknown";

/** The tooltip for a project that records no licence at all. */
export const NO_LICENCE_RECORDED = "No licence is recorded for this project";

/**
 * What a stored licence term means for display.
 *
 * `unknown` covers both "nothing is stored" and "the stored term is one of the
 * filler values an importer or a human types to mean nothing" - the two are the
 * same fact to a reader, so they get the same verdict and never three tellings.
 */
export type LicenceVerdict =
  | { kind: "unknown"; reason: string }
  | { kind: "known"; label: string; canonical: boolean };

/**
 * Fold a stored term to the key comparisons use: lowercase, then drop every
 * character that is not a letter or a digit.
 *
 * That is what makes `CC BY-SA`, `cc-sa`, `cc by sa` and `CC-BY-SA` one key, and
 * what folds every dash, slash and bracket spelling of "nothing" to either ""
 * or a bare word (`n/a` -> `na`, `-` -> "", `(none)` -> `none`).
 */
function foldLicence(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/**
 * Folded spellings that mean "no licence is recorded". Every one of them renders
 * the same unknown verdict: a reader learns nothing from being told that the
 * nothing is spelled "n/a" this time.
 */
const NOTHING: ReadonlySet<string> = new Set([
  "",
  "unknown",
  "licenceunknown",
  "licenseunknown",
  "nolicence",
  "nolicense",
  "none",
  "null",
  "na",
  "notapplicable",
  "notset",
  "notspecified",
  "unspecified",
  "tbd",
]);

/**
 * Recognised Creative Commons terms, keyed by their folded spelling, mapped to
 * the one short label each licence gets.
 *
 * The set is not a guess: it is SCREENS §4's table plus every value the real
 * 152-project library actually holds (measured against the live database - 11
 * distinct non-null terms, all resolved by the backend's own `LICENCE_TABLE` as
 * of 6.8.0). The two tables are hand-maintained in two languages and nothing at
 * runtime compares them, so `curiarium/api/tests/test_licence_table_mirror.py`
 * folds both key sets and asserts they agree in both directions, with each
 * direction's exception named exactly: API-only is `{cczero}`, and eight
 * spellings here are display-only on purpose - widening the enrichment door's
 * vocabulary past the eleven values the library actually holds is out of scope.
 * The long forms are Thingiverse's display names for the same licences as the
 * short ones, which is exactly why they must resolve to the same label.
 */
const CANONICAL: ReadonlyMap<string, string> = new Map([
  // Creative Commons with no version: the term names a licence family but not
  // which one, so the label says that rather than guessing a version.
  ["cc", "CC (version not given)"],

  ["ccsa", "CC BY-SA"],
  ["ccbysa", "CC BY-SA"],
  ["attributionsharealike", "CC BY-SA"],
  ["creativecommonsattributionsharealike", "CC BY-SA"],

  ["ccby", "CC BY"],
  ["attribution", "CC BY"],
  ["creativecommonsattribution", "CC BY"],

  ["ccnc", "CC BY-NC"],
  ["ccbync", "CC BY-NC"],
  ["attributionnoncommercial", "CC BY-NC"],
  ["creativecommonsattributionnoncommercial", "CC BY-NC"],

  ["ccncsa", "CC BY-NC-SA"],
  ["ccbyncsa", "CC BY-NC-SA"],
  ["attributionnoncommercialsharealike", "CC BY-NC-SA"],
  ["creativecommonsattributionnoncommercialsharealike", "CC BY-NC-SA"],

  ["ccnd", "CC BY-ND"],
  ["ccbynd", "CC BY-ND"],
  ["attributionnoderivatives", "CC BY-ND"],
  ["creativecommonsattributionnoderivatives", "CC BY-ND"],

  ["ccncnd", "CC BY-NC-ND"],
  ["ccbyncnd", "CC BY-NC-ND"],
  ["attributionnoncommercialnoderivatives", "CC BY-NC-ND"],
  ["creativecommonsattributionnoncommercialnoderivatives", "CC BY-NC-ND"],

  ["pd0", "CC0"],
  ["cc0", "CC0"],
  ["publicdomain", "CC0"],
]);

/**
 * Collapse a stored licence to one of exactly three answers: unknown, a
 * canonical short label, or the value as stored.
 *
 * @param raw the `licence` field, which is `string | null` on the wire and
 *            `undefined` on a partially-built object.
 */
export function licenceVerdict(raw: string | null | undefined): LicenceVerdict {
  const trimmed = (raw ?? "").trim();
  const folded = foldLicence(trimmed);

  if (NOTHING.has(folded)) {
    // Two different nothings, two different honest sentences: a blank field has
    // nothing to quote, and a filler value is worth quoting back so the reader
    // can see what the importer actually stored.
    const reason = trimmed ? `“${trimmed}” records no licence` : NO_LICENCE_RECORDED;
    return { kind: "unknown", reason };
  }

  const canonical = CANONICAL.get(folded);
  if (canonical !== undefined) return { kind: "known", label: canonical, canonical: true };

  // Not blank and not recognised: a real term. Print it as stored, with its
  // whitespace tidied (an import that wrote "CC  BY" should not paint a gap),
  // and never blank it.
  return { kind: "known", label: trimmed.replace(/\s+/g, " "), canonical: false };
}

/**
 * The label for a stored licence, or `null` when nothing is recorded - for
 * callers that only print and have their own copy for the unknown case.
 */
export function licenceLabel(raw: string | null | undefined): string | null {
  const verdict = licenceVerdict(raw);
  return verdict.kind === "known" ? verdict.label : null;
}
