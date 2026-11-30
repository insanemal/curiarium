// @vitest-environment jsdom
//
// The review queue's cover cell. A served thumbnail that fails to load must
// leave the cell's empty square in place - the row is a six-track grid, so a
// broken glyph would be replaced by nothing at all and shift every later cell.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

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
