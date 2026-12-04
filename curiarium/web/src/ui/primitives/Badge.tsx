import type { ComponentPropsWithoutRef, ReactElement } from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "./cn";

/** The five tones a state word can wear. One neutral, three status, one accent. */
export type BadgeTone = "neutral" | "accent" | "danger" | "warning" | "success";

const TONE: Record<BadgeTone, string> = {
  neutral: "badge-neutral",
  accent: "badge-accent",
  danger: "badge-danger",
  warning: "badge-warning",
  success: "badge-success",
};

type Props = Omit<ComponentPropsWithoutRef<"span">, "className" | "children"> & {
  tone: BadgeTone;
  /**
   * A `string`, not a `ReactNode`, on purpose: a state badge is a colour AND a
   * word (F27), so a wordless - and therefore colour-only - badge must not
   * compile.
   */
  children: string;
  className?: string;
  icon?: LucideIcon;
};

/**
 * The one state word: `Usable`, `Failed`, `Suggested`, `Waiting`.
 *
 * `data-tone` carries the tone for tests and for any future CSS that has to
 * read it, so a test never asserts on the colour class. `className` is composed
 * LAST through `cn()` and `...rest` is spread LAST, so a call site keeps its own
 * typography (BundleQueueList's `.review-row-confidence`) and its `title`/
 * `data-*` attributes without the primitive eating them (Oracle condition C1).
 */
export default function Badge({ tone, icon: Icon, className, children, ...rest }: Props): ReactElement {
  return (
    <span data-tone={tone} className={cn("badge", TONE[tone], className)} {...rest}>
      {Icon ? <Icon aria-hidden="true" /> : null}
      {children}
    </span>
  );
}
