import { useEffect, useRef, type ReactElement, type ReactNode } from "react";

import Breadcrumbs, { type Crumb } from "../Breadcrumbs";
import { useRoute } from "../useRoute";

export type PageHeaderProps = {
  /** The trail above the title; omitted on a depth-1 destination. */
  crumbs?: readonly Crumb[];
  /** The one way back off the page, ahead of the trail. */
  back?: ReactNode;
  /**
   * The page's heading. Omitted only by Project detail, whose title lives in
   * the two-column cover header that redesign phase 3d rebuilds; that screen
   * marks its own `<h1>` with `tabIndex={-1} data-page-heading` instead, and the
   * focus contract below finds it by that marker.
   */
  title?: ReactNode;
  /** `page` for a destination, `object` for one row's own page. */
  titleSize?: "page" | "object";
  /** A number stated beside the title, e.g. "3 projects". */
  count?: ReactNode;
  /** One quiet line under the title: facts about the page, never commands. */
  meta?: ReactNode;
  /** The page's commands, right-aligned on the title row. */
  actions?: ReactNode;
  /**
   * An optional face for the object, rendered between the trail and the titles.
   *
   * The project page's 56px cover is the one caller: it is a property of the row
   * the page is about, so it belongs on the title row and not in a second header
   * block of its own - a second `.page-head` would re-introduce the 440x330
   * box that pushed the files off a 1440x900 screen (CRITIQUE F18).
   */
  leading?: ReactNode;
  /** Extra classes on the `.page-head` row itself (the object header centres). */
  className?: string;
};

/**
 * The one page header: the trail, the page's `h1`, its count, its meta line and
 * its commands, in that order, at every destination.
 *
 * ## The focus contract
 *
 * A route change is a new screen, so it starts at the top; a keyboard user who
 * activated a link or a card whose element unmounted would otherwise restart at
 * `<body>`. This component owns the ONE implementation of that: the heading
 * takes focus, once per route, and no Back button competes for it (before 2c,
 * the asset page and the project page both focus()ed their own Back control on
 * mount).
 *
 * The trigger is `JSON.stringify(useRoute())`, not the destination key: a move
 * INSIDE a destination (`/library` -> `/library/folders/12`, `/asset/a` ->
 * `/asset/b`) is also a new screen, and the boundary key deliberately does not
 * change for those. A `consumed` ref makes it once: the effect runs on mount
 * and on every route change, and the same key twice does nothing.
 *
 * It runs on MOUNT, which is what makes a `React.Suspense` lazy chunk work
 * (Settings, the asset page): the header does not exist until the chunk lands,
 * and when it lands its effect is the mount effect. No pending flag, no retry
 * loop, no `MutationObserver`.
 *
 * It is deliberately a passive effect and not `useLayoutEffect`: React flushes
 * CHILD effects before PARENT effects, so this focus lands BEFORE `App`'s
 * route-change effect runs, and that effect's connected-and-not-`<body>` guard
 * then returns early. One focus move per navigation. A layout effect would add a
 * forced reflow per route change and buy nothing.
 *
 * The `h1` always carries `tabIndex={-1}` and `data-page-heading` and no inline
 * outline rule. A programmatic focus DOES match `:focus-visible` in Chromium -
 * measured: the title wears the accent ring in all 125 phase-4 captures
 * (`.plans/archive/plans-before-2026-12-23/ui-redesign/evidence/phase4/phase4-narrow.md`, section 1) - so the
 * page gets a second ring on every route change, and it is the stylesheet, not
 * this component, that suppresses it: `h1[data-page-heading]:focus {
 * outline: none; }` in `index.css`'s `@layer base`, keyed on the marker above so
 * it reaches this heading and no other. Do not delete that rule to "restore"
 * the ring, and do not copy it onto a control.
 */
export default function PageHeader({
  crumbs,
  back,
  title,
  titleSize = "page",
  count,
  meta,
  actions,
  leading,
  className,
}: PageHeaderProps): ReactElement {
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const route = useRoute();
  const routeKey = JSON.stringify(route);
  const consumed = useRef<string | null>(null);

  useEffect(() => {
    if (consumed.current === routeKey) return;
    consumed.current = routeKey;
    // A header without a title (Project detail) leaves the marked heading to
    // its screen, so the marker - not this ref - is the contract.
    const heading =
      headingRef.current ?? document.querySelector<HTMLElement>("[data-page-heading]");
    heading?.focus();
  }, [routeKey]);

  const hasTrail = (crumbs?.length ?? 0) > 0 || back !== undefined;

  return (
    <div className={className === undefined ? "page-head" : `page-head ${className}`}>
      {hasTrail && (
        <div className="page-trail">
          <Breadcrumbs items={crumbs ?? []} back={back} />
        </div>
      )}
      {leading}
      <div className="titles">
        {title !== undefined && (
          <h1
            ref={headingRef}
            className={titleSize === "object" ? "object-title" : "page-title"}
            tabIndex={-1}
            data-page-heading
          >
            {title}
            {count !== undefined && <span className="count">{count}</span>}
          </h1>
        )}
        {meta !== undefined && <div className="page-meta">{meta}</div>}
      </div>
      {actions !== undefined && <div className="page-actions">{actions}</div>}
    </div>
  );
}
