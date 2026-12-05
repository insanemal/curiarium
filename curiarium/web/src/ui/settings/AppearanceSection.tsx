import type { ReactElement } from "react";

import { setDensity, useDensityMode, type Density } from "../../lib/density";
import type { AppSettings, PreviewMode, ThemeId } from "../../lib/settings";
import Segmented from "../primitives/Segmented";
import ThemeTiles, { THEME_GROUP_HEADING_ID } from "./ThemeTiles";

const DENSITY_OPTIONS: Array<{ id: Density; label: string }> = [
  { id: "comfortable", label: "Comfortable" },
  { id: "compact", label: "Compact" },
];

/** The mockup's three words, not the settings keys: each one says what happens. */
const PREVIEW_OPTIONS: Array<{ id: PreviewMode; label: string }> = [
  { id: "automatic", label: "Automatically" },
  { id: "on-demand", label: "When opened" },
  { id: "disabled", label: "Never" },
];

type Props = {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
};

/**
 * The three per-browser appearance policies: theme, display density and preview
 * policy.
 *
 * Everything here takes effect immediately, which is why the section has no Save
 * button and no draft: the theme and the preview mode write a key of
 * `AppSettings` on change, and density is a browser-local preference stored under
 * its own `localStorage` key and applied as `data-density` on `<html>` - it is not
 * part of `AppSettings` and never travels through `onChange`.
 *
 * The controls are the primitives that already carry the keyboard contract: the
 * theme tiles are one radio group (one tab stop, arrows select - the browser's
 * own behaviour), and density and previews are `Segmented` controls, which move
 * focus and selection together.
 */
export default function AppearanceSection({ settings, onChange }: Props): ReactElement {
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
    <div className="flex flex-col gap-6">
      <section className="field-row-block">
        <div className="field-row-head">
          <h2 id={THEME_GROUP_HEADING_ID}>Theme</h2>
          <p>Every theme meets WCAG AA contrast.</p>
        </div>
        <ThemeTiles value={settings.theme.selected} onChange={updateTheme} />
      </section>

      <section className="field-row-block is-inline">
        <div className="field-row-head">
          <h2>Density</h2>
          <p>Compact fits about a third more rows and cards on screen.</p>
        </div>
        <Segmented
          aria-label="Density"
          value={density}
          onChange={id => setDensity(id === "compact" ? "compact" : "comfortable")}
          options={DENSITY_OPTIONS}
        />
      </section>

      <section className="field-row-block is-inline">
        <div className="field-row-head">
          <h2>Model previews</h2>
          <p>Thumbnails embedded in a 3MF are always used when present.</p>
        </div>
        <Segmented
          aria-label="Model previews"
          value={settings.previews.mode}
          // `id` can only be one of PREVIEW_OPTIONS' three, which are the
          // `PreviewMode` values themselves.
          onChange={id => updatePreviews(id as PreviewMode)}
          options={PREVIEW_OPTIONS}
        />
      </section>
    </div>
  );
}
