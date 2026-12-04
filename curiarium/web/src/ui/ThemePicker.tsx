import type { ReactElement } from "react";

import { THEME_OPTIONS, type ThemeId } from "../lib/settings";
import Radio from "./primitives/Radio";

/**
 * The account panel's theme control: a radio list, one row per theme, in the
 * order `THEME_OPTIONS` states them. A radio group is one tab stop (the checked
 * row), keeps its arrow-key roving natively, and lets every theme be seen at
 * once - a native `<select>` hid all but one.
 */
export default function ThemePicker({
  value,
  onChange,
}: {
  value: ThemeId;
  onChange: (id: ThemeId) => void;
}): ReactElement {
  return (
    <div role="radiogroup" aria-label="Theme" className="radio-list">
      {THEME_OPTIONS.map(option => (
        <Radio
          key={option.id}
          name="account-theme"
          value={option.id}
          label={option.label}
          checked={option.id === value}
          onChange={() => onChange(option.id)}
        />
      ))}
    </div>
  );
}
