// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import css from "../../index.css?raw";
import { THEME_OPTIONS, type ThemeId } from "../../lib/settings";
import ThemeTiles, { THEME_GROUP_HEADING_ID } from "./ThemeTiles";

afterEach(() => {
  cleanup();
});

function renderTiles(value: ThemeId = "purple"): Mock<(selected: ThemeId) => void> {
  const onChange = vi.fn<(selected: ThemeId) => void>();
  render(<ThemeTiles value={value} onChange={onChange} />);
  return onChange;
}

/**
 * The tiles under the heading they are named by, composed the way
 * `AppearanceSection` composes them: the group's name is that heading's text,
 * reached through the shared id rather than copied onto the group.
 */
function renderTilesUnderHeading(value: ThemeId = "purple"): Mock<(selected: ThemeId) => void> {
  const onChange = vi.fn<(selected: ThemeId) => void>();
  render(
    <>
      <h2 id={THEME_GROUP_HEADING_ID}>Theme</h2>
      <ThemeTiles value={value} onChange={onChange} />
    </>
  );
  return onChange;
}

function tile(theme: ThemeId): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-theme-tile="${theme}"]`);
  if (!element) throw new Error(`no tile for ${theme}`);
  return element;
}

describe("the theme tiles", () => {
  it("offers six tiles, one per theme", () => {
    renderTiles();

    expect(THEME_OPTIONS).toHaveLength(6);
    expect(document.querySelectorAll("[data-theme-tile]")).toHaveLength(6);
    for (const option of THEME_OPTIONS) {
      expect(tile(option.id).textContent).toContain(option.label);
    }
  });

  // A screen-reader user tabbing in has to hear what the group IS, and the
  // group's only source for that is the section's visible heading: no copied
  // string, no `aria-label` that could say something the heading does not.
  it("is one radiogroup, named by the visible heading it points at", () => {
    renderTilesUnderHeading();

    expect(screen.getByRole("radiogroup")).toBeTruthy();
    expect(screen.getAllByRole("radiogroup")).toHaveLength(1);
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeTruthy();
  });

  // The group's keyboard contract is the browser's: same name, native radios,
  // and no tabindex of ours to break the roving. jsdom does not implement arrow
  // selection for radios, so this asserts the CAUSE of one tab stop rather than
  // claiming to have fired the arrow. One tab stop must not be bought by
  // shrinking the group either - six themes are six real radios, only the
  // checked one reachable.
  it("is six native radios, not one: one tab stop, one checked, no tabindex", () => {
    renderTiles("purple");

    const inputs = Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type="radio"][name="theme"]')
    );
    expect(inputs).toHaveLength(6);
    expect(inputs.map(input => input.value)).toEqual(THEME_OPTIONS.map(option => option.id));
    expect(inputs.every(input => input.name === "theme")).toBe(true);
    expect(inputs.filter(input => input.checked)).toHaveLength(1);
    expect(screen.getByRole("radiogroup").querySelectorAll("[tabindex]")).toHaveLength(0);
  });

  it("announces the selected theme as checked, and only that one", () => {
    renderTiles("neon");

    expect((screen.getByRole("radio", { name: /Neon Green/ }) as HTMLInputElement).checked).toBe(true);
    for (const label of ["System", "Light", "Dark", "Neon Purple", "Neon Blue"]) {
      expect((screen.getByRole("radio", { name: new RegExp(label) }) as HTMLInputElement).checked).toBe(
        false
      );
    }
  });

  it("selects the theme the operator clicks, tile-wide", () => {
    const onChange = renderTiles("purple");

    fireEvent.click(tile("blue"));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("blue");
  });

  it("marks the default theme once", () => {
    renderTiles("light");

    expect(screen.getAllByText("Default")).toHaveLength(1);
    expect(tile("purple").textContent).toContain("Default");
  });

  describe("the miniature", () => {
    it("carries a preview painted with its own theme's tokens", () => {
      renderTiles();

      for (const theme of ["light", "dark", "neon", "purple", "blue"] as const) {
        expect(tile(theme).querySelector(`[data-preview-theme="${theme}"]`)).not.toBeNull();
      }
      // System has no palette of its own, so its tile shows the pair it resolves to.
      const split = tile("system").querySelector(".theme-preview-split");
      expect(split).not.toBeNull();
      expect(split?.querySelector('[data-preview-theme="light"]')).not.toBeNull();
      expect(split?.querySelector('[data-preview-theme="dark"]')).not.toBeNull();
    });

    it("is decorative: the radio is the only thing announced", () => {
      renderTiles();

      for (const preview of Array.from(document.querySelectorAll("[data-preview-theme]"))) {
        expect(preview.closest('[aria-hidden="true"]')).not.toBeNull();
      }
    });
  });
});

/**
 * The one real technical problem: a tile must show a theme that is NOT the page's
 * theme, and the palette is scoped to `html`. So `index.css` mirrors four tokens
 * onto `[data-preview-theme]` subtree scopes. This is the test that stops that
 * mirror from rotting into a second palette: it parses both spellings out of the
 * same stylesheet and fails on any disagreement, which is exactly how the old
 * hand-picked gradient swatches would have failed.
 */
describe("the preview tokens are the theme's own tokens", () => {
  const THEME_SELECTOR: Record<string, string> = {
    light: ":root",
    dark: "html.dark",
    neon: "html.theme-neon",
    purple: "html.theme-purple",
    blue: "html.theme-blue",
  };

  /** The four tokens a miniature is built from (see `.theme-preview` rules). */
  const PREVIEW_TOKENS = [
    "--mv-accent",
    "--mv-border-strong",
    "--mv-surface-0",
    "--mv-text-subtle",
  ];

  /** Top-level `selector { --token: value; }` blocks, by selector. */
  function parseBlocks(source: string): Map<string, Map<string, string>> {
    const blocks = new Map<string, Map<string, string>>();
    const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
    let depth = 0;
    let buffer = "";
    let current: Map<string, string> | null = null;
    for (const char of text) {
      if (char === "{") {
        depth += 1;
        current = depth === 1 ? new Map<string, string>() : null;
        const selector = buffer.trim();
        if (current) blocks.set(selector, current);
        buffer = "";
      } else if (char === "}") {
        depth -= 1;
        current = null;
        buffer = "";
      } else if (char === ";") {
        if (current) {
          const separator = buffer.indexOf(":");
          const name = buffer.slice(0, separator).trim();
          if (separator > 0 && name.startsWith("--")) {
            current.set(name, buffer.slice(separator + 1).trim());
          }
        }
        buffer = "";
      } else if (depth <= 1) {
        buffer += char;
      }
    }
    return blocks;
  }

  const blocks = parseBlocks(css);

  it("has a preview scope for every theme with a palette of its own", () => {
    for (const theme of Object.keys(THEME_SELECTOR)) {
      expect(blocks.get(`[data-preview-theme="${theme}"]`), `no scope for ${theme}`).toBeDefined();
      expect(blocks.get(THEME_SELECTOR[theme]), `no theme block for ${theme}`).toBeDefined();
    }
  });

  it.each(Object.keys(THEME_SELECTOR))("%s: every preview token matches the theme", theme => {
    const scope = blocks.get(`[data-preview-theme="${theme}"]`) as Map<string, string>;
    const palette = blocks.get(THEME_SELECTOR[theme]) as Map<string, string>;

    expect([...scope.keys()].sort()).toEqual([...PREVIEW_TOKENS].sort());
    for (const token of PREVIEW_TOKENS) {
      expect(scope.get(token), `${theme} ${token}`).toBe(palette.get(token));
    }
  });

  it("does not mirror the focus ring, which belongs to the five theme blocks", () => {
    for (const theme of Object.keys(THEME_SELECTOR)) {
      expect(blocks.get(`[data-preview-theme="${theme}"]`)?.has("--mv-focus-ring")).toBe(false);
    }
  });
});
