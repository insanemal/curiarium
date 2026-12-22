import { describe, expect, it } from "vitest";

import css from "../index.css?raw";

type Rgb = { r: number; g: number; b: number };
type Rgba = Rgb & { a: number };

/** The five theme blocks, in stylesheet order. */
const THEME_BLOCKS = [":root", "html.dark", "html.theme-neon", "html.theme-purple", "html.theme-blue"];

/** The token vocabulary a theme must define to be usable; the count (29) is asserted below. */
const REQUIRED_TOKENS = [
  "--mv-accent",
  "--mv-accent-strong",
  "--mv-accent-soft",
  "--mv-accent-border",
  "--mv-accent-contrast",
  "--mv-focus-ring",
  "--mv-bg",
  "--mv-panel",
  "--mv-panel-strong",
  "--mv-surface-0",
  "--mv-surface-1",
  "--mv-surface-2",
  "--mv-surface-sunken",
  "--mv-hover",
  "--mv-selected",
  "--mv-border",
  "--mv-border-strong",
  "--mv-border-control",
  "--mv-text",
  "--mv-text-muted",
  "--mv-text-subtle",
  "--mv-danger",
  "--mv-danger-soft",
  "--mv-danger-solid",
  "--mv-danger-contrast",
  "--mv-warning",
  "--mv-warning-soft",
  "--mv-success",
  "--mv-success-soft",
];

/** WCAG 2.x AA minimum for normal text. */
const TEXT_MINIMUM = 4.5;

/** WCAG 1.4.11 minimum for non-text UI: control outlines and focus rings. */
const NON_TEXT_MINIMUM = 3;

const HEX_PATTERN = /#(?:[0-9a-f]{6}|[0-9a-f]{3})\b/gi;
const RGBA_PATTERN = /rgba?\(\s*([0-9.]+)[\s,]+([0-9.]+)[\s,]+([0-9.]+)(?:[\s,/]+([0-9.]+))?\s*\)/i;

/** Records `--custom-property: value` pairs from one block body, ignoring anything else. */
function recordDeclaration(target: Map<string, string>, declaration: string): void {
  const separator = declaration.indexOf(":");
  if (separator < 0) return;
  const name = declaration.slice(0, separator).trim();
  if (!name.startsWith("--")) return;
  target.set(name, declaration.slice(separator + 1).trim());
}

/**
 * Scans the stylesheet for the five top-level theme blocks and records each
 * declaration inside them.
 *
 * Depth is counted, not guessed: a block can only become a theme block when it
 * opens at top level, so `@layer components` and everything nested inside it
 * (`@apply`, `@screen`, ...) is skipped. Comments are stripped first because
 * they may contain braces that would corrupt the count.
 */
function parseThemeBlocks(source: string): Map<string, Map<string, string>> {
  const blocks = new Map<string, Map<string, string>>();
  const wanted = new Set<string>(THEME_BLOCKS);
  const text = source.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let buffer = "";
  let current: Map<string, string> | null = null;

  for (const char of text) {
    if (char === "{") {
      depth += 1;
      const selector = buffer.trim();
      current = depth === 1 && wanted.has(selector) ? new Map<string, string>() : null;
      if (current) blocks.set(selector, current);
      buffer = "";
    } else if (char === "}") {
      depth -= 1;
      current = null;
      buffer = "";
    } else if (char === ";") {
      if (current) recordDeclaration(current, buffer);
      buffer = "";
    } else if (depth <= 1) {
      buffer += char;
    }
  }
  return blocks;
}

/** Parses `#rgb` or `#rrggbb` into channels. */
function parseHex(value: string): Rgb {
  const digits = value.length === 4
    ? value.slice(1).split("").map(char => char + char).join("")
    : value.slice(1);
  return {
    r: parseInt(digits.slice(0, 2), 16),
    g: parseInt(digits.slice(2, 4), 16),
    b: parseInt(digits.slice(4, 6), 16),
  };
}

/** The base colour of a layered value: the last hex token, which sits under any `radial-gradient(...)`. */
function resolveSurface(value: string): Rgb {
  const matches = value.match(HEX_PATTERN);
  if (!matches || matches.length === 0) {
    throw new Error(`no hex surface colour in "${value}"`);
  }
  return parseHex(matches[matches.length - 1]);
}

/** Parses `rgb()` or `rgba()` into channels plus alpha (defaulting to opaque). */
function parseRgb(value: string): Rgba {
  const match = RGBA_PATTERN.exec(value);
  if (!match) {
    throw new Error(`no rgb() colour in "${value}"`);
  }
  const [, r, g, b, alpha] = match;
  return {
    r: Number(r),
    g: Number(g),
    b: Number(b),
    a: alpha === undefined ? 1 : Number(alpha),
  };
}

/** Alpha-over composite of `foreground` onto an opaque `background`. */
function composite(foreground: Rgba, background: Rgb): Rgb {
  const mix = (front: number, back: number): number => front * foreground.a + back * (1 - foreground.a);
  return {
    r: mix(foreground.r, background.r),
    g: mix(foreground.g, background.g),
    b: mix(foreground.b, background.b),
  };
}

/** WCAG 2.x relative luminance. */
function relativeLuminance(color: Rgb): number {
  const linear = (channel: number): number => {
    const srgb = channel / 255;
    return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

/** WCAG 2.x contrast ratio, always >= 1. */
function contrastRatio(a: Rgb, b: Rgb): number {
  const [lighter, darker] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

type Palette = {
  accent: Rgb;
  accentStrong: Rgb;
  accentContrast: Rgb;
  background: Rgb;
  panel: Rgb;
  card: Rgb;
  focusRing: Rgb;
  accentSoftOverPanel: Rgb;
  surface0: Rgb;
  surface1: Rgb;
  surface2: Rgb;
  sunken: Rgb;
  text: Rgb;
  textMuted: Rgb;
  textSubtle: Rgb;
  danger: Rgb;
  dangerSoftOverSurface1: Rgb;
  dangerSolid: Rgb;
  dangerContrast: Rgb;
  warning: Rgb;
  warningSoftOverSurface1: Rgb;
  success: Rgb;
  successSoftOverSurface1: Rgb;
  hoverOverSurface1: Rgb;
  selectedOverSurface1: Rgb;
  borderControl: Rgb;
  borderStrong: Rgb;
};

const themeBlocks = parseThemeBlocks(css);

/** Reads one token, failing loudly instead of comparing against `undefined`. */
function token(tokens: Map<string, string>, name: string, selector: string): string {
  const value = tokens.get(name);
  if (value === undefined) {
    throw new Error(`${selector} does not define ${name}`);
  }
  return value;
}

/**
 * One token colour as the browser paints it: a translucent wash is composited
 * over the surface beneath it, anything else resolves to its last hex token -
 * which also keeps a value that ever carries a gradient working. The TypeScript
 * twin of `color()` in `.plans/archive/plans-before-2026-12-23/ui-redesign/tools/contrast.py`.
 */
function tokenColor(tokens: Map<string, string>, name: string, under: Rgb, selector: string): Rgb {
  const value = token(tokens, name, selector);
  return RGBA_PATTERN.test(value) ? composite(parseRgb(value), under) : resolveSurface(value);
}

/** The colours a contrast check needs, all resolved and composited as the browser would. */
function paletteFor(selector: string): Palette {
  const tokens = themeBlocks.get(selector);
  if (!tokens) {
    throw new Error(`the stylesheet has no ${selector} block`);
  }
  const background = resolveSurface(token(tokens, "--mv-bg", selector));
  const panel = composite(parseRgb(token(tokens, "--mv-panel", selector)), background);
  const card = resolveSurface(token(tokens, "--mv-panel-strong", selector));
  // Surfaces are opaque, so resolving them over `background` is the identity;
  // it is expressed this way to mirror `contrast.py`.
  const surface0 = tokenColor(tokens, "--mv-surface-0", background, selector);
  const surface1 = tokenColor(tokens, "--mv-surface-1", background, selector);
  const surface2 = tokenColor(tokens, "--mv-surface-2", background, selector);
  const sunken = tokenColor(tokens, "--mv-surface-sunken", background, selector);
  return {
    accent: resolveSurface(token(tokens, "--mv-accent", selector)),
    accentStrong: resolveSurface(token(tokens, "--mv-accent-strong", selector)),
    accentContrast: resolveSurface(token(tokens, "--mv-accent-contrast", selector)),
    background,
    panel,
    card,
    focusRing: resolveSurface(token(tokens, "--mv-focus-ring", selector)),
    accentSoftOverPanel: composite(parseRgb(token(tokens, "--mv-accent-soft", selector)), panel),
    surface0,
    surface1,
    surface2,
    sunken,
    text: tokenColor(tokens, "--mv-text", surface1, selector),
    textMuted: tokenColor(tokens, "--mv-text-muted", surface1, selector),
    textSubtle: tokenColor(tokens, "--mv-text-subtle", surface1, selector),
    danger: tokenColor(tokens, "--mv-danger", surface1, selector),
    dangerSoftOverSurface1: tokenColor(tokens, "--mv-danger-soft", surface1, selector),
    dangerSolid: tokenColor(tokens, "--mv-danger-solid", surface1, selector),
    dangerContrast: tokenColor(tokens, "--mv-danger-contrast", surface1, selector),
    warning: tokenColor(tokens, "--mv-warning", surface1, selector),
    warningSoftOverSurface1: tokenColor(tokens, "--mv-warning-soft", surface1, selector),
    success: tokenColor(tokens, "--mv-success", surface1, selector),
    successSoftOverSurface1: tokenColor(tokens, "--mv-success-soft", surface1, selector),
    hoverOverSurface1: tokenColor(tokens, "--mv-hover", surface1, selector),
    selectedOverSurface1: tokenColor(tokens, "--mv-selected", surface1, selector),
    borderControl: tokenColor(tokens, "--mv-border-control", surface1, selector),
    borderStrong: resolveSurface(token(tokens, "--mv-border-strong", selector)),
  };
}

type ContrastCheck = {
  label: string;
  minimum: number;
  measure: (palette: Palette) => number;
};

// The 25 pairs in `.plans/archive/plans-before-2026-12-23/ui-redesign/tools/contrast.py` all have a counterpart
// below, plus the four the script does not check: accent-strong on
// accent-contrast, accent on the background, accent on the accent-soft wash over
// the composited panel, and the focus ring on the background. That is the 29
// pinned below; CARD_EDGE_CHECKS and CHIP_EDGE_CHECKS add the Light-only
// boundary pairs on top (33 checks for `:root`, 29 for every dark block).
const CONTRAST_CHECKS: ContrastCheck[] = [
  {
    label: "accent on accent-contrast",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.accent, palette.accentContrast),
  },
  {
    label: "accent-strong on accent-contrast",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.accentStrong, palette.accentContrast),
  },
  {
    label: "accent on the background",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.accent, palette.background),
  },
  {
    label: "accent on the composited panel",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.accent, palette.panel),
  },
  {
    label: "accent on accent-soft over the composited panel",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.accent, palette.accentSoftOverPanel),
  },
  {
    label: "focus ring on the background",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.focusRing, palette.background),
  },
  {
    label: "focus ring on the composited panel",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.focusRing, palette.panel),
  },
  {
    label: "focus ring on the card",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.focusRing, palette.card),
  },
  {
    label: "text on surface-1",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.text, palette.surface1),
  },
  {
    label: "text-muted on surface-1",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.textMuted, palette.surface1),
  },
  {
    label: "text-muted on surface-2",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.textMuted, palette.surface2),
  },
  {
    label: "text-subtle on surface-0",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.textSubtle, palette.surface0),
  },
  {
    label: "text-subtle on surface-1",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.textSubtle, palette.surface1),
  },
  {
    label: "text-subtle on surface-2",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.textSubtle, palette.surface2),
  },
  {
    label: "text-subtle on the sunken surface",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.textSubtle, palette.sunken),
  },
  {
    label: "text on a selected row",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.text, palette.selectedOverSurface1),
  },
  {
    label: "accent on surface-2",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.accent, palette.surface2),
  },
  {
    label: "danger on surface-1",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.danger, palette.surface1),
  },
  {
    label: "danger on surface-2",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.danger, palette.surface2),
  },
  {
    label: "danger-contrast on danger-solid",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.dangerContrast, palette.dangerSolid),
  },
  {
    label: "warning on surface-1",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.warning, palette.surface1),
  },
  {
    label: "success on surface-1",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.success, palette.surface1),
  },
  {
    label: "danger on danger-soft over surface-1",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.danger, palette.dangerSoftOverSurface1),
  },
  {
    label: "warning on warning-soft over surface-1",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.warning, palette.warningSoftOverSurface1),
  },
  {
    label: "success on success-soft over surface-1",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.success, palette.successSoftOverSurface1),
  },
  {
    label: "text-muted on a selected row",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.textMuted, palette.selectedOverSurface1),
  },
  {
    label: "text-subtle on a hovered row",
    minimum: TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.textSubtle, palette.hoverOverSurface1),
  },
  // The control outline is a non-text boundary: WCAG 1.4.11 asks for 3:1, not
  // the 4.5:1 of body text - which is why `minimum` is per-check, not one constant.
  {
    label: "border-control on surface-1",
    minimum: NON_TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.borderControl, palette.surface1),
  },
  {
    label: "border-control on the sunken surface",
    minimum: NON_TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.borderControl, palette.sunken),
  },
];

// The card and panel edge is a non-text boundary drawn with --mv-border-strong.
// It is checked for Light only: the four dark themes elevate with a LIGHTER
// surface (DESIGN-SYSTEM.md 2.1), so their outline sits at 1.34-1.59:1 by
// design and belongs in CONTRAST_CHECKS only if that rule were abandoned. A
// naive entry would red four of the five theme blocks for a Light-only rule.
const CARD_EDGE_CHECKS: ContrastCheck[] = [
  {
    label: "card edge on surface-1",
    minimum: NON_TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.borderStrong, palette.surface1),
  },
  {
    label: "card edge on the sunken surface",
    minimum: NON_TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.borderStrong, palette.sunken),
  },
];

// The chip outline reuses the same --mv-border-strong boundary, drawn around the
// pill fills --mv-surface-2 and --mv-surface-sunken. Light clears 3:1 against
// both: 3.68 on surface-2 and 3.17 on the sunken surface. No dark block does -
// surface-2 / sunken reads 1.31 / 1.55 in html.dark, 1.39 / 1.59 in
// html.theme-neon, 1.26 / 1.43 in html.theme-purple and 1.37 / 1.58 in
// html.theme-blue, so 8 of the 10 dark readings sit under the floor.
//
// This is MEASURED DEBT and an OPEN OWNER DECISION, not a satisfied requirement.
// The pair is therefore checked for Light only. Two paths can close it: a
// chip-specific outline token that each theme can tune, or lighter dark chip
// fills. The obvious fix is unavailable - raising --mv-border-strong inside the
// dark blocks would repaint every dark card and panel edge, which a previous
// ticket deliberately settled the other way.
const CHIP_EDGE_CHECKS: ContrastCheck[] = [
  {
    label: "chip outline on surface-2",
    minimum: NON_TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.borderStrong, palette.surface2),
  },
  {
    label: "chip outline on the sunken surface",
    minimum: NON_TEXT_MINIMUM,
    measure: palette => contrastRatio(palette.borderStrong, palette.sunken),
  },
];

/** The checks that apply to one theme block: both boundary pairs are Light-only. */
function checksFor(selector: string): ContrastCheck[] {
  return selector === ":root"
    ? [...CONTRAST_CHECKS, ...CARD_EDGE_CHECKS, ...CHIP_EDGE_CHECKS]
    : CONTRAST_CHECKS;
}

describe("theme palette defined on disk", () => {
  it.each(THEME_BLOCKS)("%s defines the full accent and surface token set", selector => {
    const tokens = themeBlocks.get(selector);

    expect(tokens, `the stylesheet has no ${selector} block`).toBeDefined();
    const missing = REQUIRED_TOKENS.filter(name => !tokens?.has(name));
    expect(missing, `${selector} is missing ${missing.join(", ")}`).toEqual([]);
  });

  it("requires 29 tokens", () => {
    expect(
      REQUIRED_TOKENS.length,
      `REQUIRED_TOKENS lists ${REQUIRED_TOKENS.length} tokens; the theme vocabulary is 29`,
    ).toBe(29);
  });

  it("names every contrast check once", () => {
    // A duplicated label would silently double-count a pair instead of adding one.
    const labels = [...CONTRAST_CHECKS, ...CARD_EDGE_CHECKS, ...CHIP_EDGE_CHECKS].map(check => check.label);
    const duplicates = labels.filter((label, index) => labels.indexOf(label) !== index);
    expect(duplicates, `the check lists repeat ${duplicates.join(", ")}`).toEqual([]);
    expect(CONTRAST_CHECKS.length, `CONTRAST_CHECKS holds ${CONTRAST_CHECKS.length} checks; the pair list is 29`).toBe(29);
  });

  it("applies the Light-only card-edge and chip-edge pairs to :root alone", () => {
    // Pins the selector string: a typo in checksFor would silently skip a pair
    // instead of failing, which is worse than no check at all.
    expect(
      checksFor(":root").length,
      `:root runs ${checksFor(":root").length} checks; Light is 29 + 2 + 2`,
    ).toBe(33);
    expect(checksFor("html.dark").length, `html.dark runs ${checksFor("html.dark").length} checks; a dark block is 29`).toBe(29);
  });
});

describe.each(THEME_BLOCKS)("%s contrast", selector => {
  it.each(checksFor(selector))("keeps $label at AA (>= $minimum:1)", ({ label, minimum, measure }) => {
    const ratio = measure(paletteFor(selector));

    expect(
      ratio,
      `${selector}: ${label} measures ${ratio.toFixed(2)}:1, below the minimum of ${minimum}:1`,
    ).toBeGreaterThanOrEqual(minimum);
  });
});
