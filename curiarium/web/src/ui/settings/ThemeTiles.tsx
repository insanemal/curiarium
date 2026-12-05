import type { ReactElement } from "react";

import { DEFAULT_THEME_ID, THEME_OPTIONS, type ThemeId } from "../../lib/settings";
import { cn } from "../primitives/cn";

type Props = {
  value: ThemeId;
  onChange: (selected: ThemeId) => void;
};

/**
 * The id shared by the group and the heading that names it: `AppearanceSection`
 * puts it on the visible `<h2>Theme</h2>`, this file points `aria-labelledby` at
 * it. One string in one place is what keeps the group's name from drifting away
 * from the heading the operator can actually see.
 */
export const THEME_GROUP_HEADING_ID = "appearance-theme-heading";

/**
 * The theme ids whose palette the preview can show directly. `system` is not one
 * of them: it has no palette of its own - it resolves to light or dark at paint
 * time - so its tile shows both halves and claims nothing about the device.
 */
type PaletteId = Exclude<ThemeId, "system">;

/**
 * A miniature of the app painted with the theme's OWN tokens.
 *
 * The one real problem here is scope. The palette lives in `index.css` as
 * `html.dark` / `html.theme-*` blocks, so a token in one of them is only
 * inherited by the root element's descendants - a tile showing Purple while the
 * page is Neon Blue cannot read `html.theme-purple`'s values through the cascade.
 * So the palette is mirrored onto subtree scopes (`[data-preview-theme="purple"]`
 * and friends) in `index.css`, and `ThemeTiles.test.tsx` parses both spellings out
 * of the stylesheet and fails if a single token disagrees. The mirror is what
 * makes this possible; the test is what keeps it from drifting into a second,
 * prettier palette that lies about the real one.
 *
 * Four tokens are enough for the composition: the canvas, its outline, the accent
 * bar and the muted text lines. Everything is `aria-hidden`: the tile's radio is
 * the only thing a screen reader should read.
 */
function PreviewPane({ theme }: { theme: PaletteId }): ReactElement {
  return (
    <span className="theme-preview" data-preview-theme={theme}>
      <span className="theme-preview-bar" />
      <span className="theme-preview-line" />
      <span className="theme-preview-line is-short" />
    </span>
  );
}

function Preview({ theme }: { theme: ThemeId }): ReactElement {
  // "Match your device" is exactly the pair, so the tile shows the pair.
  if (theme === "system") {
    return (
      <span className="theme-preview-split" aria-hidden="true">
        <PreviewPane theme="light" />
        <PreviewPane theme="dark" />
      </span>
    );
  }
  return (
    <span className="theme-preview-wrap" aria-hidden="true">
      <PreviewPane theme={theme} />
    </span>
  );
}

/**
 * The six themes as a 3x2 grid of swatch tiles, three columns wide.
 *
 * The grid is a `radiogroup` named by the section's own visible heading through
 * `THEME_GROUP_HEADING_ID` - without that, a screen reader announces "Light,
 * radio button, 2 of 6" and never says the question is *Theme*.
 *
 * Radio semantics are the browser's own: one `<input type="radio" name="theme">`
 * per tile, so the group has exactly one tab stop (the checked one) and the arrow
 * keys move the selection without a keydown handler of ours. The tile is a single
 * `<label>` wrapping the input, so the whole preview is the hit area, and its text
 * is the control's accessible name.
 *
 * It is NOT the `Radio` primitive: that one renders `<label><input><span>label
 * </span></label>`, and a tile needs the preview and a two-line caption INSIDE
 * the label, which would nest one label in another. The input here carries the
 * same `.radio` class the primitive does, so the two look identical.
 */
export default function ThemeTiles({ value, onChange }: Props): ReactElement {
  return (
    <div
      className="theme-grid"
      role="radiogroup"
      aria-labelledby={THEME_GROUP_HEADING_ID}
    >
      {THEME_OPTIONS.map(option => {
        const selected = option.id === value;
        return (
          <label
            key={option.id}
            className={cn("theme-tile", selected && "is-selected")}
            data-theme-tile={option.id}
          >
            <Preview theme={option.id} />
            <span className="theme-tile-foot">
              <input
                type="radio"
                className="radio"
                name="theme"
                value={option.id}
                checked={selected}
                onChange={() => onChange(option.id)}
              />
              <span className="theme-tile-caption">
                <span className="theme-tile-name">
                  {option.label}
                  {option.id === DEFAULT_THEME_ID && (
                    <span className="theme-tile-default">Default</span>
                  )}
                </span>
                <span className="theme-tile-desc">{option.description}</span>
              </span>
            </span>
          </label>
        );
      })}
    </div>
  );
}
