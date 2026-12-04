import type { StorageVolumeCapability } from "../../lib/api";
import { snapshotMethodLabel } from "../../lib/snapshotUi";
import Badge from "../primitives/Badge";
import Panel from "../primitives/Panel";
import type { StorageCapabilitiesState } from "./useStorageCapabilities";

const ROLE_LABELS: Record<string, string> = {
  library: "Library",
  database: "Database",
};

function roleLabel(role: string): string {
  return ROLE_LABELS[role] ?? role;
}

function roleLine(volume: StorageVolumeCapability): string {
  const labels = volume.roles.map(roleLabel);
  return labels.length ? labels.join(" + ") : "Storage volume";
}

function VolumeRow({ volume }: { volume: StorageVolumeCapability }) {
  return (
    <div className="flex flex-col gap-1 rounded-md border border-dashed border-panel-strong p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">{roleLine(volume)}</span>
        <Badge tone={volume.usable ? "success" : "danger"}>
          {volume.usable ? "Usable" : "Not usable"}
        </Badge>
      </div>
      <div className="flex flex-wrap gap-2 text-xs opacity-80">
        <span>{volume.fstype}</span>
        <span>{snapshotMethodLabel(volume.snapshot_method)}</span>
      </div>
      <div className="font-mono text-[11px] break-all">{volume.path}</div>
      {volume.mount_point && (
        <div className="text-xs opacity-70">Mounted at {volume.mount_point}</div>
      )}
      {volume.reason && <div className="text-xs opacity-70">{volume.reason}</div>}
    </div>
  );
}

type Props = {
  state: StorageCapabilitiesState;
};

export default function StorageCapabilitiesCard({ state }: Props) {
  const volumes = state.capabilities?.volumes ?? [];
  const ready = !state.loading && !state.error;

  return (
    <Panel>
      <div>
        <div className="text-lg font-semibold">Snapshot capability</div>
        <p className="text-sm opacity-70">
          Detected from the mounted filesystem. Reporting it creates nothing on disk and takes no
          snapshot.
        </p>
      </div>
      {state.loading && <p className="text-sm opacity-70">Checking snapshot capability…</p>}
      {!state.loading && state.error && <p className="text-sm text-danger">{state.error}</p>}
      {ready && volumes.length === 0 && (
        <p className="text-sm opacity-70">No storage volumes were reported.</p>
      )}
      {ready && volumes.map(volume => <VolumeRow key={volume.path} volume={volume} />)}
    </Panel>
  );
}
