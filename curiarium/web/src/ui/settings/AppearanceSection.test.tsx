// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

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

/** One of the three `field-row-block` sections, found by its own `h2`. */
function block(title: string): HTMLElement {
  const heading = screen.getByRole("heading", { level: 2, name: title });
  const section = heading.closest("section");
  if (!section) throw new Error(`the ${title} heading sits in no section`);
  return section;
}

/** The label row wrapping an option's radio, i.e. the option as the user sees it. */
function optionRow(label: string): HTMLElement {
  const input = screen.getByRole("radio", { name: new RegExp(label) });
  const row = input.closest("label");
  if (!row) throw new Error(`missing the row for ${label}`);
  return row;
}

/** A theme tile: the whole `<label>` is the hit area, preview and caption inside. */
function themeTile(id: string): HTMLElement {
  const tile = block("Theme").querySelector<HTMLElement>(`[data-theme-tile="${id}"]`);
  if (!tile) throw new Error(`missing the tile for ${id}`);
  return tile;
}

function renderSection(settings: AppSettings): Mock<(next: AppSettings) => void> {
  const onChange = vi.fn<(next: AppSettings) => void>();
  // `onBack` is gone: the page title and its one way back live in `PageHeader`
  // in `Settings.tsx`, so the section takes the settings and nothing else
  // (SCREENS §8).
  render(<AppearanceSection settings={settings} onChange={onChange} />);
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
  it("is a grid of six tiles, one theme each, with a preview and a caption", () => {
    renderSection(loadSettings());
    const theme = block("Theme");

    const tiles = Array.from(theme.querySelectorAll<HTMLElement>("[data-theme-tile]"));
    expect(tiles.map(tile => tile.dataset.themeTile)).toEqual(THEME_OPTIONS.map(option => option.id));

    for (const option of THEME_OPTIONS) {
      const tile = themeTile(option.id);
      // The preview is decorative; the caption is the control's own words.
      expect(tile.querySelector(".theme-preview, .theme-preview-split")).toBeTruthy();
      expect(tile.textContent).toContain(option.label);
      expect(tile.textContent).toContain(option.description);
    }

    // Five themes paint their own palette onto a single pane...
    expect(theme.querySelectorAll('[data-preview-theme="neon"]')).toHaveLength(1);
    // ...and `system` is the pair it stands for, light beside dark.
    const split = theme.querySelector<HTMLElement>(".theme-preview-split");
    expect(split).toBeTruthy();
    expect(
      Array.from(split?.querySelectorAll<HTMLElement>("[data-preview-theme]") ?? []).map(
        pane => pane.dataset.previewTheme,
      ),
    ).toEqual(["light", "dark"]);
  });

  it("is one radio group with no tabindex of its own and exactly one checked", () => {
    renderSection(loadSettings());
    const theme = block("Theme");
    const radios = within(theme).getAllByRole("radio") as HTMLInputElement[];

    // The radio LIST became a tile GRID: six native radios still, sharing one
    // name, so the group's single tab stop is the browser's own behaviour for
    // same-name radios rather than a `tabindex` this component writes
    // (SCREENS §8). Asserting that behaviour means asserting its two inputs.
    expect(radios).toHaveLength(THEME_OPTIONS.length);
    expect(radios.map(radio => radio.name)).toEqual(THEME_OPTIONS.map(() => "theme"));
    expect(radios.filter(radio => radio.checked).map(radio => radio.value)).toEqual(["purple"]);
    expect(theme.querySelectorAll("[tabindex]")).toHaveLength(0);

    // The selected tile is also the only one painted as selected.
    expect(theme.querySelectorAll(".theme-tile.is-selected")).toHaveLength(1);
    expect(theme.querySelector<HTMLElement>(".theme-tile.is-selected")?.dataset.themeTile).toBe("purple");
  });

  // The group's name comes from a heading in ANOTHER file, through an id the two
  // of them share: the guard is that in the real composition the id really lands
  // on this section's Theme heading, so the group cannot be named by a heading
  // that says something else - or by none at all.
  it("takes the radiogroup's name from the Theme heading of this section", () => {
    renderSection(loadSettings());
    const theme = block("Theme");

    const group = screen.getByRole("radiogroup", { name: "Theme" });
    expect(within(theme).getByRole("radiogroup", { name: "Theme" })).toBe(group);

    const labelledBy = group.getAttribute("aria-labelledby");
    if (!labelledBy) throw new Error("the theme radiogroup is named by nothing");
    const nameElement = document.getElementById(labelledBy);
    expect(nameElement?.textContent).toBe("Theme");
    expect(nameElement).toBe(theme.querySelector("h2"));
  });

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

    // A click anywhere on the tile is a click on its radio.
    fireEvent.click(themeTile("neon"));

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

    expect(within(block("Theme")).getAllByRole("radio")).toHaveLength(THEME_OPTIONS.length);
    for (const option of THEME_OPTIONS) {
      expect(screen.getByRole("radio", { name: new RegExp(option.label) })).toBeTruthy();
    }
    // The preview radios became a Segmented control and their words changed with
    // the mockup: "Automatic" -> "Automatically", "On demand" -> "When opened",
    // "Disabled" -> "Never" (SCREENS §8).
    const previews = within(block("Model previews"));
    expect(previews.getByRole("radiogroup", { name: "Model previews" })).toBeTruthy();
    expect(previews.getByRole("radio", { name: "Automatically" })).toBeTruthy();
    expect(previews.getByRole("radio", { name: "When opened" })).toBeTruthy();
    expect(previews.getByRole("radio", { name: "Never" })).toBeTruthy();
    expect(screen.getAllByText("Default")).toHaveLength(1);

    fireEvent.click(previews.getByRole("radio", { name: "When opened" }));

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0];
    expect(next.previews.mode).toBe("on-demand");
    // Picking a preview mode writes only `previews`: the theme is untouched.
    expect(next.theme).toEqual(settings.theme);
  });

  it("maps each preview word onto its settings key", () => {
    const onChange = renderSection(loadSettings());
    const previews = within(block("Model previews"));

    fireEvent.click(previews.getByRole("radio", { name: "When opened" }));
    fireEvent.click(previews.getByRole("radio", { name: "Never" }));
    fireEvent.click(previews.getByRole("radio", { name: "Automatically" }));

    expect(onChange.mock.calls.map(call => call[0].previews.mode)).toEqual([
      "on-demand",
      "disabled",
      "automatic",
    ]);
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

  it("is one Segmented group of two radios", () => {
    renderSection(loadSettings());
    const density = within(block("Density"));

    // Two `<input type="radio" name="density">` became the `Segmented` primitive:
    // a radiogroup of `role="radio"` buttons carrying `aria-checked` — the name
    // and value the stored preference used to be compared against are gone with
    // them (SCREENS §8).
    const group = density.getByRole("radiogroup", { name: "Density" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map(radio => radio.textContent)).toEqual(["Comfortable", "Compact"]);
    expect(radios.map(radio => radio.getAttribute("aria-checked"))).toEqual(["true", "false"]);
    // One tab stop, on the selected option; the other is reachable with arrows.
    expect(radios.map(radio => radio.getAttribute("tabindex"))).toEqual(["0", "-1"]);
  });

  it("reflects the stored preference", () => {
    window.localStorage.setItem("curiarium_density", "compact");

    renderSection(loadSettings());

    const density = within(block("Density"));
    expect(density.getByRole("radio", { name: "Compact" }).getAttribute("aria-checked")).toBe("true");
    expect(density.getByRole("radio", { name: "Comfortable" }).getAttribute("aria-checked")).toBe("false");
    // The roving tab stop follows the pick, not the option order.
    expect(density.getByRole("radio", { name: "Compact" }).getAttribute("tabindex")).toBe("0");
    expect(density.getByRole("radio", { name: "Comfortable" }).getAttribute("tabindex")).toBe("-1");
  });

  it("writes the preference locally and never through the settings object", () => {
    window.localStorage.setItem("curiarium_density", "compact");
    const onChange = renderSection(loadSettings());

    fireEvent.click(within(block("Density")).getByRole("radio", { name: "Comfortable" }));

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

describe("AppearanceSection layout", () => {
  it("is three field-row blocks, each with one heading and one explanation line", () => {
    const { container } = render(
      <AppearanceSection settings={loadSettings()} onChange={vi.fn()} />,
    );

    const blocks = Array.from(container.querySelectorAll<HTMLElement>("section.field-row-block"));
    expect(blocks.map(section => section.querySelector("h2")?.textContent)).toEqual([
      "Theme",
      "Density",
      "Model previews",
    ]);
    for (const section of blocks) {
      expect(section.querySelectorAll("p")).toHaveLength(1);
    }

    // The per-option explanations went with the radio list; one line per block
    // is what replaced them (SCREENS §8).
    expect(container.textContent).toContain("Every theme meets WCAG AA contrast.");
    expect(container.textContent).toContain(
      "Compact fits about a third more rows and cards on screen.",
    );
    expect(container.textContent).toContain(
      "Thumbnails embedded in a 3MF are always used when present.",
    );
    expect(container.textContent).not.toContain("as they are today");
    expect(container.textContent).not.toContain("Tighter padding and smaller previews");
    expect(container.textContent).not.toContain(
      "Load missing previews only as cards enter view, then save them for future visits.",
    );
  });
});

describe("AppearanceSection save model", () => {
  // Appearance applies immediately, so it has no Save button and no draft: the
  // dirty-confirm dialog belongs to the sections that hold a draft (SCREENS §8).
  it("has no Save or Discard control at all", () => {
    render(<AppearanceSection settings={loadSettings()} onChange={vi.fn()} />);

    expect(screen.queryByRole("button", { name: /save/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /discard/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /^(cancel|apply)$/i })).toBeNull();
  });

  it("writes the theme straight through onChange, with no save step between", () => {
    const onChange = vi.fn();
    render(<AppearanceSection settings={loadSettings()} onChange={onChange} />);

    fireEvent.click(screen.getByRole("radio", { name: /Neon Blue/ }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0].theme.selected).toBe("blue");
  });
});
