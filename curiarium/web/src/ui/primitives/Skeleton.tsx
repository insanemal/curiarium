import type { ReactElement } from "react";

import { cn } from "./cn";

type Props = {
  /**
   * The geometry of the REAL thing - `h-4 w-24`, `aspect-square`, the cell's own
   * classes. This is what keeps the layout from shifting when the data lands.
   */
  className?: string;
  /**
   * Names what is loading, for the call site's own copy. The shimmer is
   * decorative (`aria-hidden`), so the primitive does not announce it.
   */
  label?: string;
};

/**
 * A loading placeholder: the shape of the thing that is coming, animated.
 *
 * The geometry is the CALLER's `className`, never the primitive's own: a
 * skeleton is only useful if it occupies exactly the box the real content will,
 * so there is no layout shift when the data lands. With no geometry it has
 * nothing to say and renders nothing rather than a zero-height shimmer.
 *
 * The shimmer's duration is `--mv-dur-skel` (1.4s, §7 row 7) and it switches
 * off under `prefers-reduced-motion` in the stylesheet (`index.css`'s `@media`
 * block, which zeroes the token AND drops the animation - a zero-duration loop
 * is still a loop). The placeholder is `aria-hidden` because a shimmer is not
 * content - the loading state is announced by the region that owns it.
 */
export default function Skeleton({ className }: Props): ReactElement | null {
  if (!className || className.trim() === "") return null;

  return <div className={cn("skel", className)} aria-hidden="true" />;
}
