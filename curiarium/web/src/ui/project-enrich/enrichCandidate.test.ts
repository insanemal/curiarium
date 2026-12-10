import { describe, expect, it } from "vitest";

import type { Project } from "../../lib/api/projects";
import { enrichCandidate, type EnrichCandidate } from "./enrichCandidate";

/** A project with all four provenance fields set and a usable marker. */
function project(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: null,
    creator: "Ada",
    source_url: "https://example.test/hydra",
    licence: "CC-BY-4.0",
    licence_url: "https://example.test/licence",
    origin: "local",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 3,
    metadata_json: { _bundle: { key: "Hydra" } },
    total_size: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

/** A payload served before `metadata_json` existed: the field is absent, which
 *  the client's type does not admit, so the fixture deletes it to say so. */
function withoutMetadataJson(row: Project): Project {
  const copy: Project = { ...row };
  delete (copy as { metadata_json?: Record<string, unknown> }).metadata_json;
  return copy;
}

describe("enrichCandidate", () => {
  it("test_the_predicate_needs_a_marker_key_a_blank_field_and_a_contributor", () => {
    // The whole predicate as one table: each row names the one condition it
    // breaks and the answer it must therefore get.
    const cases: {
      name: string;
      project: Project;
      canContribute: boolean;
      expected: EnrichCandidate | null;
    }[] = [
      {
        name: "a viewer never gets a candidate, however empty the project",
        project: project({ creator: null, licence: null, licence_url: null, source_url: null }),
        canContribute: false,
        expected: null,
      },
      {
        name: "a complete project has nothing to fill",
        project: project(),
        canContribute: true,
        expected: null,
      },
      {
        name: "no marker means no page to read",
        project: project({ creator: null, metadata_json: { source_url: "https://example.test/x" } }),
        canContribute: true,
        expected: null,
      },
      {
        name: "a whitespace-only licence counts as blank",
        project: project({ licence: "   " }),
        canContribute: true,
        expected: { key: "Hydra", empty: ["licence"] },
      },
      {
        name: "two missing fields are both named, in field order",
        project: project({ licence: null, licence_url: null }),
        canContribute: true,
        expected: { key: "Hydra", empty: ["licence", "licence_url"] },
      },
      {
        name: "a blank marker key is no marker",
        project: project({ licence: null, metadata_json: { _bundle: { key: "  " } } }),
        canContribute: true,
        expected: null,
      },
      {
        name: "no metadata_json at all means no marker",
        project: withoutMetadataJson(project({ licence: null })),
        canContribute: true,
        expected: null,
      },
    ];

    for (const entry of cases) {
      expect(enrichCandidate(entry.project, entry.canContribute), entry.name).toEqual(entry.expected);
    }
  });

  it("a malformed _bundle is no marker, never a throw", () => {
    // `_bundle` is untrusted JSON: a string, an array or a missing key is a
    // project with no folder identity, not an exception on the project page.
    expect(
      enrichCandidate(project({ creator: null, metadata_json: { _bundle: "not-a-dict" } }), true),
    ).toBeNull();
    expect(
      enrichCandidate(project({ creator: null, metadata_json: { _bundle: ["Hydra"] } }), true),
    ).toBeNull();
    expect(
      enrichCandidate(project({ creator: null, metadata_json: { _bundle: { key: 42 } } }), true),
    ).toBeNull();
  });

  it("trims the marker key and keeps it storage-root-relative", () => {
    // Marker keys are already in the space the server's `_enrich_keys` demands,
    // so only surrounding whitespace is normalised - never a path rewrite.
    const candidate = enrichCandidate(
      project({ creator: null, metadata_json: { _bundle: { key: " Stagetop/Wave One " } } }),
      true,
    );
    expect(candidate).toEqual({ key: "Stagetop/Wave One", empty: ["creator"] });
  });

  it("a blank source_url alone still makes a candidate, with no field to write", () => {
    // A missing source URL is a gap that makes the control exist (there is a
    // page the marker names), but it is never a field this control writes.
    const candidate = enrichCandidate(project({ source_url: null }), true);
    expect(candidate).toEqual({ key: "Hydra", empty: [] });
  });
});
