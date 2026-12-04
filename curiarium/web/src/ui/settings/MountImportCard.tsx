import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";
import type { MountImportSettingsState } from "./useMountImportSettings";

export default function MountImportCard({
  mountEnabled,
  mountCopyFiles,
  mountPath,
  mountInitial,
  mountLoading,
  mountSaving,
  setMountEnabled,
  setMountCopyFiles,
  saveMountSettings,
}: MountImportSettingsState) {
  const mountDirty = mountEnabled !== mountInitial.enabled || mountCopyFiles !== mountInitial.copy;
  // Loading and saving are one busy state: a busy button keeps its label, sets
  // `disabled` and needs no reason, while an idle form with nothing to save has
  // to say so. The checkboxes are shut for the same two reasons.
  const mountBusy = mountLoading || mountSaving;

  return (
    <div className="rounded-lg border border-panel bg-panel-soft p-4 flex flex-col gap-3">
      <div>
        <div className="text-lg font-semibold">Mount import (server)</div>
        <p className="text-sm opacity-70">
          Index files from the server's mounted volume. Enable the no-copy option to keep
          files in place and avoid duplicates.
        </p>
      </div>
      <p className="text-xs opacity-70">
        Mount path: {mountPath || "Not configured - set IMPORT_MOUNT_PATH on the server"}
      </p>
      <p className="text-xs opacity-70">
        Changes apply on the next server restart. In no-copy mode, mounted files stay read-only and
        renaming is disabled.
      </p>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={mountEnabled}
          onChange={e => setMountEnabled(e.target.checked)}
          className="w-4 h-4"
          disabled={mountBusy}
        />
        <span>Enable mount import on startup</span>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={mountCopyFiles}
          onChange={e => setMountCopyFiles(e.target.checked)}
          className="w-4 h-4"
          disabled={mountBusy}
        />
        <span>Copy files into Curiarium storage (disable to use mounted files directly)</span>
      </label>
      <div className="flex items-center gap-2 flex-wrap">
        {/* Busy wins over "nothing to save": an in-flight save keeps its label and
            its width, so the two states are two buttons rather than one that has
            to choose a prop it cannot carry. */}
        {mountBusy ? (
          <Button size="sm" loading onClick={saveMountSettings}>
            {mountSaving ? "Saving..." : "Save"}
          </Button>
        ) : (
          <Button
            size="sm"
            {...disabledWithReason(mountDirty ? null : "No changes to save")}
            onClick={saveMountSettings}
          >
            Save
          </Button>
        )}
        {mountLoading && <span className="text-xs opacity-70">Loading settings...</span>}
      </div>
    </div>
  );
}
