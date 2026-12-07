// @vitest-environment jsdom
//
// Mf-i6as acceptance guard: a STRUCTURED project at a phone width stacks its
// group tree above the file table instead of splitting the body into a 288px
// rail and a 70px table. The sheet is read raw, never a computed value: jsdom
// resolves no `var()` and evaluates no media query, so the only honest place to
// assert the arrangement is the source the browser will parse.
import { describe, expect, it } from "vitest";

import css from "../index.css?raw";

/** Any `@media (max-width: <width>px)` head, with the width in group 1. */
const MEDIA_MAX_WIDTH = /@media\s*\(max-width:\s*(\d+)px\)/g;

/** The sheet with every comment removed first: a comment can contain braces. */
const SHEET = css.replace(/\/\*[\s\S]*?\*\//g, "");

/** Index of the `}` matching the `{` at `open`, by brace depth. */
function blockEnd(sheet: string, open: number): number {
  let depth = 0;
  for (let index = open; index < sheet.length; index += 1) {
    if (sheet[index] === "{") depth += 1;
    else if (sheet[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error(`unterminated block at ${open}`);
}

/**
 * The body of the FIRST `@media (max-width: <width>px)` block: a slice of that
 * block only, so a rule in a differently-numbered block cannot satisfy an
 * assertion aimed at this one.
 */
function mediaBlock(sheet: string, width: number): string {
  const match = Array.from(sheet.matchAll(MEDIA_MAX_WIDTH)).find(
    candidate => Number(candidate[1]) === width,
  );
  if (match === undefined || match.index === undefined) {
    throw new Error(`no @media (max-width: ${width}px) block`);
  }
  const open = sheet.indexOf("{", match.index);
  return sheet.slice(open + 1, blockEnd(sheet, open));
}

/** Every `@media (max-width: <width>px)` width, in source order. */
function mediaWidths(sheet: string): number[] {
  return Array.from(sheet.matchAll(MEDIA_MAX_WIDTH), match => Number(match[1]));
}

/**
 * The sheet with every narrow block removed, so a "base rule is intact"
 * assertion cannot be met by a narrow override that happens to read the same.
 */
function outsideMedia(sheet: string): string {
  let kept = "";
  let cursor = 0;
  for (const match of sheet.matchAll(MEDIA_MAX_WIDTH)) {
    if (match.index === undefined) continue;
    kept += sheet.slice(cursor, match.index);
    cursor = blockEnd(sheet, sheet.indexOf("{", match.index)) + 1;
  }
  return kept + sheet.slice(cursor);
}

/**
 * The whitespace-normalised value of `property` in `selector`'s rule inside
 * `block`, or `null` when either the rule or the property is absent. Matching on
 * the property NAME rather than a whole declaration keeps a future value change
 * surfacing as one clear failure here instead of a dead regex.
 */
function declared(block: string, selector: string, property: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = new RegExp(`(?:^|[};])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(block);
  if (rule === null) return null;
  for (const declaration of rule[1].split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 0) continue;
    if (declaration.slice(0, separator).trim() !== property) continue;
    return declaration.slice(separator + 1).trim().replace(/\s+/g, " ");
  }
  return null;
}

const NARROW = mediaBlock(SHEET, 768);
const BASE = outsideMedia(SHEET);

describe("project body at narrow widths", () => {
  it("stacks the group tree over the file table below 768px", () => {
    // Both forms: the regex proves the declaration is inside the narrow slice,
    // `declared` proves it is the value this file means. A single-column grid
    // with `minmax(0, 1fr)` is what lets the table shrink to the body's width;
    // the `288px` rail cannot be repaired by narrowing it, only by leaving it.
    expect(NARROW).toMatch(
      /\.project-body[^{}]*\{[^}]*grid-template-columns:\s*minmax\(\s*0\s*,\s*1fr\s*\)/,
    );
    expect(declared(NARROW, ".project-body", "grid-template-columns")).toBe("minmax(0, 1fr)");
  });

  it("turns the tree into a capped scrollable band with its divider on the bottom edge", () => {
    expect(NARROW).toMatch(/\.project-tree-pane[^{}]*\{[^}]*border-right:\s*0\s*;/);
    expect(NARROW).toMatch(
      /\.project-tree-pane[^{}]*\{[^}]*border-bottom:\s*1px solid var\(--mv-border\)\s*;/,
    );
    expect(NARROW).toMatch(/\.project-tree-pane[^{}]*\{[^}]*padding:\s*10px 0 12px\s*;/);
    // `overflow-y: auto` and `overscroll-behavior: contain` are ONE control and
    // are asserted together: a nested scroller without containment pages its
    // ancestor on overscroll, and a band without a scroll context has no cap to
    // contain. Half the pair is a broken band, not a partial fix.
    expect(NARROW).toMatch(/\.project-tree-pane[^{}]*\{[^}]*overflow-y:\s*auto\s*;/);
    expect(NARROW).toMatch(/\.project-tree-pane[^{}]*\{[^}]*overscroll-behavior:\s*contain\s*;/);
    expect(declared(NARROW, ".project-tree-pane", "max-height")).toBe("40vh");
    expect(declared(NARROW, ".project-tree-pane", "overscroll-behavior")).toBe("contain");
  });

  it("hands the files pane's horizontal inset to the table", () => {
    // Only the horizontal halves go: the 4px top and 24px bottom stay, and the
    // `min-width: 0` inherited from the base rule is what lets the table shrink.
    expect(NARROW).toMatch(/\.project-files-pane[^{}]*\{[^}]*padding:\s*4px 0 24px\s*;/);
    expect(declared(NARROW, ".project-files-pane", "padding")).toBe("4px 0 24px");
  });

  it("leaves the 288px rail and the desktop paddings untouched outside the narrow block", () => {
    // The rail and its narrow override are both in `@layer components`, and the
    // 768 block comes later in source order - that is the ONLY reason the
    // narrow declarations win. Moving any of them into `@layer base` would
    // invert the cascade and the stack would silently stop applying.
    expect(declared(BASE, ".project-body", "grid-template-columns")).toBe("288px minmax(0, 1fr)");
    expect(declared(BASE, ".project-tree-pane", "border-right")).toBe(
      "1px solid var(--mv-border)",
    );
    expect(declared(BASE, ".project-tree-pane", "padding")).toBe("10px 8px 24px var(--mv-gutter)");
    expect(declared(BASE, ".project-files-pane", "padding")).toBe("4px var(--mv-gutter) 24px 16px");
  });

  it("adds no fourth breakpoint", () => {
    // Sorted so a failure prints the actual set rather than a set mismatch.
    expect([...new Set(mediaWidths(SHEET))].sort((left, right) => left - right)).toEqual([
      768, 1024, 1180,
    ]);
  });

  it("keeps exactly one 768px block", () => {
    // Every `mediaBlock()` here and in AssetListBody.test.tsx /
    // BundleQueueList.test.tsx / ProjectsTable.test.tsx takes the FIRST block at
    // a width via `.find()`, so a second 768 block would silently retarget
    // Mf-hszy's `.col-group` floor guard onto whichever block came first.
    expect(mediaWidths(SHEET).filter(width => width === 768)).toHaveLength(1);
  });
});
