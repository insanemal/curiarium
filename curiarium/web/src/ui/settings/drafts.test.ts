import { describe, expect, it } from "vitest";

import { dirtyDrafts, type DraftInputs } from "./drafts";
import type { AppSettings } from "../../lib/settings";

const settings: AppSettings = {
  slicer: { enabled: false, selected: "orca" },
  engraving: { enabled: false, selected: "lightburn" },
  theme: { selected: "system" },
  makerworld: { cookie: "mw-saved" },
  thingiverse: { cookie: "" },
  imports: { rememberCookies: false },
  network: { publicUrl: "https://vault.example" },
  previews: { mode: "automatic" },
};

/** A clean screen: every draft mirrors the saved value, nothing is unlocked. */
function cleanInputs(overrides: Partial<DraftInputs> = {}): DraftInputs {
  return {
    settings,
    role: "admin",
    networkDraft: settings.network.publicUrl,
    makerworld: { draft: settings.makerworld.cookie, editing: false },
    thingiverse: { draft: settings.thingiverse.cookie, editing: false },
    storage: { template: "{folder}/{model}", initial: "{folder}/{model}" },
    curator: {
      draft: {
        placement_min_siblings: 3,
        placement_creator_corroboration: 2,
        proposal_dominance_threshold: 0.6,
        placement_maker_pdf_pages: 4,
        placement_container_min_children: 5,
        import_area: "import",
      },
      initial: {
        placement_min_siblings: 3,
        placement_creator_corroboration: 2,
        proposal_dominance_threshold: 0.6,
        placement_maker_pdf_pages: 4,
        placement_container_min_children: 5,
        import_area: "import",
      },
    },
    ...overrides,
  };
}

describe("dirtyDrafts", () => {
  it("reports nothing when every draft matches what a save already took", () => {
    expect(dirtyDrafts(cleanInputs())).toEqual([]);
  });

  it("reports the reverse-proxy URL once it is typed", () => {
    expect(dirtyDrafts(cleanInputs({ networkDraft: "https://curiarium.local" }))).toEqual([
      { section: "network", label: "Reverse-proxy URL" },
    ]);
  });

  // The rule trims the draft before comparing, exactly as `NetworkSection`'s
  // own dirty check does: a stray space around the saved URL is not a change
  // worth a confirmation, because saving would write the trimmed value.
  it("ignores whitespace around an otherwise identical URL", () => {
    expect(
      dirtyDrafts(cleanInputs({ networkDraft: `  ${settings.network.publicUrl}  ` })),
    ).toEqual([]);
  });

  it("still reports a padded draft that really differs", () => {
    expect(dirtyDrafts(cleanInputs({ networkDraft: "  https://typed.test  " }))).toEqual([
      { section: "network", label: "Reverse-proxy URL" },
    ]);
  });

  it("counts a cookie only while its card is being edited", () => {
    expect(
      dirtyDrafts(cleanInputs({ makerworld: { draft: "mw-typed", editing: true } })),
    ).toEqual([{ section: "enrichment", label: "Import cookie" }]);
    // A read-only textarea mirroring the saved value is not a draft.
    expect(
      dirtyDrafts(cleanInputs({ makerworld: { draft: "mw-typed", editing: false } })),
    ).toEqual([]);
  });

  it("does not count a cookie equal to the saved value, even while editing", () => {
    expect(
      dirtyDrafts(
        cleanInputs({ makerworld: { draft: settings.makerworld.cookie, editing: true } }),
      ),
    ).toEqual([]);
  });

  it("reports both cookie cards as ONE enrichment draft", () => {
    expect(
      dirtyDrafts(
        cleanInputs({
          makerworld: { draft: "mw-typed", editing: true },
          thingiverse: { draft: "tv-typed", editing: true },
        }),
      ),
    ).toEqual([{ section: "enrichment", label: "Import cookie" }]);
  });

  it("counts a storage template for an admin only", () => {
    const storage = { template: "{folder}/{model}/new", initial: "{folder}/{model}" };

    expect(dirtyDrafts(cleanInputs({ role: "admin", storage }))).toEqual([
      { section: "storage", label: "Storage template" },
    ]);
    // The field is admin-only, so a below-admin role can never hold this draft.
    expect(dirtyDrafts(cleanInputs({ role: "editor", storage }))).toEqual([]);
  });

  it("fails closed: a null role is not an admin", () => {
    const storage = { template: "{folder}/{model}/new", initial: "{folder}/{model}" };

    expect(dirtyDrafts(cleanInputs({ role: null, storage }))).toEqual([]);
  });

  it("counts a Curator tunable for an admin only", () => {
    const curator = {
      draft: {
        placement_min_siblings: 5,
        placement_creator_corroboration: 2,
        proposal_dominance_threshold: 0.6,
        placement_maker_pdf_pages: 4,
        placement_container_min_children: 5,
        import_area: "import",
      },
      initial: {
        placement_min_siblings: 3,
        placement_creator_corroboration: 2,
        proposal_dominance_threshold: 0.6,
        placement_maker_pdf_pages: 4,
        placement_container_min_children: 5,
        import_area: "import",
      },
    };

    expect(dirtyDrafts(cleanInputs({ role: "admin", curator }))).toEqual([
      { section: "curator", label: "Curator tunables" },
    ]);
    expect(dirtyDrafts(cleanInputs({ role: "editor", curator }))).toEqual([]);
  });

  // The container floor is the fifth tunable (Mf-y6hs): a draft that moves only it is
  // still a curator draft the navigation has to confirm.
  it("counts a changed container child floor as a Curator draft", () => {
    const saved = cleanInputs().curator;
    const curator = {
      draft: { ...saved.draft, placement_container_min_children: 8 },
      initial: saved.initial,
    };

    expect(dirtyDrafts(cleanInputs({ role: "admin", curator }))).toEqual([
      { section: "curator", label: "Curator tunables" },
    ]);
  });

  it("counts a changed import area as a Curator draft", () => {
    const saved = cleanInputs().curator;
    const curator = {
      draft: { ...saved.draft, import_area: "inbox" },
      initial: saved.initial,
    };

    expect(dirtyDrafts(cleanInputs({ role: "admin", curator }))).toEqual([
      { section: "curator", label: "Curator tunables" },
    ]);
  });

  it("lists the drafts in section order: network, enrichment, storage, curator", () => {
    const drafts = dirtyDrafts(
      cleanInputs({
        networkDraft: "https://curiarium.local",
        makerworld: { draft: "mw-typed", editing: true },
        storage: { template: "{folder}/{model}/new", initial: "{folder}/{model}" },
        curator: {
          draft: {
            placement_min_siblings: 5,
            placement_creator_corroboration: 2,
            proposal_dominance_threshold: 0.6,
            placement_maker_pdf_pages: 4,
            placement_container_min_children: 5,
            import_area: "import",
          },
          initial: {
            placement_min_siblings: 3,
            placement_creator_corroboration: 2,
            proposal_dominance_threshold: 0.6,
            placement_maker_pdf_pages: 4,
            placement_container_min_children: 5,
            import_area: "import",
          },
        },
      }),
    );

    expect(drafts.map(draft => draft.section)).toEqual([
      "network",
      "enrichment",
      "storage",
      "curator",
    ]);
  });
});
