import type { AnchorHTMLAttributes, MouseEvent, ReactElement, ReactNode } from "react";

import { isPlainLeftClick, navigate } from "../lib/navigation";

type Props = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
  /** The destination. Always a path this app can parse; a caller that needs a
   *  URL it does not want intercepted has no reason to use `Link`. */
  to: string;
  children?: ReactNode;
};

/**
 * A real `<a href>`, so the destination is inspectable, copyable, openable in a
 * new tab and reachable by every assistive technology that understands links -
 * and a click is intercepted only when it is the plain primary-button click
 * that means "navigate in this tab" (`isPlainLeftClick`).
 *
 * It is not a button and never steals focus: `preventDefault` on the click is
 * the whole intervention, so the DOM does what the browser's own link handling
 * would have done (including the focus the activation already gave it).
 *
 * A caller may pass its own `onClick` for local work; it runs first, so its
 * `preventDefault` wins and the navigation is skipped.
 */
export default function Link({ to, onClick, children, ...rest }: Props): ReactElement {
  function handleClick(event: MouseEvent<HTMLAnchorElement>): void {
    onClick?.(event);
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    navigate(to);
  }

  return (
    <a href={to} onClick={handleClick} {...rest}>
      {children}
    </a>
  );
}
