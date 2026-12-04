import {
  useEffect,
  useRef,
  type ChangeEventHandler,
  type ComponentPropsWithoutRef,
  type ReactElement,
} from "react";

import { cn } from "./cn";
import type { DisabledProps } from "./disabled";

type Base = Omit<
  ComponentPropsWithoutRef<"input">,
  "className" | "type" | "checked" | "onChange" | "disabled" | "title" | "children"
> & {
  checked: boolean;
  onChange: ChangeEventHandler<HTMLInputElement>;
  /** The "some, not all" state of a select-all box. Set on the DOM node, not styled. */
  indeterminate?: boolean;
  className?: string;
};

/** A visible label, or an accessible one when the text lives in a sibling element. */
type Labelling =
  | { label: string; ariaLabel?: never }
  | { label?: never; ariaLabel: string };

type Props = Base & Labelling & DisabledProps;

/**
 * A checkbox: a real `<input type="checkbox">` styled by `.check` (the tick and
 * the mixed bar are `::after`, so no icon font and no second element), inside a
 * `<label>` so the text is the accessible name and clicking it toggles.
 *
 * `indeterminate` is a DOM property with no attribute, so it is written through
 * a ref effect; React never renders it for us.
 */
export default function Checkbox({
  label,
  ariaLabel,
  checked,
  onChange,
  indeterminate = false,
  className,
  disabled,
  reason,
  ...rest
}: Props): ReactElement {
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (inputRef.current) inputRef.current.indeterminate = indeterminate;
  }, [indeterminate]);

  const input = (
    <input
      ref={inputRef}
      type="checkbox"
      className={cn("check", className)}
      checked={checked}
      aria-label={label == null ? ariaLabel : undefined}
      title={reason}
      disabled={disabled === true}
      onChange={onChange}
      {...rest}
    />
  );

  // The detached case: the text is a sibling elsewhere, so there is no label to
  // wrap and the accessible name comes from `aria-label`.
  if (label == null) return input;

  return (
    <label>
      <span>{label}</span>
      {input}
    </label>
  );
}
