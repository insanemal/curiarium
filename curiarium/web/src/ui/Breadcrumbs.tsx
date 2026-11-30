import { Fragment, type ReactElement, type ReactNode } from "react";

import Link from "./Link";

export type Crumb = {
  /** Optional stable React key; the array index is used when absent. */
  key?: string;
  label: ReactNode;
  /** The URL this crumb names. Ignored on the final crumb. */
  to?: string;
  /** Tooltip for a linked crumb; disambiguates same-named folders. */
  title?: string;
};

/**
 * One crumb's markup: a link when it names a destination, plain text when it
 * does not, and never a link for the page itself.
 */
function crumbNode(item: Crumb, isFinal: boolean): ReactElement {
  if (isFinal) {
    return (
      <span aria-current="page" className="truncate font-medium">
        {item.label}
      </span>
    );
  }

  if (item.to === undefined) {
    return <span className="truncate">{item.label}</span>;
  }

  return (
    <Link to={item.to} title={item.title} className="truncate hover:underline">
      {item.label}
    </Link>
  );
}

/**
 * The app's only breadcrumb renderer, so every trail shares one markup, one
 * separator and one set of classes instead of re-deriving them per screen.
 *
 * The final crumb is the page on screen, so it is never a link even when the
 * caller supplies a `to`: a self-link would add a tab stop that goes nowhere.
 */
export default function Breadcrumbs({ items }: { items: readonly Crumb[] }): ReactElement | null {
  if (items.length === 0) return null;

  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-muted">
      {items.map((item, index) => (
        <Fragment key={item.key ?? index}>
          {index > 0 && <span aria-hidden="true">/</span>}
          {crumbNode(item, index === items.length - 1)}
        </Fragment>
      ))}
    </nav>
  );
}
