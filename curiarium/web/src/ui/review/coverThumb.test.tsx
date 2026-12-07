// @vitest-environment jsdom
//
// The review queue's cover cell. A served thumbnail that fails to load must
// leave the cell's empty square in place - the row is a six-track grid, so a
// broken glyph would be replaced by nothing at all and shift every later cell.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

import indexCss from "../../index.css?raw";

// The model-preview branch renders a snapshot; a marker is enough to prove the
// branch still mounts after the thumb branch changed.
vi.mock("../ModelViewer", () => ({
  ModelSnapshot: () => <span data-model-snapshot="" />,
}));

import { CoverThumb } from "./BundleQueueChrome";

afterEach(cleanup);

describe("CoverThumb", () => {
  it("drops a broken served thumb back to the empty review-thumb square", () => {
    const { container } = render(
      <CoverThumb
        cover={{
          asset_id: "a1",
          rel_path: "images/x.png",
          reason: "largest-image",
          url: "/file/a1/x.png",
          thumb_url: "/thumb/a1.jpg?v=2",
        }}
        theme="light"
      />,
    );

    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    fireEvent.error(img as Element);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".review-thumb")).not.toBeNull();
  });

  it("still renders the model snapshot when only a preview is derivable", () => {
    const { container } = render(
      <CoverThumb
        cover={{
          asset_id: "a2",
          rel_path: "model.stl",
          reason: "model-preview",
          url: "/file/a2/model.stl",
          thumb_url: null,
        }}
        theme="light"
      />,
    );

    expect(container.querySelector(".review-thumb [data-model-snapshot]")).not.toBeNull();
  });
});

/** Any `@media (max-width: <width>px)` head, with the width in group 1. */
const MEDIA_MAX_WIDTH = /@media\s*\(max-width:\s*(\d+)px\)/g;

/** The sheet with every comment removed first: a comment can contain braces. */
const SHEET = indexCss.replace(/\/\*[\s\S]*?\*\//g, "");

/** Index of the `}` matching the `{` at `open`, by brace depth. */
function blockEnd(sheet: string, open: number): number {
  let depth = 0;
  for (let index = open; index < sheet.length; index += 1) {
    if (sheet[index] === "{") depth += 1;
    else if (sheet[index] === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error(`unterminated block at ${open}`);
}

/**
 * The sheet with every narrow block removed, so a "base rule is intact"
 * assertion cannot be met by a narrow override that happens to read the same.
 */
function outsideMedia(sheet: string): string {
  let kept = "";
  let cursor = 0;
  for (const match of sheet.matchAll(MEDIA_MAX_WIDTH)) {
    if (match.index === undefined) continue;
    kept += sheet.slice(cursor, match.index);
    cursor = blockEnd(sheet, sheet.indexOf("{", match.index)) + 1;
  }
  return kept + sheet.slice(cursor);
}

/**
 * The whitespace-normalised value of `property` in `selector`'s rule inside
 * `block`, or `null` when either the rule or the property is absent. Matching on
 * the property NAME rather than a whole declaration keeps a future value change
 * surfacing as one clear failure here instead of a dead regex.
 */
function declared(block: string, selector: string, property: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const rule = new RegExp(`(?:^|[};])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(block);
  if (rule === null) return null;
  for (const declaration of rule[1].split(";")) {
    const separator = declaration.indexOf(":");
    if (separator < 0) continue;
    if (declaration.slice(0, separator).trim() !== property) continue;
    return declaration.slice(separator + 1).trim().replace(/\s+/g, " ");
  }
  return null;
}

const BASE = outsideMedia(SHEET);

// The cover cell's fixed square must not be squeezed by the row grid, mirroring
// `.rowthumb`'s own `flex: none`. Reading the sheet OUTSIDE every narrow block
// is the point: relocating either rule into a `@media` block returns `null`
// here, so the guard cannot be met by a narrow override or by moving the rule.
describe("CSS contract", () => {
  it("pins the review thumb square outside any media block", () => {
    expect(declared(BASE, ".review-thumb", "flex")).toBe("none");
    // The live positive control and the precedent this declaration mirrors.
    expect(declared(BASE, ".rowthumb", "flex")).toBe("none");
    // The fixed square itself: proof the rule was not relocated wholesale.
    expect(declared(BASE, ".review-thumb", "width")).toBe("var(--mv-density-row-thumb)");
  });
});
