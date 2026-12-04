import type { ReactElement } from "react";

import { ENGRAVER_OPTIONS, SLICER_OPTIONS, type AppSettings } from "../../lib/settings";
import { disabledWithReason } from "../primitives/disabled";
import Select from "../primitives/Select";
import SectionHeader from "./SectionHeader";

type Props = {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
  onBack: () => void;
};

/** The two Open in buttons are one decision - which helper app answers each
 *  file kind - so they share a section, but each panel keeps its OWN updater so
 *  a slicer change can never rewrite the engraving key (and the reverse). */
export default function ConnectedAppsSection({ settings, onChange, onBack }: Props): ReactElement {
  function updateSlicer(patch: Partial<AppSettings["slicer"]>): void {
    onChange({
      ...settings,
      slicer: {
        ...settings.slicer,
        ...patch,
      },
    });
  }

  function updateEngraving(patch: Partial<AppSettings["engraving"]>): void {
    onChange({
      ...settings,
      engraving: {
        ...settings.engraving,
        ...patch,
      },
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader
        title="Connected apps"
        subtitle="Choose the slicer and the laser app the Open in buttons launch."
        onBack={onBack}
      />

      <section className="rounded-lg border border-panel bg-panel-soft p-4 flex flex-col gap-4">
        <h3 className="text-lg font-semibold">Slicer</h3>
        <p className="text-xs opacity-70">
          Requires the Slicer Bridge helper to be installed on each client to register
          the curiarium-slicer:// protocol. Build and install it from the{" "}
          <a
            className="underline"
            href="https://github.com/insanemal/curiarium/tree/main/curiarium/slicer-bridge#readme"
            target="_blank"
            rel="noreferrer"
          >
            Curiarium Bridge README
          </a>
          . If the Curiarium server is on your LAN, add its address to allowed_hosts in the bridge config.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.slicer.enabled}
            onChange={e => updateSlicer({ enabled: e.target.checked })}
            className="w-4 h-4"
          />
          <span>Enable Open in Slicer</span>
        </label>

        <Select
          label="Preferred slicer"
          value={settings.slicer.selected}
          onChange={e => updateSlicer({ selected: e.target.value })}
          {...disabledWithReason(settings.slicer.enabled ? null : "Enable Open in Slicer")}
        >
          {SLICER_OPTIONS.map(opt => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </Select>

        <p className="text-xs opacity-70">
          The Open in Slicer button launches the custom protocol with a signed download URL.
        </p>
      </section>

      <section className="rounded-lg border border-panel bg-panel-soft p-4 flex flex-col gap-4">
        <h3 className="text-lg font-semibold">Engraving software</h3>
        <p className="text-xs opacity-70">
          Requires the Bridge helper to be installed on each client to register
          the curiarium-engrave:// protocol. Build and install it from the{" "}
          <a
            className="underline"
            href="https://github.com/insanemal/curiarium/tree/main/curiarium/slicer-bridge#readme"
            target="_blank"
            rel="noreferrer"
          >
            Curiarium Bridge README
          </a>
          . If the Curiarium server is on your LAN, add its address to allowed_hosts in the bridge config.
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.engraving.enabled}
            onChange={e => updateEngraving({ enabled: e.target.checked })}
            className="w-4 h-4"
          />
          <span>Enable Open in Engraving Software</span>
        </label>

        <Select
          label="Preferred engraving software"
          value={settings.engraving.selected}
          onChange={e => updateEngraving({ selected: e.target.value })}
          {...disabledWithReason(
            settings.engraving.enabled ? null : "Enable Open in Engraving Software",
          )}
        >
          {ENGRAVER_OPTIONS.map(opt => (
            <option key={opt.id} value={opt.id}>
              {opt.label}
            </option>
          ))}
        </Select>

        <p className="text-xs opacity-70">
          The Open in Engraving Software button launches the custom protocol with a signed download URL.
        </p>
      </section>
    </div>
  );
}
