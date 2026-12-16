import React from "react";

import {
  getCuratorTunables,
  updateCuratorTunables,
  type CuratorTunables,
} from "../../lib/api";
import type { CuratorSignposts } from "../../lib/api/settings";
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
  placement_container_min_children: 0,
  import_area: "",
};

const FIELDS: readonly (keyof CuratorTunables)[] = [
  "placement_min_siblings",
  "placement_creator_corroboration",
  "proposal_dominance_threshold",
  "placement_maker_pdf_pages",
  "placement_container_min_children",
  "import_area",
];

/** Nothing typed in either list: the shape a fresh load starts from. */
const EMPTY_SIGNPOSTS: CuratorSignposts = { words: [], anti_words: [] };

function same(a: CuratorTunables, b: CuratorTunables): boolean {
  return FIELDS.every(field => a[field] === b[field]);
}

/** Element-wise, in order, because the operator typed the words in an order and
 *  a reordering is a change the save should carry. */
function sameSignposts(a: CuratorSignposts, b: CuratorSignposts): boolean {
  if (a.words.length !== b.words.length) return false;
  if (a.anti_words.length !== b.anti_words.length) return false;
  return (
    a.words.every((word, index) => word === b.words[index]) &&
    a.anti_words.every((word, index) => word === b.anti_words[index])
  );
}

/** The six values off a wire answer, dropping `defaults` and `evidence`. */
function valuesOf(data: CuratorTunables): CuratorTunables {
  return {
    placement_min_siblings: data.placement_min_siblings,
    placement_creator_corroboration: data.placement_creator_corroboration,
    proposal_dominance_threshold: data.proposal_dominance_threshold,
    placement_maker_pdf_pages: data.placement_maker_pdf_pages,
    placement_container_min_children: data.placement_container_min_children,
    import_area: data.import_area,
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
  setField: (field: keyof CuratorTunables, value: string | number) => void;
  /** The operator's own signpost words, as a draft a save will carry. */
  signposts: CuratorSignposts;
  /** The words the build ships, read-only, so the screen can list them. */
  signpostDefaults: CuratorSignposts;
  setSignposts: (next: CuratorSignposts) => void;
  save: () => Promise<void>;
  /** Put every field back to the loaded value, for the discard guard. */
  reset: () => void;
};

/**
 * The five Curator thresholds and the import-area folder name: one server
 * read, one save, and a dirty flag.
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
  const [signposts, setSignpostsState] = React.useState<CuratorSignposts>(EMPTY_SIGNPOSTS);
  const [signpostsInitial, setSignpostsInitial] =
    React.useState<CuratorSignposts>(EMPTY_SIGNPOSTS);
  const [signpostDefaults, setSignpostDefaults] =
    React.useState<CuratorSignposts>(EMPTY_SIGNPOSTS);
  const [evidence, setEvidence] = React.useState<Record<keyof CuratorTunables, string>>({
    placement_min_siblings: "",
    placement_creator_corroboration: "",
    proposal_dominance_threshold: "",
    placement_maker_pdf_pages: "",
    placement_container_min_children: "",
    import_area: "",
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
      setSignpostsState(data.signposts);
      setSignpostsInitial(data.signposts);
      setSignpostDefaults(data.signpost_defaults);
    },
    onUnauthorized,
    onError: () => setStatus("Failed to load the Curator's tunables."),
  });

  const { saving, save: runSave } = useSettingsSave({
    onUnauthorized,
    onError: err =>
      setStatus(err instanceof Error ? err.message : "Failed to save the Curator's tunables."),
  });

  const setField = React.useCallback(
    (field: keyof CuratorTunables, value: string | number): void => {
      setDraft(previous => ({ ...previous, [field]: value }));
      setStatus(null);
    },
    [],
  );

  const setSignposts = React.useCallback((next: CuratorSignposts): void => {
    setSignpostsState(next);
    setStatus(null);
  }, []);

  const reset = React.useCallback((): void => {
    setDraft(initial);
    setSignpostsState(signpostsInitial);
    setStatus(null);
  }, [initial, signpostsInitial]);

  const save = async (): Promise<void> => {
    setStatus(null);
    const data = await runSave(() => updateCuratorTunables(draft, signposts));
    if (!data) return;
    const values = valuesOf(data);
    setInitial(values);
    setDraft(values);
    setDefaults(data.defaults);
    setEvidence(data.evidence);
    setSignpostsState(data.signposts);
    setSignpostsInitial(data.signposts);
    setSignpostDefaults(data.signpost_defaults);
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
    dirty: !same(draft, initial) || !sameSignposts(signposts, signpostsInitial),
    setField,
    signposts,
    signpostDefaults,
    setSignposts,
    save,
    reset,
  };
}
