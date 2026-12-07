// @vitest-environment jsdom
/**
 * Ticket-Mf-e9gl acceptance guard: the web app has exactly ONE focus ring.
 *
 * `--mv-focus-ring` is defined once per theme and consumed by a single
 * `:focus-visible` rule in `@layer base`. Any private ring - an `outline` or
 * `box-shadow` built from the accent tokens under a focus selector, a
 * `focus-visible:` utility string, or an `outline-none` that hides focus - is a
 * regression. This file is a source scan for all of that, plus jsdom cases
 * proving a button, a listbox row and an input are focusable and carry no
 * private ring class.
 *
 * Outline suppression is a whitelist of exactly TWO rules, each with one stated
 * reason, and both are positively required:
 *
 *   1. `.sidebar-search :focus`, `.tag-input-field :focus`, `.field :focus` -
 *      the fields' inner controls must not double the ring the field box
 *      already draws.
 *   2. `h1[data-page-heading]:focus` - the page heading is a landmark that
 *      `PageHeader` moves focus onto on every route change so a screen reader
 *      announces the new page, and that focus must not paint a ring for MOUSE
 *      users.
 *
 * Both selector lists are pinned verbatim below, so deleting either rule fails,
 * as does widening one into a descendant selector or letting a third
 * suppression arrive unargued.
 *
 * Sources come from Vite's raw glob rather than `node:fs`: the app has no
 * `@types/node` and must not gain one (same idiom as noNativeDialogs.test.ts).
 */
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import css from "../index.css?raw";
import ImportEntriesDialog from "../ui/operations/ImportEntriesDialog";
import TagInput from "../ui/TagInput";

// Keys are relative to this test file, e.g. `"../ui/AssetGrid.tsx"`.
const RAW_SOURCES = import.meta.glob("../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** This test lives in `src/lib`, and glob keys are relative to it. */
const SELF_DIR = "lib";
/** This test's own path, relative to `src`. */
const SELF = `${SELF_DIR}/noPrivateFocusRing.test.ts`;
/**
 * The ad-hoc-class ratchet beside this file has to spell the forbidden utility
 * strings out in order to forbid them, so it is skipped for the same reason
 * this file skips itself: a guard is not shipped source.
 */
const RATCHET = `${SELF_DIR}/noAdHocControlClasses.test.ts`;

/** Resolve a glob key to a `src`-relative path without pulling in `node:path`. */
function toSourcePath(globKey: string): string {
  const resolved: string[] = [];
  for (const segment of `${SELF_DIR}/${globKey}`.split("/")) {
    if (segment === "..") resolved.pop();
    else if (segment && segment !== ".") resolved.push(segment);
  }
  return resolved.join("/");
}

/** Every `.ts`/`.tsx` source under `src` except the two guards, keyed by `src`-relative path. */
const SOURCES: Record<string, string> = {};
for (const [globKey, text] of Object.entries(RAW_SOURCES)) {
  const file = toSourcePath(globKey);
  if (file !== SELF && file !== RATCHET) SOURCES[file] = text;
}
const FILES = Object.keys(SOURCES).sort();

/** The five theme blocks, in stylesheet order. */
const THEME_SELECTORS = [":root", "html.dark", "html.theme-neon", "html.theme-purple", "html.theme-blue"];

/** Comments can contain braces, so strip them before parsing rules. */
const CSS_SOURCE = css.replace(/\/\*[\s\S]*?\*\//g, "");

type CssRule = { selector: string; body: string };

/** Every leaf rule (`selector { body }`); at-rule wrappers are skipped because their body has braces. */
function leafRules(source: string): CssRule[] {
  const found: CssRule[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    found.push({ selector: match[1].trim(), body: match[2] });
  }
  return found;
}

const CSS_RULES = leafRules(CSS_SOURCE);

/** The one rule that paints the ring; matched by the declaration, not the selector. */
const RING_RULES = CSS_RULES.filter(rule => rule.body.includes("var(--mv-focus-ring)"));

/** A focus-targeted selector: the only place a ring may be painted. */
const FOCUS_SELECTOR = /:focus/;

/** Any declaration that kills an outline: `none`, `0`, or an explicit style reset. */
const SUPPRESSES_OUTLINE = /(?:^|;)\s*(?:outline:\s*(?:none|0)\b|outline-style:\s*none\b)/;

/** Reads one theme block body; theme blocks never nest braces. */
function themeBody(source: string, selector: string): string | null {
  const start = source.indexOf(`${selector} {`);
  if (start < 0) return null;
  const open = source.indexOf("{", start);
  const close = source.indexOf("}", open);
  if (open < 0 || close < 0) return null;
  return source.slice(open + 1, close);
}

describe("one focus ring token", () => {
  it("consumes var(--mv-focus-ring) exactly once, in one rule", () => {
    const uses = CSS_SOURCE.match(/var\(--mv-focus-ring\)/g) ?? [];
    expect(uses).toHaveLength(1);
    expect(RING_RULES).toHaveLength(1);
    expect(RING_RULES[0].body).toContain("outline: 2px solid var(--mv-focus-ring)");
    expect(RING_RULES[0].body).toContain("outline-offset: 2px");
    expect(RING_RULES[0].selector.split(",").map(part => part.trim())).toEqual([
      ":focus-visible",
      ".sidebar-search:has(:focus-visible)",
      ".tag-input-field:has(:focus-visible)",
      ".field:has(:focus-visible)",
    ]);
  });

  it("defines --mv-focus-ring in all five theme blocks", () => {
    for (const selector of THEME_SELECTORS) {
      const body = themeBody(CSS_SOURCE, selector);
      expect(body, `the stylesheet has no ${selector} block`).not.toBeNull();
      expect(body, `${selector} does not define --mv-focus-ring`).toContain("--mv-focus-ring:");
    }
  });

  it("keeps :focus-visible inside the one ring rule", () => {
    const ring = /[^{}]*\{[^{}]*var\(--mv-focus-ring\)[^{}]*\}/.exec(CSS_SOURCE);
    expect(ring).not.toBeNull();
    const rest = CSS_SOURCE.slice(0, ring!.index) + CSS_SOURCE.slice(ring!.index + ring![0].length);
    expect(rest).not.toContain(":focus-visible");
  });

  it("suppresses outline in exactly two whitelisted rules, both positively required", () => {
    const suppressions = CSS_RULES.filter(rule => SUPPRESSES_OUTLINE.test(rule.body));
    // Found by predicate and required FIRST, so deleting the heading rule fails
    // with the message that names it rather than only moving a count of one.
    const heading = suppressions.filter(rule => rule.selector.includes("data-page-heading"));
    const fields = suppressions.filter(rule => !rule.selector.includes("data-page-heading"));
    expect(
      heading,
      "the page heading's suppression rule is gone: index.css's @layer base must keep `h1[data-page-heading]:focus { outline: none; }`, because a programmatic focus DOES match `:focus-visible` in Chromium",
    ).toHaveLength(1);
    expect(fields, "the fields' suppression rule is gone").toHaveLength(1);
    expect(
      suppressions,
      "outline suppression is a two-entry whitelist: a third rule needs its own measured reason written down before it may exist",
    ).toHaveLength(2);

    expect(
      fields[0].selector.split(",").map(part => part.trim()).sort(),
      "the fields' suppression rule must still name the same three selectors",
    ).toEqual([".sidebar-search :focus", ".field :focus", ".tag-input-field :focus"].sort());

    expect(
      heading[0].selector,
      "the page heading's suppression must key on the focus contract's own marker",
    ).toBe("h1[data-page-heading]:focus");
    expect(
      heading[0].selector,
      "the page heading's suppression must be a compound selector, not a descendant one: a combinator would reach the heading's subtree",
    ).not.toMatch(/[\s>+~]/);
    expect(
      heading[0].body.trim(),
      "the page heading's suppression must be exactly `outline: none;` - not `outline-width: 0` (ignored while outline-style is auto) and not `outline-color: transparent` (Blink still paints the outer ring)",
    ).toBe("outline: none;");
  });

  it("never paints a focus outline or halo from the accent tokens", () => {
    const offenders = CSS_RULES.filter(
      rule =>
        FOCUS_SELECTOR.test(rule.selector) &&
        /var\(--mv-accent(?:-soft)?\)/.test(rule.body) &&
        /\b(outline|box-shadow)\b/.test(rule.body),
    ).map(rule => rule.selector);
    expect(offenders).toEqual([]);
  });
});

describe("no private focus ring in TypeScript", () => {
  it("never uses a focus-visible, focus:outline or outline-none utility string", () => {
    const forbidden = ["focus-visible:", "focus:outline", "outline-none"];
    const violations: string[] = [];
    for (const file of FILES) {
      for (const token of forbidden) {
        if (SOURCES[file].includes(token)) violations.push(`${file}: ${token}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("scans the real source tree (never passes on an empty file list)", () => {
    expect(FILES).toContain("ui/TagInput.tsx");
    expect(FILES).toContain("ui/FolderPicker.tsx");
    expect(FILES.length).toBeGreaterThan(30);
  });
});

afterEach(() => cleanup());

describe("focus reaches a button, an option row and an input without a private ring class", () => {
  it("focuses a button and an input on the shared ring", () => {
    render(createElement(TagInput, { value: ["one"], onChange: () => {} }));

    const input = screen.getByRole("textbox") as HTMLInputElement;
    const button = screen.getByRole("button", { name: "Remove one" }) as HTMLButtonElement;

    for (const control of [button, input]) {
      control.focus();
      expect(document.activeElement).toBe(control);
      expect(control.className).not.toMatch(/(^|\s)outline-|(^|\s)focus(-visible)?:/);
    }
  });

  it("focuses a role=option row on the shared ring", () => {
    render(
      createElement(ImportEntriesDialog, {
        title: "Choose files",
        label: "archive.zip",
        entries: [{ path: "a.stl", size: 10, junk: false }],
        selected: [],
        onConfirm: () => {},
        onClose: () => {},
      }),
    );

    const option = screen.getAllByRole("option")[0] as HTMLElement;
    option.focus();
    expect(document.activeElement).toBe(option);
    expect(option.className).not.toMatch(/(^|\s)outline-|(^|\s)focus(-visible)?:/);
  });
});
