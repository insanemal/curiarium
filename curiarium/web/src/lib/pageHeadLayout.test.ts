// @vitest-environment jsdom
//
// Mf-hhg7 acceptance guard: the title row cannot overflow. The Library's
// `.page-head` carries a title block (`.titles`) and a commands block
// (`.page-actions`), and the scan's own sentences used to make the commands
// wrappable-but-unshrinkable: `flex: none` and no wrap painted an 839px row
// inside a 358px head at 390, so `main` scrolled 855/390 and Add files sat at
// x=743. These two rules are the whole fix, and they are ONE fix: the row may
// shrink and wrap, and in exchange the title needs a CONTENT basis. With
// `flex: 1` (basis 0) a shrinkable action row absorbs every millimetre of the
// negative free space and `h1.page-title` paints at 0px, so deleting either
// half is a regression that only a rig capture would have caught.
//
// The sheet is read raw, never a computed value: jsdom resolves no `var()` and
// evaluates no media query, so the only honest place to assert the arrangement
// is the source the browser will parse. House precedent:
// `curiarium/web/src/lib/projectBodyLayout.test.ts`.
import { describe, expect, it } from "vitest";

import css from "../index.css?raw";

/** The sheet with every comment removed first: a comment can contain braces. */
const SHEET = css.replace(/\/\*[\s\S]*?\*\//g, "");

/**
 * The whitespace-normalised value of `property` in `selector`'s rule, or `null`
 * when either the rule or the property is absent. Matching on the property NAME
 * rather than a whole declaration keeps a future value change surfacing as one
 * clear failure instead of a dead regex.
 */
function declared(selector: string, property: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = new RegExp(`(?:^|[};])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(SHEET);
  if (rule === null) return null;
  for (const declaration of rule[1].split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 0) continue;
    if (declaration.slice(0, separator).trim() !== property) continue;
    return declaration.slice(separator + 1).trim().replace(/\s+/g, " ");
  }
  return null;
}

describe("the page-head row cannot overflow", () => {
  it("lets the actions shrink and wrap, and gives the title a content basis to survive it", () => {
    // Both halves in ONE case on purpose: they are one rule. `.page-actions`
    // may shrink, wrap and hand its children `min-width: 0`, so no sentence can
    // push a control past the viewport. `.titles` keeps a 12rem content basis so
    // that the same shrink cannot starve the `h1` to 0px - a basis of 0 and a
    // shrinkable action row is a title nobody can read.
    expect(declared(".page-actions", "display")).toBe("flex");
    expect(declared(".page-actions", "flex")).toBe("0 1 auto");
    expect(declared(".page-actions", "min-width")).toBe("0");
    expect(declared(".page-actions", "flex-wrap")).toBe("wrap");
    expect(declared(".page-actions", "justify-content")).toBe("flex-end");
    expect(declared(".page-actions", "align-items")).toBe("center");
    expect(declared(".page-actions", "gap")).toBe("var(--mv-space-2)");
    // The children opt in too: a flex item's automatic minimum size is its
    // content, so without this a long sentence still refuses to shrink inside
    // the row that just learned how.
    expect(declared(".page-actions > *", "min-width")).toBe("0");

    expect(declared(".page-head .titles", "flex")).toBe("1 1 12rem");
    expect(declared(".page-head .titles", "min-width")).toBe("0");
  });
});
