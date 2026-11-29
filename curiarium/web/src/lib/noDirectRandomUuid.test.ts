/**
 * Ticket-Mf-9vc3 acceptance guard: `crypto.randomUUID` is secure-context-only,
 * so on a LAN deployment served over plain http it is `undefined` - and a bare
 * call threw, which took the Review view, the adopt panel and every submit
 * button with it. `lib/uuid`'s `newIdempotencyKey` is the one place allowed to
 * reach for it; every other module imports that instead.
 *
 * Still a source scan rather than only a lint rule, in the idiom of
 * `noNativeDialogs.test.ts`: it reports every offending `file:line` at once,
 * and it pins the allowlist so a second door cannot open quietly. Sources come
 * from Vite's raw glob rather than `node:fs`: the app has no `@types/node` and
 * must not gain one.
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
const SELF = `${SELF_DIR}/noDirectRandomUuid.test.ts`;
const RANDOM_UUID_CALL = /\bcrypto\s*\.\s*randomUUID\b/;
const TEST_FILE = /\.test\.tsx?$/;

/** The only file allowed to call `crypto.randomUUID`: the fallback's own module. */
const ALLOWLIST = ["lib/uuid.ts"];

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

/** Every `.ts`/`.tsx` source under `src` except this test, keyed by `src`-relative path. */
const SOURCES: Record<string, string> = {};
for (const [globKey, text] of Object.entries(RAW_SOURCES)) {
  const file = toSourcePath(globKey);
  if (file !== SELF) SOURCES[file] = text;
}

const FILES = Object.keys(SOURCES).sort();

function read(file: string): string {
  return SOURCES[file];
}

/** A doc comment naming the API is not a call site. */
function isCommentLine(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.startsWith("//") || trimmed.startsWith("/*") || trimmed.startsWith("*");
}

describe("no direct crypto.randomUUID", () => {
  it("only lib/uuid.ts calls it; every other module imports newIdempotencyKey", () => {
    const violations: string[] = [];
    for (const file of FILES) {
      if (TEST_FILE.test(file) || ALLOWLIST.includes(file)) continue;
      read(file)
        .split("\n")
        .forEach((line, index) => {
          if (isCommentLine(line)) return;
          if (RANDOM_UUID_CALL.test(line)) violations.push(`${file}:${index + 1}: ${line.trim()}`);
        });
    }

    expect(
      violations,
      "Mf-9vc3: crypto.randomUUID is secure-context-only and is undefined on a plain-http LAN origin, where the call throws. Import newIdempotencyKey from lib/uuid instead.",
    ).toEqual([]);
  });

  it("keeps the one implementation single-sourced in lib/uuid.ts", () => {
    expect(ALLOWLIST).toContain("lib/uuid.ts");
    // The allowlist must name the file that really holds the call: an allowlist
    // entry for a module that no longer calls it would mask the next one.
    expect(RANDOM_UUID_CALL.test(read("lib/uuid.ts"))).toBe(true);
    expect(ALLOWLIST).toHaveLength(1);
  });

  it("scans the real source tree (never passes on an empty file list)", () => {
    expect(FILES).toContain("lib/uuid.ts");
    expect(FILES).toContain("ui/operations/useOperationRun.ts");
    expect(FILES.length).toBeGreaterThan(30);
  });
});
