// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import AppearanceSection from "./AppearanceSection";
import { THEME_OPTIONS, loadSettings, resetSettingsCache } from "../../lib/settings";
import type { AppSettings } from "../../lib/settings";

/**
 * jsdom reports a `window.localStorage` getter but, under Node's experimental
 * global localStorage, it resolves to `undefined`; tests install a real
 * in-memory Storage so `loadSettings` sees a working store.
 */
function installMemoryStorage(): void {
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
}

/** The label row wrapping an option's radio, i.e. the option as the user sees it. */
function optionRow(label: string): HTMLElement {
  const input = screen.getByRole("radio", { name: new RegExp(label) });
  const row = input.closest("label");
  if (!row) throw new Error(`missing the row for ${label}`);
  return row;
}

function renderSection(settings: AppSettings): Mock<(next: AppSettings) => void> {
  const onChange = vi.fn<(next: AppSettings) => void>();
  render(<AppearanceSection settings={settings} onChange={onChange} onBack={vi.fn()} />);
  return onChange;
}

beforeEach(() => {
  installMemoryStorage();
  window.localStorage.clear();
  resetSettingsCache();
});

afterEach(() => {
  cleanup();
});

describe("AppearanceSection theme", () => {
  it("marks the default option as Default exactly once", () => {
    const settings = loadSettings();

    renderSection(settings);

    // The badge belongs to the brand default (Neon Purple) and to nothing else,
    // so a fresh install shows one Default, on the option it actually selects.
    expect(optionRow("Neon Purple").textContent).toContain("Default");
    expect(screen.getAllByText("Default")).toHaveLength(1);
  });

  it("marks the default even while another theme is selected", () => {
    renderSection({ ...loadSettings(), theme: { selected: "neon" } });

    // The pill names the app default, not the current pick.
    expect(optionRow("Neon Purple").textContent).toContain("Default");
    expect(optionRow("Neon Green").textContent).not.toContain("Default");
  });

  it("hands the picked theme back on the settings object", () => {
    const settings = loadSettings();
    const onChange = renderSection(settings);

    fireEvent.click(screen.getByRole("radio", { name: /Neon Green/ }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0];
    expect(next.theme.selected).toBe("neon");
    // Only the theme moves: every other setting is carried over untouched.
    expect(next.slicer).toEqual(settings.slicer);
    expect(next.previews).toEqual(settings.previews);
  });
});

describe("AppearanceSection themes and previews", () => {
  // The two per-browser policies merged into one section; this case is the
  // acceptance guard that neither list was dropped on the way in.
  it("offers all six theme choices and the three preview modes in one section", () => {
    const settings = loadSettings();
    const onChange = renderSection(settings);

    for (const option of THEME_OPTIONS) {
      expect(screen.getByRole("radio", { name: new RegExp(option.label) })).toBeTruthy();
    }
    expect(screen.getByRole("radio", { name: /Automatic/ })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /On demand/ })).toBeTruthy();
    expect(screen.getByRole("radio", { name: /Disabled/ })).toBeTruthy();
    expect(screen.getAllByText("Default")).toHaveLength(1);

    fireEvent.click(screen.getByRole("radio", { name: /On demand/ }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0];
    expect(next.previews.mode).toBe("on-demand");
    // Picking a preview mode writes only `previews`: the theme is untouched.
    expect(next.theme).toEqual(settings.theme);
  });
});

describe("AppearanceSection density", () => {
  beforeEach(() => {
    installMemoryStorage();
    window.localStorage.clear();
    resetSettingsCache();
    document.documentElement.removeAttribute("data-density");
  });

  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute("data-density");
  });

  it("offers exactly two density radios inside one group", () => {
    renderSection(loadSettings());

    const comfortable = screen.getByRole("radio", { name: /Comfortable/ }) as HTMLInputElement;
    const compact = screen.getByRole("radio", { name: /Compact/ }) as HTMLInputElement;
    // Two options, one group: the radios share a name and carry the values the
    // stored preference is compared against.
    expect(comfortable.name).toBe("density");
    expect(compact.name).toBe("density");
    expect(comfortable.value).toBe("comfortable");
    expect(compact.value).toBe("compact");
  });

  it("reflects the stored preference", () => {
    window.localStorage.setItem("curiarium_density", "compact");

    renderSection(loadSettings());

    expect((screen.getByRole("radio", { name: /Compact/ }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("radio", { name: /Comfortable/ }) as HTMLInputElement).checked).toBe(false);
  });

  it("writes the preference locally and never through the settings object", () => {
    window.localStorage.setItem("curiarium_density", "compact");
    const onChange = renderSection(loadSettings());

    fireEvent.click(screen.getByRole("radio", { name: /Comfortable/ }));

    // Density is a browser-local preference, not an `AppSettings` key: the
    // section must not hand it to the settings writer.
    expect(window.localStorage.getItem("curiarium_density")).toBe("comfortable");
    expect(document.documentElement.dataset.density).toBe("comfortable");
    expect(onChange).not.toHaveBeenCalled();
  });

  it("keeps the theme's Default badge as the only one on the screen", () => {
    renderSection(loadSettings());

    // The density panel adds no badge, so the brand default is still the single
    // "Default" on the section.
    expect(screen.getAllByText("Default")).toHaveLength(1);
  });
});
