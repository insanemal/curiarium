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

function linkClass(selected: boolean): string {
  return selected ? "destination-link is-selected" : "destination-link";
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
 * Gates, stated once: Library is every session including an unknown role;
 * Projects, Review and Settings need a KNOWN role, because a null role is a
 * session the server has not vouched for (pre-`/me`, forbidden, or signed out)
 * and these three all read per-role data - the same fail-closed rule as the
 * capabilities in `App.tsx`, which answers `false` for a null role; Review
 * additionally needs a queue this role may open; Audit is admin-and-above.
 * There is deliberately NO count badge on Review - `ReviewQueueTabs` owns the
 * per-queue counts, and a second badge vocabulary for the same number was
 * rejected.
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
    <nav aria-label="Destinations" className="destination-nav">
      <Link
        to={libraryHref()}
        className={linkClass(current === "library")}
        aria-current={current === "library" ? "page" : undefined}
      >
        Library
      </Link>
      {signedIn && (
        <Link
          to={projectsHref()}
          className={linkClass(current === "projects")}
          aria-current={current === "projects" ? "page" : undefined}
        >
          Projects
        </Link>
      )}
      {resolvedQueue !== null && (
        <Link
          to={reviewHref(resolvedQueue)}
          className={linkClass(current === "review")}
          aria-current={current === "review" ? "page" : undefined}
        >
          Review
        </Link>
      )}
      {signedIn && (
        <Link
          to={settingsHref()}
          className={linkClass(current === "settings")}
          aria-current={current === "settings" ? "page" : undefined}
        >
          Settings
        </Link>
      )}
      {roleAtLeast(role, "admin") && (
        <Link
          to={AUDIT_PATH}
          className={linkClass(current === "audit")}
          aria-current={current === "audit" ? "page" : undefined}
        >
          Audit
        </Link>
      )}
    </nav>
  );
}
