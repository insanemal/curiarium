import { roleAtLeast, type Role } from "../../lib/auth";
import type { AppSettings } from "../../lib/settings";
import type { CuratorTunables } from "../../lib/api/settings";
import type { Section } from "./types";

/** A draft the operator typed that no save has taken yet. */
export type Draft = { section: Section; label: string };

type CookieDraft = { draft: string; editing: boolean };
type StorageDraft = { template: string; initial: string };
type CuratorDraft = { draft: CuratorTunables; initial: CuratorTunables };

export type DraftInputs = {
  settings: AppSettings;
  role: Role | null;
  networkDraft: string;
  makerworld: CookieDraft;
  thingiverse: CookieDraft;
  storage: StorageDraft;
  curator: CuratorDraft;
};

/**
 * Whether one cookie card holds a draft a save has not taken.
 *
 * `editing` is part of the predicate on purpose: a read-only textarea mirrors the
 * saved value, so only an unlocked card can hold something the operator typed.
 * Comparing text alone would report a "draft" on every section that renders the
 * saved cookie back.
 */
function cookieDirty(card: CookieDraft, saved: string): boolean {
  return card.editing && card.draft !== (saved || "");
}

/** Every draft a navigation would abandon, in section order. */
export function dirtyDrafts(inputs: DraftInputs): Draft[] {
  const { settings, role, networkDraft, makerworld, thingiverse, storage, curator } = inputs;
  const drafts: Draft[] = [];

  if (networkDraft.trim() !== (settings.network.publicUrl || "")) {
    drafts.push({ section: "network", label: "Reverse-proxy URL" });
  }

  // One entry, not two: leaving abandons the cookie workarounds as a group, and
  // a dialog that listed the same label twice would read as two problems.
  if (
    cookieDirty(makerworld, settings.makerworld.cookie) ||
    cookieDirty(thingiverse, settings.thingiverse.cookie)
  ) {
    drafts.push({ section: "enrichment", label: "Import cookie" });
  }

  // The template belongs to the server, so only an admin can even see the field
  // that would hold a draft; a below-admin role is never dirty here.
  if (roleAtLeast(role, "admin") && storage.template.trim() !== storage.initial) {
    drafts.push({ section: "storage", label: "Storage template" });
  }

  // The tunables are a server setting too, so a non-admin cannot hold a draft.
  if (roleAtLeast(role, "admin")) {
    const fields = Object.keys(curator.initial) as (keyof CuratorTunables)[];
    if (fields.some(field => curator.draft[field] !== curator.initial[field])) {
      drafts.push({ section: "curator", label: "Curator tunables" });
    }
  }

  return drafts;
}
