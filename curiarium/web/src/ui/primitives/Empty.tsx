import type { ReactElement, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "./cn";

type Props = {
  icon: LucideIcon;
  /** The bold line: what would appear here, in the item's own terms. */
  title: string;
  /** One sentence: how it would get here. */
  children?: ReactNode;
  /** At most one thing to do about the emptiness. */
  action?: ReactNode;
  className?: string;
};

/**
 * What a container says when it holds nothing (§6.8): a 24px icon, one bold
 * line, one sentence, and at most one action.
 *
 * It says what WOULD appear here and how it gets here. It is never stacked with
 * an error - a failure and an emptiness are different answers, and an empty box
 * that also explains a failure tells the reader neither. With no title and no
 * sentence there is nothing to say, so it renders nothing at all rather than an
 * empty box with a 40px pad.
 */
export default function Empty({ icon: Icon, title, children, action, className }: Props): ReactElement | null {
  const hasTitle = title.trim() !== "";
  if (!hasTitle && !children) return null;

  return (
    <div className={cn("empty", className)}>
      <Icon aria-hidden="true" />
      {hasTitle ? <p className="t">{title}</p> : null}
      {children}
      {action}
    </div>
  );
}
