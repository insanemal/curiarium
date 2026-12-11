import React from "react";

import {
  getCuratorTunables,
  updateCuratorTunables,
  type CuratorTunables,
} from "../../lib/api";
import type { Section } from "./types";
import { useSettingsSave, useSettingsSection } from "./useSettingsSection";

type Props = {
  section: Section;
  onUnauthorized?: () => void;
  /** Admin-only: a non-admin must never fire the request that 403s. */
  enabled: boolean;
};

const UNSET: CuratorTunables = {
  placement_min_siblings: 0,
  placement_creator_corroboration: 0,
  proposal_dominance_threshold: 0,
  placement_maker_pdf_pages: 0,
};

const FIELDS: readonly (keyof CuratorTunables)[] = [
  "placement_min_siblings",
  "placement_creator_corroboration",
  "proposal_dominance_threshold",
  "placement_maker_pdf_pages",
];

function same(a: CuratorTunables, b: CuratorTunables): boolean {
  return FIELDS.every(field => a[field] === b[field]);
}

/** The four values off a wire answer, dropping `defaults` and `evidence`. */
function valuesOf(data: CuratorTunables): CuratorTunables {
  return {
    placement_min_siblings: data.placement_min_siblings,
    placement_creator_corroboration: data.placement_creator_corroboration,
    proposal_dominance_threshold: data.proposal_dominance_threshold,
    placement_maker_pdf_pages: data.placement_maker_pdf_pages,
  };
}

export type CuratorTunablesState = {
  draft: CuratorTunables;
  initial: CuratorTunables;
  /** The shipped values, printed beside each field as "Default: N". */
  defaults: CuratorTunables;
  /** What each field decides, printed beside it. */
  evidence: Record<keyof CuratorTunables, string>;
  status: string | null;
  loading: boolean;
  saving: boolean;
  /** A field differs from the last saved (or loaded) value. */
  dirty: boolean;
  setField: (field: keyof CuratorTunables, value: number) => void;
  save: () => Promise<void>;
  /** Put every field back to the loaded value, for the discard guard. */
  reset: () => void;
};

/**
 * The four Curator thresholds: one server read, one save, and a dirty flag.
 *
 * The draft is separate from the loaded value so a load can never overwrite an
 * operator's typing, and only a save clears the difference - the same two-state
 * rule `useStorageSettings` documents.
 */
export function useCuratorTunables({
  section,
  onUnauthorized,
  enabled,
}: Props): CuratorTunablesState {
  const [initial, setInitial] = React.useState<CuratorTunables>(UNSET);
  const [draft, setDraft] = React.useState<CuratorTunables>(UNSET);
  const [defaults, setDefaults] = React.useState<CuratorTunables>(UNSET);
  const [evidence, setEvidence] = React.useState<Record<keyof CuratorTunables, string>>({
    placement_min_siblings: "",
    placement_creator_corroboration: "",
    proposal_dominance_threshold: "",
    placement_maker_pdf_pages: "",
  });
  const [status, setStatus] = React.useState<string | null>(null);

  const { loading } = useSettingsSection({
    section,
    active: enabled && section === "curator",
    load: () => {
      setStatus(null);
      return getCuratorTunables();
    },
    onLoaded: data => {
      const values = valuesOf(data);
      setInitial(values);
      setDraft(values);
      setDefaults(data.defaults);
      setEvidence(data.evidence);
    },
    onUnauthorized,
    onError: () => setStatus("Failed to load the Curator's tunables."),
  });

  const { saving, save: runSave } = useSettingsSave({
    onUnauthorized,
    onError: err =>
      setStatus(err instanceof Error ? err.message : "Failed to save the Curator's tunables."),
  });

  const setField = React.useCallback((field: keyof CuratorTunables, value: number): void => {
    setDraft(previous => ({ ...previous, [field]: value }));
    setStatus(null);
  }, []);

  const reset = React.useCallback((): void => {
    setDraft(initial);
    setStatus(null);
  }, [initial]);

  const save = async (): Promise<void> => {
    setStatus(null);
    const data = await runSave(() => updateCuratorTunables(draft));
    if (!data) return;
    const values = valuesOf(data);
    setInitial(values);
    setDraft(values);
    setDefaults(data.defaults);
    setEvidence(data.evidence);
    setStatus("Curator tunables saved.");
  };

  return {
    draft,
    initial,
    defaults,
    evidence,
    status,
    loading,
    saving,
    dirty: !same(draft, initial),
    setField,
    save,
    reset,
  };
}
