import type { ReactElement } from "react";

import { useDensityMode, setDensity, type Density } from "../../lib/density";
import {
  DEFAULT_THEME_ID,
  THEME_OPTIONS,
  type AppSettings,
  type PreviewMode,
  type ThemeId,
} from "../../lib/settings";
import SectionHeader from "./SectionHeader";

const THEME_SWATCHES: Record<ThemeId, string> = {
  system: "linear-gradient(135deg, #f8fafc 0%, #f8fafc 50%, #0b0f19 50%, #0b0f19 100%)",
  light: "linear-gradient(135deg, #ffffff, #e2e8f0)",
  dark: "linear-gradient(135deg, #0b0f19, #1f2937)",
  neon: "linear-gradient(135deg, #b6ff2b, #0a1508)",
  purple: "linear-gradient(135deg, #c77dff, #12091f)",
  blue: "linear-gradient(135deg, #74d4ff, #0a1324)",
};

const PREVIEW_OPTIONS: Array<{ id: PreviewMode; label: string; description: string }> = [
  {
    id: "automatic",
    label: "Automatic",
    description: "Load missing previews only as cards enter view, then save them for future visits.",
  },
  {
    id: "on-demand",
    label: "On demand",
    description: "Show saved previews immediately and generate missing ones only when requested.",
  },
  {
    id: "disabled",
    label: "Disabled",
    description: "Never generate card previews. Interactive viewing remains available by opening a model.",
  },
];

const DENSITY_OPTIONS: Array<{ id: Density; label: string; description: string }> = [
  {
    id: "comfortable",
    label: "Comfortable",
    description: "Roomy cards and rows, as they are today.",
  },
  {
    id: "compact",
    label: "Compact",
    description: "Tighter padding and smaller previews, so more fits on screen.",
  },
];

type Props = {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
  onBack: () => void;
};

/** One section for the three per-browser appearance policies: theme, display
 *  density and preview policy. Theme and previews write a key of `AppSettings`;
 *  density is a browser-local preference stored under its own `localStorage`
 *  key and applied as `data-density` on `<html>`, so it is not part of
 *  `AppSettings` and never travels through `onChange`. */
export default function AppearanceSection({ settings, onChange, onBack }: Props): ReactElement {
  const density = useDensityMode();

  function updateTheme(selected: ThemeId): void {
    onChange({
      ...settings,
      theme: {
        selected,
      },
    });
  }

  function updatePreviews(mode: PreviewMode): void {
    onChange({
      ...settings,
      previews: { mode },
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader
        title="Appearance"
        subtitle="Choose the theme, how tightly the cards and rows pack, and when previews are drawn."
        onBack={onBack}
      />

      <section className="rounded-lg border border-panel bg-panel-soft p-4 flex flex-col gap-3">
        <h3 className="text-lg font-semibold">Theme</h3>
        {THEME_OPTIONS.map(option => {
          const selected = settings.theme.selected === option.id;
          return (
            <label
              key={option.id}
              className={`flex items-start gap-3 rounded-md border p-3 cursor-pointer transition ${
                selected ? "border-accent bg-accent-soft" : "border-panel-strong bg-panel-strong"
              }`}
            >
              <input
                type="radio"
                name="theme"
                value={option.id}
                checked={selected}
                onChange={() => updateTheme(option.id)}
                className="mt-1"
              />
              <span
                aria-hidden="true"
                className={`mt-0.5 h-8 w-8 shrink-0 rounded-md border ${
                  selected ? "border-accent" : "border-panel-strong"
                }`}
                style={{ backgroundImage: THEME_SWATCHES[option.id] }}
              />
              <div>
                <div className="flex items-center gap-2 font-medium">
                  <span>{option.label}</span>
                  {option.id === DEFAULT_THEME_ID && (
                    <span className="inline-flex items-center rounded-full border border-accent-soft bg-accent-soft px-1.5 py-0.5 text-[10px] font-semibold leading-none text-foreground">
                      Default
                    </span>
                  )}
                </div>
                <div className="text-sm text-muted">{option.description}</div>
              </div>
            </label>
          );
        })}
      </section>

      <section className="rounded-lg border border-panel bg-panel-soft p-4 flex flex-col gap-3">
        <h3 className="text-lg font-semibold">Density</h3>
        {DENSITY_OPTIONS.map(option => {
          const selected = density === option.id;
          return (
            <label
              key={option.id}
              className={`flex items-start gap-3 rounded-md border p-3 cursor-pointer transition ${
                selected ? "border-accent bg-accent-soft" : "border-panel-strong bg-panel-strong"
              }`}
            >
              <input
                type="radio"
                name="density"
                value={option.id}
                checked={selected}
                onChange={() => setDensity(option.id)}
                className="mt-1"
              />
              <div>
                <div className="font-medium">{option.label}</div>
                <div className="text-sm text-muted">{option.description}</div>
              </div>
            </label>
          );
        })}
      </section>

      <section className="rounded-lg border border-panel bg-panel-soft p-4 flex flex-col gap-3">
        <h3 className="text-lg font-semibold">Model previews</h3>
        <div className="grid gap-3">
          {PREVIEW_OPTIONS.map(option => (
            <label
              key={option.id}
              className={`flex cursor-pointer items-start gap-3 rounded-lg border p-4 ${
                settings.previews.mode === option.id
                  ? "border-accent bg-accent-soft"
                  : "border-panel bg-panel-soft"
              }`}
            >
              <input
                type="radio"
                name="preview-mode"
                value={option.id}
                checked={settings.previews.mode === option.id}
                onChange={() => updatePreviews(option.id)}
                className="mt-1 h-4 w-4"
              />
              <span>
                <span className="block font-medium">{option.label}</span>
                <span className="block text-sm text-muted">{option.description}</span>
              </span>
            </label>
          ))}
        </div>
        <p className="text-xs opacity-70">
          Embedded 3MF thumbnails and previously generated server thumbnails are always used when available.
        </p>
      </section>
    </div>
  );
}
