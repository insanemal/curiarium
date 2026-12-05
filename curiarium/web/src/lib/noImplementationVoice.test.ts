/**
 * Ticket-Mf-hvud acceptance guard: user-visible copy says what the operator
 * SEES and can DO, never how the client does it.
 *
 * The phase-4a copy pass replaced strings like "zip only - extract the archive
 * in place, then the scan registers it", "No walk currently running" and
 * "Detected by engine:one-project (one-project)" with the operator's own words -
 * "Extract first", "No import is running", "Low confidence" (rule in the
 * tooltip). A mechanism word that survives in a label is the defect this guard
 * exists to catch: it tells the reader about a `walk` they cannot see instead of
 * the import they asked for, and it dates the copy to the current
 * implementation, so the next refactor renames a screen.
 *
 * SCOPE, stated so nobody assumes more than it checks: the scan covers non-test
 * `.ts`/`.tsx` under `src/ui` only, and only USER-VISIBLE COPY - a quoted string
 * (`"…"`, `'…'`, `` `…` ``), which is where JSX text, `title`, `aria-label` and
 * placeholder copy all live, or JSX text between a tag's `>` and the next `<`.
 * Code comments and identifiers are NOT copy. That distinction is the whole
 * design: the tree legitimately holds `walkChildren`, `walked.current` and
 * well over a hundred comments that call the mount import a "walk" while
 * explaining it, and banning the word outright would be a permanently red
 * ratchet or a lying allowlist. So `stripComments` removes both comment shapes
 * first, and `copyRegions` extracts the two copy shapes from what is left.
 *
 * Known survive-by-construction, none of them a live user-visible string:
 * - `engine:` is still the WIRE CONTRACT at `src/lib/api/bundles.ts:103,182`
 *   (`detector`/`rule` are always `engine:<shape>`). That file is under
 *   `src/lib`, so it is outside this scan's root by construction - the scanner
 *   never reads it, and the token keeps working because only the client's
 *   rendering of it moved into a `title`.
 * - Fixtures like `detector: "engine:one-project"` and `op: "walk"` are test
 *   data, and every `*.test.ts(x)` is excluded by `TEST_FILE`.
 * - `this folder's folder` does not exist anywhere in the tree.
 * - `reverse read` survives only in a comment at
 *   `ui/asset-page/AssetFacts.tsx:93`. A comment is not copy (see SCOPE), and
 *   that file is also outside this ticket's touch-set.
 *
 * EXEMPTIONS: one table, `{ file, phrase, why }`, asserted to be STALE-PROOF -
 * a case below fails if an exempted line disappears, so the table cannot
 * silently grow into a permanent allowlist of dead entries. It is EMPTY as of
 * phase 4a, and a case asserts that: its one entry was
 * `ui/review/ScanStorageAction.tsx` printing `Walked: <scope>`, which now reads
 * `Checked: <scope>`. The mechanism stays so the next unavoidable survivor is
 * documented with a reason instead of being allowed silently.
 *
 * Sources come from Vite's raw glob rather than `node:fs`: the app has no
 * `@types/node` and must not gain one (the same idiom as
 * `noRawStatusColor.test.ts`, `noNativeDialogs.test.ts`).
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
const SELF = `${SELF_DIR}/noImplementationVoice.test.ts`;

/** The screens ship from here; a mechanism word is a call-site concern. */
const UI_ROOT = "ui/";

/**
 * A test is not shipped source, so it cannot say anything to an operator. This
 * exclusion is ALSO how the guard avoids matching itself and its neighbours:
 * the ratchet has to spell the forbidden phrases out to forbid them.
 */
const TEST_FILE = /\.test\.tsx?$/;

/**
 * The banned phrases, each with the phrase the report prints. `walk` is the one
 * word whose INFLECTIONS all count - `walks`, `walked`, `walking` are the same
 * mechanism in the operator's face.
 */
const BANNED: readonly { phrase: string; pattern: RegExp }[] = [
  { phrase: "engine:", pattern: /engine:/i },
  { phrase: "registers it", pattern: /\bregisters it\b/i },
  { phrase: "reverse read", pattern: /\breverse read\b/i },
  { phrase: "Detected by engine", pattern: /\bDetected by engine\b/i },
  { phrase: "this folder's folder", pattern: /this folder's folder/i },
  {
    phrase: "Administrator access is enforced by the API",
    pattern: /Administrator access is enforced by the API/i,
  },
  { phrase: "walk", pattern: /\bwalk(?:s|ed|ing)?\b/i },
];

/**
 * Copy whose fix belongs to a file outside this ticket's touch-set. Asserted to
 * still exist, so an exemption that has since been fixed fails rather than
 * quietly widening the allowlist.
 */
export const EXEMPTIONS: readonly { file: string; phrase: string; why: string }[] = [];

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

/**
 * Both comment shapes removed, newlines kept so line numbers still point at the
 * real file. Quote-aware, because a URL inside a string is not a line comment
 * and a comment close inside a string does not close a block; an apostrophe in
 * JSX text (aren't) ends at the line's end - a single- or double-quoted string
 * cannot span a newline - so JSX text is not mistaken for a string that never
 * closes.
 */
function stripComments(text: string): string {
  let out = "";
  let index = 0;
  let inBlock = false;
  let inLine = false;
  let quote: string | null = null;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (inBlock) {
      if (char === "*" && next === "/") {
        inBlock = false;
        index += 2;
        continue;
      }
      if (char === "\n") out += "\n";
      index += 1;
      continue;
    }
    if (inLine) {
      if (char === "\n") {
        inLine = false;
        out += "\n";
      }
      index += 1;
      continue;
    }
    if (quote !== null) {
      out += char;
      if (char === "\\") {
        out += next ?? "";
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      else if (char === "\n" && quote !== "`") quote = null;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      inBlock = true;
      index += 2;
      continue;
    }
    if (char === "/" && next === "/") {
      inLine = true;
      index += 2;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    out += char;
    index += 1;
  }
  return out;
}

type CopyRegion = { text: string; at: number };

/** Quoted strings, which is where attribute copy (`title`, `aria-label`) lives. */
const QUOTED = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;
/** JSX text: what sits between a tag's `>` and the next `<`. */
const JSX_TEXT = />([^<>{}]+)</g;
/**
 * Code punctuation no sentence carries. A `>`…`<` span holding one is a generic
 * or a comparison, not JSX text: `useState<number | null>(null);` puts `(null);`
 * between the type parameter's `>` and the next `<`, and that is code.
 */
const NOT_PROSE = /[;=|[\]]/;

/** Every copy context in already-comment-stripped code, with its offset. */
function copyRegions(code: string): CopyRegion[] {
  const regions: CopyRegion[] = [];
  for (const match of code.matchAll(QUOTED)) {
    regions.push({ text: match[0], at: match.index ?? 0 });
  }
  for (const match of code.matchAll(JSX_TEXT)) {
    if (NOT_PROSE.test(match[1])) continue;
    regions.push({ text: match[1], at: (match.index ?? 0) + 1 });
  }
  return regions;
}

/** The banned phrases a piece of already-comment-stripped code says. */
function phrasesIn(code: string): string[] {
  const found = new Set<string>();
  for (const region of copyRegions(code)) {
    for (const { phrase, pattern } of BANNED) {
      if (pattern.test(region.text)) found.add(phrase);
    }
  }
  return [...found].sort();
}

/** The detector, exposed so its own case can prove it has not rotted. */
function scanLine(line: string): string[] {
  return phrasesIn(stripComments(line));
}

/** Which line of the original file an offset in the stripped text sits on. */
function lineAt(code: string, at: number): number {
  return code.slice(0, at).split("\n").length;
}

/** Every `file:line: "phrase" in <copy>` whose copy is not exempted. */
function scanTree(): string[] {
  const exempt = new Set(EXEMPTIONS.map(entry => `${entry.file}\u0000${entry.phrase}`));
  const found: string[] = [];
  for (const file of FILES) {
    if (!file.startsWith(UI_ROOT)) continue;
    const code = stripComments(SOURCES[file]);
    for (const region of copyRegions(code)) {
      for (const { phrase, pattern } of BANNED) {
        if (!pattern.test(region.text)) continue;
        if (exempt.has(`${file}\u0000${phrase}`)) continue;
        const said = region.text.trim().replace(/\s+/g, " ");
        found.push(`${file}:${lineAt(code, region.at)}: "${phrase}" in ${said}`);
      }
    }
  }
  return found;
}

describe("no implementation voice in user-visible copy", () => {
  it("keeps every string an operator can read on their words, not the client's", () => {
    // A hit is printed with its `file:line` and the copy that carries it, so the
    // fix is a jump, not a hunt. Measured before phase 4a: 22 copy contexts over
    // 9 files said `walk`/`registers it`/`Detected by engine`.
    expect(scanTree()).toEqual([]);
  });

  it("detects a banned phrase in a synthetic line (the detector cannot rot)", () => {
    // Quoted strings, one per banned phrase. Without this case a typo in the
    // extraction would turn the rule above into a permanent empty-list pass,
    // which is the one failure mode a source scan cannot report on itself.
    expect(scanLine('"zip only - then the scan registers it"')).toEqual(["registers it"]);
    expect(scanLine('const a = "a reverse read of the project";')).toEqual(["reverse read"]);
    expect(scanLine('title="Detected by engine:one-project"')).toEqual([
      "Detected by engine",
      "engine:",
    ]);
    expect(scanLine('rule: "engine:one-project"')).toEqual(["engine:"]);
    expect(scanLine('"files in this folder\'s folder"')).toEqual(["this folder's folder"]);
    expect(
      scanLine('"Every recorded action, newest first. Administrator access is enforced by the API, not by this page."'),
    ).toEqual(["Administrator access is enforced by the API"]);
    for (const word of ["walk", "walks", "walked", "walking"]) {
      expect(scanLine(`"No ${word} currently running"`)).toEqual(["walk"]);
    }

    // JSX text is the other copy shape, including a tag attribute on the same
    // line and the badge the phase-4a pass rewrote.
    expect(scanLine("<p>The walk stopped early.</p>")).toEqual(["walk"]);
    expect(scanLine('<Badge title="Detected by engine:one-project">Low confidence</Badge>')).toEqual([
      "Detected by engine",
      "engine:",
    ]);

    // And what it must leave alone. A comment is not copy...
    expect(scanLine("// the walk stopped at the report limit")).toEqual([]);
    expect(scanLine("/* the mounted folder is walked, then registered */")).toEqual([]);
    expect(scanLine(" * the walk stopped at the report limit")).toEqual([]);
    // ...an identifier is not copy...
    expect(scanLine("const walked = React.useRef(false);")).toEqual([]);
    expect(scanLine("if (walked.current) return;")).toEqual([]);
    expect(scanLine("walkChildren(node);")).toEqual([]);
    expect(scanLine("const walking = status !== null && status.running;")).toEqual([]);
    expect(scanLine("const walked = React.useRef<boolean>(false);")).toEqual([]);
    expect(scanLine("const [walked, setWalked] = React.useState<number | null>(null);")).toEqual([]);
    // ...and neither is the audit sentence the copy table settles on, nor the
    // words the replacements use.
    expect(scanLine('"Every recorded action, newest first."')).toEqual([]);
    expect(scanLine('"No mounted import has run yet."')).toEqual([]);
    expect(scanLine('"The last scan checked one folder, so files outside it were not checked."')).toEqual([]);
    expect(scanLine('"Import the mounted folder"')).toEqual([]);
  });

  it("strips a multi-line block comment, so prose ABOUT the copy is not the copy", () => {
    // The file-level scanner is why this works: `walk` sits on a middle line of a
    // block comment, where a line-first stripper would leave it in the text.
    const code = stripComments(
      ['/**', ' * Why the panel owes one sentence: a walk writes its totals late.', ' */', 'const x = 1;'].join(
        "\n",
      ),
    );
    expect(code).not.toContain("walk");
    expect(code).toContain("const x = 1;");
    // Line numbers survive the strip, so a reported `file:line` is the real one.
    expect(lineAt(stripComments("a\n/* b\nc */\nd"), 0)).toBe(1);
  });

  it("scans the real source tree (never passes on an empty file list)", () => {
    expect(FILES).toContain("ui/review/MountImportPanel.tsx");
    expect(FILES).toContain("ui/review/bundleRows.ts");
    expect(FILES).toContain("ui/operations/operationView.ts");
    expect(FILES.length).toBeGreaterThan(30);
    // The glob it read is `src/**`, and only `src/ui` is copy: files outside it
    // are in the same list, so the root filter above is doing real work.
    expect(FILES.some(file => !file.startsWith(UI_ROOT))).toBe(true);
  });

  it("needs no exemptions: the scan is at zero over the whole tree", () => {
    // The strongest form of the rule above. An exemption is a KNOWN live defect
    // with an owner; zero means there is nothing a reader of this file has to
    // scroll past to believe the result.
    expect(EXEMPTIONS).toEqual([]);
  });

  it("keeps every exemption alive, so the allowlist cannot rot", () => {
    for (const exemption of EXEMPTIONS) {
      const source = SOURCES[exemption.file];
      expect(source, `the exemption names ${exemption.file}`).toBeDefined();
      const hit = copyRegions(stripComments(source)).some(region =>
        BANNED.some(
          ({ phrase, pattern }) => phrase === exemption.phrase && pattern.test(region.text),
        ),
      );
      // A fixed line leaves a dead exemption; a stale one hides a live defect.
      expect(hit, `${exemption.file} no longer says "${exemption.phrase}"`).toBe(true);
    }
  });
});
