/**
 * The URL map, and nothing else: one union, one pure parser, one formatter per
 * destination. No DOM, no React, no history - `lib/navigation.ts` owns those.
 *
 * The map is the app's single source of truth for "where am I": there is no
 * `activeView`/`mode`/`activeQueue` state left in `App.tsx` to disagree with the
 * address bar (see ADR 0012). Every destination is addressable, so a deep link
 * loads it and back/forward walks the destinations the operator actually
 * visited.
 */

/** What the Library destination is showing. `folder` is the only scope that
 *  carries an id; `unfiled` and `folder` are mutually exclusive, because the
 *  `GET /assets` route 400s on a `folder_id` + `unfiled` pair. */
export type LibraryScope = "all" | "unfiled" | "folder";

/** Which review queue is open. Every key here has a queue view; nothing may be
 *  added without one. New keys are APPENDED, never inserted: `resolveQueue`
 *  falls back to the first visible row, and a key inserted earlier would move
 *  every role's default destination. (`ui/review/queues.ts` imports this type
 *  from here - the key set is part of the URL map.)
 *
 *  `placement` is Projects to move and `adoptions` is Files not in their
 *  project: the two review queues that read the placement and adopt censuses
 *  the library already holds, appended last so no role's fallback moved. */
export type ReviewQueueKey =
  | "bundles"
  | "imports"
  | "missing"
  | "trash"
  | "operations"
  | "vocabulary"
  | "placement"
  | "adoptions";

/** The key set as data, so the parser can recognise a queue token without a
 *  second list to keep in step. Order is `QUEUES`' order. */
export const REVIEW_QUEUE_KEYS: readonly ReviewQueueKey[] = [
  "bundles",
  "imports",
  "missing",
  "trash",
  "operations",
  "vocabulary",
  "placement",
  "adoptions",
];

/**
 * One destination.
 *
 * `review.queue` and `settings.section` are nullable on purpose:
 *
 * - a null queue means "the role's first visible queue" - `/review` is a real
 *   address, and which queue it opens is a permission question the URL cannot
 *   answer, so the app resolves it and replaces the URL with the resolved one.
 * - a null section is the Settings root. A section token is carried VERBATIM
 *   and unvalidated here: the set of sections lives with the Settings screen
 *   (a lazy chunk), so validation happens there and the unknown token becomes a
 *   `replace` navigation back to `/settings`.
 */
export type Route =
  | { name: "library"; scope: "all" }
  | { name: "library"; scope: "unfiled" }
  | { name: "library"; scope: "folder"; folderId: string }
  | { name: "projects"; projectId: string | null }
  | { name: "review"; queue: ReviewQueueKey | null }
  | { name: "settings"; section: string | null }
  | { name: "audit" }
  | { name: "asset"; assetId: string }
  | { name: "notFound"; pathname: string };

/** Where `/` lands. `/` is not a destination of its own; it redirects here. */
export const HOME_PATH = "/library";

export const AUDIT_PATH = "/audit";

export function libraryHref(): string {
  return HOME_PATH;
}

export function unfiledHref(): string {
  return `${HOME_PATH}/unfiled`;
}

export function folderHref(id: string): string {
  return `${HOME_PATH}/folders/${encodeURIComponent(id)}`;
}

export function projectsHref(): string {
  return "/projects";
}

export function projectHref(id: string): string {
  return `/projects/${encodeURIComponent(id)}`;
}

export function reviewHref(key: ReviewQueueKey): string {
  return `/review/${key}`;
}

export function settingsHref(section?: string | null): string {
  return section ? `/settings/${encodeURIComponent(section)}` : "/settings";
}

/**
 * One asset's detail page, under the SINGULAR prefix. That is a measured
 * decision rather than a typo, and it is the opposite of the API's own
 * `/assets` collection:
 *
 * the web bundle is served from `nginx.conf`'s `location /assets/` - the hashed
 * Vite output, cached `immutable` for a year - so `/assets/:id` would be
 * shadowed by the bundle and answered 404 outside the app. `/asset/<id>` matches
 * no location at all and falls through to `location /`'s SPA fallback
 * (`try_files $uri $uri/ /index.html`), so this page costs zero nginx lines and
 * zero bytes re-downloaded. ADR 0013 records the reasoning.
 */
export function assetHref(id: string): string {
  return `/asset/${encodeURIComponent(id)}`;
}

function isReviewQueueKey(token: string): token is ReviewQueueKey {
  return (REVIEW_QUEUE_KEYS as readonly string[]).includes(token);
}

/** The path's segments, already decoded. A malformed escape is kept raw: a
 *  hostile URL must produce a route (usually `notFound`), never a throw. */
function segmentsOf(pathname: string): string[] {
  return pathname
    .split("/")
    .filter(segment => segment !== "")
    .map(segment => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    });
}

/**
 * The route a pathname names. Pure: no `window`, no history, no role.
 *
 * An unknown token never throws and never silently becomes a neighbour it is
 * not: `/library/unfiled/extra`, `/settings/a/b` and `/library/folders` (a
 * folder scope with no id) are `notFound`. The one deliberate exception is
 * `/review/<token>`: an unrecognised queue token falls back to `queue: null`,
 * i.e. "the role's first visible queue", because the set of queues a session
 * may open is decided by its role and a queue name this build does not know is
 * still a request for the Review destination.
 */
export function parseRoute(pathname: string): Route {
  const segments = segmentsOf(pathname);
  if (segments.length === 0) return { name: "library", scope: "all" };

  const [head, second, third, ...rest] = segments;

  switch (head) {
    case "library":
      if (second === undefined) return { name: "library", scope: "all" };
      if (third === undefined && second === "unfiled") return { name: "library", scope: "unfiled" };
      if (third !== undefined && second === "folders" && rest.length === 0) {
        return { name: "library", scope: "folder", folderId: third };
      }
      return { name: "notFound", pathname };

    case "projects":
      if (second === undefined) return { name: "projects", projectId: null };
      if (third === undefined) return { name: "projects", projectId: second };
      return { name: "notFound", pathname };

    case "review":
      if (second === undefined) return { name: "review", queue: null };
      if (third === undefined) {
        return { name: "review", queue: isReviewQueueKey(second) ? second : null };
      }
      return { name: "notFound", pathname };

    case "settings":
      if (second === undefined) return { name: "settings", section: null };
      if (third === undefined) return { name: "settings", section: second };
      return { name: "notFound", pathname };

    case "audit":
      if (second === undefined) return { name: "audit" };
      return { name: "notFound", pathname };

    case "asset":
      // Exactly one segment is the page. Note that `/assets/...` is NOT one and
      // never reaches this case: that prefix belongs to the served bundle (see
      // `assetHref`), so such a path stays `notFound` - it names a hashed build
      // artifact, not a row in the library.
      if (second === undefined) return { name: "notFound", pathname };
      if (third === undefined) return { name: "asset", assetId: second };
      return { name: "notFound", pathname };

    default:
      return { name: "notFound", pathname };
  }
}

/**
 * The `ErrorBoundary` key.
 *
 * Keyed per DESTINATION, not per URL: the rail destinations - Library,
 * Projects, Review, Settings, Audit - and the asset detail page are the units a
 * screen belongs to, so a rejected lazy chunk is recoverable by leaving the
 * destination and coming back, while moving inside one destination (`/library`
 * -> `/library/folders/12`, `/settings/theme` -> `/settings/users`) does NOT
 * remount its screen. That matters for the grid: remounting it would throw away
 * search, sort, selection and loaded pages on a folder click.
 *
 * Every asset page shares the one `asset` key for the same reason: jumping from
 * one asset to the next is a move inside one screen, so `/asset/a` -> `/asset/b`
 * must not remount the boundary - it is the DESTINATION that is keyed, not the
 * row it is showing.
 */
export function routeKey(route: Route): string {
  switch (route.name) {
    case "library":
    case "projects":
    case "review":
    case "settings":
    case "audit":
    case "asset":
      return route.name;
    case "notFound":
      return `notFound:${route.pathname}`;
  }
}

/** Folds repeated and trailing separators, so `/library//` and `/library` are
 *  one path. `/` stays `/`. */
function normalizePath(pathname: string): string {
  const trimmed = pathname.replace(/\/{2,}/g, "/").replace(/\/+$/, "");
  return trimmed === "" ? "/" : trimmed;
}

/**
 * The canonical URL for the address bar, or null when the current path already
 * is one. Always applied as a `replace`, so a redirect never adds a history
 * entry the operator would have to press Back through: `/` and `/library/` are
 * spellings of `/library`, not places.
 */
export function redirectFor(pathname: string): string | null {
  const normalized = normalizePath(pathname);
  if (normalized === "/") return HOME_PATH;
  return normalized === pathname ? null : normalized;
}
