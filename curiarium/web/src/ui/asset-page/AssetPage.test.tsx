// @vitest-environment jsdom
//
// The asset page's own suite: the row a `/asset/<id>` deep link names, its
// editors, its supporting-file console and the writes it drives through the
// grid's own action hook. This is the detail surface the deleted preview modal
// used to own (ADR 0013), so the claims that modal's suite made about renaming,
// tagging, folder moves and supporting files are made here instead.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";

/**
 * The page reads through domain modules, so that is where the mocks live.
 * `importOriginal` keeps the real `AssetNotFoundError` class (the hook narrows on
 * `instanceof`) and every export this file does not override.
 */
const api = vi.hoisted(() => ({
  getAsset: vi.fn(),
  setTags: vi.fn(),
  updateAssetMeta: vi.fn(),
  updateAssetFolder: vi.fn(),
  deleteAsset: vi.fn(),
  listAssetFiles: vi.fn(),
  listAssetFileLimits: vi.fn(),
  deleteAssetFile: vi.fn(),
  renameAssetFile: vi.fn(),
  reorderAssetFiles: vi.fn(),
}));

/**
 * `uploadAssetFile` lives in `lib/api/upload`, not in the assets module, so the
 * mock above cannot stand in for it: the barrel re-exports it from there and
 * the supporting-files panel imports it from the barrel.
 */
const uploadApi = vi.hoisted(() => ({ uploadAssetFile: vi.fn() }));

vi.mock("../../lib/api/upload", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/upload")>()),
  uploadAssetFile: uploadApi.uploadAssetFile,
}));

vi.mock("../../lib/api/assets", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/assets")>()),
  ...api,
}));

const foldersApi = vi.hoisted(() => ({ listFolders: vi.fn() }));

vi.mock("../../lib/api/folders", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/folders")>()),
  listFolders: foldersApi.listFolders,
}));

// The 3D viewer and the LightBurn preview are mocked exactly as
// `asset-grid/preview.test.tsx` mocks them: their props are the assertion that
// the page mounted the SHARED renderer's output for the modal variant, at page
// scale, rather than a second preview implementation of its own.
const modelViewerProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../ModelViewer", () => ({
  default: (props: Record<string, unknown>) => {
    modelViewerProps.push(props);
    return null;
  },
  ModelSnapshot: () => null,
}));

const lightBurnProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../LightBurnPreview", () => ({
  default: (props: Record<string, unknown>) => {
    lightBurnProps.push(props);
    return null;
  },
}));

import { resetFileGrants } from "../../lib/fileGrants";
import { AssetNotFoundError, type Asset, type AssetFile } from "../../lib/api/assets";
import { UnauthorizedError } from "../../lib/api/http";
import { assetFilePreviewUrl } from "../../lib/api/mediaUrls";
import { resetToasts } from "../../lib/toast";
import AssetPage, { type AssetPageProps } from "./AssetPage";
import Toaster from "../Toaster";
import { previewTile } from "../asset-grid/assetGridMeta";
import { renderPreviewContent } from "../asset-grid/preview";

/** One supporting-file record, with the contract's `position` field filled in. */
function makeSupportingFile(
  id: string,
  filename: string,
  position: number,
  overrides: Partial<AssetFile> = {},
): AssetFile {
  return {
    id,
    filename,
    mime: "application/octet-stream",
    size: 12,
    position,
    url: `/files/${id}`,
    ...overrides,
  };
}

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

/**
 * The grant transport, stubbed exactly once: the page gates its preview body on
 * `useFileGrants`, and a real `fetch` to a non-running API would leave every
 * preview on "Preparing preview...". `textBody` is what a text-file preview
 * reads back, so one stub can serve both the mint and the document.
 */
function installGrantFetch(textBody = ""): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    const paths =
      path.endsWith("/file-grants") && (init?.method ?? "GET").toUpperCase() === "POST"
        ? ((JSON.parse(String(init?.body ?? "{}")) as { paths?: string[] }).paths ?? [])
        : [];
    return {
      ok: true,
      status: 200,
      json: async () => ({
        grants: paths.map(grantPath => ({
          path: grantPath,
          url: `${grantPath}${grantPath.includes("?") ? "&" : "?"}sig=test`,
          expires_at: Math.floor(Date.now() / 1000) + 60,
        })),
      }),
      text: async () => textBody,
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/**
 * Render the page again, same tree and same props: React runs the passive effects
 * a previous commit left queued at the START of a render, so one redraw is what
 * leaves the page idle (see `settle`). `renderInShell` points this at its own
 * view, so a case that cleans up and mounts again redraws the tree on screen.
 */
let redrawPage = (): void => {};

/**
 * App renders the status bar and the rail outside EVERY screen, so "inside the
 * shell" is only a real assertion with a stand-in for that chrome mounted beside
 * the page. The `<aside>` is what stands in for it here.
 */
function renderInShell(overrides: Partial<AssetPageProps> = {}) {
  const props: AssetPageProps = {
    assetId: "a1",
    canContribute: true,
    canDelete: true,
    theme: "light",
    ...overrides,
  };
  const tree = () => (
    <div>
      <aside aria-label="Main" />
      <AssetPage {...props} />
      <Toaster />
    </div>
  );
  const view = render(tree());
  redrawPage = () => view.rerender(tree());
  return view;
}

/**
 * The tag textbox. `TagInput` only shows its placeholder while the list is
 * empty, and these fixtures start with tags, so the field is found semantically:
 * every other textbox on the page carries an aria-label (Name) or a placeholder
 * (Creator, Notes) while this one is labelled by the tag list around it.
 */
/** The read-only Details section: `section` with an accessible name has the
 *  `region` role, and the form that replaces it is a `<form>`, not a region. */
function details(): HTMLElement {
  return screen.getByRole("region", { name: "Details" });
}

function tagTextbox(): HTMLInputElement {
  const input = screen
    .getAllByRole("textbox")
    .find(el => !el.getAttribute("aria-label") && !el.getAttribute("placeholder"));
  if (!input) throw new Error("tag textbox not found");
  return input as HTMLInputElement;
}

/**
 * The page idle: every queued commit and passive effect has run, nothing is in
 * flight. Call this before an event that reads state a render wrote.
 *
 * MEASURED FACT (Mf-oow0): `waitFor`/`findBy*` resolve the moment their own
 * assertion holds, which is NOT the moment React is idle. A commit that lands
 * outside `act` - the grant mint's `setSettledKey`, a write's optimistic
 * reconcile - leaves its passive effects queued, and they run at the START of
 * the next render: the one the following `fireEvent` opens. `AssetDetailsEditor`
 * is where that bites, because its server-sync effect writes a field back to the
 * server row unless that field's own dirty flag says the reader edited it; run
 * one render late, its `setState` lands AFTER the keystroke that same event
 * carried and the draft is gone. A rename is then skipped as a no-op
 * (`updateAssetMeta` never called, so no toast either) and a details save posts
 * `creator: ""`. Only cases that type into that editor ever reddened, and which
 * one reddened depended on how many of those commits were still queued when it
 * fired its first event - the load-dependent full-suite failure this ticket
 * records.
 *
 * Reproduced and closed by measurement rather than luck: with `installGrantFetch`
 * resolving the mint on a 20 ms timer and React's scheduler macrotask pushed to
 * 40 ms - both stand in for a loaded machine - this file reddened 35 of 40 runs
 * before the fix (9 of the last 10) and 0 of 40 after it. Three things that do
 * NOT flush a commit made outside `act`, also measured: `act(async () => {})`,
 * sync `act(() => {})` and `flushSync(() => {})`. A render does, which is what
 * the redraw supplies. `flush()` in `lib/useFileGrants.test.ts` is the same idiom
 * for the grant hook's own suite.
 */
async function settle(): Promise<void> {
  await act(async () => {
    redrawPage();
    // One turn, so an effect the redraw runs and the setState it queues are both
    // committed before this returns.
    await Promise.resolve();
  });
}

/**
 * Dispatch one event that reads state a render wrote - a keystroke, or the press
 * that commits a typed field - only once React is idle, with the query inside
 * the callback so a node is resolved after that settle and never held across an
 * await. Navigation presses (a picker trigger, a dialog button, a preview link)
 * read no draft, so they stay plain `fireEvent`.
 */
async function interact(dispatch: () => void): Promise<void> {
  await settle();
  dispatch();
}

/** The toast stack only: it renders nothing at all until a toast exists. */
function toaster() {
  return within(screen.getByTestId("toaster"));
}

/** The write mocks answer with the server row, exactly as the API does. */
function installServerRow(row: Asset): void {
  api.getAsset.mockResolvedValue(row);
  api.setTags.mockImplementation(async (_id: string, tags: string[]) => ({ ...row, tags }));
  api.updateAssetMeta.mockImplementation(
    async (_id: string, patch: Partial<Asset>) => ({ ...row, ...patch }),
  );
  api.updateAssetFolder.mockImplementation(
    async (_id: string, folderId: string | null) => ({ ...row, folder_id: folderId }),
  );
  api.deleteAsset.mockResolvedValue({ ok: true, trash_path: null, files: 1, bytes: 0 });
  foldersApi.listFolders.mockResolvedValue([{ id: "f1", name: "Brackets", tags: [] }]);
  api.listAssetFiles.mockResolvedValue([]);
  api.listAssetFileLimits.mockResolvedValue({
    count: 0,
    total_bytes: 0,
    max_count: 10,
    max_file_bytes: 0,
    max_total_bytes: 0,
  });
}

beforeEach(() => {
  resetFileGrants();
  resetToasts();
  installGrantFetch();
  for (const mock of Object.values(api)) mock.mockReset();
  foldersApi.listFolders.mockReset();
  uploadApi.uploadAssetFile.mockReset();
});

afterEach(() => {
  cleanup();
  redrawPage = () => {};
  // Drop the grant queue BEFORE the transport is restored. A mint a render
  // queued is a promise chain, not an event, so it can still be in flight when
  // the test ends - and a queue left standing is sent by the flush that runs
  // after `unstubAllGlobals()`, which means it reaches the network guard and the
  // escape is charged to the NEXT test. Measured here at 1 run in 12; the
  // identical fix (and the same measurement) is in
  // `asset-grid/AssetFilePreview.test.tsx`.
  resetFileGrants();
  vi.unstubAllGlobals();
});

describe("AssetPage", () => {
  it("renders NotFound inside the shell for an id the API does not have", async () => {
    // A 404 is a page state, not an error: the row the deep link names is absent.
    api.getAsset.mockRejectedValue(new AssetNotFoundError("Load asset failed"));
    renderInShell({ assetId: "missing" });

    expect(await screen.findByRole("heading", { name: "Not found" })).toBeTruthy();
    expect(screen.getByText("/asset/missing")).toBeTruthy();
    // The shell is still there: App renders the bar and the rail outside every
    // screen, so a screen never has to paint its own chrome.
    expect(screen.getByRole("complementary", { name: "Main" })).toBeTruthy();
  });

  it("trails the folder ancestry from the list its folder picker already fetched", async () => {
    installServerRow(makeAsset({ folder_id: "8" }));
    foldersApi.listFolders.mockResolvedValue([
      { id: "7", name: "Cubes", tags: [] },
      { id: "8", name: "Tiny", tags: [], parent_id: "7" },
    ]);
    renderInShell();

    const nav = await screen.findByRole("navigation", { name: "Breadcrumb" });
    // The trail's DIRECT anchors are the crumbs: the header's leading `All
    // files` control is a link too, but it is the way off the page, not a place
    // on it, and it lives inside the `.back` wrapper.
    expect(
      Array.from(nav.children)
        .filter((child): child is HTMLAnchorElement => child instanceof HTMLAnchorElement)
        .map(link => link.textContent),
    ).toEqual(["Library", "Cubes", "Tiny"]);
    // The way off the page is the header's leading control, a real link to the
    // Library destination (a plain click is history-aware through `goBack`).
    expect(screen.getByRole("link", { name: "All files" })).toBeTruthy();
    // One read of `/folders` for BOTH the picker and the trail: the ancestry is
    // the list the page already holds, never a second request.
    expect(foldersApi.listFolders).toHaveBeenCalledTimes(1);
  });

  it("renders no trail and no way off the page while there is no row to trail", async () => {
    // Still loading: nothing names the page yet, so nothing claims to.
    api.getAsset.mockReturnValue(new Promise<never>(() => {}));
    renderInShell();

    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(screen.queryByRole("link", { name: "All files" })).toBeNull();

    // The gone case: the API has no such row, so the same absence holds.
    cleanup();
    api.getAsset.mockRejectedValue(new AssetNotFoundError("Load asset failed"));
    renderInShell({ assetId: "missing" });
    await screen.findByRole("heading", { name: "Not found" });

    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    expect(screen.queryByRole("link", { name: "All files" })).toBeNull();
  });

  it("renders the model viewer, the image and the LightBurn preview at page scale", async () => {
    const stl = makeAsset();
    installServerRow(stl);
    renderInShell({ assetId: stl.id });
    await waitFor(() => expect(modelViewerProps.length).toBeGreaterThan(0));
    expect(modelViewerProps[modelViewerProps.length - 1]).toMatchObject({
      ext: "stl",
      assetId: stl.id,
      theme: "light",
    });

    const png = makeAsset({
      id: "a2",
      name: "Workshop sign",
      filename: "workshop-sign.png",
      mime: "image/png",
      url: "/file/a2/workshop-sign.png",
      thumb_url: "/thumb/a2.jpg",
    });
    installServerRow(png);
    cleanup();
    renderInShell({ assetId: png.id });
    // The modal variant prefers the thumbnail, which is exactly what the shared
    // renderer does for a large preview.
    const image = await screen.findByRole("img", { name: png.filename });
    expect(image.getAttribute("src")).toContain("/thumb/a2.jpg");

    const lbrn2 = makeAsset({
      id: "a3",
      name: "Engraved plaque",
      filename: "plaque.lbrn2",
      mime: "application/octet-stream",
      url: "/file/a3/plaque.lbrn2",
    });
    installServerRow(lbrn2);
    cleanup();
    renderInShell({ assetId: lbrn2.id });
    await waitFor(() => expect(lightBurnProps.length).toBe(1));
    expect(lightBurnProps[0]).toMatchObject({
      assetId: lbrn2.id,
      filename: lbrn2.filename,
      size: lbrn2.size,
      variant: "modal",
    });
  });

  it("replaces a broken image thumb with the shared placeholder, inside the same frame", async () => {
    const png = makeAsset({
      id: "a20",
      name: "Broken thumb",
      filename: "broken-thumb.png",
      mime: "image/png",
      url: "/file/a20/broken-thumb.png",
      thumb_url: "/thumb/a20.jpg",
    });
    installServerRow(png);
    renderInShell({ assetId: png.id });

    const img = await screen.findByRole("img", { name: png.filename });
    fireEvent.error(img);

    // The placeholder fills the page's own preview frame - the same
    // `TypeTile` the grid card falls back to, inside the fixed `.preview-frame`
    // box - so a broken thumb never collapses the page's geometry.
    const placeholder = screen.getByText("Not rendered yet");
    expect(placeholder.closest(".typetile")).not.toBeNull();
    expect(placeholder.closest(".preview-frame")).not.toBeNull();
    expect(screen.queryByRole("img", { name: png.filename })).toBeNull();
  });

  it("a file with nothing to render gets the existing placeholder, not a new sentence", async () => {
    const sketch = makeAsset({
      id: "a4",
      name: "Sketch",
      filename: "widget.skp",
      mime: "application/octet-stream",
      url: "/file/a4/widget.skp",
    });
    installServerRow(sketch);
    renderInShell({ assetId: sketch.id });

    // The modal fallback is the ONE placeholder the card face draws, so the
    // page's sentence comes from `previewTile` and not from a page-local string.
    const placeholder = await screen.findByText(previewTile(sketch).line);
    const tile = placeholder.closest(".typetile");
    expect(tile).not.toBeNull();
    expect(screen.queryByText("Preview unavailable")).toBeNull();
    // Rendering the shared renderer for the same asset in the same test is what
    // makes this an equality claim: a second placeholder cannot pass it.
    const { container } = render(<>{renderPreviewContent(sketch, "modal", "light")}</>);
    expect(container.textContent).toBe(tile!.textContent);
  });

  it("every action calls the same client function with the same arguments the grid calls", async () => {
    // MEASURED FACT: the grid calls `updateAssetMeta(id, { name })` for a rename
    // and never `renameAsset` (which is the on-disk FILE rename and has no caller
    // at this base). So "the same function with the same arguments" is
    // `updateAssetMeta` here too, because the page drives the grid's own hook.
    const row = makeAsset({ id: "a5", filename: "widget.stl", name: "Widget" });
    installServerRow(row);
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // ONE Edit and ONE Save carry all four field edits: the three-form editor's
    // per-field saves are gone, so four changes cost one submit (and, below,
    // exactly the three writes those four changes imply).
    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Edit" })));

    await interact(() =>
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed widget" } }),
    );

    // Tags: type one. The field is empty on `a5`, so it is the one carrying the
    // placeholder.
    const tagBox = (): HTMLInputElement =>
      screen.getByPlaceholderText("Type and press comma/Enter") as HTMLInputElement;
    await interact(() => fireEvent.change(tagBox(), { target: { value: "pla" } }));
    await interact(() => fireEvent.keyDown(tagBox(), { key: "Enter" }));

    // Details: designer and notes.
    await interact(() =>
      fireEvent.change(screen.getByPlaceholderText("Designer or source"), {
        target: { value: "Ada" },
      }),
    );
    await interact(() =>
      fireEvent.change(screen.getByPlaceholderText("Add some details about this asset"), {
        target: { value: "Printed at 0.2 mm." },
      }),
    );
    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Save" })));

    // Rename landed as the grid's own call...
    await waitFor(() =>
      expect(api.updateAssetMeta).toHaveBeenCalledWith(row.id, { name: "Renamed widget" }),
    );
    // ...tags through the contribute writer...
    await waitFor(() => expect(api.setTags).toHaveBeenCalledWith(row.id, ["pla"]));
    // ...and the details half as one payload carrying both columns.
    await waitFor(() =>
      expect(api.updateAssetMeta).toHaveBeenCalledWith(row.id, {
        notes: "Printed at 0.2 mm.",
        creator: "Ada",
      }),
    );

    // Move: the title row's menu, the grid's Move… dialog, the picker's tree and
    // its one confirm button. The asset page has no inline folder picker any
    // more, and this is the grid's own move path (`updateAssetFolder`).
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move…" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Target folder:/ }));
    fireEvent.click(await screen.findByRole("treeitem", { name: "Brackets" }));
    fireEvent.click(screen.getByRole("button", { name: "Move here" }));
    await waitFor(() => expect(api.updateAssetFolder).toHaveBeenCalledWith(row.id, "f1"));

    // Delete: the menu's Delete… opens the shared dialog, whose typed gate
    // confirms with the file name the server compares against.
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Delete…" }));
    fireEvent.change(await screen.findByLabelText("Type the file name to confirm"), {
      target: { value: row.filename },
    });
    fireEvent.click(screen.getByRole("button", { name: "Delete asset" }));
    await waitFor(() => expect(api.deleteAsset).toHaveBeenCalledWith(row.id, row.filename));
  });
});

/**
 * The detail surface the deleted preview modal used to own. The page mounts the
 * same editors, the same folder picker and the same supporting-file console the
 * modal did, over the grid's own `useAssetActions`, so each case below keeps a
 * claim that dialog's suite made and only the harness changes: there is no
 * dialog to open, no menu item to click first, and the page's own row is what
 * gets reconciled.
 */
describe("AssetPage detail surface", () => {
  it("the page's own image is eager with async decoding", async () => {
    // The card's thumbnails are lazy because dozens of them scroll past; the
    // page shows ONE image and showing it is the reason the operator is here,
    // so it must not be deferred. (`AssetGrid.test.tsx` pins the card's
    // `loading="lazy"`; this is the same shared renderer's page variant.)
    const png = makeAsset({
      id: "a6",
      name: "Workshop sign",
      filename: "workshop-sign.png",
      mime: "image/png",
      url: "/file/a6/workshop-sign.png",
      thumb_url: "/thumb/a6.jpg",
    });
    installServerRow(png);
    renderInShell({ assetId: png.id });

    const image = await screen.findByRole("img", { name: png.filename });
    expect(image.getAttribute("loading")).toBeNull();
    expect(image.getAttribute("decoding")).toBe("async");
  });

  it("says when the file went missing, which the card has no room to say", async () => {
    // The grid card keeps the headline ("File missing") only, so the sentence
    // that dates it lives where there is room for it: the asset itself.
    const lost = makeAsset({
      id: "m4",
      name: "Lost model",
      filename: "lost-model.stl",
      missing_since: "2026-10-27T11:31:34+00:00",
    });
    installServerRow(lost);
    renderInShell({ assetId: lost.id });

    expect(await screen.findByText(/File missing from storage since/)).toBeTruthy();
  });

  it("reports a folder move to App only after the server confirms it", async () => {
    // The page reconciles a move in place exactly as the grid does, so App's
    // unfiled count would keep the old number without this signal.
    const bare = makeAsset({ folder_id: null });
    installServerRow(bare);
    const onAssetsChanged = vi.fn();
    renderInShell({ assetId: bare.id, onAssetsChanged });
    await screen.findByRole("heading", { level: 1, name: bare.name });

    // The move is driven from the title row's menu into the grid's Move… dialog:
    // it is the same `updateAssetFolder` write the grid makes, and the same
    // `onAssetsFiled` signal fires.
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move…" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Target folder:/ }));
    fireEvent.click(await screen.findByRole("treeitem", { name: "Brackets" }));
    fireEvent.click(screen.getByRole("button", { name: "Move here" }));

    await waitFor(() => expect(api.updateAssetFolder).toHaveBeenCalledWith(bare.id, "f1"));
    await waitFor(() => expect(onAssetsChanged).toHaveBeenCalledTimes(1));
  });

  it("reports no move the server refused", async () => {
    const bare = makeAsset({ folder_id: null });
    installServerRow(bare);
    api.updateAssetFolder.mockRejectedValue(new Error("nope"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const onAssetsChanged = vi.fn();
    renderInShell({ assetId: bare.id, onAssetsChanged });
    await screen.findByRole("heading", { level: 1, name: bare.name });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move…" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Target folder:/ }));
    fireEvent.click(await screen.findByRole("treeitem", { name: "Brackets" }));
    fireEvent.click(screen.getByRole("button", { name: "Move here" }));

    await waitFor(() => expect(consoleError).toHaveBeenCalled());
    expect(api.updateAssetFolder).toHaveBeenCalledWith(bare.id, "f1");
    // The rollback is local, so nothing changed in any pile.
    expect(onAssetsChanged).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("a failed rename raises exactly one toast and keeps the draft for a retry", async () => {
    // `onRename` is response-only: the server row is the only truth for a name,
    // so a refusal toasts once. The form stays OPEN with the draft (closing it
    // would throw away the operator's text), and the page's heading keeps saying
    // what the server holds.
    const row = makeAsset({ id: "a7", name: "Calibration cube" });
    installServerRow(row);
    api.updateAssetMeta.mockRejectedValue(new Error("server says no"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Edit" })));
    await interact(() =>
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed cube" } }),
    );
    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Save" })));

    await waitFor(() => expect(toaster().getAllByRole("alert")).toHaveLength(1));
    expect(toaster().getAllByRole("alert")[0].textContent).toContain("server says no");

    // The draft is still in the open field (a retry costs no retyping), and the
    // rejected name reached no surface outside it: the heading still states the
    // row the server holds, and the read-only list is not mounted to echo it.
    await waitFor(() =>
      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Renamed cube"),
    );
    expect(screen.getByRole("heading", { level: 1, name: row.name })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Details" })).toBeNull();
    consoleError.mockRestore();
  });

  it("a tag save reconciles the server row without re-reading the asset", async () => {
    const row = makeAsset({ id: "a9", tags: ["pla"] });
    installServerRow(row);
    api.setTags.mockResolvedValue({ ...row, tags: ["pla", "strong"] });
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });
    const readsBefore = api.getAsset.mock.calls.length;

    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Edit" })));
    await interact(() => fireEvent.change(tagTextbox(), { target: { value: "strong" } }));
    await interact(() => fireEvent.keyDown(tagTextbox(), { key: "Enter" }));
    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Save" })));

    await waitFor(() => expect(api.setTags).toHaveBeenCalledWith(row.id, ["pla", "strong"]));
    // The save closes the form and the read-only list shows the reconciled tags.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
    expect(within(details()).getByText("strong")).toBeTruthy();
    // The write reconciles the row in place; nothing refetches the page.
    expect(api.getAsset.mock.calls.length).toBe(readsBefore);
  });

  it("a 401 on a tag save keeps the optimistic tag and signs the user out", async () => {
    const row = makeAsset({ id: "a10", tags: ["pla"] });
    installServerRow(row);
    api.setTags.mockRejectedValue(new UnauthorizedError());
    const onUnauthorized = vi.fn();
    renderInShell({ assetId: row.id, onUnauthorized });
    await screen.findByRole("heading", { level: 1, name: row.name });

    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Edit" })));
    await interact(() => fireEvent.change(tagTextbox(), { target: { value: "strong" } }));
    await interact(() => fireEvent.keyDown(tagTextbox(), { key: "Enter" }));
    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Save" })));

    await waitFor(() => expect(api.setTags).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    // A sign-out is not a rollback (the write may have landed) and is not a
    // toast, so the optimistic tag survives and the stack stays empty.
    expect(screen.getAllByText("strong").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("toaster")).toBeNull();
  });

  it("cancelling the supporting-file remove dialog makes no request", async () => {
    const row = makeAsset({ id: "b2", name: "Spool holder", supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([
      makeSupportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
    ]);
    renderInShell({ assetId: row.id });

    fireEvent.click(await screen.findByRole("button", { name: "Remove" }));
    const confirm = screen.getByRole("dialog", {
      name: "Remove instructions.pdf from this model?",
    });
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));

    // Only the confirmation closes: the page it was asked from stays put.
    expect(
      screen.queryByRole("dialog", { name: "Remove instructions.pdf from this model?" }),
    ).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: row.name })).toBeTruthy();
    expect(api.deleteAssetFile).not.toHaveBeenCalled();
  });

  it("renames a supporting file inline and shows the new name", async () => {
    let files = [
      makeSupportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
      makeSupportingFile("sf2", "notes.txt", 1, { mime: "text/plain" }),
    ];
    api.renameAssetFile.mockImplementation(async (_assetId, fileId, filename) => {
      files = files.map(entry => (entry.id === fileId ? { ...entry, filename } : entry));
      return files.find(entry => entry.id === fileId)!;
    });
    const row = makeAsset({ id: "b4", name: "Spool holder", supporting_file_count: 2 });
    installServerRow(row);
    api.listAssetFiles.mockImplementation(async () => files);
    renderInShell({ assetId: row.id });
    await screen.findByRole("button", { name: "Preview instructions.pdf" });

    await interact(() => fireEvent.click(screen.getAllByRole("button", { name: "Rename" })[0]));
    await interact(() =>
      fireEvent.change(screen.getByLabelText("Rename instructions.pdf"), {
        target: { value: "guide.pdf" },
      }),
    );
    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Save" })));

    await waitFor(() =>
      expect(api.renameAssetFile).toHaveBeenCalledWith(row.id, "sf1", "guide.pdf"),
    );
    await screen.findByText("guide.pdf");
    expect(screen.queryByText("instructions.pdf")).toBeNull();
  });

  it("reorders supporting files with the up/down buttons", async () => {
    let files = [
      makeSupportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
      makeSupportingFile("sf2", "notes.txt", 1, { mime: "text/plain" }),
    ];
    api.reorderAssetFiles.mockImplementation(async (_assetId, fileIds) => {
      files = fileIds.map((id: string, position: number) => ({
        ...files.find(entry => entry.id === id)!,
        position,
      }));
      return files;
    });
    const row = makeAsset({ id: "b5", name: "Spool holder", supporting_file_count: 2 });
    installServerRow(row);
    api.listAssetFiles.mockImplementation(async () => files);
    renderInShell({ assetId: row.id });
    await screen.findByRole("button", { name: "Preview instructions.pdf" });

    fireEvent.click(screen.getByRole("button", { name: "Move instructions.pdf down" }));
    await waitFor(() =>
      expect(api.reorderAssetFiles).toHaveBeenCalledWith(row.id, ["sf2", "sf1"]),
    );
    await waitFor(() => {
      const names = screen
        .getAllByRole("button", { name: /^Preview / })
        .map(button => button.textContent);
      expect(names).toEqual(["notes.txt", "instructions.pdf"]);
    });
  });

  it("opens a PDF supporting file in an inline preview dialog", async () => {
    const row = makeAsset({ id: "b6", name: "Spool holder", supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([
      makeSupportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
    ]);
    renderInShell({ assetId: row.id });

    fireEvent.click(await screen.findByRole("button", { name: "Preview instructions.pdf" }));
    const preview = screen.getByRole("dialog", { name: "instructions.pdf" });
    const frame = (await within(preview).findByTitle("instructions.pdf")) as HTMLIFrameElement;

    // Same-origin and inline, through the one helper the rest of the app uses
    // for a browser-viewable file: the URL is exactly what
    // `assetFilePreviewUrl` builds, not a hand-assembled string.
    expect(frame.getAttribute("src")).toBe(assetFilePreviewUrl("/files/sf1"));
  });

  it("fetches and renders a text supporting file in the preview dialog", async () => {
    const fetchMock = installGrantFetch("assembly notes");
    const row = makeAsset({ id: "b7", name: "Spool holder", supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([
      makeSupportingFile("sf2", "notes.txt", 0, { mime: "text/plain" }),
    ]);
    renderInShell({ assetId: row.id });

    fireEvent.click(await screen.findByRole("button", { name: "Preview notes.txt" }));
    const preview = screen.getByRole("dialog", { name: "notes.txt" });
    await within(preview).findByText("assembly notes");

    // One fetch with an abort signal, against the inline (signed) URL: the
    // preview never reads a file twice and never reads it unsigned.
    const call = fetchMock.mock.calls.find(([input]) => String(input).includes("/files/sf2"));
    expect(String(call?.[0])).toContain("inline=1");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/files/sf2"),
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it("shows the support count against its ceiling and keeps Add enabled below it", async () => {
    const row = makeAsset({ id: "b8", name: "Spool holder", supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([
      makeSupportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
    ]);
    api.listAssetFileLimits.mockResolvedValue({
      count: 1,
      total_bytes: 12,
      max_count: 2,
      max_file_bytes: 100,
      max_total_bytes: 1000,
    });
    renderInShell({ assetId: row.id });

    // The head reads one number and one ceiling side by side.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Supporting files/ }).textContent).toContain(
        "1 of 2",
      ),
    );
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables Add once the support count limit is reached", async () => {
    const row = makeAsset({ id: "b9", name: "Spool holder", supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([
      makeSupportingFile("sf1", "instructions.pdf", 0, { mime: "application/pdf" }),
    ]);
    api.listAssetFileLimits.mockResolvedValue({
      count: 1,
      total_bytes: 12,
      max_count: 1,
      max_file_bytes: 100,
      max_total_bytes: 1000,
    });
    renderInShell({ assetId: row.id });

    const add = (await screen.findByRole("button", { name: "Add" })) as HTMLButtonElement;
    await waitFor(() => expect(add.disabled).toBe(true));
    expect(add.getAttribute("title")).toBe("Supporting file limit reached (1)");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /Supporting files/ }).textContent).toContain(
        "1 of 1",
      ),
    );
  });

  it("surfaces a 413 supporting-file upload message in a toast", async () => {
    const row = makeAsset({ id: "b10", name: "Spool holder", supporting_file_count: 0 });
    installServerRow(row);
    uploadApi.uploadAssetFile.mockRejectedValue(
      new Error("File is larger than the 10 MB per-file limit"),
    );
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // The page ships exactly ONE file input, and it is the supporting-files
    // consumer: there is no grid "Add files" entry here to confuse it with.
    const fileInputs = (): NodeListOf<HTMLInputElement> =>
      document.querySelectorAll<HTMLInputElement>('input[type="file"]');
    expect(fileInputs()).toHaveLength(1);
    await interact(() =>
      fireEvent.change(fileInputs()[0], {
        target: { files: [new File(["x"], "huge.pdf", { type: "application/pdf" })] },
      }),
    );

    await waitFor(() => expect(uploadApi.uploadAssetFile).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(toaster().getByText(/File is larger than the 10 MB per-file limit/)).toBeTruthy(),
    );
    consoleError.mockRestore();
  });

  it("the details editor offers no Collection field and saves only notes and creator", async () => {
    const row: Asset = makeAsset({
      id: "a11",
      notes: "Old notes",
      creator: "Old creator",
      collection: "Tabletop",
    });
    installServerRow(row);
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });
    const readsBefore = api.getAsset.mock.calls.length;

    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Edit" })));

    // The retired field is neither offered nor echoed back into the form.
    expect(screen.queryByPlaceholderText("Collection name")).toBeNull();
    expect(screen.queryByLabelText(/collection/i)).toBeNull();
    expect(screen.getByLabelText("Designer")).toBeTruthy();
    expect(screen.getByLabelText("Notes")).toBeTruthy();

    await interact(() =>
      fireEvent.change(screen.getByPlaceholderText("Designer or source"), {
        target: { value: "New creator" },
      }),
    );
    await interact(() =>
      fireEvent.change(screen.getByPlaceholderText("Add some details about this asset"), {
        target: { value: "New notes" },
      }),
    );
    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Save" })));

    await waitFor(() => expect(api.updateAssetMeta).toHaveBeenCalledTimes(1));
    const [id, payload] = api.updateAssetMeta.mock.calls[0];
    expect(id).toBe(row.id);
    // The exact key set proves the client sends no `collection` at all, so a
    // stored legacy value can never be clobbered by an empty string.
    expect(Object.keys(payload as object).sort()).toEqual(["creator", "notes"]);
    expect(payload).toEqual({ notes: "New notes", creator: "New creator" });

    // The save closes the form, the read-only list holds the reconciled server
    // row, and nothing re-read the page.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
    expect(within(details()).getByText("New notes")).toBeTruthy();
    expect(within(details()).getByText("New creator")).toBeTruthy();
    expect(api.getAsset.mock.calls.length).toBe(readsBefore);
  });

  it("clearing creator and notes sends empty strings so the server clears them", async () => {
    const row: Asset = makeAsset({ id: "a12", notes: "Old notes", creator: "Old creator" });
    installServerRow(row);
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });
    const readsBefore = api.getAsset.mock.calls.length;

    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Edit" })));
    await interact(() =>
      fireEvent.change(screen.getByPlaceholderText("Designer or source"), {
        target: { value: "" },
      }),
    );
    await interact(() =>
      fireEvent.change(screen.getByPlaceholderText("Add some details about this asset"), {
        target: { value: "" },
      }),
    );
    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Save" })));

    await waitFor(() => expect(api.updateAssetMeta).toHaveBeenCalledTimes(1));
    const payload = api.updateAssetMeta.mock.calls[0][1];
    // The single-asset endpoint treats null as "unchanged"; only a blank
    // string clears, so the page must not send null for an emptied field.
    expect(payload).toEqual({ notes: "", creator: "" });

    // The reconciled row is what the read-only list shows: both facts are
    // unknown again, and still no refetch.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
    expect(within(details()).getAllByText("Not set")).toHaveLength(2);
    expect(api.getAsset.mock.calls.length).toBe(readsBefore);
  });

  it("is the home of every control the card face left behind", async () => {
    // The card face is a link, a checkbox and one kebab; everything rare moved
    // here, and this is what makes the page, rather than a second dialog, that
    // home (ADR 0013).
    const row = makeAsset({
      id: "v-1",
      name: "Bare asset",
      filename: "bare.stl",
      tags: ["pla"],
      creator: "Ada",
      notes: "Strong print",
      supporting_file_count: 1,
    });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([
      makeSupportingFile("sf1", "notes.pdf", 0, { mime: "application/pdf" }),
    ]);
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // The rail's one write verb, and the title row's command menu (the folder
    // axis lives behind Move… now, with the upload and the file mutations here).
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "More actions" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();

    // The file console, expanded on mount: no disclosure to find first.
    expect(await screen.findByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move notes.pdf down" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
    // The asset download and the per-file download are both anchors.
    expect(screen.getAllByRole("link", { name: "Download" })).toHaveLength(2);

    // One Edit reveals the one form with every editable field on it.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Name")).toBeTruthy();
    expect(screen.getByPlaceholderText("Designer or source")).toBeTruthy();
    expect(screen.getByPlaceholderText("Add some details about this asset")).toBeTruthy();
  });

  it("puts the row's Download in the title row, ahead of the preview", async () => {
    // AC-1: the one thing every visitor wants used to be the LAST thing on a
    // ~1,800px column (F17). It now sits in the title row's command slot - the
    // page's outcome, in primary dress - and before the preview frame it
    // describes.
    const row = makeAsset({ id: "dl1", name: "Model", filename: "model.stl" });
    installServerRow(row);
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    const download = screen.getByRole("link", { name: "Download" }) as HTMLAnchorElement;
    expect(download.closest(".page-actions")).not.toBeNull();
    expect(download.className).toContain("btn btn-primary");

    const frame = document.querySelector(".preview-frame");
    expect(frame).not.toBeNull();
    // DOCUMENT_POSITION_FOLLOWING means the frame comes AFTER the anchor in
    // document order: the button is above the thing it downloads.
    expect(
      download.compareDocumentPosition(frame!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("offers exactly one Download anchor when the row has no supporting files", async () => {
    // The supporting-file list adds an anchor per document; with none, the title
    // row's own is the page's only one - never a second copy of the same link.
    const row = makeAsset({ id: "dl2", supporting_file_count: 0 });
    installServerRow(row);
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    expect(screen.getAllByRole("link", { name: "Download" })).toHaveLength(1);
  });

  it("moves the asset through the title row's Move dialog and relabels the folder link", async () => {
    const bare = makeAsset({ id: "a13", folder_id: null });
    installServerRow(bare);
    renderInShell({ assetId: bare.id });
    await screen.findByRole("heading", { level: 1, name: bare.name });

    // The meta line names the scope the row is in now: the library root.
    expect(
      within(document.querySelector(".page-meta") as HTMLElement).getByRole("link", {
        name: "Unfiled",
      }),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move…" }));
    const dialog = screen.getByRole("dialog", { name: /^Move “/ });
    fireEvent.click(within(dialog).getByRole("button", { name: /^Target folder:/ }));
    // `Brackets` is root-level here, so it is visible without expanding a branch.
    fireEvent.click(await screen.findByRole("treeitem", { name: "Brackets" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Move here" }));

    await waitFor(() => expect(api.updateAssetFolder).toHaveBeenCalledWith(bare.id, "f1"));
    // The commit, not merely the request: the dialog closes and the meta line's
    // folder link names the row's new folder, from the page's own reconciled row.
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Move “/ })).toBeNull());
    await waitFor(() =>
      expect(
        within(document.querySelector(".page-meta") as HTMLElement).getByRole("link", {
          name: "Brackets",
        }),
      ).toBeTruthy(),
    );
  });

  it("takes focus into the Move dialog and one Escape closes it", async () => {
    // MEASURED on the production bundle before this fix: a dialog opened from the
    // title row's `⋯` menu left focus on the trigger (the menu's own close
    // returns it there), so the keydown never reached the scrim that carries the
    // Escape handler and Tab walked into the page behind the modal. A modal owns
    // the first thing the operator can act on.
    const bare = makeAsset({ id: "a21", folder_id: null });
    installServerRow(bare);
    renderInShell({ assetId: bare.id });
    await screen.findByRole("heading", { level: 1, name: bare.name });

    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Move…" }));
    const dialog = screen.getByRole("dialog", { name: /^Move “/ });
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });

    // One press, one surface: the dialog goes and the page underneath stays.
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /^Move “/ })).toBeNull());
    expect(screen.getByRole("heading", { level: 1, name: bare.name })).toBeTruthy();
    expect(api.updateAssetFolder).not.toHaveBeenCalled();
  });

  it("Escape cancels the Details form, sends nothing, and leaves the read-only list", async () => {
    const row = makeAsset({ id: "a14", name: "Calibration cube" });
    installServerRow(row);
    renderInShell({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });
    await interact(() => fireEvent.click(screen.getByRole("button", { name: "Edit" })));
    const nameField = (): HTMLInputElement => screen.getByLabelText("Name") as HTMLInputElement;
    await interact(() => fireEvent.change(nameField(), { target: { value: "Draft name" } }));
    expect(nameField().value).toBe("Draft name");

    // Escape is the form's own cancel: the one form closes, the draft goes, and
    // the read-only list is back with the row's own name. Nothing is sent, and
    // nothing on the page moves.
    await interact(() => fireEvent.keyDown(nameField(), { key: "Escape" }));
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(within(details()).getByText(row.name)).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1, name: row.name })).toBeTruthy();
    expect(api.updateAssetMeta).not.toHaveBeenCalled();
  });

  it("closes only the supporting-file preview on Escape", async () => {
    const row = makeAsset({ id: "b11", name: "Calibration cube", supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([
      makeSupportingFile("sf1", "notes.pdf", 0, { mime: "application/pdf" }),
    ]);
    renderInShell({ assetId: row.id });

    fireEvent.click(await screen.findByRole("button", { name: "Preview notes.pdf" }));
    const preview = screen.getByRole("dialog", { name: "notes.pdf" });

    // The preview owns Escape and closes only itself: the page underneath, its
    // editor included, is untouched.
    fireEvent.keyDown(preview, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "notes.pdf" })).toBeNull());
    expect(screen.getByRole("heading", { level: 1, name: row.name })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
  });
});
