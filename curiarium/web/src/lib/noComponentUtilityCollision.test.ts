/**
 * Batch 86 fix-forward guard (finding B1): a `@layer components` class must not
 * share a name with a Tailwind utility this sheet `@apply`s.
 *
 * `@apply` resolves a token against the utility layer, but when a same-named
 * class is defined in `@layer components` the generated rule carries THAT
 * class's declarations too. 3b shipped `.grid` (the Library's auto-fill card
 * grid) while ten components applied `grid`; the built CSS grew
 * `.avatar { grid-template-columns: repeat(auto-fill, minmax(var(--mv-card-min), 1fr)); gap: 12px; display: grid }`
 * and the account avatar circle and brand mark were laid out as card grids. No
 * gate saw it because nothing asserted class<->rule or rule<->consumer.
 *
 * The check is a source scan of `index.css`: collect the class each
 * `@layer components` rule defines (the first class of every comma-separated
 * selector), collect every utility token any `@apply` uses, and fail on the
 * intersection. `grid` is the one that shipped; `TAILWIND_UTILITIES` names the
 * other display/box utilities that would fail the same way if a component class
 * ever took their name.
 */

import { describe, expect, it } from "vitest";

import css from "../index.css?raw";

/**
 * Tailwind utilities whose names are plausible component-class names. This is
 * the MINIMUM the guard must consider; the check itself is the full
 * `defined & applied` intersection, so a utility outside this list is still
 * caught. `table` is already a defined component class (`.table`, the list
 * view); it is safe today only because no rule applies `table`.
 */
const TAILWIND_UTILITIES = new Set([
  "grid",
  "flex",
  "block",
  "inline",
  "table",
  "contents",
  "hidden",
  "relative",
  "absolute",
  "fixed",
  "sticky",
  "truncate",
  "container",
  "divide",
  "space",
  "ring",
  "border",
  "outline",
]);

/** The raw source with comments removed, so a comment's braces and examples
 *  cannot be mistaken for CSS. */
function withoutComments(sheet: string): string {
  return sheet.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The body of every `@layer components { ... }` block, in sheet order. */
function componentLayers(sheet: string): string[] {
  const text = withoutComments(sheet);
  const bodies: string[] = [];
  let cursor = 0;
  while (true) {
    const start = text.indexOf("@layer components", cursor);
    if (start === -1) break;
    const open = text.indexOf("{", start);
    if (open === -1) break;
    let depth = 0;
    let end = open;
    for (; end < text.length; end += 1) {
      if (text[end] === "{") depth += 1;
      else if (text[end] === "}") {
        depth -= 1;
        if (depth === 0) {
          end += 1;
          break;
        }
      }
    }
    bodies.push(text.slice(open + 1, end - 1));
    cursor = end;
  }
  return bodies;
}

/** The class every `@layer components` rule in `layerBody` defines. */
function definedClasses(layerBody: string): Set<string> {
  const defined = new Set<string>();
  // A selector is everything between the previous `}`/`;` and the next `{`.
  for (const match of layerBody.matchAll(/([^{};]+)\{/g)) {
    const selector = match[1].trim();
    // `@media (...) {` and friends are not selectors; their inner rules are
    // matched by this same loop on the next iteration.
    if (selector.startsWith("@")) continue;
    for (const part of selector.split(",")) {
      const firstClass = part.trim().match(/^\.(-?[_a-zA-Z][\w-]*)/);
      if (firstClass) defined.add(firstClass[1]);
    }
  }
  return defined;
}

/** Every token any `@apply` in the sheet uses, variant prefixes stripped. */
function appliedUtilities(sheet: string): Set<string> {
  const applied = new Set<string>();
  for (const match of withoutComments(sheet).matchAll(/@apply\s+([^;]+);/g)) {
    for (const token of match[1].trim().split(/\s+/)) {
      // `hover:bg-x` -> `bg-x`; a variant never changes which utility it is.
      applied.add(token.slice(token.lastIndexOf(":") + 1));
    }
  }
  return applied;
}

/** The collision detector, exposed so its own case can prove it has not rotted. */
function collisionsIn(sheet: string): string[] {
  const defined = new Set<string>();
  for (const body of componentLayers(sheet)) {
    for (const name of definedClasses(body)) defined.add(name);
  }
  const applied = appliedUtilities(sheet);
  return [...defined].filter(name => applied.has(name)).sort();
}

describe("no component class borrows a Tailwind utility's name", () => {
  it("keeps @layer components free of every utility the sheet applies", () => {
    const collisions = collisionsIn(css);
    // A collision is printed by name so the fix is a rename, not a hunt.
    expect(collisions).toEqual([]);
  });

  it("names the display utilities that shipped this bug, so the list stays honest", () => {
    for (const utility of ["grid", "flex", "block", "inline", "table", "relative", "absolute", "hidden"]) {
      expect(TAILWIND_UTILITIES.has(utility), utility).toBe(true);
    }
    // The guard's intersection is the full applied set, not only that list:
    // `grid` is applied in this sheet, which is why defining `.grid` fired.
    expect(appliedUtilities(css).has("grid")).toBe(true);
  });

  it("detects a collision in a synthetic sheet (the parser cannot rot)", () => {
    // The exact shape 3b shipped: a `.grid` component class beside an `@apply
    // grid` in another rule. If the parser stops finding either side, this case
    // fails instead of the rule above passing on an empty list forever.
    const synthetic = [
      "@layer base { body { color: red; } }",
      "@layer components {",
      "  .grid { display: grid; gap: 12px; }",
      "  .avatar { @apply grid place-items-center; }",
      "}",
    ].join("\n");
    expect(collisionsIn(synthetic)).toEqual(["grid"]);

    // And the accepted spelling: the renamed class is not a utility, so the
    // same rule applies cleanly.
    const renamed = synthetic.replace(".grid {", ".card-grid {");
    expect(collisionsIn(renamed)).toEqual([]);
  });

  it("scans the real components layers (never passes on an empty parse)", () => {
    expect(componentLayers(css).length).toBeGreaterThanOrEqual(2);
    const defined = componentLayers(css).flatMap(body => [...definedClasses(body)]);
    expect(defined).toContain("btn");
    expect(defined).toContain("card-grid");
    expect(defined).not.toContain("grid");
  });
});
