/**
 * Ticket-Mf-7u85 acceptance guard: a *status* is a token, not a Tailwind colour
 * family.
 *
 * Before phase 2b, 145 raw status utilities (`text-red-400`, `bg-red-600`,
 * `text-emerald-400`, `text-amber-800`, …) were spread over 88 lines in 36
 * non-test files under `src/ui/`. They could not follow the theme: a hard-coded
 * `text-red-400` has one value in all five palettes, while `--mv-danger` is
 * re-derived per theme and contrast-checked by `palette.test.ts`. They also made
 * a state a COLOUR with no word (F27): a red glyph that said nothing, a green
 * string that only meant "good" if you could see it.
 *
 * Phase 2b replaced all 145 with `--mv-danger|warning|success`: the `Badge`
 * primitive for state WORDS, `Banner` for a notice, `Button variant="danger"` /
 * `variant="danger-ghost"` for a destructive action, and the `text-danger` /
 * `text-warning` / `text-success` / `border-danger` token utilities for prose.
 * This guard is what keeps them gone — the count is 0 and it must stay 0.
 *
 * SCOPE, stated so nobody assumes more than it checks: the scan covers
 * `.ts`/`.tsx` under `src/ui` only. It does NOT read `src/index.css` (a CSS
 * source scan is a different guard), which is why the one raw status colour the
 * stylesheet carried - `.sidebar-menu-danger`'s `#ef4444` - was converted to
 * `var(--mv-danger)` by hand in the same commit.
 *
 * Sources come from Vite's raw glob rather than `node:fs`: the app has no
 * `@types/node` and must not gain one (same idiom as noNativeDialogs.test.ts).
 */

import { describe, expect, it } from "vitest";

// Keys are relative to this test file, e.g. `"../ui/AssetGrid.tsx"`.
const RAW_SOURCES = import.meta.glob("../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** This test lives in `src/lib`, and glob keys are relative to it. */
const SELF_DIR = "lib";
/** This test's own path, relative to `src`. */
const SELF = `${SELF_DIR}/noRawStatusColor.test.ts`;

/**
 * The forbidden shape: a Tailwind colour utility whose family is a STATUS and
 * whose shade is numbered. The prefix list is every utility family a status
 * colour was ever pasted onto; `zinc`, `lime`, `purple` and friends are NOT
 * here because they are not status - `BundleQueueList`'s low-confidence row was
 * `text-zinc-500`, a neutral, and it became `Badge tone="neutral"`, not a
 * danger tone.
 */
const RAW_STATUS_UTILITY =
  /\b(?:text|bg|border|from|via|to|ring|outline|fill|stroke|divide)-(?:red|emerald|amber|green|yellow)-\d{2,3}\b/;

/** The screens ship from here; a status colour is a call-site concern. */
const UI_ROOT = "ui/";

/**
 * A test is not shipped source, so it cannot colour anything. This exclusion is
 * ALSO how the guard avoids matching itself and the other ratchets: they have to
 * spell the forbidden utilities out in order to forbid them (see
 * `noAdHocControlClasses.test.ts`, which the focus-ring guard skips the same
 * way).
 */
const TEST_FILE = /\.test\.tsx?$/;

/**
 * Glob keys are relative to this file (`"./toast.ts"`, `"../ui/AssetGrid.tsx"`);
 * resolve them to paths relative to `src` without pulling in `node:path`.
 */
function toSourcePath(globKey: string): string {
  const resolved: string[] = [];
  for (const segment of `${SELF_DIR}/${globKey}`.split("/")) {
    if (segment === "..") resolved.pop();
    else if (segment && segment !== ".") resolved.push(segment);
  }
  return resolved.join("/");
}

/**
 * Every shipped (non-test) `.ts`/`.tsx` source under `src`, keyed by its
 * `src`-relative path. This file is excluded by the `TEST_FILE` rule alone - it
 * is a `*.test.ts` - so there is no second special case to drift.
 */
const SOURCES: Record<string, string> = {};
for (const [globKey, text] of Object.entries(RAW_SOURCES)) {
  const file = toSourcePath(globKey);
  if (file !== SELF && !TEST_FILE.test(file)) SOURCES[file] = text;
}

const FILES = Object.keys(SOURCES).sort();

/** Every `file:line: text` under `root` whose LINE matches `pattern`. */
function linesMatching(root: string, pattern: RegExp): string[] {
  const found: string[] = [];
  for (const file of FILES) {
    if (!file.startsWith(root)) continue;
    SOURCES[file].split("\n").forEach((line, index) => {
      if (pattern.test(line)) found.push(`${file}:${index + 1}: ${line.trim()}`);
    });
  }
  return found;
}

/** The detector, exposed so its own case can prove it has not rotted. */
function scanLine(line: string): string[] {
  return RAW_STATUS_UTILITY.test(line) ? [line] : [];
}

describe("no raw status colours", () => {
  it("keeps every status colour in src/ui on a token, not a Tailwind family", () => {
    const violations = linesMatching(UI_ROOT, RAW_STATUS_UTILITY);
    // A violation is printed with its `file:line` so the fix is a jump, not a
    // hunt. Baseline at 0a7dd9ab: 145 occurrences over 88 lines in 36 files.
    expect(violations).toEqual([]);
  });

  it("detects a violation in a synthetic source line (the regex cannot rot)", () => {
    // Without this case, a typo in the pattern would turn the rule above into a
    // permanent empty-list pass, which is the one failure mode a source scan
    // cannot report on itself.
    expect(scanLine('<span className="text-red-500">Failed</span>')).not.toEqual([]);
    expect(scanLine("className={`border-red-400 p-2`}")).not.toEqual([]);
    expect(scanLine('"bg-emerald-400"')).not.toEqual([]);
    // And the token spellings it should ACCEPT, so the pattern is not so broad
    // that the replacements themselves are caught:
    expect(scanLine('<span className="text-danger">Failed</span>')).toEqual([]);
    expect(scanLine('className="border-danger"')).toEqual([]);
    expect(scanLine('className="text-warning"')).toEqual([]);
    // A non-status family is not a status: low confidence is `neutral`, and the
    // old spelling was a zinc grey that this rule must leave alone.
    expect(scanLine('className="text-zinc-500"')).toEqual([]);
  });

  it("scans the real source tree (never passes on an empty file list)", () => {
    expect(FILES).toContain("ui/primitives/Badge.tsx");
    expect(FILES).toContain("ui/App.tsx");
    expect(FILES.length).toBeGreaterThan(30);
  });
});
