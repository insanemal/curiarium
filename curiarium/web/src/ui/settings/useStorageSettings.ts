import React from "react";
import { getStorageSettings, updateStorageSettings } from "../../lib/api";
import type { Section } from "./types";
import { useSettingsSave, useSettingsSection } from "./useSettingsSection";

type Props = {
  section: Section;
  onUnauthorized?: () => void;
  /** Admin-only: a non-admin must never fire the request that 403s. */
  enabled: boolean;
};

export type StorageSettingsState = {
  template: string;
  initial: string;
  tokens: string[];
  sample: string;
  status: string | null;
  loading: boolean;
  saving: boolean;
  /** The admin threshold `Settings.tsx` already computed, surfaced so the
   * snapshot card can hide admin-only controls without a second role read. */
  canManage: boolean;
  setTemplate: React.Dispatch<React.SetStateAction<string>>;
  setStatus: React.Dispatch<React.SetStateAction<string | null>>;
  save: () => Promise<void>;
};

export function useStorageSettings({ section, onUnauthorized, enabled }: Props): StorageSettingsState {
  const [serverTemplate, setServerTemplate] = React.useState("{folder}/{model}/{filename}");
  const [storageInitial, setStorageInitial] = React.useState("{folder}/{model}/{filename}");
  const [storageTokens, setStorageTokens] = React.useState<string[]>([]);
  const [storageSample, setStorageSample] = React.useState("");
  const [storageStatus, setStorageStatus] = React.useState<string | null>(null);

  /**
   * The operator's unsaved typing, kept apart from the server value.
   *
   * Gating the load on "is dirty" instead would re-fetch the moment the section
   * is re-entered and blank the save confirmation that is still on screen, and
   * writing the draft back into the server state would make a load overwrite it.
   * Two states, one of which only a save clears, has neither problem.
   */
  const [draft, setDraft] = React.useState<string | null>(null);
  const serverTemplateRef = React.useRef(serverTemplate);
  serverTemplateRef.current = serverTemplate;

  const template = draft ?? serverTemplate;

  const { loading } = useSettingsSection({
    section,
    active: enabled && section === "storage",
    load: () => {
      setStorageStatus(null);
      return getStorageSettings();
    },
    onLoaded: data => {
      // A load refreshes the server value; the draft is the operator's and stays.
      setServerTemplate(data.template);
      setStorageInitial(data.template);
      setStorageTokens(data.allowed_tokens || []);
      setStorageSample(data.sample_path || "");
    },
    onUnauthorized,
    onError: () => setStorageStatus("Failed to load storage settings."),
  });

  const { saving, save: runSave } = useSettingsSave({
    onUnauthorized,
    onError: err => setStorageStatus(err instanceof Error ? err.message : "Failed to save storage settings."),
  });

  /** Both forms `StorageSection` uses: a value, and an updater over the draft. */
  const setTemplate: React.Dispatch<React.SetStateAction<string>> = React.useCallback(update => {
    setDraft(previous => {
      const current = previous ?? serverTemplateRef.current;
      return typeof update === "function" ? update(current) : update;
    });
  }, []);

  const save = async () => {
    setStorageStatus(null);
    const data = await runSave(() => updateStorageSettings({ template }));
    if (!data) return;
    setServerTemplate(data.template);
    setStorageInitial(data.template);
    setStorageTokens(data.allowed_tokens || []);
    setStorageSample(data.sample_path || "");
    // The save took the draft, so the field now shows the server's answer.
    setDraft(null);
    setStorageStatus("Storage structure saved. New uploads and imports use this template; existing files are never moved.");
  };

  return {
    template,
    initial: storageInitial,
    tokens: storageTokens,
    sample: storageSample,
    status: storageStatus,
    loading,
    saving,
    canManage: enabled,
    setTemplate,
    setStatus: setStorageStatus,
    save,
  };
}
