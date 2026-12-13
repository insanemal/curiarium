import { describe, expect, it } from "vitest";

// The vocabulary pins used to parse the API's Python sources through a raw
// `import.meta.glob` and skip themselves when the repo tree was not visible - so
// they did not run in-container, exactly where the full gate runs. Since Mf-4yp4
// the vocabulary is rendered into `../generated/extensionTable.ts` by
// `curiarium/scripts/gen_extension_table.py`, so these pins read the generated
// module unconditionally on both host and image. That is the fix, not a loss: the
// value pins still run, and nothing here touches `node:fs`.
import { EXTENSION_ROWS, type ExtensionRow } from "../generated/extensionTable";
import {
  COVER_PREVIEW_EXTS,
  IMPORTABLE_SUFFIXES,
  IMAGE_MIME_BY_SUFFIX,
  MEMBER_IMAGE_EXTS as VOCABULARY_IMAGE_EXTS,
  MEMBER_MODEL_EXTS as VOCABULARY_MODEL_EXTS,
  MODEL_MIME_BY_SUFFIX,
  TEXT_SUFFIXES as VOCABULARY_TEXT_SUFFIXES,
  VIEWER_EXTS,
  dotless,
} from "./extensionTable";

import {
  DOCUMENT_EXTS,
  MEMBER_IMAGE_EXTS,
  MEMBER_MODEL_EXTS,
  classifyMemberRole,
  extOf,
  is3mfAsset,
  isDocumentAsset,
  isImageAsset,
  isModelAsset,
  typeLabelFor,
  type MemberRole,
} from "./assetKinds";
import { formatDate } from "./format";

/** Every row's suffix matching `predicate`, in the generated (suffix-sorted) order. */
function rowsWhere(predicate: (row: ExtensionRow) => boolean): string[] {
  return EXTENSION_ROWS.filter(predicate).map(row => row.suffix);
}

/** Dot-prefix a dotless list, so it compares against the generated rows. */
function dotted(suffixes: Iterable<string>): string[] {
  return Array.from(suffixes, suffix => `.${suffix}`);
}

/** The importable rows in the vocabulary's wire-rank order. */
function importableInWireRankOrder(): string[] {
  return EXTENSION_ROWS.filter(row => row.importable)
    .sort((a, b) => (a.wireRank ?? Infinity) - (b.wireRank ?? Infinity))
    .map(row => row.suffix);
}

describe("extOf", () => {
  it("extracts the lowercase extension", () => {
    expect(extOf("photo.JPG")).toBe("jpg");
    expect(extOf("archive.tar.gz")).toBe("gz");
    expect(extOf("model.StL")).toBe("stl");
  });

  it("returns an empty string for dotless, trailing-dot and dotfile names", () => {
    expect(extOf("README")).toBe("");
    expect(extOf("backup.")).toBe("");
    expect(extOf(".gitignore")).toBe("");
  });
});

describe("isImageAsset", () => {
  it("detects browser-renderable image extensions, case-insensitively", () => {
    for (const filename of [
      "a.png",
      "b.jpg",
      "c.jpeg",
      "d.webp",
      "e.gif",
      "f.avif",
      "g.bmp",
      "H.PNG",
    ]) {
      expect(isImageAsset({ filename, mime: "" })).toBe(true);
    }
  });

  it("falls back to the mime type for dotless filenames", () => {
    expect(isImageAsset({ filename: "README", mime: "image/png" })).toBe(true);
    expect(isImageAsset({ filename: "README", mime: "" })).toBe(false);
  });

  it("rejects models and documents", () => {
    expect(isImageAsset({ filename: "benchy.stl", mime: "model/stl" })).toBe(false);
    expect(isImageAsset({ filename: "doc.pdf", mime: "application/pdf" })).toBe(false);
  });
});

describe("is3mfAsset", () => {
  it("detects 3MF by extension, case-insensitively", () => {
    expect(is3mfAsset({ filename: "benchy.3mf", mime: "" })).toBe(true);
    expect(is3mfAsset({ filename: "BENCHY.3MF", mime: "" })).toBe(true);
    expect(is3mfAsset({ filename: "benchy.stl", mime: "" })).toBe(false);
  });

  it("detects 3MF by mime when the filename is dotless", () => {
    expect(
      is3mfAsset({
        filename: "benchy",
        mime: "application/vnd.ms-package.3dmanufacturing-3dmodel+xml",
      }),
    ).toBe(true);
  });
});

describe("isModelAsset", () => {
  it("matches the slicer-openable extensions, case-insensitively", () => {
    for (const filename of ["a.stl", "b.3mf", "c.step", "d.stp", "e.obj", "F.STL"]) {
      expect(isModelAsset({ filename, mime: "" })).toBe(true);
    }
  });

  it("rejects images, documents and dotless names", () => {
    expect(isModelAsset({ filename: "a.png", mime: "image/png" })).toBe(false);
    expect(isModelAsset({ filename: "doc.pdf", mime: "application/pdf" })).toBe(false);
    expect(isModelAsset({ filename: "README", mime: "" })).toBe(false);
  });

  it("does not claim a role-model suffix the 3D viewer cannot load", () => {
    // `.3dm`, `.ctb`, `.sl1` and the rest are member models, not viewer formats.
    for (const filename of ["scene.3dm", "print.ctb", "resin.sl1", "part.scad"]) {
      expect(isModelAsset({ filename, mime: "" })).toBe(false);
    }
  });
});

describe("isDocumentAsset", () => {
  it("is true for the TEXT-role extensions, case-insensitively", () => {
    for (const filename of [
      "manual.pdf",
      "NOTES.TXT",
      "readme.md",
      "page.html",
      "page.htm",
      "doc.rtf",
    ]) {
      expect(isDocumentAsset({ filename, mime: "" })).toBe(true);
    }
    // `.pdf` is served as `application/pdf`; the extension alone decides.
    expect(isDocumentAsset({ filename: "manual.pdf", mime: "application/pdf" })).toBe(true);
  });

  it("is false for models, images, archives, backups and dotless names", () => {
    for (const filename of ["benchy.stl", "photo.jpg", "part.stlbak", "archive.zip", "README"]) {
      expect(isDocumentAsset({ filename, mime: "" })).toBe(false);
    }
  });
});

// The derivation pin: every web projection must be built from the generated
// rows, never restated. A stale hand-written set fails here on host and image.
describe("extension vocabulary derivation", () => {
  it("derives the member role tables from the generated rows", () => {
    expect(new Set(dotted(VOCABULARY_MODEL_EXTS))).toEqual(
      new Set(rowsWhere(row => row.role === "model")),
    );
    expect(new Set(dotted(VOCABULARY_IMAGE_EXTS))).toEqual(
      new Set(rowsWhere(row => row.role === "image")),
    );
    expect(new Set(dotted(VOCABULARY_TEXT_SUFFIXES))).toEqual(
      new Set(rowsWhere(row => row.role === "text")),
    );
  });

  it("derives the capability sets from the generated flags", () => {
    expect(new Set(VIEWER_EXTS)).toEqual(new Set(rowsWhere(row => row.viewer)));
    expect(new Set(COVER_PREVIEW_EXTS)).toEqual(new Set(rowsWhere(row => row.coverPreview)));
  });

  it("derives the importable list in the vocabulary's wire-rank order", () => {
    expect(IMPORTABLE_SUFFIXES).toEqual(importableInWireRankOrder());
  });

  it("derives the two mime records from the generated rows", () => {
    const modelMimes = Object.fromEntries(
      EXTENSION_ROWS.filter(row => row.mediaType?.startsWith("model/")).map(row => [
        row.suffix,
        row.mediaType,
      ]),
    );
    const imageMimes = Object.fromEntries(
      EXTENSION_ROWS.filter(row => row.role === "image" && row.mediaType).map(row => [
        row.suffix,
        row.mediaType,
      ]),
    );
    expect(MODEL_MIME_BY_SUFFIX).toEqual(modelMimes);
    expect(IMAGE_MIME_BY_SUFFIX).toEqual(imageMimes);
  });

  it("feeds the assetKinds tables from the same derivation", () => {
    expect(new Set(dotted(MEMBER_MODEL_EXTS))).toEqual(new Set(dotted(VOCABULARY_MODEL_EXTS)));
    expect(new Set(dotted(MEMBER_IMAGE_EXTS))).toEqual(new Set(dotted(VOCABULARY_IMAGE_EXTS)));
    expect(new Set(dotted(DOCUMENT_EXTS))).toEqual(new Set(dotted(VOCABULARY_TEXT_SUFFIXES)));
    expect(new Set(dotless(VIEWER_EXTS))).toEqual(
      new Set(rowsWhere(row => row.viewer).map(suffix => suffix.replace(/^\./, ""))),
    );
  });
});

// The vocabulary itself, pinned by literal value. These are the numbers the
// ticket is about; a row added, removed or re-flagged fails here.
describe("extension vocabulary values", () => {
  it("holds the fifteen model suffixes", () => {
    expect(rowsWhere(row => row.role === "model")).toEqual([
      ".3dm",
      ".3mf",
      ".ctb",
      ".lbrn",
      ".lbrn2",
      ".lys",
      ".obj",
      ".pwma",
      ".pwmx",
      ".scad",
      ".sl1",
      ".sl1s",
      ".step",
      ".stl",
      ".stp",
    ]);
  });

  it("holds the nine image suffixes", () => {
    expect(rowsWhere(row => row.role === "image")).toEqual([
      ".bmp",
      ".gif",
      ".jpeg",
      ".jpg",
      ".png",
      ".svg",
      ".tif",
      ".tiff",
      ".webp",
    ]);
  });

  it("holds the five viewer suffixes", () => {
    expect(rowsWhere(row => row.viewer)).toEqual([".3mf", ".obj", ".step", ".stl", ".stp"]);
  });

  it("holds the four cover-preview suffixes", () => {
    // `.obj` is absent: `OBJLoader` has no `MTLLoader` and `.mtl` is not
    // mount-imported (`Mf-c86d`), so an OBJ cover would render untextured.
    expect(rowsWhere(row => row.coverPreview)).toEqual([".3mf", ".step", ".stl", ".stp"]);
  });

  it("holds the eight thumbnailable image suffixes", () => {
    // PIL cannot rasterise SVG, so `.svg` is an image that is never thumbnailed.
    expect(rowsWhere(row => row.role === "image" && row.thumb)).toEqual([
      ".bmp",
      ".gif",
      ".jpeg",
      ".jpg",
      ".png",
      ".tif",
      ".tiff",
      ".webp",
    ]);
  });

  it("holds the seven inline suffixes and keeps markup out of them", () => {
    expect(rowsWhere(row => row.inline)).toEqual([
      ".bmp",
      ".gif",
      ".jpeg",
      ".jpg",
      ".pdf",
      ".png",
      ".webp",
    ]);
    // Same-origin stored XSS: markup is never served inline, though `.svg` is a
    // perfectly importable image.
    for (const suffix of [".svg", ".html", ".htm"]) {
      expect(
        EXTENSION_ROWS.find(row => row.suffix === suffix)?.inline,
        `${suffix} must never be inline`,
      ).toBe(false);
    }
    expect(EXTENSION_ROWS.find(row => row.suffix === ".svg")?.importable).toBe(true);
  });
});

describe("classifyMemberRole", () => {
  function roleOf(filename: string, mime = ""): MemberRole {
    return classifyMemberRole({ filename, mime });
  }

  it("gives the backend's role where the affordance predicates disagree", () => {
    // LightBurn files and the engine-only model payloads are `model` to the
    // backend, though no slicer here opens them.
    for (const filename of [
      "sign.lbrn",
      "sign.lbrn2",
      "print.ctb",
      "resin.lys",
      "resin.pwma",
      "resin.pwmx",
      "resin.sl1",
      "resin.sl1s",
      "part.scad",
    ]) {
      expect(roleOf(filename), `${filename} is a member model`).toBe("model");
    }
    // A browser paints all four; since 6.13.0 (`Mf-4yp4`) the vocabulary's
    // image role holds them too, because they are importable images.
    for (const filename of ["loop.gif", "logo.svg", "scan.tif", "scan.tiff"]) {
      expect(roleOf(filename), `${filename} is a member image`).toBe("image");
    }
    // Rhino files are member models: the import door accepts a `.3dm` (6.11.0)
    // and no slicer here opens one, so this is the ROLE table and not the slicer
    // affordance.
    expect(roleOf("scene.3dm")).toBe("model");
    // Not a table entry anywhere.
    expect(roleOf("part.stlbak")).toBe("other");
    expect(roleOf("README")).toBe("other");
  });

  it("gives the roles both sides agree on", () => {
    expect(roleOf("archive.zip")).toBe("archive");
    expect(roleOf("manual.pdf")).toBe("text");
    expect(roleOf("photo.png")).toBe("image");
    expect(roleOf("body.stl")).toBe("model");
    expect(roleOf("sign.3mf")).toBe("model");
    // `.obj` is no longer a disagreement: the import door accepts it since
    // 6.12.0 (`Mf-m378`), so the slicer format and the member role agree.
    expect(roleOf("scan.obj")).toBe("model");
  });

  it("calls every container suffix the vocabulary's archive role an archive", () => {
    // MIRRORS `library_scan.classify_entry`, which calls the whole archive role
    // `archive` since the reader learned five more formats. A `.7z` member is an
    // archive on the page exactly as the row it came from was.
    for (const filename of [
      "picture.7z",
      "picture.gz",
      "picture.rar",
      "picture.tar",
      "picture.tgz",
      "picture.zip",
    ]) {
      expect(roleOf(filename), `${filename} is a member archive`).toBe("archive");
      expect(roleOf(filename.toUpperCase()), `${filename} in caps`).toBe("archive");
    }
    // A name that only LOOKS like an archive suffix is not one: the classifier is
    // suffix-only, and `.zip` as a whole name is a dotfile.
    expect(roleOf(".zip")).toBe("other");
    expect(roleOf("picture.zip.png")).toBe("image");
  });

  it("decides by extension, case-insensitively, and never by mime", () => {
    expect(roleOf("MODEL.STL")).toBe("model");
    expect(roleOf("SCAN.OBJ")).toBe("model");
    expect(roleOf("BACKUP.ZIP")).toBe("archive");
    expect(roleOf("PRINT.CTB")).toBe("model");
    // A truthful `image/png` mime cannot promote an unlisted suffix, and neither
    // can a lying one.
    expect(roleOf("loop.gif", "image/png")).toBe("image");
    expect(roleOf("README", "image/png")).toBe("other");
  });
});

describe("typeLabelFor", () => {
  it("uppercases the extension and falls back to FILE", () => {
    expect(typeLabelFor({ filename: "body.stl", mime: "" })).toBe("STL");
    expect(typeLabelFor({ filename: "photo.webp", mime: "" })).toBe("WEBP");
    expect(typeLabelFor({ filename: "README", mime: "" })).toBe("FILE");
  });
});

describe("formatDate", () => {
  it("formats an ISO timestamp as a short human date", () => {
    const out = formatDate("2026-01-02T10:20:30Z");
    expect(out).toBeTruthy();
    expect(out).toContain("2026");
    expect(out).not.toContain("Invalid");
  });

  it("returns an empty string for nonsense input", () => {
    expect(formatDate("not-a-date")).toBe("");
    expect(formatDate("")).toBe("");
  });
});
