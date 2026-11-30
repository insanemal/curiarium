/**
 * Display density: how tightly the cards and rows pack, as one browser-local
 * preference.
 *
 * Density is not part of `AppSettings`. It has two write points only:
 * `main.tsx` applies the stored value before the first paint (so a compact user
 * never sees a flash of comfortable spacing), and `AppearanceSection` writes it
 * when the user picks the other option. The value lives in its own
 * `localStorage` key and is applied as `data-density` on `<html>`, which the
 * stylesheet's `html[data-density="compact"]` block turns into length tokens.
 * `App.tsx` therefore never learns about density and it never becomes a
 * per-screen prop: the attribute on the root element is the whole contract.
 *
 * Only `useDensityMode` touches React, so `import type { Density }` from this
 * module (as `lib/virtualGrid.ts` does) pulls in no React runtime code.
 */

import { useEffect, useState } from "react";

export type Density = "comfortable" | "compact";

export const DENSITY_STORAGE_KEY = "curiarium_density";
export const DEFAULT_DENSITY: Density = "comfortable";

type DensityListener = (density: Density) => void;

/** Every mounted `useDensityMode` listener; `setDensity` is the only writer. */
const listeners = new Set<DensityListener>();

/**
 * The browser's store, or `null` when it is missing or its accessor throws
 * (Node's experimental global `localStorage`, a privacy mode, a sandboxed frame).
 */
function browserStorage(): Storage | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage;
  } catch {
    return null;
  }
}

/**
 * The stored preference, or {@link DEFAULT_DENSITY}. Only an exact `"compact"`
 * opts in: an absent key, an unknown value, a case mismatch or an unavailable
 * store all read as comfortable.
 */
export function readStoredDensity(): Density {
  try {
    const stored = browserStorage()?.getItem(DENSITY_STORAGE_KEY) ?? null;
    return stored === "compact" ? "compact" : DEFAULT_DENSITY;
  } catch {
    return DEFAULT_DENSITY;
  }
}

/** Apply the density to `<html>`; safe when there is no document (SSR/tests). */
export function applyDensityAttribute(density: Density): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.density = density;
}

/**
 * The first-paint path: apply whatever is stored, without writing it back.
 * Returns the density that was applied.
 */
export function applyStoredDensity(): Density {
  const density = readStoredDensity();
  applyDensityAttribute(density);
  return density;
}

/**
 * Persist the preference, apply it and tell every live listener. Storage may be
 * unavailable or full, which must never break the setting: the attribute and
 * the listeners still move.
 */
export function setDensity(mode: Density): void {
  try {
    browserStorage()?.setItem(DENSITY_STORAGE_KEY, mode);
  } catch {
    // Quota, privacy mode or no store at all: this tab still switches.
  }
  applyDensityAttribute(mode);
  for (const listener of listeners) listener(mode);
}

/** Listen for density changes; the returned function unsubscribes. */
export function subscribeDensity(listener: DensityListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The current density, re-rendering the caller whenever it changes. */
export function useDensityMode(): Density {
  const [density, setDensityState] = useState<Density>(() => readStoredDensity());
  useEffect(() => subscribeDensity(setDensityState), []);
  return density;
}
