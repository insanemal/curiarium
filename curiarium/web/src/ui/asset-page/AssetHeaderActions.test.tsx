// @vitest-environment jsdom
//
// The title row's commands, unit-tested against their own props: the four things
// a person can do to the file they are looking at, and the capability gate each
// one carries. The page used to bury Download at the bottom of a ~1,800px column
// (F17), so this is the ONLY surface that offers it - which is why the anchor's
// name and its class are pinned here rather than through a page render.
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { Asset } from "../../lib/api/assets";
import { configureGrantMinter, resetFileGrants } from "../../lib/fileGrants";
import AssetHeaderActions from "./AssetHeaderActions";

/**
 * The extract trigger mounts the shared operations panel, which reads the
 * ledger on mount. Mock the domain module rather than the transport: this suite
 * asserts that the ACTION is offered, not how a plan is fetched
 * (`archive/ArchiveExtractAction.test.tsx` owns that).
 */
const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
  getOperation: vi.fn(),
  undoOperation: vi.fn(),
  listOperations: vi.fn(async () => []),
}));

vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  ...operationsApi,
}));

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "a1",
    name: "Calibration cube",
    filename: "calibration-cube.stl",
    mime: "model/stl",
    size: 2048,
    tags: [],
    url: "/file/a1/calibration-cube.stl",
    supporting_file_count: 0,
    ...overrides,
  };
}

function makeHandlers() {
  return {
    onOpenInSlicer: vi.fn(),
    onMove: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    onExtracted: vi.fn(),
  };
}

function renderActions(
  overrides: Partial<ComponentProps<typeof AssetHeaderActions>> = {},
  handlers = makeHandlers(),
) {
  const props = {
    asset: makeAsset(),
    canContribute: true,
    canDelete: true,
    slicerEnabled: true,
    ...handlers,
    ...overrides,
  } satisfies ComponentProps<typeof AssetHeaderActions>;
  const view = render(<AssetHeaderActions {...props} />);
  return { view, handlers };
}

beforeEach(() => {
  // The download anchor keeps its own grant warm; answer the minter at its seam
  // so this suite never reaches the network guard and never paints a signed URL
  // it did not ask for.
  resetFileGrants();
  configureGrantMinter(async () => {});
});

afterEach(() => {
  cleanup();
  resetFileGrants();
});

describe("AssetHeaderActions slicer", () => {
  it("says why it cannot open the slicer instead of looking broken", () => {
    renderActions({ slicerEnabled: false });

    const slicer = screen.getByRole("button", { name: "Open in slicer" }) as HTMLButtonElement;
    // A disabled control states its reason (`primitives/disabled`): the setting
    // that would enable it, by name and by where it lives.
    expect(slicer.disabled).toBe(true);
    expect(slicer.getAttribute("title")).toBe("Enable a slicer in Settings › Connected apps");
  });

  it("opens the slicer with this row when a slicer is enabled", () => {
    const asset = makeAsset({ id: "a2", filename: "widget.3mf", mime: "model/3mf" });
    const { handlers } = renderActions({ asset, slicerEnabled: true });

    const slicer = screen.getByRole("button", { name: "Open in slicer" }) as HTMLButtonElement;
    expect(slicer.disabled).toBe(false);
    expect(slicer.getAttribute("title")).toBeNull();
    fireEvent.click(slicer);

    expect(handlers.onOpenInSlicer).toHaveBeenCalledTimes(1);
    expect(handlers.onOpenInSlicer).toHaveBeenCalledWith(asset);
  });
});

describe("AssetHeaderActions download", () => {
  it("offers one anchor named exactly Download, as the title row's primary", () => {
    const asset = makeAsset();
    renderActions({ asset });

    // The accessible name is the word alone: an icon plus a second word would
    // make "Download" ambiguous for every other test that names it.
    const links = screen.getAllByRole("link", { name: "Download" });
    expect(links).toHaveLength(1);
    const link = links[0] as HTMLAnchorElement;
    // It is the page's outcome, so it wears the primary class...
    expect(link.className).toContain("btn btn-primary");
    // ...and it saves the file under the row's own file name, from the row's
    // own rel (the grant machinery turns the rel into a signed URL).
    expect(link.getAttribute("download")).toBe(asset.filename);
    expect(link.getAttribute("href")).toContain(asset.url);
  });
});

describe("AssetHeaderActions admin menu", () => {
  it("opens one menu named More actions whose items are the three writes", () => {
    renderActions();

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));

    const menu = screen.getByRole("menu", { name: "More actions" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(item => item.textContent),
    ).toEqual(["Move…", "Rename…", "Delete…"]);
  });

  it("calls the matching writer from each item, and the menu closes first", () => {
    const asset = makeAsset();
    const { handlers } = renderActions({ asset });

    const openAndPick = (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: "More actions" }));
      const item = screen.getByRole("menuitem", { name });
      fireEvent.click(item);
    };

    openAndPick("Move…");
    // A dialog item closes the menu before it opens its own surface, so the two
    // never fight for focus.
    expect(screen.queryByRole("menu", { name: "More actions" })).toBeNull();
    expect(handlers.onMove).toHaveBeenCalledWith(asset);

    openAndPick("Rename…");
    expect(handlers.onRename).toHaveBeenCalledWith(asset);

    openAndPick("Delete…");
    expect(handlers.onDelete).toHaveBeenCalledWith(asset);

    // Each item is one verb: no item may fire another's writer.
    expect(handlers.onMove).toHaveBeenCalledTimes(1);
    expect(handlers.onRename).toHaveBeenCalledTimes(1);
    expect(handlers.onDelete).toHaveBeenCalledTimes(1);
  });

  it("gives a contributor with no WRITE no menu at all", () => {
    // A rename and a move are writes; a menu whose three items are all refused
    // is a lie, so the trigger is absent rather than empty.
    renderActions({ canContribute: true, canDelete: false });

    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    // The reads a contributor still holds are untouched.
    expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
  });
});

describe("AssetHeaderActions archive extract", () => {
  it("offers the extract action for a .zip the library owns", () => {
    renderActions({
      asset: makeAsset({ filename: "bundle.zip", mime: "application/zip", storage_path: "bundle.zip" }),
    });

    expect(screen.getByRole("button", { name: "Extract bundle.zip" })).toBeTruthy();
  });

  it("offers no extract for a reference row, whose bytes are not the library's", () => {
    // `storage_path` is filled in by a scan or an upload and is absent on a
    // mount/reference row: extracting one would read a path that does not exist.
    renderActions({
      asset: makeAsset({ filename: "bundle.zip", mime: "application/zip" }),
    });

    expect(screen.queryByRole("button", { name: "Extract bundle.zip" })).toBeNull();
  });
});
