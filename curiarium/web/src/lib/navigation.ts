/**
 * The browser's history, wrapped so React can subscribe to it.
 *
 * One module-level store, no React: `lib/route.ts` says what a pathname means,
 * this file says how the address bar moves and who hears about it.
 * `ui/useRoute.ts` is the only reader and `ui/Link.tsx` the only writer besides
 * `App`'s redirects.
 *
 * Why not the `popstate`-only approach: a `pushState` fires no event at all, so
 * a link click would not repaint until something else re-rendered. `navigate`
 * therefore notifies its subscribers synchronously, and `popstate` (Back,
 * Forward, the browser's own history UI) notifies them when it arrives - which
 * in jsdom, as in every browser, is ASYNCHRONOUSLY.
 */

type Listener = () => void;

const listeners = new Set<Listener>();
/** Whether the `popstate` listener is attached. One for the whole module, and
 *  only while somebody is listening. */
let bound = false;

function notify(): void {
  // Copied: a listener may unsubscribe while being notified (React does).
  for (const listener of Array.from(listeners)) listener();
}

function handlePopState(): void {
  notify();
}

/** The pathname the app is showing. `"/"` where there is no window, which is
 *  also the server snapshot the store hands React. */
export function currentPath(): string {
  if (typeof window === "undefined") return "/";
  return window.location.pathname;
}

/**
 * Subscribes to location changes. A STABLE module-level function, because
 * `useSyncExternalStore` compares identities: a new closure per render would
 * resubscribe on every render.
 */
export function subscribeToLocation(listener: Listener): () => void {
  if (typeof window === "undefined") return () => {};
  listeners.add(listener);
  if (!bound) {
    window.addEventListener("popstate", handlePopState);
    bound = true;
  }
  return () => {
    listeners.delete(listener);
    if (!bound || listeners.size > 0) return;
    window.removeEventListener("popstate", handlePopState);
    bound = false;
  };
}

/**
 * The origin of a navigation travels IN the history entry it made, never in a
 * module-level stack. Per-entry state is the only shape that survives a reload
 * and stays in step with the browser's own Forward/Back; a stack would claim
 * history the browser does not have (a reload empties it, and the browser's
 * Back button walks entries it never saw), which is exactly the contract
 * `Router.test.tsx` pins. `popstate` then notifies the subscribers
 * ASYNCHRONOUSLY, so a caller's page unmounts through the ordinary route change
 * rather than inside the call that asked to go back.
 */

/** The history-state key recording where an entry was navigated from. */
const ORIGIN_KEY = "mvFrom";

/** What a pushed entry carries: the departure path of the navigation that made
 *  it. */
type NavState = { mvFrom?: string };

/**
 * Moves to `to`, pushing a history entry by default and replacing the current
 * one for a redirect.
 *
 * A navigation to the path already shown is not a navigation: it neither pushes
 * (clicking the destination you are on must not cost a Back press) nor
 * notifies. Any query string or fragment is dropped, because neither carries
 * state in this app - the one fragment it reads, the SSO handoff, is stripped
 * before any routing decision.
 *
 * A pushed entry records the path it left, so `goBack` can tell an in-app step
 * from a cold deep link; a replace keeps the entry's own state, because the
 * entry is the same entry - its origin did not change.
 */
export function navigate(to: string, options: { replace?: boolean } = {}): void {
  if (typeof window === "undefined") return;
  if (to === window.location.pathname) return;
  if (options.replace) window.history.replaceState(window.history.state, "", to);
  else window.history.pushState({ mvFrom: window.location.pathname }, "", to);
  notify();
}

/**
 * One step back, through the browser's own Back when this entry has an origin
 * to return to, and to `fallback` when it does not (a cold deep link, whose
 * entry records nothing).
 *
 * The traversal is asynchronous - `popstate` arrives a tick later - so the page
 * on screen has not moved when this returns; callers observe the new route the
 * same way they observe any other history move. `navigate(fallback)` already
 * no-ops when `fallback` is the path already shown, so the fallback never costs
 * a Back press of its own.
 */
export function goBack(fallback: string): void {
  if (typeof window === "undefined") return;
  const from = (window.history.state as NavState | null)?.[ORIGIN_KEY];
  if (typeof from === "string" && from !== "" && from !== currentPath()) {
    window.history.back();
    return;
  }
  navigate(fallback);
}

/** The parts of a click that decide whether it is the link's to handle. */
export type ClickLike = {
  button?: number;
  metaKey?: boolean;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  defaultPrevented?: boolean;
};

/**
 * A plain primary-button click with no modifier: the one gesture that means
 * "navigate in this tab". Everything else - middle click, ctrl/cmd click, shift
 * click, alt click - keeps the browser's own behaviour (new tab, new window,
 * download, save), and a click some other handler already refused is not ours
 * to take either.
 */
export function isPlainLeftClick(event: ClickLike): boolean {
  if (event.defaultPrevented) return false;
  if ((event.button ?? 0) !== 0) return false;
  return !(event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
}
