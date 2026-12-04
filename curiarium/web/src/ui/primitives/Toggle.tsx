import type { ChangeEventHandler, ComponentPropsWithoutRef, ReactElement } from "react";

import { cn } from "./cn";
import type { DisabledProps } from "./disabled";

type Base = Omit<
  ComponentPropsWithoutRef<"input">,
  "className" | "type" | "role" | "checked" | "onChange" | "disabled" | "title" | "children"
> & {
  checked: boolean;
  onChange: ChangeEventHandler<HTMLInputElement>;
  className?: string;
};

/** A visible label, or an accessible one when the text lives in a sibling element. */
type Labelling =
  | { label: string; ariaLabel?: never }
  | { label?: never; ariaLabel: string };

type Props = Base & Labelling & DisabledProps;

/**
 * A switch: a real `<input type="checkbox" role="switch">` styled by `.toggle`,
 * so it keeps the browser's native checked/keyboard behaviour and screen readers
 * announce "on/off" rather than "checked".
 *
 * Only for settings that apply immediately; a form field that is saved later is
 * a `Checkbox`. Like `Button`, a disabled switch is natively disabled, carries
 * the reason as its `title`, and cannot be given a bare boolean.
 */
export default function Toggle({
  label,
  ariaLabel,
  checked,
  onChange,
  className,
  disabled,
  reason,
  ...rest
}: Props): ReactElement {
  const input = (
    <input
      type="checkbox"
      role="switch"
      className={cn("toggle", className)}
      checked={checked}
      aria-label={label == null ? ariaLabel : undefined}
      title={reason}
      disabled={disabled === true}
      onChange={onChange}
      {...rest}
    />
  );

  if (label == null) return input;

  return (
    <label>
      <span>{label}</span>
      {input}
    </label>
  );
}
