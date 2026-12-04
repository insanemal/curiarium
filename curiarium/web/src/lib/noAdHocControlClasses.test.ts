/**
 * Ticket-Mf-w2cp acceptance guard: the phase-2a form primitives are the only
 * place the control vocabulary is defined, so the ad-hoc class strings they
 * replaced may not come back.
 *
 * Rule 1 - the two retired strings. Before phase 2a, controls were built by
 * pasting one of two long Tailwind strings onto a raw `<input>`/`<select>`/
 * `<button>`. At the phase-1 base (`15f01751`) the field-and-button string had
 * 32 occurrences across 6 files and the small-button string 18 across 10 files.
 * Both now measure 0: `.field` and `.btn` live in `src/index.css`'s
 * `@layer components`, and `src/ui/primitives/` wraps them.
 *
 * Rule 2 - no primitive carries a private focus or disabled-look utility. The
 * primitives are the ONE place the shared vocabulary is defined, so their look
 * has to be the stylesheet's `@layer components` rules built from `--mv-*`
 * tokens. A disabled control is `surface-sunken` / `text-subtle` /
 * `not-allowed` and never an opacity trick (DESIGN-SYSTEM §6.1 and §8), and the
 * focus ring is the single global `:focus-visible` rule that
 * `noPrivateFocusRing.test.ts` guards.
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
const SELF = `${SELF_DIR}/noAdHocControlClasses.test.ts`;

/** The strings the primitives replaced; see the header for their history. */
const RETIRED_CLASSES = [
  "px-3 py-2 rounded-md border border-panel-strong bg-panel-strong",
  "text-xs px-2 py-1 rounded-md border border-panel-strong",
];

/**
 * Utilities a primitive must not spell itself: focus ring and disabled look.
 * This file may name them because `noPrivateFocusRing.test.ts` skips it as a
 * guard rather than shipped source.
 */
const FORBIDDEN_PRIMITIVE_TOKENS = ["disabled:opacity-", "outline-none", "focus-visible:", "focus:outline"];

/** Controls live here; the guard is about what the screens ship. */
const CONTROL_ROOT = "ui/";

/** Where the shared vocabulary is defined. */
const PRIMITIVES_ROOT = "ui/primitives/";

/** A test is not shipped source, so it is not a call site. */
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

/** Every shipped `.ts`/`.tsx` source under `src`, keyed by `src`-relative path. */
const SOURCES: Record<string, string> = {};
for (const [globKey, text] of Object.entries(RAW_SOURCES)) {
  const file = toSourcePath(globKey);
  if (file !== SELF && !TEST_FILE.test(file)) SOURCES[file] = text;
}

const FILES = Object.keys(SOURCES).sort();

function read(file: string): string {
  return SOURCES[file];
}

/** Every `file:line: text` under `root` whose line contains `token`. */
function linesWith(root: string, token: string): string[] {
  const found: string[] = [];
  for (const file of FILES) {
    if (!file.startsWith(root)) continue;
    read(file)
      .split("\n")
      .forEach((line, index) => {
        if (line.includes(token)) found.push(`${file}:${index + 1}: ${line.trim()}`);
      });
  }
  return found;
}

describe("no ad-hoc control classes", () => {
  it("never brings the retired field or small-button string back into src/ui", () => {
    const violations = RETIRED_CLASSES.flatMap(token => linesWith(CONTROL_ROOT, token));
    expect(violations).toEqual([]);
  });

  it("keeps the primitives free of private focus and disabled-look utilities", () => {
    const violations = FORBIDDEN_PRIMITIVE_TOKENS.flatMap(token => linesWith(PRIMITIVES_ROOT, token));
    expect(violations).toEqual([]);
  });

  it("scans the real source tree (never passes on an empty file list)", () => {
    expect(FILES).toContain("ui/primitives/Button.tsx");
    expect(FILES).toContain("ui/Login.tsx");
    expect(FILES.length).toBeGreaterThan(30);
  });
});
