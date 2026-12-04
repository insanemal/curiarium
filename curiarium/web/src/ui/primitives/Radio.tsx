import type { ChangeEventHandler, ComponentPropsWithoutRef, ReactElement } from "react";

import { cn } from "./cn";
import type { DisabledProps } from "./disabled";

type Props = Omit<
  ComponentPropsWithoutRef<"input">,
  "className" | "type" | "checked" | "onChange" | "disabled" | "title" | "children"
> & {
  /** The visible text, and the control's accessible name. */
  label: string;
  /** Required: the browser needs one group per question to keep arrow-key roving. */
  name: string;
  value: string;
  checked: boolean;
  onChange: ChangeEventHandler<HTMLInputElement>;
  className?: string;
} & DisabledProps;

/**
 * A radio button: a real `<input type="radio">` styled by `.radio` (the dot is
 * `::after`) inside a `<label>`, so the visible text is the accessible name.
 *
 * `name` is required on purpose: it is what keeps the browser's own group
 * behaviour - one checked value per group, arrow keys moving the selection - so
 * this primitive inherits the native keyboard contract instead of re-inventing it.
 */
export default function Radio({
  label,
  name,
  value,
  checked,
  onChange,
  className,
  disabled,
  reason,
  ...rest
}: Props): ReactElement {
  return (
    <label>
      <input
        type="radio"
        className={cn("radio", className)}
        name={name}
        value={value}
        checked={checked}
        title={reason}
        disabled={disabled === true}
        onChange={onChange}
        {...rest}
      />
      <span>{label}</span>
    </label>
  );
}
