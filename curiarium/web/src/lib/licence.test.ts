import { describe, expect, it } from "vitest";

import {
  NO_LICENCE_RECORDED,
  licenceLabel,
  licenceVerdict,
} from "./licence";

describe("licenceVerdict", () => {
  /**
   * Every spelling of nothing the library, an importer, or a human has produced,
   * including the ones that differ only by case, punctuation or a leading
   * article. They must be ONE answer, because a reader learns nothing from
   * being told that today's nothing is spelled "n/a".
   */
  const NOTHING: ReadonlyArray<[string, string | null | undefined]> = [
    ["null", null],
    ["undefined", undefined],
    ["the empty string", ""],
    ["one space", " "],
    ["tabs and newlines", "\t\n "],
    ["unknown", "unknown"],
    ["Unknown", "Unknown"],
    ["UNKNOWN", "UNKNOWN"],
    ["licence unknown", "licence unknown"],
    ["licence unknown, capitalised", "Licence unknown"],
    ["license unknown", "license unknown"],
    ["licence unknown, hyphenated", "licence-unknown"],
    ["no licence", "no licence"],
    ["no license", "no license"],
    ["none", "none"],
    ["None", "None"],
    ["(none)", "(none)"],
    ["n/a", "n/a"],
    ["N/A", "N/A"],
    ["na", "na"],
    ["n.a.", "n.a."],
    ["not applicable", "not applicable"],
    ["not set", "not set"],
    ["not specified", "not specified"],
    ["unspecified", "unspecified"],
    ["tbd", "TBD"],
    ["null, the word", "null"],
    ["a hyphen", "-"],
    ["an en dash", "\u2013"],
    ["an em dash", "\u2014"],
    ["a question mark", "?"],
  ];

  it.each(NOTHING)("collapses %s to the one unknown verdict", (_case, raw) => {
    const verdict = licenceVerdict(raw);
    expect(verdict.kind).toBe("unknown");
  });

  it("gives a blank field the sentence about nothing being recorded", () => {
    expect(licenceVerdict(null)).toEqual({
      kind: "unknown",
      reason: NO_LICENCE_RECORDED,
    });
    expect(licenceVerdict("   ")).toEqual({
      kind: "unknown",
      reason: NO_LICENCE_RECORDED,
    });
  });

  it("quotes a filler value back instead of pretending the field was blank", () => {
    // The importer stored a word, not a licence: quoting it is what lets an
    // operator see that the source said "n/a" rather than nothing at all.
    expect(licenceVerdict("n/a")).toEqual({
      kind: "unknown",
      reason: "\u201cn/a\u201d records no licence",
    });
    expect(licenceVerdict("-")).toEqual({
      kind: "unknown",
      reason: "\u201c-\u201d records no licence",
    });
  });

  /**
   * SCREENS §4's table, extended to every value the real 152-project library
   * holds. Each row is a distinct stored spelling; the label is the one short
   * form that licence gets.
   */
  const CANONICAL: ReadonlyArray<[string, string]> = [
    // Creative Commons with no version given: 41 rows of the real library.
    ["cc", "CC (version not given)"],
    ["CC", "CC (version not given)"],

    // Share Alike: 8 `cc-sa` rows plus Thingiverse's long name.
    ["cc-sa", "CC BY-SA"],
    ["cc by-sa", "CC BY-SA"],
    ["CC BY-SA", "CC BY-SA"],
    ["CC-BY-SA", "CC BY-SA"],
    ["Creative Commons - Attribution - Share Alike", "CC BY-SA"],

    // Attribution only: 6 rows of the long name.
    ["cc-by", "CC BY"],
    ["CC BY", "CC BY"],
    ["CC-BY", "CC BY"],
    ["Creative Commons - Attribution", "CC BY"],

    // Non-Commercial: 12 `CC BY-NC` rows plus its long name.
    ["cc-nc", "CC BY-NC"],
    ["CC BY-NC", "CC BY-NC"],
    ["CC-BY-NC", "CC BY-NC"],
    ["Creative Commons - Attribution - Non-Commercial", "CC BY-NC"],

    // Non-Commercial Share Alike: 13 `CC BY-NC-SA` rows plus its long name.
    ["cc-nc-sa", "CC BY-NC-SA"],
    ["CC BY-NC-SA", "CC BY-NC-SA"],
    ["CC-BY-NC-SA", "CC BY-NC-SA"],
    ["Creative Commons - Attribution - Non-Commercial - Share Alike", "CC BY-NC-SA"],

    // No Derivatives: 1 long-name row.
    ["cc-nd", "CC BY-ND"],
    ["CC BY-ND", "CC BY-ND"],
    ["Creative Commons - Attribution - No Derivatives", "CC BY-ND"],

    // Non-Commercial No Derivatives: 2 rows.
    ["cc-nc-nd", "CC BY-NC-ND"],
    ["CC BY-NC-ND", "CC BY-NC-ND"],
    ["CC-BY-NC-ND", "CC BY-NC-ND"],

    // Public domain: 1 `pd0` row. `pd0` is Thingiverse's token and is NOT `cc0`,
    // but both record the same public-domain dedication.
    ["pd0", "CC0"],
    ["cc0", "CC0"],
    ["CC0", "CC0"],
    ["public domain", "CC0"],
  ];

  it.each(CANONICAL)("canonicalises %s to %s", (raw, label) => {
    expect(licenceVerdict(raw)).toEqual({ kind: "known", label, canonical: true });
  });

  it("is case- and punctuation-insensitive about the canonical forms", () => {
    // The same licence written three ways is ONE label, which is the whole point.
    const labels = ["cc-sa", "CC BY-SA", "Creative Commons - Attribution - Share Alike"].map(
      raw => licenceLabel(raw),
    );
    expect(new Set(labels).size).toBe(1);
    expect(labels[0]).toBe("CC BY-SA");
  });

  /**
   * The third outcome: a real term this module does not know. It is printed as
   * stored. Blanking it would be inventing data and would hide a licence the
   * operator actually recorded, so this case is tested as hard as the others.
   */
  const AS_STORED: ReadonlyArray<[string, string]> = [
    ["MIT", "MIT"],
    ["Apache-2.0", "Apache-2.0"],
    ["GPL-3.0-or-later", "GPL-3.0-or-later"],
    ["CC-BY-4.0", "CC-BY-4.0"],
    ["All rights reserved by the designer", "All rights reserved by the designer"],
    ["CC BY-NC-SA 4.0", "CC BY-NC-SA 4.0"],
  ];

  it.each(AS_STORED)("prints %s as stored", (raw, label) => {
    expect(licenceVerdict(raw)).toEqual({ kind: "known", label, canonical: false });
  });

  it("tidies whitespace in an unrecognised value without changing a character", () => {
    // An import that wrote a double space should not paint a gap in a table
    // cell, but the words are the operator's and are left exactly as written.
    expect(licenceVerdict("  MIT  ")).toEqual({
      kind: "known",
      label: "MIT",
      canonical: false,
    });
    expect(licenceVerdict("Some  custom\tlicence")).toEqual({
      kind: "known",
      label: "Some custom licence",
      canonical: false,
    });
  });

  it("never blanks a value it does not recognise", () => {
    // The failure this guards is a "helpful" normaliser that returns unknown for
    // anything off its list, which would silently delete a real licence.
    for (const [raw, label] of AS_STORED) {
      const verdict = licenceVerdict(raw);
      expect(verdict.kind).toBe("known");
      expect(verdict.kind === "known" ? verdict.label : "").toBe(label);
      expect(verdict.kind === "known" ? verdict.label.trim() : "").not.toBe("");
    }
  });

  /**
   * The real 152-project library, measured against its live database rather than
   * guessed: these are ALL eleven distinct non-null `licence` values and how
   * many rows hold each (the twelfth "value" is NULL, 62 rows). Pinning the whole
   * measured set is what makes "extended to the values the real library holds"
   * checkable instead of a claim in a comment.
   */
  const MEASURED_LIBRARY: ReadonlyArray<[string, number, string | null]> = [
    ["cc", 41, "CC (version not given)"],
    ["CC BY-NC-SA", 13, "CC BY-NC-SA"],
    ["CC BY-NC", 12, "CC BY-NC"],
    ["cc-sa", 8, "CC BY-SA"],
    ["Creative Commons - Attribution", 6, "CC BY"],
    ["Creative Commons - Attribution - Share Alike", 2, "CC BY-SA"],
    ["Creative Commons - Attribution - Non-Commercial - Share Alike", 2, "CC BY-NC-SA"],
    ["Creative Commons - Attribution - Non-Commercial", 2, "CC BY-NC"],
    ["CC BY-NC-ND", 2, "CC BY-NC-ND"],
    ["pd0", 1, "CC0"],
    ["Creative Commons - Attribution - No Derivatives", 1, "CC BY-ND"],
  ];

  it.each(MEASURED_LIBRARY)(
    "maps the measured library value %s (%i rows) to %s",
    (raw, _rows, label) => {
      expect(licenceLabel(raw)).toBe(label);
    },
  );

  it("gives the eleven measured spellings eight labels, not eleven", () => {
    // The point of the exercise: eleven stored spellings are eight licences. If a
    // long Thingiverse form ever stops resolving, this set grows.
    const labels = new Set(MEASURED_LIBRARY.map(([raw]) => licenceLabel(raw)));
    expect(labels).toEqual(
      new Set([
        "CC (version not given)",
        "CC BY",
        "CC BY-NC",
        "CC BY-NC-ND",
        "CC BY-NC-SA",
        "CC BY-ND",
        "CC BY-SA",
        "CC0",
      ]),
    );
  });
});

describe("licenceLabel", () => {
  it("returns the canonical label for a known term", () => {
    expect(licenceLabel("cc-sa")).toBe("CC BY-SA");
    expect(licenceLabel("pd0")).toBe("CC0");
  });

  it("returns the stored value for an unrecognised one", () => {
    expect(licenceLabel("MIT")).toBe("MIT");
  });

  it("returns null when nothing is recorded", () => {
    expect(licenceLabel(null)).toBeNull();
    expect(licenceLabel(undefined)).toBeNull();
    expect(licenceLabel("")).toBeNull();
    expect(licenceLabel("   ")).toBeNull();
    expect(licenceLabel("unknown")).toBeNull();
    expect(licenceLabel("n/a")).toBeNull();
  });
});
