// @vitest-environment jsdom
//
// Mf-2h7w acceptance guard: display density is ONE browser-local preference,
// stored under its own key and applied as `data-density` on `<html>`. This file
// covers the module's read/write/subscribe contract and the stylesheet contract
// that turns the attribute into length tokens. The CSS half parses the raw sheet
// (never a computed custom-property value: jsdom does not resolve `var()`).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import css from "../index.css?raw";
import {
  DENSITY_STORAGE_KEY,
  applyDensityAttribute,
  applyStoredDensity,
  readStoredDensity,
  setDensity,
  subscribeDensity,
  type Density,
} from "./density";

/** The five theme blocks `palette.test.ts` parses, in stylesheet order. */
const THEME_SELECTORS = [":root", "html.dark", "html.theme-neon", "html.theme-purple", "html.theme-blue"];

/** Every top-level `selector { ... }` block of the sheet, keyed by its selector. */
function topLevelBlocks(sheet: string): Map<string, string> {
  const blocks = new Map<string, string>();
  // Comments can contain braces, so they are stripped before depth counting.
  const text = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let selector = "";
  let body = "";
  let buffer = "";
  for (const char of text) {
    if (char === "{") {
      depth += 1;
      if (depth === 1) {
        selector = buffer.trim();
        body = "";
      }
      buffer = "";
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) blocks.set(selector, body);
      buffer = "";
    } else if (char === ";") {
      if (depth === 1) body += `${buffer};`;
      buffer = "";
    } else if (depth <= 1) {
      buffer += char;
    }
  }
  return blocks;
}

const BLOCKS = topLevelBlocks(css);

/** The `--mv-density-*` declarations of one block, in declaration order. */
function densityTokens(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of block.matchAll(/(--mv-density-[a-z-]+)\s*:\s*([^;]+);/g)) {
    tokens.set(match[1], match[2].trim());
  }
  return tokens;
}

const TOKEN_NAMES = [
  "--mv-density-row-pad-y",
  "--mv-density-row-thumb",
];

/** The height-bearing token whose compact value must keep the 32px hit-target
 *  floor (`h-8` controls). The card's preview left this list with 3b: it is now
 *  the square `aspect-ratio` of a `--mv-card-min` track, so it has no height
 *  token of its own to floor. The rail's row token left it with 3a: the
 *  `.sidebar-tree-row` that read it was deleted, so a floor here protected
 *  nothing. */
const HEIGHT_TOKENS = [
  "--mv-density-row-thumb",
];

/**
 * jsdom reports a `window.localStorage` getter but, under Node's experimental
 * global localStorage, it resolves to `undefined`; tests install a real
 * in-memory Storage (the house pattern, copied from `AppearanceSection.test.tsx`).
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
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
  return storage;
}

let storage: Storage;

beforeEach(() => {
  storage = installMemoryStorage();
  document.documentElement.removeAttribute("data-density");
});

afterEach(() => {
  storage.clear();
  document.documentElement.removeAttribute("data-density");
});

describe("readStoredDensity", () => {
  it("is comfortable when the key is absent or holds the default", () => {
    expect(storage.getItem(DENSITY_STORAGE_KEY)).toBeNull();
    expect(readStoredDensity()).toBe("comfortable");

    storage.setItem(DENSITY_STORAGE_KEY, "comfortable");
    expect(readStoredDensity()).toBe("comfortable");
  });

  it("is comfortable for any value that is not an exact `compact`", () => {
    // The exact-match branch: a case mismatch, a stray space, a wrong word and
    // the empty string all fall back rather than throwing or guessing.
    for (const value of ["COMPACT", " compact", "compact ", "dense", ""]) {
      storage.setItem(DENSITY_STORAGE_KEY, value);
      expect(readStoredDensity(), `stored ${JSON.stringify(value)}`).toBe("comfortable");
    }
  });

  it("is compact only for the exact stored value", () => {
    storage.setItem(DENSITY_STORAGE_KEY, "compact");
    expect(readStoredDensity()).toBe("compact");
  });

  it("is comfortable when reading storage throws", () => {
    const original = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage denied");
      },
    });
    try {
      expect(readStoredDensity()).toBe("comfortable");
    } finally {
      if (original) Object.defineProperty(window, "localStorage", original);
    }
  });
});

describe("setDensity", () => {
  it("persists, applies the attribute and notifies exactly one subscriber", () => {
    const listener = vi.fn<(density: Density) => void>();
    const unsubscribe = subscribeDensity(listener);

    setDensity("compact");

    expect(storage.getItem(DENSITY_STORAGE_KEY)).toBe("compact");
    expect(document.documentElement.dataset.density).toBe("compact");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith("compact");

    unsubscribe();
  });

  it("stops notifying once the subscription is cancelled", () => {
    const listener = vi.fn<(density: Density) => void>();
    const unsubscribe = subscribeDensity(listener);

    setDensity("compact");
    unsubscribe();
    setDensity("comfortable");

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("still applies and notifies when storage is unavailable", () => {
    const original = Object.getOwnPropertyDescriptor(window, "localStorage");
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      get() {
        throw new Error("storage denied");
      },
    });
    const listener = vi.fn<(density: Density) => void>();
    const unsubscribe = subscribeDensity(listener);
    try {
      // Never throws: the tab still switches even when nothing can be stored.
      expect(() => setDensity("compact")).not.toThrow();
      expect(document.documentElement.dataset.density).toBe("compact");
      expect(listener).toHaveBeenCalledWith("compact");
    } finally {
      unsubscribe();
      if (original) Object.defineProperty(window, "localStorage", original);
    }
  });
});

describe("first paint", () => {
  it("applies the stored value without writing it back", () => {
    storage.setItem(DENSITY_STORAGE_KEY, "compact");
    const setItem = vi.spyOn(storage, "setItem");

    expect(applyStoredDensity()).toBe("compact");

    expect(document.documentElement.dataset.density).toBe("compact");
    // The boot path is read-only: only `setDensity` writes the preference.
    expect(setItem).not.toHaveBeenCalled();
    expect(storage.getItem(DENSITY_STORAGE_KEY)).toBe("compact");
  });

  it("applies comfortable when nothing is stored", () => {
    expect(applyStoredDensity()).toBe("comfortable");
    expect(document.documentElement.dataset.density).toBe("comfortable");
  });
});

describe("index.css density tokens", () => {
  const comfortable = densityTokens(BLOCKS.get("html") ?? "");
  const compact = densityTokens(BLOCKS.get('html[data-density="compact"]') ?? "");

  it("declares every density token on `html` and on the compact block", () => {
    for (const name of TOKEN_NAMES) {
      expect(comfortable.has(name), `html is missing ${name}`).toBe(true);
      expect(compact.has(name), `compact is missing ${name}`).toBe(true);
    }
    expect(comfortable.size).toBe(TOKEN_NAMES.length);
    expect(compact.size).toBe(TOKEN_NAMES.length);
  });

  it("gives every declared density token at least one var() consumer", () => {
    // The assertion that would have caught the three `--mv-density-rail-*`
    // survivors: after 3a deleted `.sidebar-shell`/`.sidebar-tree-row` nothing
    // read them, while this file still pinned all five by name and
    // `HEIGHT_TOKENS` floored a token no rule consumed.
    for (const [selector, tokens] of [
      ["html", comfortable],
      ['html[data-density="compact"]', compact],
    ] as const) {
      for (const name of tokens.keys()) {
        expect(css.includes(`var(${name})`), `${selector}: ${name} has no var() consumer`).toBe(
          true,
        );
      }
    }
  });

  it("declares lengths only, never a colour", () => {
    for (const tokens of [comfortable, compact]) {
      for (const [name, value] of tokens) {
        expect(value, name).toMatch(/^\d+px$/);
      }
    }
  });

  it("tightens every token in compact and never loosens one", () => {
    for (const name of TOKEN_NAMES) {
      const roomy = Number.parseInt(comfortable.get(name) as string, 10);
      const tight = Number.parseInt(compact.get(name) as string, 10);
      expect(tight, name).toBeLessThan(roomy);
    }
  });

  it("keeps the 32px hit-target floor on the height-bearing tokens", () => {
    for (const name of HEIGHT_TOKENS) {
      expect(Number.parseInt(compact.get(name) as string, 10), name).toBeGreaterThanOrEqual(32);
    }
  });

  it("keeps the tokens outside the five parsed theme blocks", () => {
    // The density blocks are not theme blocks, so they carry no contrast
    // obligation and are deliberately absent from `REQUIRED_TOKENS`.
    for (const selector of ["html", 'html[data-density="compact"]']) {
      expect(THEME_SELECTORS).not.toContain(selector);
      expect(BLOCKS.has(selector), `missing top-level block ${selector}`).toBe(true);
    }
    // The five theme blocks themselves are untouched.
    for (const selector of THEME_SELECTORS) {
      expect(BLOCKS.has(selector), `missing theme block ${selector}`).toBe(true);
    }
  });
});

describe("applyDensityAttribute", () => {
  it("round-trips the attribute the stylesheet matches", () => {
    applyDensityAttribute("compact");
    expect(document.documentElement.dataset.density).toBe("compact");
    expect(css).toContain('html[data-density="compact"]');

    applyDensityAttribute("comfortable");
    expect(document.documentElement.dataset.density).toBe("comfortable");
  });
});
