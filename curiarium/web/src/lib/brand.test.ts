import { describe, expect, it } from "vitest";

import wordmarkSource from "../ui/Wordmark?raw";
import brandSource from "./brand?raw";
import { BRAND_MARK, BRAND_NAME } from "./brand";

describe("brand wordmark", () => {
  it("names the product and the letter in its mark", () => {
    expect(BRAND_NAME).toBe("Curiarium");
    expect(BRAND_MARK).toBe("C");
  });

  it("keeps no per-theme raster path in the brand module", () => {
    // The five per-theme lockups are gone; a `.png` or a `logoForTheme` here
    // would be the first half of bringing them back.
    expect(brandSource).not.toMatch(/\.png/);
    expect(brandSource).not.toMatch(/logoForTheme/);
  });

  it("draws the wordmark as text, never an image", () => {
    // The accessible name must be the visible word, not an unlabelled image.
    expect(wordmarkSource).not.toMatch(/<img/);
    expect(wordmarkSource).not.toMatch(/\.png/);
  });
});
