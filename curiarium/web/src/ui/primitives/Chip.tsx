import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from "react";

import { cn } from "./cn";

type Props = Omit<ComponentPropsWithoutRef<"button">, "className" | "children" | "type"> & {
  /** Whether the chip is a live filter. Mirrored to `aria-pressed`, not to colour. */
  on: boolean;
  children: ReactNode;
  className?: string;
};

/**
 * A dashed pill that is either on or off: a filter that is currently applied, or
 * one that is available.
 *
 * It ships with no call site: the first homes are phase 3b's toolbar, and the
 * look is defined here once - with a test - so that lane spends its diff on
 * layout instead of inventing a fourth chip. `aria-pressed` rather than a class
 * is what makes the state readable by assistive tech; the `is-on` class only
 * repeats it visually.
 */
export default function Chip({ on, children, className, ...rest }: Props): ReactElement {
  return (
    <button type="button" aria-pressed={on} className={cn("chip", on && "is-on", className)} {...rest}>
      {children}
    </button>
  );
}
