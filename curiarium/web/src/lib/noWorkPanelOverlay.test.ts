/**
 * Ticket-Mf-ciwr acceptance guard (AC-8): the shell's work chip must never grow
 * a disclosure back. The owner reported the chip as counter-intuitive because
 * clicking it opened a non-modal `fixed` panel whose first row was the link to
 * `/review/operations` - two clicks and a dismissal to reach the queue the chip
 * is supposed to be the door to. The chip is a `Link` now, and neither the
 * panel, its id, its wrapper, its door class nor its finished-work marker has
 * any business coming back.
 *
 * Still a source scan rather than only a DOM assertion: a component-level test
 * can only prove that THIS render opens no panel, while this one proves no file
 * in `src` mentions the retired names at all - and the stylesheet half proves
 * the CSS went with the markup, because the glob cannot see `.css`.
 *
 * Sources come from Vite's raw glob rather than `node:fs`: the app has no
 * `@types/node` and must not gain one, so the glob keeps this file typechecked
 * by the `vite/client` types already configured.
 */

import { describe, expect, it } from "vitest";

import indexCss from "../index.css?raw";

// Keys are relative to this test file, e.g. `"../ui/AssetGrid.tsx"`.
const RAW_SOURCES = import.meta.glob("../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** This test lives in `src/lib`, and glob keys are relative to it. */
const SELF_DIR = "lib";
/** This test's own path, relative to `src`. */
const SELF = `${SELF_DIR}/noWorkPanelOverlay.test.ts`;

/**
 * The retired names, exactly as they were spelled while the panel existed. The
 * chip's own classes are deliberately NOT here: `.work-chip`, `.status-bar-work`
 * and `showsActiveWork` live on, and the chip's anchor wears them unchanged.
 */
const RETIRED = [
  "active-work-panel",
  "ACTIVE_WORK_PANEL_ID",
  "work-panel-link",
  "work-cluster",
  "data-work-finished",
] as const;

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

/** Every production `.ts`/`.tsx` source under `src` except this test, keyed by
 *  `src`-relative path.
 *
 *  Test files are excluded from the source scan for one reason: the assertions
 *  that prove the panel is GONE have to be able to name the selector they assert
 *  is null (`querySelector("#active-work-panel, .active-work-panel")`). Naming it
 *  in a must-be-null assertion is the opposite of reintroducing it, and obscuring
 *  the literal (`"#" + "active-work-panel"`) would make those assertions
 *  unreadable without broadening this guard at all. Every production module is
 *  still scanned, and the stylesheet below is scanned whole. */
function toScanUnit(globKey: string): string | null {
  const file = toSourcePath(globKey);
  if (file === SELF) return null;
  if (/\.test\.tsx?$/.test(file)) return null;
  return file;
}

const SOURCES: Record<string, string> = {};
for (const [globKey, text] of Object.entries(RAW_SOURCES)) {
  const file = toScanUnit(globKey);
  if (file !== null) SOURCES[file] = text;
}

const FILES = Object.keys(SOURCES).sort();

function read(file: string): string {
  return SOURCES[file];
}

describe("no work panel overlay", () => {
  it("names none of the retired panel in any source file", () => {
    const violations: string[] = [];
    for (const file of FILES) {
      read(file)
        .split("\n")
        .forEach((line, index) => {
          if (RETIRED.some(retired => line.includes(retired))) {
            violations.push(`${file}:${index + 1}: ${line.trim()}`);
          }
        });
    }

    expect(violations).toEqual([]);
  });

  it("names none of the retired panel in the stylesheet", () => {
    // The source glob above only matches `.ts`/`.tsx`, so the CSS half of the
    // deletion needs its own read: a panel rule left behind is dead weight the
    // component scan cannot see.
    for (const gone of RETIRED) {
      expect(indexCss).not.toContain(gone);
    }

    // Vacuity guard: the chip and its wrapper are what SURVIVE, so a deleted or
    // renamed sheet cannot make the `not.toContain`s above pass for free.
    expect(indexCss).toContain(".work-chip");
    expect(indexCss).toContain(".status-bar-work");
  });

  it("keeps the menu's entry animation, whose sole consumer is `.menu`", () => {
    // `@keyframes menu-in` and `--mv-menu-enter-y` stay: the account panel and
    // the card kebab still animate with them, and the work panel was the only
    // other consumer.
    expect(indexCss).toContain("menu-in");
    expect(indexCss).toContain("--mv-menu-enter-y");
    expect(indexCss).toContain(".menu[data-side=\"above\"]");
  });

  it("scans the real source tree (never passes on an empty file list)", () => {
    expect(FILES).toContain("ui/ActiveWorkChip.tsx");
    expect(FILES).toContain("ui/StatusBar.tsx");
    expect(FILES.length).toBeGreaterThan(30);
  });
});
