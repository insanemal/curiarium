/**
 * Mf-vopu guard: a wrapper class cannot exist without its rule.
 *
 * `ProjectCardGrid.tsx:162` has long wrapped each project card in
 * `<div className="project-card-shell">` when a tick is offered, but
 * `src/index.css` never defined `.project-card-shell`. With no rule the wrapper
 * was just a grid item whose card button no longer stretched, so a one-character
 * project name shrank its card to 72x147 while a long name grew to 460x467. No
 * gate saw it because nothing asserted class<->rule for component-shaped
 * classes. This guard parses the raw stylesheet and the raw project sources and
 * fails on any component-shaped class in `ui/projects` that has no rule anywhere
 * in `index.css`.
 *
 * SCOPE, stated so nobody assumes more than it checks:
 *
 * - It scans product `.tsx` files under `curiarium/web/src/ui/projects` only
 *   (test files are excluded). It does NOT scan all of `src/ui`: doing so would
 *   need 19 pre-existing exceptions for classes that are delivered elsewhere
 *   (primitive internals, shared vocabularies, and classes supplied by callers).
 * - It reads the raw sheet, with comments stripped, and collects every class
 *   in EVERY selector prelude across the whole sheet - not just the first class
 *   of a component-layer rule. `.fit`, `.n` and `.namecell` are defined in
 *   compound or descendant selectors, and a class the sheet defines anywhere
 *   must not be demanded again.
 * - Component-layer membership is read with an ARRAY scanner over all four
 *   `@layer components` blocks, because a top-level Map keyed by selector would
 *   keep only the last block.
 * - The Tailwind-family classifier is deliberately CONSERVATIVE: it only
 *   decides to SKIP a token, so an unknown utility-shaped token may be skipped
 *   (passing the guard is weaker than it could be, never a false failure).
 *   `col-systems` is the classifier's known conservative miss: its first
 *   dash-prefix `col` is Tailwind's grid-column family, so it is skipped even
 *   though it is component-shaped (and has no rule in the sheet yet, as
 *   `ProjectsTable.tsx` documents).
 * - It reads only className STRING LITERALS (`className="..."`,
 *   `className={"..."}` and template literals with `${...}` insertions
 *   dropped). A class named only through a constant (`className={CHIP}`) is
 *   not seen here.
 */

import { describe, expect, it } from "vitest";

import css from "../index.css?raw";

// Keys are relative to this test file, e.g. `"../ui/projects/ProjectCardGrid.tsx"`.
const RAW_PROJECT_SOURCES = import.meta.glob("../ui/projects/**/*.tsx", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** This test lives in `src/lib`, and glob keys are relative to it. */
const SELF_DIR = "lib";

/** A test file is not shipped source, so it is not a call site for the guard. */
const TEST_FILE = /\.test\.tsx?$/;

/** Resolve a glob key to a `src`-relative path without pulling in `node:path`. */
function toSourcePath(globKey: string): string {
  const resolved: string[] = [];
  for (const segment of `${SELF_DIR}/${globKey}`.split("/")) {
    if (segment === "..") resolved.pop();
    else if (segment && segment !== ".") resolved.push(segment);
  }
  return resolved.join("/");
}

/** Every shipped `.tsx` source under `ui/projects`, keyed by `src`-relative path. */
const PROJECT_SOURCES: Record<string, string> = {};
for (const [globKey, text] of Object.entries(RAW_PROJECT_SOURCES)) {
  const file = toSourcePath(globKey);
  if (!TEST_FILE.test(file)) PROJECT_SOURCES[file] = text;
}

/** Comments may contain braces and example selectors, so they go first. */
function withoutComments(sheet: string): string {
  return sheet.replace(/\/\*[\s\S]*?\*\//g, "");
}

/**
 * Every class defined ANYWHERE in the sheet: all `.class` tokens in every
 * selector prelude, from compound and descendant selectors too, not just the
 * first class of a `@layer components` rule.
 */
function definedClassesIn(sheet: string): Set<string> {
  const defined = new Set<string>();
  for (const match of withoutComments(sheet).matchAll(/([^{};]+)\{/g)) {
    const prelude = match[1].trim();
    // `@media (...) {` and friends are not selectors; their inner rules are
    // matched by this same loop on later iterations.
    if (prelude.startsWith("@")) continue;
    for (const part of prelude.split(",")) {
      for (const classMatch of part.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) {
        defined.add(classMatch[1]);
      }
    }
  }
  return defined;
}

/**
 * Every `@layer components` body, in sheet order, as an ARRAY. A Map keyed by
 * name would keep only the last of the sheet's four blocks, so a class defined
 * in block 2 (such as `.project-card-cover`) would look absent.
 */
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

/**
 * Tailwind utility family prefixes. A token whose cumulative dash-prefix
 * (itself or any left prefix of it) is in this set is skipped. Grouped by
 * family so a missing prefix is easy to spot.
 *
 * `sr-only` is listed as the exact multi-word family: its cumulative prefixes
 * are `sr` and `sr-only`, so `sr-only` suffices without also skipping a
 * hypothetical `sr-*` component class.
 */
const TAILWIND_FAMILIES = new Set<string>([
  // spacing: padding and margin (sides, axes, all)
  "p", "px", "py", "pt", "pr", "pb", "pl", "ps", "pe",
  "m", "mx", "my", "mt", "mr", "mb", "ml", "ms", "me",
  // sizing
  "w", "h", "min-w", "max-w", "min-h", "max-h", "size",
  // layout and alignment
  "gap", "inset", "top", "right", "bottom", "left", "z",
  "flex", "basis", "grow", "shrink", "grid", "col", "row",
  "items", "justify", "self", "place-items", "order",
  // typography and text flow
  "text", "font", "leading", "tracking", "whitespace", "break",
  "list", "truncate", "uppercase", "italic",
  // colour and decoration
  "bg", "border", "rounded", "ring", "outline", "shadow", "opacity",
  // motion
  "transition", "duration", "ease", "delay", "animate",
  // transforms
  "scale", "rotate", "translate", "origin",
  // interaction, effects and layout helpers
  "cursor", "select", "resize", "scroll", "snap", "touch",
  "pointer-events", "will-change", "backdrop", "filter", "isolate",
  "float", "clear", "appearance", "accent", "columns",
  // display and positioning
  "container", "hidden", "block", "inline", "contents",
  "static", "fixed", "absolute", "relative", "sticky",
  "visible", "invisible",
  // boxes, media and svg
  "aspect", "object", "overflow", "stroke", "fill",
  // table, boxes and accessibility recipes
  "table", "caption", "box", "sr-only", "group", "peer",
]);

/**
 * Whether `token` is utility-shaped and should be skipped. This classifier
 * only ever decides to SKIP: a token containing a variant/arbitrary/opacity
 * marker or leading `!`, or whose cumulative dash-prefix is a known Tailwind
 * family, is utility-shaped. Everything else is treated as component-shaped.
 */
function isUtilityShaped(token: string): boolean {
  if (/[:[\]/]/.test(token) || token.startsWith("!")) return true;
  const stripped = token.startsWith("-") ? token.slice(1) : token;
  const segments = stripped.split("-");
  for (let index = 1; index <= segments.length; index += 1) {
    if (TAILWIND_FAMILIES.has(segments.slice(0, index).join("-"))) return true;
  }
  return false;
}

type ClassUse = { file: string; line: number; token: string };

/** A className literal: `"..."`, `{"..."}` or a template literal. */
const CLASS_NAME_LITERAL_PATTERNS = [
  /\bclassName\s*=\s*"([^"]*)"/g,
  /\bclassName\s*=\s*\{\s*"([^"]*)"\s*\}/g,
  /\bclassName\s*=\s*\{\s*`([^`]*)`\s*\}/g,
];

/** The 1-based line containing `index` in `text`. */
function lineAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

/**
 * Every className token in one source, at its first occurrence in the file.
 * Template-literal `${...}` insertions are blanked out (same length, so line
 * offsets stay exact) rather than read as class names.
 */
function classUsesIn(file: string, text: string): ClassUse[] {
  const literals: { contentIndex: number; raw: string }[] = [];
  for (const pattern of CLASS_NAME_LITERAL_PATTERNS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
      literals.push({
        contentIndex: match.index + match[0].indexOf(match[1]),
        raw: match[1],
      });
    }
  }
  literals.sort((left, right) => left.contentIndex - right.contentIndex);

  const uses: ClassUse[] = [];
  const seen = new Set<string>();
  for (const literal of literals) {
    const masked = literal.raw.replace(/\$\{[^}]*\}/g, insertion => " ".repeat(insertion.length));
    for (const tokenMatch of masked.matchAll(/\S+/g)) {
      const token = tokenMatch[0];
      if (seen.has(token)) continue;
      seen.add(token);
      uses.push({
        file,
        line: lineAt(text, literal.contentIndex + (tokenMatch.index ?? 0)),
        token,
      });
    }
  }
  return uses;
}

/** Every component-shaped (non-utility) class use in `sources`. */
function componentClassUses(sources: Record<string, string>): ClassUse[] {
  const uses: ClassUse[] = [];
  for (const [file, text] of Object.entries(sources)) {
    for (const use of classUsesIn(file, text)) {
      if (!isUtilityShaped(use.token)) uses.push(use);
    }
  }
  return uses;
}

/**
 * The guard itself, exposed so a synthetic case can prove it has not rotted:
 * every component-shaped class use in `sources` with no rule in `sheet`,
 * formatted `file:line token`.
 */
function rulelessClasses(sheet: string, sources: Record<string, string>): string[] {
  const defined = definedClassesIn(sheet);
  return componentClassUses(sources)
    .filter(use => !defined.has(use.token))
    .map(use => `${use.file}:${use.line} ${use.token}`)
    .sort();
}

const DEFINED_CLASSES = definedClassesIn(css);
const PROJECT_CLASS_USES = componentClassUses(PROJECT_SOURCES);
const MISSING = rulelessClasses(css, PROJECT_SOURCES);
const LAYERS = componentLayers(css);

describe("every component-shaped class in ui/projects has a rule in index.css", () => {
  it("flags a component-shaped class with no rule anywhere in the sheet", () => {
    // At the Mf-vopu base the real sheet had no `.project-card-shell` rule even
    // though ProjectCardGrid.tsx:162 used the class, so this assertion failed
    // naming `ui/projects/ProjectCardGrid.tsx:162 project-card-shell`.
    expect(
      MISSING,
      "component-shaped classes in ui/projects with no rule in index.css",
    ).toEqual([]);
  });

  it("classifies Tailwind utilities and component-shaped tokens conservatively", () => {
    for (const token of [
      "p-3",
      "gap-1.5",
      "hover:bg-panel-soft",
      "text-[10px]",
      "sr-only",
      "min-w-0",
      "-mt-2",
      "w-full",
      "flex",
      "grid",
    ]) {
      expect(isUtilityShaped(token), `${token} should be skipped as utility-shaped`).toBe(true);
    }
    for (const token of [
      "project-card-shell",
      "folder-picker-row",
      "card-grid",
      "review-filter",
      "namecell",
      "btn-secondary",
    ]) {
      expect(isUtilityShaped(token), `${token} should be treated as component-shaped`).toBe(false);
    }
    // The documented known conservative miss: `col` is Tailwind's grid-column
    // family, so `col-systems` is skipped even though it is component-shaped -
    // and `ProjectsTable.tsx` notes it has no rule in the stylesheet yet. The
    // guard deliberately does not demand one for it; a real rule would still be
    // welcome, but the class-prefix heuristic cannot tell it from a utility.
    expect(isUtilityShaped("col-systems"), "col-systems is the known conservative miss").toBe(true);
    expect(DEFINED_CLASSES.has("col-systems"), "col-systems has no rule in index.css yet").toBe(false);
  });

  it("detects a missing class in a synthetic sheet and accepts a defined one", () => {
    const source = { "Fake.tsx": '<div className="fake-missing-class" />' };
    expect(rulelessClasses("@layer components { .other { color: red; } }", source)).toEqual([
      "Fake.tsx:1 fake-missing-class",
    ]);
    expect(
      rulelessClasses("@layer components { .fake-missing-class { color: red; } }", source),
    ).toEqual([]);
  });

  it("scans the real project sources and sheet (never passes on an empty parse)", () => {
    expect(Object.keys(PROJECT_SOURCES)).toContain("ui/projects/ProjectCardGrid.tsx");
    expect(PROJECT_SOURCES["ui/projects/ProjectCardGrid.tsx"]).toContain("project-card-shell");
    expect(DEFINED_CLASSES.has("project-card-cover")).toBe(true);
    expect(DEFINED_CLASSES.has("project-card-shell")).toBe(true);
    expect(PROJECT_CLASS_USES.length).toBeGreaterThanOrEqual(10);
    const shellUse = PROJECT_CLASS_USES.find(use => use.token === "project-card-shell");
    expect(shellUse?.file, "the Mf-vopu wrapper class is in the scanned set").toBe(
      "ui/projects/ProjectCardGrid.tsx",
    );
    expect(shellUse?.line ?? 0, "the guard records a real source line for the shell").toBeGreaterThan(0);
  });

  it("finds both project card classes in the same @layer components block, not just the last", () => {
    expect(
      LAYERS,
      "a new @layer components block must be reviewed by this guard (its scanner reads every block)",
    ).toHaveLength(4);
    const coverLayer = LAYERS.findIndex(body => definedClassesIn(body).has("project-card-cover"));
    expect(coverLayer, ".project-card-cover must be inside a @layer components block").toBeGreaterThanOrEqual(0);
    // The array scanner reaches block 2 (not only the last block) and the shell
    // rule must live in the same components layer as the cover rule.
    expect(LAYERS.some(body => definedClassesIn(body).has("project-card-cover"))).toBe(true);
    expect(
      definedClassesIn(LAYERS[coverLayer]).has("project-card-shell"),
      ".project-card-shell must sit in the same @layer components block as .project-card-cover",
    ).toBe(true);
  });
});
