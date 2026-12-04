import { BookOpen, Layers3, ListChecks, Package, SlidersHorizontal } from "lucide-react";
import type { ReactElement } from "react";

import { roleAtLeast, type Role } from "../lib/auth";
import {
  AUDIT_PATH,
  libraryHref,
  projectsHref,
  reviewHref,
  settingsHref,
  type ReviewQueueKey,
  type Route,
} from "../lib/route";
import Link from "./Link";

type Props = {
  /** `null` until `/me` answers, and `null` for a session the server has not
   *  named: an unknown role fails closed, so only Library is offered. */
  role: Role | null;
  route: Route;
  /** The queue Review actually opens; `null` means this role has no queue, so
   *  Review is not a destination at all rather than a link to a dead address. */
  resolvedQueue: ReviewQueueKey | null;
};

/** A destination other than Library, current or not: the selected wash and the
 *  accent bar are the bar's own, not a per-destination vocabulary. */
function destinationClass(current: boolean): string {
  return current ? "nav-row is-current" : "nav-row";
}

/**
 * The rail's destination list: the app's information architecture in one
 * `<nav>`, in order, as real links.
 *
 * Each destination is a link, not a button, because each one IS an address
 * (`/library`, `/projects`, `/review/<queue>`, `/settings`, `/audit`), so it is
 * copyable, openable in a new tab and reachable by every assistive technology
 * that understands links. Exactly one link carries `aria-current="page"` - the
 * page-group marker, not `aria-selected` - and it is derived from `route.name`,
 * so a sub-view inside a destination (`/library/folders/12`,
 * `/settings/users`) still names its destination as current.
 *
 * The Library destination is the one split in two states: on every `/library*`
 * route the innermost current item is a row in the Library's own scope list
 * (`All files`, `Unfiled`, or a folder in the tree below), so the destination
 * row is `is-parent` - named, not boxed, and never `is-current` - while the
 * scope row below carries the wash and the accent bar. The other destinations
 * have no such sub-list, so their row is `is-current` when it is the page.
 *
 * Gates, stated once: Library is every session including an unknown role;
 * Projects, Review and Settings need a KNOWN role, because a null role is a
 * session the server has not vouched for (pre-`/me`, forbidden, or signed out)
 * and these three all read per-role data - the same fail-closed rule as the
 * capabilities in `App.tsx`, which answers `false` for a null role; Review
 * additionally needs a queue this role may open; Audit is admin-and-above.
 * There is deliberately NO count badge on Review - `ReviewQueueTabs` owns the
 * per-queue counts, and a second badge vocabulary for the same number was
 * rejected. No destination carries a count for the same reason: the client has
 * no honest per-destination source, and a guessed number is worse than none.
 */
export default function DestinationNav({ role, route, resolvedQueue }: Props): ReactElement {
  // An asset page is a page inside the Library destination, so Library stays
  // marked. That is also what makes App's route-change focus fallback
  // (`focusRailDestination`, which looks for `a[aria-current="page"]`) land
  // somewhere instead of on `<body>` when the clicked card unmounts.
  const current = route.name === "asset" ? "library" : route.name;
  // `null` is "no proven session": below every threshold, so nothing but
  // Library (which every session, named or not, may read) is offered.
  const signedIn = role !== null;

  return (
    <nav aria-label="Destinations" className="rail-nav">
      <Link
        to={libraryHref()}
        className={current === "library" ? "nav-row is-parent" : "nav-row"}
        aria-current={current === "library" ? "page" : undefined}
      >
        <Layers3 aria-hidden="true" />
        <span>Library</span>
      </Link>
      {signedIn && (
        <Link
          to={projectsHref()}
          className={destinationClass(current === "projects")}
          aria-current={current === "projects" ? "page" : undefined}
        >
          <Package aria-hidden="true" />
          <span>Projects</span>
        </Link>
      )}
      {resolvedQueue !== null && (
        <Link
          to={reviewHref(resolvedQueue)}
          className={destinationClass(current === "review")}
          aria-current={current === "review" ? "page" : undefined}
        >
          <ListChecks aria-hidden="true" />
          <span>Review</span>
        </Link>
      )}
      {signedIn && (
        <Link
          to={settingsHref()}
          className={destinationClass(current === "settings")}
          aria-current={current === "settings" ? "page" : undefined}
        >
          <SlidersHorizontal aria-hidden="true" />
          <span>Settings</span>
        </Link>
      )}
      {roleAtLeast(role, "admin") && (
        <Link
          to={AUDIT_PATH}
          className={destinationClass(current === "audit")}
          aria-current={current === "audit" ? "page" : undefined}
        >
          <BookOpen aria-hidden="true" />
          <span>Audit</span>
        </Link>
      )}
    </nav>
  );
}
