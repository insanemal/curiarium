import { useMemo, useSyncExternalStore } from "react";

import { currentPath, subscribeToLocation } from "../lib/navigation";
import { parseRoute, type Route } from "../lib/route";

/** The server snapshot. `parseRoute("/")` is the Library's `all` scope, which is
 *  where `/` redirects anyway. */
const SERVER_PATH = "/";

/**
 * The current route, read straight off the address bar.
 *
 * `useSyncExternalStore` and no effect on purpose: there is nothing to
 * subscribe to in an effect and nothing to clean up, so `React.StrictMode`'s
 * double-invoked effects cannot double-read history, and a `pushState` that
 * nobody told us about is simply not observed until the next `popstate` (that
 * is the store's contract, pinned in `Router.test.tsx`).
 *
 * Memoised on the pathname, so a re-render that changed nothing else hands back
 * the same `Route` object identity.
 */
export function useRoute(): Route {
  const pathname = useSyncExternalStore(subscribeToLocation, currentPath, () => SERVER_PATH);
  return useMemo(() => parseRoute(pathname), [pathname]);
}
