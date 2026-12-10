import { describe, expect, it } from "vitest";

import type { BundleDetectItem } from "../../lib/api/bundles";
import { bundleCreateName, bundleCreateParams } from "./bundleCreate";

function makeRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return {
    key: "import/Moai",
    rel_path: "import/Moai",
    title: "Moai",
    name_suggestion: "Moai statue",
    creator: null,
    licence: null,
    licence_url: null,
    source_url: null,
    detector: "engine:one-project",
    confidence: "high",
    metadata_shape: "one-project",
    description_excerpt: null,
    model_count: 3,
    image_count: 1,
    text_count: 0,
    other_count: 0,
    archive_count: 0,
    cover: { asset_id: null, rel_path: null, reason: "none", url: null, thumb_url: null },
    images: [],
    status: "ready",
    blocked_reason: null,
    groups: [],
    archive: null,
    dismissed: false,
    existing_project_id: null,
    existing_project_name: null,
    assets_total: 4,
    matches: [
      {
        shape: "one-project",
        rule: "engine:one-project",
        confidence: "high",
        model_count: 3,
        image_count: 1,
        text_count: 0,
        other_count: 0,
        note: null,
        creatable: true,
      },
    ],
    ...overrides,
  };
}

/** A row offered as one project AND as a manual import, in the wire's order:
 *  the recommendation first. */
function choosableRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  const row = makeRow(overrides);
  return {
    ...row,
    matches: [
      ...(row.matches ?? []),
      {
        shape: "manual",
        rule: "manual",
        confidence: "low",
        model_count: 3,
        image_count: 1,
        text_count: 0,
        other_count: 0,
        note: null,
        creatable: true,
      },
    ],
  };
}

describe("bundleCreateParams", () => {
  it("names the project from the operator's typing, or from the server's suggestion", () => {
    expect(bundleCreateName(makeRow(), "Typed name")).toBe("Typed name");
    // A blank draft is not a name: it falls back rather than sending "".
    expect(bundleCreateName(makeRow(), "   ")).toBe("Moai statue");
    expect(bundleCreateName(makeRow(), undefined)).toBe("Moai statue");
    expect(bundleCreateParams(makeRow()).name).toBe("Moai statue");
    expect(bundleCreateParams(makeRow(), { name: " Typed name " }).name).toBe("Typed name");
  });

  it("sends an untouched row the smallest body there is", () => {
    // Absent, not present-and-empty: `shape` omitted lets the server recommend,
    // and every other field keeps the server's own answer.
    expect(bundleCreateParams(makeRow())).toEqual({ name: "Moai statue", bundle: {} });
  });

  it("sends an override shape and only an override", () => {
    const row = choosableRow();
    // The recommendation is never sent: an untouched chooser must leave the body
    // byte-identical to the one that never mentioned `shape`.
    expect(bundleCreateParams(row, { shape: "one-project" }).bundle).not.toHaveProperty("shape");
    expect(bundleCreateParams(row, { shape: "manual" }).bundle).toEqual({ shape: "manual" });
  });

  it("never sends a shape the server cannot enact", () => {
    const row = makeRow({
      matches: [
        {
          shape: "split-top-folders",
          rule: "engine:split-top-folders",
          confidence: "low",
          model_count: 3,
          image_count: 1,
          text_count: 0,
          other_count: 0,
          note: "needs arranging first",
          creatable: false,
        },
        {
          shape: "manual",
          rule: "manual",
          confidence: "low",
          model_count: 3,
          image_count: 1,
          text_count: 0,
          other_count: 0,
          note: null,
          creatable: true,
        },
      ],
    });

    // The server answers `needs-arrange` and writes nothing for it, so the body
    // must never carry it - the split door is the only thing that can make it
    // true.
    expect(bundleCreateParams(row, { shape: "split-top-folders" }).bundle).not.toHaveProperty(
      "shape",
    );
  });

  it("carries the groups the operator unchecked, and only on a compound create", () => {
    const compound = makeRow({
      metadata_shape: "compound",
      groups: [{ name: "Gearbox", model_count: 1, foreign: true, separable: true }],
      matches: [
        {
          shape: "compound",
          rule: "engine:compound",
          confidence: "high",
          model_count: 3,
          image_count: 1,
          text_count: 0,
          other_count: 0,
          note: null,
          creatable: true,
        },
        {
          shape: "manual",
          rule: "manual",
          confidence: "low",
          model_count: 3,
          image_count: 1,
          text_count: 0,
          other_count: 0,
          note: null,
          creatable: true,
        },
      ],
    });

    // An untouched row omits the field entirely: the server reads the missing
    // key as "include every group".
    expect(bundleCreateParams(compound).bundle).not.toHaveProperty("exclude_groups");
    expect(bundleCreateParams(compound, { excludeGroups: ["Gearbox"] }).bundle).toEqual({
      exclude_groups: ["Gearbox"],
    });
    // A manual import takes the whole folder, so it has no groups to leave out.
    expect(
      bundleCreateParams(compound, { shape: "manual", excludeGroups: ["Gearbox"] }).bundle,
    ).toEqual({ shape: "manual" });
  });

  it("carries the cover, the accepted metadata and the two flags the doors own", () => {
    const params = bundleCreateParams(makeRow(), {
      name: "Moai",
      cover: { mode: "asset", asset_id: "asset-1" },
      metadata: { licence: "CC BY", creator: null },
      auto: true,
      nameOnly: true,
    });

    expect(params).toEqual({
      name: "Moai",
      bundle: {
        cover: { mode: "asset", asset_id: "asset-1" },
        metadata: { licence: "CC BY", creator: null },
        auto: true,
        name_only: true,
      },
    });
    // A deliberate "no cover" is a value, not the absence of one.
    expect(bundleCreateParams(makeRow(), { cover: { mode: "none" } }).bundle).toEqual({
      cover: { mode: "none" },
    });
  });

  it("carries the accepted systems on the create item's own key, never in metadata", () => {
    const params = bundleCreateParams(makeRow(), { systems: ["DragonLock", "OpenForge"] });

    // The item's OWN key: the server refuses an unknown metadata key and honours
    // this field only at the top level.
    expect(params.bundle.systems).toEqual(["DragonLock", "OpenForge"]);
    expect(params.bundle.metadata ?? {}).not.toHaveProperty("systems");
  });

  it("omits systems entirely when nothing was accepted", () => {
    // Absent, not `[]`: an empty list on the wire would claim this project holds
    // no systems, which an untouched row never says.
    expect(bundleCreateParams(makeRow()).bundle).not.toHaveProperty("systems");
    expect(bundleCreateParams(makeRow(), { systems: [] }).bundle).not.toHaveProperty("systems");
    expect(bundleCreateParams(makeRow(), { systems: null }).bundle).not.toHaveProperty("systems");
  });

  it("is pure: the same row and choices build the same body every time", () => {
    const row = choosableRow();
    const first = bundleCreateParams(row, { shape: "manual", metadata: { licence: "CC BY" } });
    const second = bundleCreateParams(row, { shape: "manual", metadata: { licence: "CC BY" } });
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
  });
});
