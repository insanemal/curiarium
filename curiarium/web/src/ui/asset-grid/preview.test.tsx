// @vitest-environment jsdom
//
// The shared preview renderer's own suite. The asset-preview dialog's blocks
// that used to live here went with the dialog (ADR 0013), and what they covered
// split two ways:
//
// * the cases about the ASSET - its metadata block, its folder picker, its
//   tag/notes editors, its supporting-files console and its delete - are
//   re-pointed on the asset page in `ui/asset-page/AssetPage.test.tsx`, because
//   that page is the surface that owns them now;
// * the cases about the DIALOG only - `aria-modal` labelling, Escape-to-close,
//   focus-in-on-open / restore-to-opener, the two Close buttons, the
//   nested-picker-inside-the-host trap and the host trap's `defaultPrevented`
//   guard - are no longer applicable: there is no dialog to apply them to.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const modelSnapshotProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../ModelViewer", () => ({
  default: () => null,
  ModelSnapshot: (props: Record<string, unknown>) => {
    modelSnapshotProps.push(props);
    return null;
  },
}));

const lightBurnProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../LightBurnPreview", () => ({
  default: (props: Record<string, unknown>) => {
    lightBurnProps.push(props);
    return null;
  },
}));

import { type Asset, type PreparedPrint } from "../../lib/api";
import { PreparedPrintSummary, renderPreviewContent } from "./preview";

afterEach(cleanup);

beforeEach(() => {
  lightBurnProps.length = 0;
  modelSnapshotProps.length = 0;
});

/** The summary line sits on the outer div; the Clear button is a sibling. */
function summaryLine(prepared: PreparedPrint) {
  const { container } = render(<PreparedPrintSummary prepared={prepared} />);
  return (container.firstElementChild as HTMLElement).textContent;
}

describe("PreparedPrintSummary", () => {
  it("renders the prepared title and all four facts in a fixed order", () => {
    expect(
      summaryLine({
        printer: "Prusa MK3S+",
        slicer: "PrusaSlicer",
        material: "PLA",
        nozzle_mm: 0.4,
        layer_height_mm: 0.2,
        estimated_seconds: 11520,
        format: "bgcode",
        removable: true,
      }),
    ).toBe("Prepared for Prusa MK3S+ · PrusaSlicer · PLA · 0.4 mm · 3h 12m");

    // The title is its own span so callers can match it without the facts.
    expect(screen.getByText("Prepared for Prusa MK3S+")).toBeTruthy();
  });

  it("renders the all-unknown line for an unprepared payload", () => {
    expect(
      summaryLine({
        printer: null,
        slicer: "unknown",
        material: null,
        nozzle_mm: null,
        estimated_seconds: null,
      }),
    ).toBe("Prepared print · Unknown slicer · Unknown material · Unknown nozzle · Unknown time");

    expect(screen.getByText("Prepared print")).toBeTruthy();
  });

  it.each([undefined, null, "unknown", "  "])(
    "treats slicer %p as Unknown slicer",
    (slicer) => {
      expect(summaryLine({ slicer })).toBe(
        "Prepared print · Unknown slicer · Unknown material · Unknown nozzle · Unknown time",
      );
      cleanup();
    },
  );

  it("mixes known and unknown slots without dropping any", () => {
    expect(
      summaryLine({
        printer: "",
        slicer: "OrcaSlicer",
        material: "PETG",
        nozzle_mm: 0.6,
        estimated_seconds: 900,
      }),
    ).toBe("Prepared print · OrcaSlicer · PETG · 0.6 mm · 15m");
  });

  it("renders the Clear button only when handled and disables it while clearing", () => {
    const onClear = vi.fn();
    const prepared = { printer: "Voron" };
    const { rerender } = render(
      <PreparedPrintSummary prepared={prepared} onClear={onClear} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect(onClear).toHaveBeenCalledTimes(1);

    rerender(<PreparedPrintSummary prepared={prepared} onClear={onClear} clearing />);
    const clearingButton = screen.getByRole("button", { name: "Clearing..." });
    expect((clearingButton as HTMLButtonElement).disabled).toBe(true);

    cleanup();
    render(<PreparedPrintSummary prepared={prepared} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("renderPreviewContent card thumb fallback", () => {
  function cardAsset(overrides: Record<string, unknown>): Asset {
    return {
      id: "a1",
      filename: "photo.jpg",
      mime: "image/jpeg",
      url: "/api/assets/a1/file",
      thumb_url: null,
      tags: [],
      ...overrides,
    } as unknown as Asset;
  }

  it("an image with no thumb_url shows the shared placeholder, not a broken glyph", () => {
    render(renderPreviewContent(cardAsset({}), "card", "dark"));

    expect(screen.getByText("Not rendered yet")).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("an image whose thumb fails to load is replaced in place", () => {
    const { container } = render(
      renderPreviewContent(cardAsset({ thumb_url: "/thumb/a.jpg" }), "card", "dark"),
    );

    const img = screen.getByRole("img", { name: "photo.jpg" });
    fireEvent.error(img);

    expect(screen.getByText("Not rendered yet")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });

  it("a model whose thumb fails to load never falls through to the 3D snapshot", async () => {
    const { container } = render(
      renderPreviewContent(
        cardAsset({ filename: "x.stl", mime: "model/stl", thumb_url: "/thumb/m.jpg" }),
        "card",
        "dark",
      ),
    );

    fireEvent.error(screen.getByRole("img", { name: "x.stl" }));

    expect(await screen.findByText("Not rendered yet")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(modelSnapshotProps).toHaveLength(0);
  });

  it("a non-image kind with no thumb says no preview FOR ITS EXTENSION", () => {
    const { container } = render(
      renderPreviewContent(
        cardAsset({ filename: "x.skp", mime: "application/octet-stream" }),
        "card",
        "dark",
      ),
    );

    // `skp` is a kind that never renders in this app, so it names its extension
    // rather than claiming a render is merely pending.
    expect(screen.getByText("No preview for SKP")).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
  });
});

describe("renderPreviewContent LightBurn dispatcher", () => {
  const asset = {
    filename: "x.lbrn2",
    url: "/file",
    size: 1234,
    tags: [],
  } as unknown as Asset;

  it("passes size, card variant and the preview mode to the card preview", () => {
    render(renderPreviewContent(asset, "card", "dark", "disabled"));

    expect(lightBurnProps).toHaveLength(1);
    expect(lightBurnProps[0]).toMatchObject({
      size: 1234,
      variant: "card",
      mode: "disabled",
    });
  });

  it("omits the mode so the modal preview stays automatic", () => {
    render(renderPreviewContent(asset, "modal", "dark"));

    expect(lightBurnProps).toHaveLength(1);
    expect(lightBurnProps[0]).toMatchObject({ size: 1234, variant: "modal" });
    expect(lightBurnProps[0].mode).toBeUndefined();
  });
});

describe("renderPreviewContent 3D snapshot wiring", () => {
  const asset = {
    id: "a1",
    filename: "x.stl",
    url: "/api/assets/a1/file",
    thumb_url: null,
    tags: [],
  } as unknown as Asset;

  it("forwards the caller's thumbnail callback to the card snapshot", async () => {
    const onThumbnailSaved = vi.fn();

    render(renderPreviewContent(asset, "card", "light", "automatic", onThumbnailSaved));

    // React.lazy resolves the mocked snapshot asynchronously.
    await waitFor(() => expect(modelSnapshotProps).toHaveLength(1));
    expect(modelSnapshotProps[0].onThumbnailSaved).toBe(onThumbnailSaved);
  });

  it("never renders a snapshot in the modal variant", async () => {
    render(renderPreviewContent(asset, "modal", "light", "automatic", vi.fn()));

    // The modal renders the interactive viewer, so it is not on the persist path.
    await act(async () => {});
    expect(modelSnapshotProps).toHaveLength(0);
  });
});
