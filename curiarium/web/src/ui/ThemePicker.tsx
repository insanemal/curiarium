import type { ChangeEvent, ReactElement } from "react";

import { THEME_OPTIONS, type ThemeId } from "../lib/settings";

/**
 * The theme id a `<select>` token names, or null when it names none.
 *
 * Reads the options list instead of casting the token: a `<select>` cannot hand
 * back a value outside its own options in practice, but a cast would be a
 * promise this component cannot keep, and a stray token must not be reported as
 * a theme the app then fails to apply.
 */
function themeIdOf(token: string): ThemeId | null {
  return THEME_OPTIONS.find(option => option.id === token)?.id ?? null;
}

/**
 * The bar's theme control: one native `<select>`, so it is one tab stop, works
 * with every keyboard and screen-reader idiom without a focus trap, and needs no
 * dialog. The label is `aria-label`-only because the bar is a single line of
 * chrome with no room for a visible one.
 */
export default function ThemePicker({
  value,
  onChange,
}: {
  value: ThemeId;
  onChange: (id: ThemeId) => void;
}): ReactElement {
  function handleChange(event: ChangeEvent<HTMLSelectElement>): void {
    const id = themeIdOf(event.target.value);
    if (id !== null) onChange(id);
  }

  return (
    <select aria-label="Theme" className="theme-picker" value={value} onChange={handleChange}>
      {THEME_OPTIONS.map(option => (
        <option key={option.id} value={option.id}>
          {option.label}
        </option>
      ))}
    </select>
  );
}
