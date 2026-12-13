import { Archive, Box } from "lucide-react";
import { describe, expect, it } from "vitest";

import type { Asset } from "../../lib/api";
import { previewTile } from "./assetGridMeta";

/** Only `filename` and `mime` are read by `previewTile`; the rest is populated so
 *  the fixture is a real `Asset` rather than a cast. */
function makeAsset(filename: string): Asset {
  return {
    id: "a1",
    name: filename,
    filename,
    mime: "application/octet-stream",
    size: 1024,
    tags: [],
    url: `/file/a1/${filename}`,
    thumb_url: null,
    supporting_file_count: 0,
  };
}

describe("previewTile's kind glyph", () => {
  it("paints the archive glyph for every container the vocabulary calls one", () => {
    // `kindIcon` used to ask `ext === "zip"` while `classifyMemberRole` called the
    // same `.7z` an archive, so the tile shown to explain a missing preview
    // disagreed with the kind the card printed. Both now read the one table.
    for (const filename of [
      "picture.7z",
      "picture.gz",
      "picture.rar",
      "picture.tar",
      "picture.tgz",
      "picture.zip",
    ]) {
      expect(previewTile(makeAsset(filename)).icon, filename).toBe(Archive);
    }
  });

  it("keeps the model glyph for a model, which is never an archive", () => {
    expect(previewTile(makeAsset("bracket.stl")).icon).toBe(Box);
  });
});
