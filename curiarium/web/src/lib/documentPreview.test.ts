import { describe, expect, it } from "vitest";

import type { Asset, AssetFile } from "./api";
import {
  MAX_INLINE_TEXT_BYTES,
  PDF_INLINE_MAX_BYTES,
  documentPreviewLabel,
  documentPreviewState,
} from "./documentPreview";

/** A supporting file, i.e. the shape the preview modal holds. */
const PDF_FILE: AssetFile = {
  id: "sf1",
  filename: "Instructions Manual_14.11.26.pdf",
  mime: "application/pdf",
  size: 12 * 1024 * 1024,
  position: 0,
  url: "/asset/a1/files/sf1",
};

describe("documentPreviewState", () => {
  it("answers the same for an AssetFile and for an Asset", () => {
    // The two shapes are the reason the predicate is structural: the supporting
    // -file modal passes the first, the asset page passes the second, and a PDF
    // must not be a PDF only in one of them.
    const asset: Asset = {
      id: "a1",
      name: "Instructions",
      filename: PDF_FILE.filename,
      mime: PDF_FILE.mime,
      size: PDF_FILE.size,
      tags: [],
      url: "/asset/a1/file",
      supporting_file_count: 1,
    };
    expect(documentPreviewState(PDF_FILE)).toEqual({
      kind: "pdf",
      tooLarge: false,
      limitBytes: PDF_INLINE_MAX_BYTES,
    });
    expect(documentPreviewState(asset)).toEqual(documentPreviewState(PDF_FILE));
  });

  it("pins the PDF cap at 32 MiB, inclusive", () => {
    // The boundary is `>`, so a file exactly at the cap still renders inline and
    // one byte over offers the download: an off-by-one here would silently
    // refuse the largest manual the ticket was written for.
    expect(PDF_INLINE_MAX_BYTES).toBe(32 * 1024 * 1024);
    const atCap = documentPreviewState({ ...PDF_FILE, size: PDF_INLINE_MAX_BYTES });
    expect(atCap.tooLarge).toBe(false);
    expect(atCap.limitBytes).toBe(PDF_INLINE_MAX_BYTES);

    const overCap = documentPreviewState({ ...PDF_FILE, size: PDF_INLINE_MAX_BYTES + 1 });
    expect(overCap.tooLarge).toBe(true);
    expect(overCap.limitBytes).toBe(PDF_INLINE_MAX_BYTES);
  });

  it("keeps the text cap where it was, with the same boundary discipline", () => {
    const text = { filename: "notes.txt", mime: "text/plain", size: MAX_INLINE_TEXT_BYTES };
    expect(MAX_INLINE_TEXT_BYTES).toBe(1_000_000);
    expect(documentPreviewState(text)).toEqual({
      kind: "text",
      tooLarge: false,
      limitBytes: MAX_INLINE_TEXT_BYTES,
    });
    expect(documentPreviewState({ ...text, size: MAX_INLINE_TEXT_BYTES + 1 }).tooLarge).toBe(true);
  });

  it("believes the mime over the extension", () => {
    // A PDF served as `application/pdf` is a PDF whatever it is called...
    expect(documentPreviewState({ filename: "manual.bin", mime: "application/pdf", size: 10 }).kind).toBe(
      "pdf",
    );
    // ...and one served as octet-stream is still a PDF by its extension, which
    // is the case servers actually produce.
    expect(
      documentPreviewState({ filename: "manual.pdf", mime: "application/octet-stream", size: 10 })
        .kind,
    ).toBe("pdf");
  });

  it("recognises images by mime, and has no cap for them", () => {
    // Images are drawn, not parsed, and the server already refuses the types it
    // will not inline, so this kind carries no byte limit of its own.
    expect(documentPreviewState({ filename: "shot", mime: "image/png", size: 10 })).toEqual({
      kind: "image",
      tooLarge: false,
      limitBytes: null,
    });
    expect(documentPreviewState({ filename: "shot.webp", mime: "", size: 10 }).kind).toBe("image");
  });

  it("calls an unknown type unsupported with no cap", () => {
    // `null`, not 0: the caller must render "no preview for this type" rather
    // than "too large", and a 0 limit would say every such file is over it.
    expect(documentPreviewState({ filename: "model.stl", mime: "application/octet-stream", size: 10 })).toEqual(
      { kind: "unsupported", tooLarge: false, limitBytes: null },
    );
  });
});

describe("documentPreviewLabel", () => {
  it("names the file, its size and its type, and never says click", () => {
    // The label is the link: out of context it must still identify which
    // attachment it downloads.
    const label = documentPreviewLabel(PDF_FILE, "pdf");
    expect(label).toBe("Instructions Manual_14.11.26.pdf (12.0 MB, PDF)");
    expect(label.toLowerCase()).not.toContain("click");
  });

  it("spells each kind the way a person reads it", () => {
    const file = { filename: "x.png", size: 2048 };
    expect(documentPreviewLabel(file, "pdf")).toBe("x.png (2.0 KB, PDF)");
    expect(documentPreviewLabel(file, "image")).toBe("x.png (2.0 KB, Image)");
    expect(documentPreviewLabel(file, "text")).toBe("x.png (2.0 KB, Text)");
    // An unsupported type is still a file worth naming for the download.
    expect(documentPreviewLabel(file, "unsupported")).toBe("x.png (2.0 KB, File)");
  });
});
