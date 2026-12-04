import { ChevronDown } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from "react";

import { cn } from "./cn";
import type { DisabledProps } from "./disabled";

type Props = Omit<
  ComponentPropsWithoutRef<"select">,
  "className" | "aria-label" | "title" | "disabled" | "children"
> & {
  /** The setting's name, shown INSIDE the control (F28), so no floating label is needed. */
  label: string;
  /** The accessible name when it must differ from the visible setting name. */
  ariaLabel?: string;
  className?: string;
  children?: ReactNode;
} & DisabledProps;

/**
 * A labelled native `<select>`: the setting name sits in the box ("Sort  Name ▾"),
 * which is the fix for the unlabelled selects F28 found. The accessible name is
 * `ariaLabel` when given and the visible name otherwise, so no existing name moves.
 *
 * The disabled reason goes on the wrapping `<label>`, the element the pointer
 * actually rests on; the `<select>` itself is natively disabled.
 */
export default function Select({
  label,
  ariaLabel,
  className,
  children,
  disabled,
  reason,
  ...rest
}: Props): ReactElement {
  return (
    <label className={cn("select", className)} title={reason}>
      <span className="select-k">{label}</span>
      <select aria-label={ariaLabel ?? label} disabled={disabled === true} {...rest}>
        {children}
      </select>
      <ChevronDown aria-hidden="true" />
    </label>
  );
}
