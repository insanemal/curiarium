// @vitest-environment jsdom
//
// Mf-hvud acceptance guard: DESIGN-SYSTEM §7 lists exactly seven transitions, and
// nothing else in the product may move. This file pins all seven to the raw
// stylesheet - one case per row, each asserting that its element carries exactly
// ONE motion declaration and that the declaration is the row's (its token, its
// properties, nothing else) - and then sweeps the rest of the sheet for a motion
// declaration that is not one of them.
//
// It reads `index.css` raw, never a computed value: jsdom resolves no `var()`, so
// a computed assertion could not tell `--mv-dur-fast` from a literal, which is the
// whole point. The parser therefore walks the sheet's own nesting (`@layer
// components`, `@media`) rather than assuming depth one.
import { describe, expect, it } from "vitest";

import css from "../index.css?raw";

/** `transition`, `transition-*`, `animation`, `animation-*`: motion, and only motion. */
const MOTION_DECLARATION = /^(?:transition|animation)(?:-[a-z]+)*$/;

/** The reduce block every case's token has to zero (AC-2). */
const REDUCED_MOTION_CONTEXT = "@media (prefers-reduced-motion: reduce)";

type Declaration = { property: string; value: string };

type Rule = {
  /** The rule's selector list, exactly as the sheet writes it (order kept). */
  parts: string[];
  declarations: Declaration[];
  /** The at-rule preludes wrapping this rule, outermost first. */
  context: string[];
};

/** One `prop: value` pair; the value keeps its own commas. */
function parseDeclaration(text: string): Declaration | null {
  const colon = text.indexOf(":");
  if (colon < 0) return null;
  const property = text.slice(0, colon).trim();
  const value = text.slice(colon + 1).replace(/\s+/g, " ").trim();
  if (!property || !value) return null;
  return { property, value };
}

/**
 * A selector list split on top-level commas only: `:has(a, b)` and `[x=","]` are
 * one selector, not two.
 */
function splitSelectors(selector: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let buffer = "";
  for (const char of selector) {
    if (char === "(" || char === "[") depth += 1;
    if (char === ")" || char === "]") depth -= 1;
    if (char === "," && depth === 0) {
      parts.push(buffer);
      buffer = "";
      continue;
    }
    buffer += char;
  }
  parts.push(buffer);
  return parts.map(part => part.replace(/\s+/g, " ").trim()).filter(Boolean);
}

/**
 * Every rule in the sheet, keyed by the at-rule context it sits in.
 *
 * A frame is either an at-rule (`@layer components`, `@media (...)`,
 * `@keyframes menu-in`) or a rule. Keyframe STEPS are rules too (`from`, `to`),
 * which is deliberate: `@keyframes` bodies are what rows 2, 4, 6 and 7 animate
 * with, so they are read here and skipped by the sweep (their declarations are
 * not transitions).
 */
function parseSheet(sheet: string): Rule[] {
  const rules: Rule[] = [];
  // Comments may hold braces and commas, so they go first.
  const text = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
  const stack: { prelude: string; isAtRule: boolean; declarations: Declaration[] }[] = [];
  let buffer = "";

  const flush = (into: Declaration[]): void => {
    const declaration = parseDeclaration(buffer);
    if (declaration) into.push(declaration);
    buffer = "";
  };

  for (const char of text) {
    if (char === "{") {
      const prelude = buffer.replace(/\s+/g, " ").trim();
      stack.push({ prelude, isAtRule: prelude.startsWith("@"), declarations: [] });
      buffer = "";
      continue;
    }
    if (char === "}") {
      const frame = stack.pop();
      // A rule may omit the semicolon on its last declaration.
      if (frame && !frame.isAtRule && !frame.prelude.startsWith("@")) flush(frame.declarations);
      if (frame && !frame.isAtRule) {
        rules.push({
          parts: splitSelectors(frame.prelude),
          declarations: frame.declarations,
          context: stack.filter(parent => parent.isAtRule).map(parent => parent.prelude),
        });
      }
      buffer = "";
      continue;
    }
    if (char === ";") {
      const top = stack[stack.length - 1];
      if (top && !top.isAtRule) flush(top.declarations);
      buffer = "";
      continue;
    }
    buffer += char;
  }
  return rules;
}

const RULES = parseSheet(css);

function inReducedMotion(rule: Rule): boolean {
  return rule.context.some(context => context.startsWith(REDUCED_MOTION_CONTEXT));
}

/** A step inside `@keyframes`: `from`/`to`/`40%`, never a selector. */
function isKeyframeStep(rule: Rule): boolean {
  return rule.context.some(context => context.startsWith("@keyframes"));
}

/**
 * The same element under a pointer state. `:hover` and friends describe a moment,
 * not a different box, so a rule that transitions `.table tr:hover td` transitions
 * the cells of every row - which is exactly how a row hover can animate at all.
 */
function withoutStatePseudo(selector: string): string {
  return selector.replace(/:(?:hover|focus|focus-visible|focus-within|active|disabled|checked)/g, "");
}

/** Every motion declaration the sheet gives `selector`, outside the reduce block. */
function motionOf(selector: string): Declaration[] {
  return RULES.filter(rule => !inReducedMotion(rule) && !isKeyframeStep(rule))
    .filter(rule => rule.parts.some(part => withoutStatePseudo(part) === selector))
    .flatMap(rule => rule.declarations.filter(declaration => MOTION_DECLARATION.test(declaration.property)));
}

/** The motion declarations `selector` carries INSIDE `prefers-reduced-motion`. */
function reducedMotionOf(selector: string): Declaration[] {
  return RULES.filter(rule => inReducedMotion(rule) && !isKeyframeStep(rule))
    .filter(rule => rule.parts.some(part => withoutStatePseudo(part) === selector))
    .flatMap(rule => rule.declarations.filter(declaration => MOTION_DECLARATION.test(declaration.property)));
}

/** The declarations of one rule, by selector: the sheet's own `--mv-*` values. */
function declarationsOf(selector: string): Declaration[] {
  return RULES.filter(rule => !isKeyframeStep(rule))
    .filter(rule => rule.parts.includes(selector))
    .flatMap(rule => rule.declarations);
}

function valueOf(selector: string, property: string): string[] {
  return declarationsOf(selector)
    .filter(declaration => declaration.property === property)
    .map(declaration => declaration.value);
}

/** The steps of one `@keyframes` block, in sheet order. */
function keyframeSteps(name: string): Rule[] {
  return RULES.filter(rule => rule.context.includes(`@keyframes ${name}`));
}

function keyframeDeclarations(name: string, step: string): Declaration[] {
  return keyframeSteps(name)
    .filter(rule => rule.parts.includes(step))
    .flatMap(rule => rule.declarations);
}

/** The `html` block's zeroed tokens inside the reduce media query. */
function reducedDurations(): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const rule of RULES) {
    if (!inReducedMotion(rule)) continue;
    if (!rule.parts.includes("html")) continue;
    for (const declaration of rule.declarations) {
      if (declaration.property.startsWith("--mv-dur-")) tokens.set(declaration.property, declaration.value);
    }
  }
  return tokens;
}

/**
 * The half of every row that AC-2 owns: the duration the row's motion reads is
 * the one the reduce block zeroes. A zeroed token stops the motion without a
 * second rule to keep in step; `.skel` additionally drops its animation, because
 * a zero-duration `infinite` loop is still a loop (asserted in row 7).
 */
function expectReducedToZero(token: string): void {
  expect(reducedDurations().get(token), `${token} under ${REDUCED_MOTION_CONTEXT}`).toBe("0ms");
}

/** The one motion declaration `selector` must carry, written out in full. */
function expectOneMotion(selector: string, property: string, value: string): void {
  expect(
    motionOf(selector).map(declaration => `${declaration.property}: ${declaration.value}`),
    selector,
  ).toEqual([`${property}: ${value}`]);
}

/**
 * §7 row 1's surfaces: every control that answers a pointer changes COLOUR, all
 * of them at `--mv-dur-fast`.
 *
 * The first nine are the design system's own list (its buttons, rows, chips, the
 * table row hover, the settings nav link). The rest are the surfaces that carried
 * a colour transition BEFORE this ledger - `.card`'s hover border and `.card
 * .over`'s hover opacity by hand, `transition-colors`/`transition-opacity` from
 * Tailwind on the other six - and each is an instance of row 1 rather than a
 * transition of its own: colour or opacity only, at the same 120ms token. None of
 * them could be left as a Tailwind utility, whose transition is 150ms, a duration
 * this design system does not have.
 */
const HOVER_COLOUR = [
  ".btn",
  ".chip",
  ".badge",
  ".nav-row",
  ".rail-tree-row",
  ".grow-row",
  ".folder-picker-row",
  ".settings-nav a",
  ".settings-nav [aria-current=\"page\"]",
  ".table tr td",
  ".card",
  ".card .over",
  ".rail-folder-actions",
  ".sidebar-search",
  ".workspace-drawer-toggle",
  ".review-tab",
  ".review-refresh",
  ".review-filter",
];

/** The properties row 1 may animate: colour, and the two surfaces it paints. */
const COLOUR_PROPERTIES = ["background-color", "border-color", "color", "box-shadow", "opacity"];

/** What row 1's one declaration must read, as the sheet writes it. */
const HOVER_COLOUR_VALUE = COLOUR_PROPERTIES.map(
  property => `${property} var(--mv-dur-fast) var(--mv-ease)`,
).join(", ");

/**
 * Motion the seven do not cover, named here instead of being allowlisted
 * silently. Both are a loading indicator's rotation: an animation with no end
 * state, which §7 - a list of TRANSITIONS - has no row for. Both are a busy
 * indicator inside a control (`.spinner` in a loading `Button`, the review tab's
 * `counting…` pill), so they are not the "spinners outside buttons and badges"
 * §7 forbids, and both stop under `prefers-reduced-motion` (asserted below).
 */
const OUTSIDE_THE_SEVEN = [".spinner", ".review-tab-spinner"];

describe("the stylesheet parser", () => {
  it("reaches inside @layer and @media, so a passing assertion means something", () => {
    // A parser that only saw depth one would see almost nothing here: the sheet
    // is one `@layer components` per block. Rule count is a floor, not a target -
    // it fails loudly if the walker stops descending.
    expect(RULES.length).toBeGreaterThan(400);
    expect(RULES.some(rule => rule.context.includes("@layer components"))).toBe(true);
    expect(RULES.some(rule => inReducedMotion(rule))).toBe(true);
    // Selectors from both the shallow and the deep end of the sheet, including
    // one whose state variant has to be reached through `:hover`.
    for (const selector of [".skel", ".menu", ".toolbar-stack", ".row-just-done td", ".settings-nav a"]) {
      expect(RULES.some(rule => rule.parts.includes(selector)), selector).toBe(true);
    }
    expect(
      RULES.some(rule => rule.parts.includes(".table tr:hover td")),
      ".table tr:hover td",
    ).toBe(true);
  });
});

describe("§7 the seven transitions", () => {
  it("1. hover/press colour is ONE 120ms transition on colour properties only", () => {
    // The ledger rule's own selector list is pinned: a tenth surface cannot join
    // it, and the group cannot be split back into per-component copies, without
    // this failing.
    const ledger = RULES.filter(
      rule => rule.parts.includes(".chip") && rule.declarations.some(d => MOTION_DECLARATION.test(d.property)),
    );
    expect(ledger).toHaveLength(1);
    expect(ledger[0].parts).toEqual(HOVER_COLOUR);

    for (const selector of HOVER_COLOUR) {
      expectOneMotion(selector, "transition", HOVER_COLOUR_VALUE);
    }

    // "Colour only": every comma-separated part of the value is a colour property
    // followed by exactly the fast token and the house easing. No `transform`, no
    // width/height, no second duration.
    for (const part of HOVER_COLOUR_VALUE.split(",").map(text => text.trim())) {
      const [property, ...rest] = part.split(" ");
      expect(COLOUR_PROPERTIES, part).toContain(property);
      expect(rest, part).toEqual(["var(--mv-dur-fast)", "var(--mv-ease)"]);
    }

    expectReducedToZero("--mv-dur-fast");
  });

  it("2. a menu opens over 160ms: opacity plus a 4px slide from the side it opened on", () => {
    for (const selector of [".menu", ".active-work-panel"]) {
      expectOneMotion(selector, "animation", "menu-in var(--mv-dur-med) var(--mv-ease)");
    }

    expect(keyframeDeclarations("menu-in", "from")).toEqual([
      { property: "opacity", value: "0" },
      { property: "transform", value: "translateY(var(--mv-menu-enter-y))" },
    ]);
    expect(keyframeDeclarations("menu-in", "to")).toEqual([
      { property: "opacity", value: "1" },
      { property: "transform", value: "none" },
    ]);

    // The side is the markup's (`data-side` on `MenuSurface`/`Menu`/the work
    // panel), and it is what signs the 4px: a box that opens upward starts low
    // and rises into place, so its offset is POSITIVE.
    for (const selector of [".menu", ".active-work-panel"]) {
      expect(
        declarationsOf(`${selector}[data-side="above"]`).filter(d => d.property === "--mv-menu-enter-y"),
        selector,
      ).toEqual([{ property: "--mv-menu-enter-y", value: "4px" }]);
      expect(
        declarationsOf(`${selector}[data-side="below"]`).filter(d => d.property === "--mv-menu-enter-y"),
        selector,
      ).toEqual([{ property: "--mv-menu-enter-y", value: "-4px" }]);
    }

    expectReducedToZero("--mv-dur-med");
  });

  it("3. both disclosure chevrons rotate over the same 160ms", () => {
    expectOneMotion(".subfolder-row-chevron", "transition", "transform var(--mv-dur-med) var(--mv-ease)");
    expectOneMotion(".rail-tree-chevron svg", "transition", "transform var(--mv-dur-med) var(--mv-ease)");

    // Two chevrons that swing at different speeds read as two components.
    expect(motionOf(".rail-tree-chevron svg")).toEqual(motionOf(".subfolder-row-chevron"));

    expectReducedToZero("--mv-dur-med");
  });

  it("4. a dialog opens over 220ms: the scrim fades, the card settles from 98%", () => {
    expectOneMotion(".scrim", "animation", "scrim-in var(--mv-dur-slow) var(--mv-ease)");
    expectOneMotion(".dialog", "animation", "dialog-in var(--mv-dur-slow) var(--mv-ease)");

    expect(keyframeDeclarations("scrim-in", "from")).toEqual([{ property: "opacity", value: "0" }]);
    expect(keyframeDeclarations("scrim-in", "to")).toEqual([{ property: "opacity", value: "1" }]);
    expect(keyframeDeclarations("dialog-in", "from")).toEqual([
      { property: "opacity", value: "0" },
      { property: "transform", value: "scale(0.98)" },
    ]);
    expect(keyframeDeclarations("dialog-in", "to")).toEqual([
      { property: "opacity", value: "1" },
      { property: "transform", value: "none" },
    ]);

    expectReducedToZero("--mv-dur-slow");
  });

  it("5. the selection bar replaces the toolbar with ONE 160ms opacity cross-fade", () => {
    expectOneMotion(".toolbar-surface", "transition", "opacity var(--mv-dur-med) var(--mv-ease)");

    // The cross-fade is the transition; the hidden state is a plain opacity, so it
    // carries no motion of its own (and no `display`/`visibility` swap that would
    // cut the fade short).
    expect(motionOf('.toolbar-surface[data-active="false"]')).toEqual([]);
    expect(valueOf('.toolbar-surface[data-active="false"]', "opacity")).toEqual(["0"]);

    expectReducedToZero("--mv-dur-med");
  });

  it("6. a just-finished row fades the selection wash out once over 1.2s", () => {
    expectOneMotion(".row-just-done td", "animation", "row-fade var(--mv-dur-fade) var(--mv-ease) 1");

    // The cells, not the `<tr>`: `.table tr:hover td` and `.table tr.is-selected
    // td` paint the cells, so a row background would be covered by them and the
    // fade would never be seen.
    expect(keyframeDeclarations("row-fade", "from")).toEqual([
      { property: "background-color", value: "var(--mv-selected)" },
    ]);
    expect(keyframeDeclarations("row-fade", "to")).toEqual([
      { property: "background-color", value: "transparent" },
    ]);

    // …and the cue's own lifetime (1.6s) outlives the animation, which is what the
    // hook keeps the id for; the token is what the row's duration comes from.
    expectReducedToZero("--mv-dur-fade");
  });

  it("7. the skeleton shimmers on ONE 1.4s linear loop, and stops completely when asked", () => {
    expectOneMotion(".skel", "animation", "skel var(--mv-dur-skel) linear infinite");

    expect(keyframeDeclarations("skel", "from")).toEqual([{ property: "background-position", value: "200% 0" }]);
    expect(keyframeDeclarations("skel", "to")).toEqual([{ property: "background-position", value: "-200% 0" }]);

    expectReducedToZero("--mv-dur-skel");
    // A zero-duration `infinite` animation is still a repaint loop, so the shimmer
    // is switched off as well as zeroed.
    expect(reducedMotionOf(".skel")).toEqual([{ property: "animation", value: "none" }]);
  });
});

describe("nothing else gets motion", () => {
  /** Every selector in the sheet that declares motion, outside `@keyframes`. */
  function selectorsWithMotion(): Map<string, string[]> {
    const found = new Map<string, string[]>();
    for (const rule of RULES) {
      if (isKeyframeStep(rule)) continue;
      for (const declaration of rule.declarations) {
        if (!MOTION_DECLARATION.test(declaration.property)) continue;
        for (const part of rule.parts) {
          const seen = found.get(part) ?? [];
          seen.push(`${declaration.property}: ${declaration.value}`);
          found.set(part, seen);
        }
      }
    }
    return found;
  }

  it("names every selector that moves, and §7 accounts for all but two", () => {
    const declared = [...selectorsWithMotion().keys()].sort();
    const pinned = [
      ...HOVER_COLOUR,
      ".menu",
      ".active-work-panel",
      ".subfolder-row-chevron",
      ".rail-tree-chevron svg",
      ".scrim",
      ".dialog",
      ".toolbar-surface",
      ".row-just-done td",
      ".skel",
      ...OUTSIDE_THE_SEVEN,
    ].sort();

    expect(declared).toEqual(pinned);
  });

  it("the two survivors are the loading spinners, stopped under reduced motion", () => {
    expect(motionOf(".spinner")).toEqual([{ property: "animation", value: "spin 0.8s linear infinite" }]);
    expect(motionOf(".review-tab-spinner")).toEqual([
      { property: "animation", value: "spin 0.8s linear infinite" },
    ]);
    // AC-2 is "honoured everywhere", not "honoured for the seven": a rotation with
    // no end state still repaints, so both are switched off. `.spinner` had no
    // suppression at all before phase 4a, which is the gap this case closes.
    expect(reducedMotionOf(".review-tab-spinner")).toEqual([{ property: "animation", value: "none" }]);
    expect(reducedMotionOf(".spinner")).toEqual([{ property: "animation", value: "none" }]);
  });

  it("no transition anywhere reads a literal duration instead of a token", () => {
    // A hand-written `150ms`/`0.8s` in a `transition` is the drift this ticket
    // exists to stop: every transition's duration is a `--mv-dur-*`.
    const literals: string[] = [];
    for (const [selector, declarations] of selectorsWithMotion()) {
      for (const declaration of declarations) {
        if (!declaration.startsWith("transition")) continue;
        if (!declaration.includes("var(--mv-dur-")) literals.push(`${selector} { ${declaration} }`);
        if (/[0-9]m?s\b/.test(declaration.replace(/var\(--mv-dur-[a-z]+\)/g, ""))) {
          literals.push(`${selector} { ${declaration} }`);
        }
      }
    }
    expect(literals).toEqual([]);
  });
});
