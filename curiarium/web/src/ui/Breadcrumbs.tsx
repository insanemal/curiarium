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

type Props = {
  items: readonly Crumb[];
  /**
   * The one way back off a page, rendered as the trail's leading control
   * (the mockup's `.crumbs .back`), separated from the crumbs by a divider.
   *
   * A caller passes the control itself rather than an href because the two
   * callers that have one need a `<button>`: the asset page's Back is
   * history-aware (`lib/navigation.goBack` prefers the recorded opener) and the
   * project page's Back closes an in-place selection. Neither is a fixed link,
   * and turning either into one is `3c`/`3d` work on those headers.
   */
  back?: ReactNode;
};

/**
 * The app's only breadcrumb renderer, so every trail shares one markup, one
 * separator and one set of classes instead of re-deriving them per screen.
 *
 * The final crumb is the page on screen, so it is never a link even when the
 * caller supplies a `to`: a self-link would add a tab stop that goes nowhere.
 *
 * It renders nothing when it has neither crumbs nor a back control, so a
 * `PageHeader` can pass an empty trail and get the title row on its own.
 */
export default function Breadcrumbs({ items, back }: Props): ReactElement | null {
  if (items.length === 0 && !back) return null;

  return (
    <nav aria-label="Breadcrumb" className="crumbs">
      {back && <span className="back">{back}</span>}
      {items.map((item, index) => (
        <Fragment key={item.key ?? index}>
          {index > 0 && <span aria-hidden="true">/</span>}
          {crumbNode(item, index === items.length - 1)}
        </Fragment>
      ))}
    </nav>
  );
}
