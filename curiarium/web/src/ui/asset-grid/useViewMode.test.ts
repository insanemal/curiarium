// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  DEFAULT_VIEW_MODE,
  VIEW_MODE_STORAGE_KEY,
  readStoredViewMode,
  setViewMode,
  subscribeViewMode,
  useViewMode,
} from "./useViewMode";

/**
 * jsdom reports a `window.sessionStorage` getter but, under Node's experimental
 * global storage, it can resolve to `undefined`; tests install a real in-memory
 * Storage (the house pattern, copied from `AppearanceSection.test.tsx`).
 */
function installMemoryStorage(): Storage {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) as string) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, "sessionStorage", { configurable: true, value: storage });
  return storage;
}

let storage: Storage;

beforeEach(() => {
  storage = installMemoryStorage();
});

afterEach(() => {
  storage.clear();
});

describe("readStoredViewMode", () => {
  it("defaults to the grid when nothing is stored", () => {
    expect(DEFAULT_VIEW_MODE).toBe("grid");
    expect(storage.getItem(VIEW_MODE_STORAGE_KEY)).toBeNull();
    expect(readStoredViewMode()).toBe("grid");
  });

  it("reads list only for the exact stored value", () => {
    storage.setItem(VIEW_MODE_STORAGE_KEY, "list");
    expect(readStoredViewMode()).toBe("list");

    // The exact-match branch: a case mismatch, a stray space, a wrong word and
    // the empty string all fall back rather than throwing or guessing.
    for (const value of ["LIST", " list", "list ", "table", ""]) {
      storage.setItem(VIEW_MODE_STORAGE_KEY, value);
      expect(readStoredViewMode(), `stored ${JSON.stringify(value)}`).toBe("grid");
    }
  });

  it("starts from the screen's own default when nothing is stored", () => {
    // One session preference, two FIRST views: the Library's grid, the project
    // page's table. A stored choice outranks both.
    expect(readStoredViewMode("list")).toBe("list");
    expect(readStoredViewMode("grid")).toBe("grid");
    setViewMode("grid");
    expect(readStoredViewMode("list")).toBe("grid");
  });

  it("falls back to the screen's default for a value it cannot read", () => {
    for (const value of ["LIST", " list", "list ", "table", ""]) {
      storage.setItem(VIEW_MODE_STORAGE_KEY, value);
      expect(readStoredViewMode("list"), `stored ${JSON.stringify(value)}`).toBe("list");
    }
  });

  it("falls back to the grid when the store throws", () => {
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new Error("storage denied");
      },
    });
    try {
      expect(readStoredViewMode()).toBe("grid");
    } finally {
      if (original) Object.defineProperty(window, "sessionStorage", original);
    }
  });
});

describe("setViewMode", () => {
  it("persists and notifies exactly one subscriber", () => {
    const listener = vi.fn<(mode: "grid" | "list") => void>();
    const unsubscribe = subscribeViewMode(listener);

    setViewMode("list");

    expect(storage.getItem(VIEW_MODE_STORAGE_KEY)).toBe("list");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith("list");

    unsubscribe();
  });

  it("stops notifying once the subscription is cancelled", () => {
    const listener = vi.fn<(mode: "grid" | "list") => void>();
    const unsubscribe = subscribeViewMode(listener);

    setViewMode("list");
    unsubscribe();
    setViewMode("grid");

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("still notifies when storage is unavailable", () => {
    const original = Object.getOwnPropertyDescriptor(window, "sessionStorage");
    Object.defineProperty(window, "sessionStorage", {
      configurable: true,
      get() {
        throw new Error("storage denied");
      },
    });
    const listener = vi.fn<(mode: "grid" | "list") => void>();
    const unsubscribe = subscribeViewMode(listener);
    try {
      // Never throws: this tab still switches even when nothing can be stored.
      expect(() => setViewMode("list")).not.toThrow();
      expect(listener).toHaveBeenCalledWith("list");
    } finally {
      unsubscribe();
      if (original) Object.defineProperty(window, "sessionStorage", original);
    }
  });
});

describe("useViewMode", () => {
  it("round-trips through the session store", () => {
    const { result } = renderHook(() => useViewMode());
    expect(result.current[0]).toBe("grid");

    act(() => result.current[1]("list"));

    expect(result.current[0]).toBe("list");
    expect(storage.getItem(VIEW_MODE_STORAGE_KEY)).toBe("list");
  });

  it("starts from whatever a previous mount in this session stored", () => {
    storage.setItem(VIEW_MODE_STORAGE_KEY, "list");
    const { result } = renderHook(() => useViewMode());
    expect(result.current[0]).toBe("list");
  });

  it("re-renders an already mounted hook when another one switches", () => {
    const first = renderHook(() => useViewMode());
    const second = renderHook(() => useViewMode());

    act(() => second.result.current[1]("list"));

    // The list view is one preference for the whole Library, so every live
    // consumer moves together rather than each keeping its own copy.
    expect(first.result.current[0]).toBe("list");
    expect(second.result.current[0]).toBe("list");
  });
});
