import { useEffect, useState } from "react";

/**
 * How the Library lists its files: a grid of cards, or a table of rows.
 *
 * It is a browser-local preference with its own store, exactly like density
 * (`lib/density.ts`) and for the same reason: it is not part of `AppSettings`,
 * it is not per-screen state, and every view that lists files should agree about
 * it. The value lives in `sessionStorage` under `mv.library.view`, so switching
 * to the list survives a route change and a reload within the session and is
 * forgotten in the next one - a per-tab view preference, not a stored setting.
 *
 * Only `useViewMode` touches React, so a module that needs the type alone pulls
 * in no runtime.
 */

export type ViewMode = "grid" | "list";

export const VIEW_MODE_STORAGE_KEY = "mv.library.view";
export const DEFAULT_VIEW_MODE: ViewMode = "grid";

type ViewModeListener = (mode: ViewMode) => void;

/** Every mounted `useViewMode` listener; `setViewMode` is the only writer. */
const listeners = new Set<ViewModeListener>();

/**
 * The session's store, or `null` when it is missing or its accessor throws (a
 * privacy mode, a sandboxed frame, Node's experimental global `sessionStorage`).
 */
function browserSession(): Storage | null {
  try {
    if (typeof sessionStorage === "undefined") return null;
    return sessionStorage;
  } catch {
    return null;
  }
}

/**
 * The stored preference, or `fallback` when nothing usable is stored.
 *
 * Only an exact `"list"` or `"grid"` is a preference: an absent key, an unknown
 * value or a case mismatch all read as the fallback, so a fresh session shows
 * what its screen is for.
 *
 * The fallback exists because the three screens want different FIRST views and
 * the same preference afterwards. The Library's files are pictures, so its fresh
 * session is a grid. The projects index opens on the grid too, because a cover
 * identifies a project faster than a row does. A single project's file listing
 * is a table, because its question is "which of these 249 files is the 446 MB
 * ZIP". Once the operator picks a view, that choice wins on all three - one
 * session preference, not two, which is why this is a fallback and not a second
 * key.
 */
export function readStoredViewMode(fallback: ViewMode = DEFAULT_VIEW_MODE): ViewMode {
  try {
    const stored = browserSession()?.getItem(VIEW_MODE_STORAGE_KEY) ?? null;
    if (stored === "list" || stored === "grid") return stored;
    return fallback;
  } catch {
    return fallback;
  }
}

/**
 * Persist the preference and tell every live listener. Storage may be
 * unavailable or full, which must never break the control: the listeners still
 * move, so this tab still switches.
 */
export function setViewMode(mode: ViewMode): void {
  try {
    browserSession()?.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    // Quota, privacy mode or no store at all: this tab still switches.
  }
  for (const listener of listeners) listener(mode);
}

/** Listen for view changes; the returned function unsubscribes. */
export function subscribeViewMode(listener: ViewModeListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * The current view mode and the one way to change it.
 *
 * `fallback` is what a session with no stored preference shows: the Library's
 * grid, the projects index's grid, or a project's contents table (see
 * `readStoredViewMode`).
 */
export function useViewMode(
  fallback: ViewMode = DEFAULT_VIEW_MODE,
): [ViewMode, (mode: ViewMode) => void] {
  const [mode, setMode] = useState<ViewMode>(() => readStoredViewMode(fallback));
  useEffect(() => subscribeViewMode(setMode), []);
  return [mode, setViewMode];
}
