import type { ComponentPropsWithoutRef, CSSProperties, ReactElement, ReactNode } from "react";

import { cn } from "./cn";

type Props = Omit<ComponentPropsWithoutRef<"span">, "className" | "children"> & {
  children: ReactNode;
  className?: string;
  style?: CSSProperties;
};

/**
 * A user tag's chip: the neutral pill in a row of chips, never the thing that
 * carries meaning on its own.
 *
 * The default look is DESIGN-SYSTEM §6.3's neutral. `style` is a passthrough so
 * `TagBadge`'s per-tag colours could ride on it, because whether user tags keep
 * colour-coded fills is a deferred owner decision - not one this lane makes
 * silently by dropping the colours or by baking them into the primitive.
 */
export default function Tag({ children, className, style, ...rest }: Props): ReactElement {
  return (
    <span className={cn("tag", className)} style={style} {...rest}>
      {children}
    </span>
  );
}
