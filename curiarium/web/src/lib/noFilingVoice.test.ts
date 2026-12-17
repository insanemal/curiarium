/**
 * Acceptance guard: placement copy says MOVE, never FILE.
 *
 * "File" as a placement verb is banned. The operator is moving a project under
 * the maker who made it; "filing" borrows the vocabulary of a cabinet, dates the
 * copy to an implementation nobody asked about, and is the one verb the product
 * does not use. The NOUN stays: a `file`/`files` is an object on disk, so
 * `File` in "All files", "Add files" and `fileCount` is ordinary English and is
 * not this guard's business.
 *
 * SCOPE: non-test `.ts`/`.tsx` under `src/ui` AND `src/lib/api`. The API half is
 * scanned because a docstring there is a promise about what the screen will say:
 * `OperationPlacement` said rows "would be filed under" their maker, and the
 * next caller writes the copy from that docstring. So unlike
 * `noImplementationVoice`, this guard reads comments and docstrings too - they
 * are the copy's source of truth, not an aside about it.
 * A new copy root - `src/components/`, say - would be UNSCANNED until it is added
 * here.
 *
 * NOT BANNED, stated so the allowlist does not have to grow:
 * - the noun `files`/`file` in a non-placement sense (`Add files`, `171 files`);
 * - `unfiled`, the library scope. "Unfiled" names where a row is NOT, a
 *   different concept from the act of placing it, and it is deliberately kept;
 * - the wire tokens `file-archive`/`kind: "file"`, which no screen says aloud.
 *
 * EXEMPTIONS is one table, `{ file, phrase, why }`, asserted STALE-PROOF: a line
 * that disappears fails its case, so the table cannot quietly become a permanent
 * allowlist of dead entries. It is EMPTY - the tree is at zero - and a case says
 * so rather than leaving a reader to assume it.
 *
 * Sources come from Vite's raw glob rather than `node:fs`: the app has no
 * `@types/node` and must not gain one (the same idiom as
 * `noImplementationVoice.test.ts` and `noRawStatusColor.test.ts`).
 */

import { describe, expect, it } from "vitest";

// Keys are relative to this test file, e.g. `"../ui/operations/OperationPanel.tsx"`.
const RAW_SOURCES = import.meta.glob("../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** This test lives in `src/lib`, and glob keys are relative to it. */
const SELF_DIR = "lib";
/** This test's own path, relative to `src`. */
const SELF = `${SELF_DIR}/noFilingVoice.test.ts`;

/** The two roots that ship copy (or the docstring the copy is written from). */
const UI_ROOT = "ui/";
const API_ROOT = "lib/api/";

/**
 * A test is not shipped source, so it cannot say anything to an operator. This
 * exclusion is ALSO how the guard avoids matching itself and its neighbours: the
 * ratchet has to spell the forbidden phrases out to forbid them, and
 * `noImplementationVoice`'s fixtures quote copy it is proving is gone.
 */
const TEST_FILE = /\.test\.tsx?$/;

/**
 * The banned placement phrases, each with the phrase the report prints. Every
 * entry is a whole placement sentence, not the word `file` alone: that is what
 * lets the noun and `unfiled` live in the same tree.
 */
const BANNED: readonly { phrase: string; pattern: RegExp }[] = [
  { phrase: "File projects", pattern: /\bfile projects\b/i },
  { phrase: "File this project", pattern: /\bfile this project\b/i },
  { phrase: "File into folders", pattern: /\bfile into folders\b/i },
  { phrase: "filed under", pattern: /\bfiled under\b/i },
  { phrase: "filed separately", pattern: /\bfiled separately\b/i },
  { phrase: "Filing cancelled", pattern: /\bfiling cancelled\b/i },
  { phrase: "Undo filing", pattern: /\bundo filing\b/i },
  { phrase: "projects to file", pattern: /\bprojects to file\b/i },
  { phrase: "to be filed", pattern: /\bto be filed\b/i },
  { phrase: "file the project", pattern: /\bfile the project\b/i },
  { phrase: "file it under", pattern: /\bfile it under\b/i },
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
 * Every shipped (non-test) `.ts`/`.tsx` source under the two copy roots, keyed
 * by its `src`-relative path.
 */
const SOURCES: Record<string, string> = {};
for (const [globKey, text] of Object.entries(RAW_SOURCES)) {
  const file = toSourcePath(globKey);
  if (file === SELF || TEST_FILE.test(file)) continue;
  if (!file.startsWith(UI_ROOT) && !file.startsWith(API_ROOT)) continue;
  SOURCES[file] = text;
}

const FILES = Object.keys(SOURCES).sort();

/** The banned phrases one line says, in table order. */
function phrasesIn(line: string): string[] {
  return BANNED.filter(({ pattern }) => pattern.test(line)).map(({ phrase }) => phrase);
}

/** The detector, exposed so its own case can prove it has not rotted. */
function scanLine(line: string): string[] {
  return phrasesIn(line);
}

/**
 * Every `file:line: "phrase": <the line>` whose placement verb is banned, so a
 * hit is a jump rather than a hunt. Comments are read on purpose (see SCOPE).
 */
function scanTree(): string[] {
  const exempt = new Set(EXEMPTIONS.map(entry => `${entry.file}\u0000${entry.phrase}`));
  const found: string[] = [];
  for (const file of FILES) {
    SOURCES[file].split("\n").forEach((line, index) => {
      for (const phrase of phrasesIn(line)) {
        if (exempt.has(`${file}\u0000${phrase}`)) continue;
        found.push(`${file}:${index + 1}: "${phrase}": ${line.trim()}`);
      }
    });
  }
  return found;
}

describe("no filing voice in placement copy", () => {
  it("says move/moved/under wherever it would have said file/filed", () => {
    // A hit is printed with its `file:line` and the line carrying it. Measured
    // before this pass: the placement chip, the dialog title, the project
    // button, the operation panel's words, the review caveat and two API
    // docstrings all said "file".
    expect(scanTree()).toEqual([]);
  });

  it("detects every banned phrase in a synthetic line (the detector cannot rot)", () => {
    // Without this case a typo in the table would turn the rule above into a
    // permanent empty-list pass, which is the one failure mode a source scan
    // cannot report on itself.
    expect(scanLine("<h2>File projects into folders</h2>")).toEqual(["File projects"]);
    expect(scanLine("File this project…")).toEqual(["File this project"]);
    expect(scanLine('return "File into folders";')).toEqual(["File into folders"]);
    expect(scanLine('"would be filed under the maker"')).toEqual(["filed under"]);
    expect(scanLine('"each row filed separately"')).toEqual(["filed separately"]);
    expect(scanLine('"Filing cancelled. Nothing moved."')).toEqual(["Filing cancelled"]);
    expect(scanLine('undoLabel: "Undo filing"')).toEqual(["Undo filing"]);
    expect(scanLine('"Projects to file"')).toEqual(["projects to file"]);
    expect(scanLine('"this project is to be filed"')).toEqual(["to be filed"]);
    expect(scanLine('"file the project under Arcane"')).toEqual(["file the project"]);
    expect(scanLine('"file it under Arcane"')).toEqual(["file it under"]);

    // And what it must leave alone: the noun, the library scope, and the wire
    // token. `unfiled` is not `filed under`, and `file projects` in a sentence
    // is not `File projects` as the verb phrase the chip speaks.
    expect(scanLine('"Add files"')).toEqual([]);
    expect(scanLine('"All files"')).toEqual([]);
    expect(scanLine('"171 files added"')).toEqual([]);
    expect(scanLine("const fileCount = rows.length;")).toEqual([]);
    expect(scanLine('label: "Files not in their project"')).toEqual([]);
    expect(scanLine("const scope = unfiled ? \"Unfiled\" : \"All files\";")).toEqual([]);
    expect(scanLine('action: "file-archive"')).toEqual([]);
    expect(scanLine('kind: "file"')).toEqual([]);
    expect(scanLine('"Move projects under their makers"')).toEqual([]);
  });

  it("scans the real source tree (never passes on an empty file list)", () => {
    expect(FILES).toContain("ui/operations/operationView.ts");
    expect(FILES).toContain("ui/operations/OperationPanel.tsx");
    expect(FILES).toContain("ui/projects/PlaceDialog.tsx");
    expect(FILES).toContain("lib/api/operations.ts");
    expect(FILES.length).toBeGreaterThan(30);
    // The API root is doing real work: it is most of the second half of the scan.
    expect(FILES.some(file => file.startsWith(API_ROOT))).toBe(true);
  });

  it("needs no exemptions: the scan is at zero over the whole tree", () => {
    expect(EXEMPTIONS).toEqual([]);
  });

  it("keeps every exemption alive, so the allowlist cannot rot", () => {
    for (const exemption of EXEMPTIONS) {
      const source = SOURCES[exemption.file];
      expect(source, `the exemption names ${exemption.file}`).toBeDefined();
      const hit = source
        .split("\n")
        .some(line => phrasesIn(line).includes(exemption.phrase));
      // A fixed line leaves a dead exemption; a stale one hides a live defect.
      expect(hit, `${exemption.file} no longer says "${exemption.phrase}"`).toBe(true);
    }
  });
});
