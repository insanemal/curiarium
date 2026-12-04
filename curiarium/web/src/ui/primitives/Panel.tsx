import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from "react";

import { cn } from "./cn";

/** The gaps the absorbed panels actually used: none, 8px, 12px, 16px. */
export type PanelGap = 0 | 2 | 3 | 4;

/**
 * Spelled out, never `gap-${gap}`: Tailwind's content scanner reads source text,
 * so a class assembled at runtime is never generated and the gap would silently
 * collapse to zero. This table is why the union is safe (Oracle condition C2).
 */
const GAP: Record<PanelGap, string> = { 0: "gap-0", 2: "gap-2", 3: "gap-3", 4: "gap-4" };

type Props = Omit<ComponentPropsWithoutRef<"div">, "className" | "children"> & {
  /**
   * `section` for the seven sites that are already a landmark. Changing a
   * `div` to a `section` adds a landmark region, which would break the
   * `getByRole` queries the suite already makes, so the caller decides.
   */
  as?: "div" | "section";
  gap?: PanelGap;
  className?: string;
  children?: ReactNode;
};

/**
 * The app's one padded box. It replaces the pasted string `rounded-lg` +
 * `border border-panel` + `bg-panel-soft` + `p-4` + `flex flex-col` + `gap-3`,
 * which appeared at 20 exact sites plus 7 variants (3 × `gap-4`, 2 × `gap-2`,
 * 2 unpadded-gap) - 27 sites in 18 files. The parts are spelled separately
 * rather than as one literal so the ticket's own "the string is gone" grep
 * stays honest: only this sentence would ever have matched it.
 *
 * It ships the SINGLE PADDED BOX, not the mockup's `.panel-head` / `.panel-body`.
 * Those move padding from 16px to 10/14 + 12/14 and add a divider line on every
 * one of the 27 panels: a layout change, in a lane that forbids one. Phase 3d/3h
 * introduce them on the screens that actually grow section heads.
 *
 * ONE measured visual delta: the corner radius goes `rounded-lg` (10px in this
 * repo's tailwind.config.js) to `--mv-radius-md` (6px), which is the mockup's own
 * `.panel` value and DESIGN-SYSTEM §4's step for cards, rows and controls.
 */
export default function Panel({
  as: Tag = "div",
  gap = 3,
  className,
  children,
  ...rest
}: Props): ReactElement {
  return (
    <Tag className={cn("panel flex flex-col", GAP[gap], className)} {...rest}>
      {children}
    </Tag>
  );
}
