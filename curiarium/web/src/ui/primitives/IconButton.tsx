import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from "react";

import { cn } from "./cn";
import type { DisabledProps } from "./disabled";

type Props = Omit<
  ComponentPropsWithoutRef<"button">,
  "disabled" | "className" | "title" | "children" | "aria-label" | "type"
> & {
  /** The accessible name. An icon-only button has no text, so this is required. */
  "aria-label": string;
  /** The tooltip. Required too: an unlabelled icon is a guess until it is hovered. */
  title: string;
  size?: "sm" | "default";
  variant?: "ghost" | "secondary";
  className?: string;
  children?: ReactNode;
} & DisabledProps;

/**
 * A square icon-only button. Both the accessible name (`aria-label`) and the
 * mouse/AT tooltip (`title`) are required, so it can never ship as an unlabelled
 * square (§6.1). Ghost is the default look; secondary is for icon buttons that
 * sit on their own rather than in a toolbar.
 */
export default function IconButton({
  "aria-label": ariaLabel,
  title,
  size = "default",
  variant = "ghost",
  className,
  children,
  disabled,
  reason,
  ...rest
}: Props): ReactElement {
  return (
    <button
      type="button"
      aria-label={ariaLabel}
      title={reason ?? title}
      className={cn("btn", `btn-${variant}`, "btn-icon", size === "sm" ? "btn-sm" : null, className)}
      disabled={disabled === true}
      {...rest}
    >
      {children}
    </button>
  );
}
