import { describe, expect, it } from "vitest";

import type { Asset } from "../../lib/api";
import { cardFactSegments, kindSegment, preparedBadgeLine } from "./cardFacts";

/**
 * Minimal asset fixture: only the fields the fact line is allowed to read have
 * meaningful values. Everything else is deliberately populated so the guard
 * test below can prove the function ignores it.
 */
function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "a1",
    name: "Bracket",
    filename: "bracket.stl",
    mime: "model/stl",
    size: 1200,
    tags: [],
    url: "/file/a1/bracket.stl",
    thumb_url: "/thumb/a1.jpg",
    supporting_file_count: 0,
    ...overrides,
  };
}

describe("cardFactSegments", () => {
  it("states the kind and extension, then the formatted size", () => {
    expect(cardFactSegments(makeAsset({ size: 1200 }))).toEqual(["Model · STL", "1.2 KB"]);
  });

  it("appends a singular supporting-file count for exactly one file", () => {
    expect(cardFactSegments(makeAsset({ size: 4096, supporting_file_count: 1 }))).toEqual([
      "Model · STL",
      "4.0 KB",
      "1 supporting file",
    ]);
  });

  it("pluralises the supporting-file count for more than one file", () => {
    expect(cardFactSegments(makeAsset({ size: 4096, supporting_file_count: 3 }))).toEqual([
      "Model · STL",
      "4.0 KB",
      "3 supporting files",
    ]);
  });

  it("keeps the kind first so the line reads kind, size, attachments", () => {
    const [first, second] = cardFactSegments(
      makeAsset({ size: 4096, supporting_file_count: 2 }),
    );
    expect(first).toBe("Model · STL");
    expect(second).toBe("4.0 KB");
  });

  it("returns a fresh array so a caller mutating it cannot poison the next call", () => {
    const asset = makeAsset({ size: 1200 });

    const first = cardFactSegments(asset);
    first.push("caller mutation");

    expect(cardFactSegments(asset)).toEqual(["Model · STL", "1.2 KB"]);
  });

  // `Asset` has no `created_at`/`added_at` column and no bbox/volume/dimensions
  // field (geometry exists only transiently inside Three.js), so an added-date
  // or dimensions segment would have to be invented. Inventing one is exactly
  // what this ticket refuses; this guard fails the moment someone tries.
  it("never invents an added-date, dimensions or volume segment", () => {
    const facts = cardFactSegments(
      makeAsset({
        size: 4096,
        supporting_file_count: 1,
        created_by: "ada",
        missing_since: "2026-10-27T11:31:34+00:00",
        prepared_print: {
          printer: "X1C",
          material: "PLA",
          nozzle_mm: 0.4,
          estimated_seconds: 7200,
          slicer: "OrcaSlicer",
          removable: true,
        },
      }),
    );

    for (const fact of facts) {
      expect(fact).not.toMatch(/added|created|dimension|mm³|bbox/i);
    }
  });

  // The function may read only `filename` (for the kind and extension), `size`
  // and `supporting_file_count`. Changing every other field must not move the
  // output, which is what keeps the fact line from quietly becoming a second
  // metadata surface.
  it("reads only filename, size and supporting_file_count", () => {
    const original = cardFactSegments(makeAsset({ size: 1200, supporting_file_count: 0 }));
    const reskinned = cardFactSegments(
      makeAsset({
        id: "other",
        name: "A completely different name",
        mime: "application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
        size: 1200,
        supporting_file_count: 0,
        tags: ["pla", "strong", "gift"],
        creator: "Grace Hopper",
        created_by: "Ada",
        missing_since: "2026-10-27T11:31:34+00:00",
        prepared_print: {
          printer: "Prusa MK3S+",
          material: "PETG",
          nozzle_mm: 0.6,
          estimated_seconds: 900,
          slicer: "PrusaSlicer",
          removable: false,
        },
      }),
    );

    expect(reskinned).toEqual(original);
  });
});

describe("kindSegment", () => {
  it("names the kind the same way the project sections do", () => {
    expect(kindSegment(makeAsset({ filename: "a.stl" }))).toBe("Model · STL");
    expect(kindSegment(makeAsset({ filename: "a.zip" }))).toBe("Archive · ZIP");
    expect(kindSegment(makeAsset({ filename: "a.png" }))).toBe("Image · PNG");
    expect(kindSegment(makeAsset({ filename: "a.txt" }))).toBe("Text · TXT");
  });

  it("says just the kind when the name carries no extension at all", () => {
    expect(kindSegment(makeAsset({ filename: "LICENCE" }))).toBe("File");
  });
});

/**
 * The prepared-print line. These expectations are byte-identical to the ones
 * `preview.test.tsx` pins for `PreparedPrintSummary` on the asset page: one
 * payload must never be described two ways, and this is the guard that catches
 * the two drifting apart.
 */
describe("preparedBadgeLine", () => {
  it("states the title and all four facts in one line", () => {
    expect(
      preparedBadgeLine({
        printer: "Prusa MK3S+",
        slicer: "PrusaSlicer",
        material: "PLA",
        nozzle_mm: 0.4,
        layer_height_mm: 0.2,
        estimated_seconds: 11520,
        format: "bgcode",
        removable: true,
      }),
    ).toBe("Prepared for Prusa MK3S+ · PrusaSlicer · PLA · 0.4 mm · 3h 12m");
  });

  it("renders the all-unknown line for an unprepared payload", () => {
    expect(
      preparedBadgeLine({
        printer: null,
        slicer: "unknown",
        material: null,
        nozzle_mm: null,
        estimated_seconds: null,
      }),
    ).toBe("Prepared print · Unknown slicer · Unknown material · Unknown nozzle · Unknown time");
  });

  it("never drops a slot, so the sentence cannot gain or lose a clause", () => {
    expect(
      preparedBadgeLine({
        printer: "",
        slicer: "OrcaSlicer",
        material: "PETG",
        nozzle_mm: 0.6,
        estimated_seconds: 900,
      }),
    ).toBe("Prepared print · OrcaSlicer · PETG · 0.6 mm · 15m");
  });
});
