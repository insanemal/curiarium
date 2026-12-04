// Mf-93ie acceptance guard: the self-hosted IBM Plex faces the redesign asks for
// are both DECLARED in `index.css` and SHIPPED in `public/fonts/`. Read through
// Vite globs, never `node:fs`: the app has no `@types/node` and must not gain
// one, and a glob that matches nothing yields an empty map, so a deleted binary
// fails the comparison below instead of crashing the transform.
import { describe, expect, it } from "vitest";

import css from "../index.css?raw";

const FONTS = import.meta.glob("../../public/fonts/*.woff2", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;

const LICENCES = import.meta.glob("../../public/fonts/*.txt", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;

const LICENCE_TEXT = import.meta.glob("../../public/fonts/OFL.txt", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The five Latin-subset faces, by basename. The glob's keys must be exactly these. */
const FONT_FILES = [
  "ibm-plex-sans-latin-400-normal.woff2",
  "ibm-plex-sans-latin-500-normal.woff2",
  "ibm-plex-sans-latin-600-normal.woff2",
  "ibm-plex-mono-latin-400-normal.woff2",
  "ibm-plex-mono-latin-500-normal.woff2",
];

/** The families and weights the type scale uses: 400 body, 500 names/buttons, 600 headings. */
const EXPECTED_FAMILIES: Record<string, number[]> = {
  "IBM Plex Sans": [400, 500, 600],
  "IBM Plex Mono": [400, 500],
};

type FontFace = {
  family: string;
  weight: number;
  display: string;
  src: string;
};

/** Every `@font-face` rule of the sheet, parsed into the four properties the guard reads. */
function fontFaces(sheet: string): FontFace[] {
  return [...sheet.matchAll(/@font-face\s*{([^}]*)}/g)].map(match => {
    const body = match[1];
    const field = (property: string): string => {
      const found = new RegExp(`font-${property}\\s*:\\s*([^;]+)`).exec(body);
      return found ? found[1].trim().replace(/^["']|["']$/g, "") : "";
    };
    const src = /src\s*:\s*([^;]+)/.exec(body);
    return {
      family: field("family"),
      weight: Number(field("weight")),
      display: field("display"),
      src: src ? src[1].trim() : "",
    };
  });
}

const FACES = fontFaces(css);

describe("self-hosted IBM Plex", () => {
  it("ships exactly the five expected woff2 files", () => {
    const shipped = Object.keys(FONTS).sort();
    const expected = FONT_FILES.map(name => `../../public/fonts/${name}`).sort();

    expect(
      shipped,
      `public/fonts/ does not hold exactly ${FONT_FILES.join(", ")}: a binary was deleted, renamed or ` +
        `added. Restore it, or update FONT_FILES here and the @font-face src in src/index.css.`,
    ).toEqual(expected);
  });

  it("declares exactly five @font-face rules", () => {
    const declared = (css.match(/@font-face/g) ?? []).length;

    expect(declared, `index.css declares ${declared} @font-face rules; the five faces need one each`).toBe(5);
  });

  it("points every src at an absolute /fonts/ url", () => {
    for (const name of FONT_FILES) {
      expect(
        css,
        `index.css has no src for ${name}: declare src: url("/fonts/${name}") format("woff2")`,
      ).toContain(`url("/fonts/${name}") format("woff2")`);
    }

    // Comments are stripped first: the note above the rules quotes the broken
    // form as an example, and only real declarations matter here.
    const declarations = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(
      declarations,
      "index.css contains a relative url(\"fonts/...\"): a relative url resolves against src/ in Vite and " +
        "breaks the build, so every font url must start with a leading slash",
    ).not.toContain('url("fonts/');
  });

  it("declares IBM Plex Sans 400/500/600 and IBM Plex Mono 400/500, all with font-display: swap", () => {
    const declared = FACES.reduce<Record<string, number[]>>((families, face) => {
      const weights = families[face.family] ?? [];
      return { ...families, [face.family]: [...weights, face.weight].sort((a, b) => a - b) };
    }, {});

    expect(
      declared,
      "the @font-face families and weights differ from the type scale: IBM Plex Sans needs 400, 500 and 600, " +
        "IBM Plex Mono needs 400 and 500, and nothing else",
    ).toEqual(EXPECTED_FAMILIES);

    const blocking = FACES.filter(face => face.display !== "swap").map(face => `${face.family} ${face.weight}`);
    expect(blocking, `these faces do not declare font-display: swap, so they block the first paint: ${blocking}`).toEqual(
      [],
    );
  });

  it("ships the OFL licence with the binaries", () => {
    // OFL section 2 is why this is a test and not a note: redistributing the Font
    // Software requires the licence to travel with it, so a release without
    // OFL.txt is a licence violation, not a documentation gap.
    const shippedLicences = Object.keys(LICENCES).sort();

    expect(
      shippedLicences,
      "public/fonts/ holds no OFL.txt: the IBM Plex licence must ship beside the binaries it covers",
    ).toContain("../../public/fonts/OFL.txt");

    const licence = LICENCE_TEXT["../../public/fonts/OFL.txt"] ?? "";
    expect(
      licence,
      "public/fonts/OFL.txt does not name the SIL Open Font License - check the file was not replaced",
    ).toContain("SIL Open Font License");
    expect(
      licence,
      "public/fonts/OFL.txt does not credit IBM Corp, which owns the Reserved Font Name \"Plex\"",
    ).toContain("IBM Corp");
  });

  it("sets the base font on body", () => {
    expect(
      css,
      "index.css does not set `font: 13px/18px var(--mv-font-sans)` on body, so the UI falls back to the " +
        "OS default instead of the self-hosted face",
    ).toMatch(/font:\s*13px\/18px\s+var\(--mv-font-sans\)/);
  });
});
