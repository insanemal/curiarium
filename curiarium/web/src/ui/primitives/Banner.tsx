import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from "react";
import { CircleAlert, Info, TriangleAlert, type LucideIcon } from "lucide-react";

import { cn } from "./cn";

/** The three tones a one-line notice has: neutral, a caution, a failure. */
export type BannerTone = "neutral" | "warning" | "danger";

const TONE: Record<BannerTone, string> = { neutral: "", warning: "banner-warning", danger: "banner-danger" };

const ICON: Record<BannerTone, LucideIcon> = {
  neutral: Info,
  warning: TriangleAlert,
  danger: CircleAlert,
};

type Props = Omit<ComponentPropsWithoutRef<"div">, "className" | "children"> & {
  tone?: BannerTone;
  /**
   * Overrides the tone's own icon. The default is the tone's, because a warning
   * strip with an info glyph is a contradiction the caller should not be able to
   * type by accident.
   */
  icon?: LucideIcon;
  children: ReactNode;
  /** At most two controls. They sit after the text, at the row's far end. */
  actions?: ReactNode;
  className?: string;
};

/**
 * One line: an icon, a sentence, and at most two things to do about it (§6.8).
 *
 * Nothing to say renders NOTHING - no wrapper, no reserved gap - so an error box
 * that lost its error does not leave a hole in the layout.
 *
 * `role` arrives through `...rest`, which is deliberate: the surfaces this
 * replaces put `role="alert"` on an inner `<span>`, and moving it onto the
 * Banner element itself keeps exactly one `getByRole("alert")` for the suite
 * while making the live region the whole row.
 */
export default function Banner({
  tone = "neutral",
  icon,
  children,
  actions,
  className,
  ...rest
}: Props): ReactElement | null {
  if (children === null || children === undefined || children === "") return null;

  const Icon = icon ?? ICON[tone];

  return (
    <div className={cn("banner", TONE[tone], className)} {...rest}>
      <Icon aria-hidden="true" />
      <div className="banner-txt">{children}</div>
      {actions}
    </div>
  );
}
