/**
 * Ticket-Mf-urly acceptance guard: a modal is the `Dialog` primitive, not an
 * overlay string pasted at the call site.
 *
 * Before phase 2c, eleven non-test files under `src/ui/` hand-built the same
 * full-screen overlay: `fixed inset-0` plus a 70%-black wash plus a blur, each
 * one repeating the z-index, the centring and the padding. Eight of them carried
 * the identical string
 * `fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4`;
 * the other three had reordered it (`ProjectLanding.tsx:1204`,
 * `ProjectPickerDialog.tsx:179`, `project-editor/ImagePickerDialog.tsx:48`).
 * Each was its own Escape implementation and five of them trapped no Tab at all,
 * so a keyboard user could walk out of an `aria-modal` surface into the page
 * behind it.
 *
 * `ui/primitives/Dialog.tsx` is now the only overlay in the app: the scrim and
 * the card are `.scrim` / `.dialog` in `src/index.css` (built from `--mv-scrim`,
 * `--mv-surface-2`, `--mv-shadow-pop` and no `backdrop-filter` at all), and
 * Escape and Tab are one implementation. The count is 0 and it must stay 0.
 *
 * SCOPE, stated so nobody assumes more than it checks:
 *
 * - The scan covers `.ts`/`.tsx` non-test sources under `src/ui` only. It does
 *   NOT read `src/index.css`, which is where the one scrim now lives (a CSS
 *   source scan is a different guard), and it says nothing about markup outside
 *   `src/ui`.
 * - It does not ban `bg-black/`: `LightBurnPreview.tsx` legitimately paints a
 *   `bg-black/60` badge, and a black chip is not a scrim.
 * - It does not ban `backdrop-blur`: `Login.tsx` has one on a card, which is a
 *   material, not a dialog.
 * - It cannot see a differently spelled overlay (`absolute inset-0`,
 *   `<dialog>.showModal()`, a CSS-module class). The `Dialog` primitive is the
 *   rule; this file is the ratchet on its one obvious violation.
 *
 * Sources come from Vite's raw glob rather than `node:fs`: the app has no
 * `@types/node` and must not gain one (same idiom as `noNativeDialogs.test.ts`).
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
const SELF = `${SELF_DIR}/noRawOverlay.test.ts`;

/**
 * The two utilities that only ever spelled "a full-screen fixed overlay" here.
 * The exact overlay class string is not the rule, because three of the eleven
 * sites reordered its tokens; the pair that cannot be reordered away is.
 */
const RAW_OVERLAY = /\bfixed\s+inset-0\b/;

/** The screens ship from here; an overlay is a primitive's concern. */
const UI_ROOT = "ui/";

/** A test is not shipped source, so it cannot paint anything. */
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

/** Every shipped (non-test) `.ts`/`.tsx` source under `src`, keyed by its path. */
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
  return RAW_OVERLAY.test(line) ? [line] : [];
}

describe("no raw modal overlay", () => {
  it("keeps every overlay in src/ui on the Dialog primitive", () => {
    const violations = linesMatching(UI_ROOT, RAW_OVERLAY);
    // A violation is printed with its `file:line` so the fix is a jump, not a
    // hunt. Baseline at 7156544f: 11 occurrences over 11 files. Now: 0.
    expect(violations).toEqual([]);
  });

  it("detects a violation in a synthetic source line (the regex cannot rot)", () => {
    // Without this case a typo in the pattern would turn the rule above into a
    // permanent empty-list pass, which is the one failure mode a source scan
    // cannot report on itself.
    expect(
      scanLine('<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" />'),
    ).not.toEqual([]);
    expect(
      scanLine('<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm" />'),
    ).not.toEqual([]);
    // And the shapes it must ACCEPT, so the pattern is not so broad that the
    // replacement itself is caught or a legitimate fixed element is refused.
    expect(scanLine('<div className="scrim" />')).toEqual([]);
    expect(scanLine('<div className="fixed bottom-4 right-4 z-50" />')).toEqual([]);
    expect(scanLine('className="bg-black/60"')).toEqual([]);
    expect(scanLine('className="backdrop-blur-sm"')).toEqual([]);
  });

  it("scans the real source tree (never passes on an empty file list)", () => {
    expect(FILES).toContain("ui/primitives/Dialog.tsx");
    expect(FILES).toContain("ui/ConfirmDialog.tsx");
    expect(FILES.length).toBeGreaterThan(30);
  });
});
