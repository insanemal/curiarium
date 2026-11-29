// @vitest-environment jsdom
//
// Acceptance test for `Mf-1vxh`: every deferred interaction re-mints its file
// grants. The grant machinery is the real thing — `mintFileGrants` from
// `../lib/api/grants` installs itself as the minter on import, exactly as it
// does in the app — and only the transport (`fetch`) is stubbed. Nothing here
// mocks `../lib/api` or `../lib/fileGrants`, so the production path
// (`useFileGrants` -> `primeGrants` -> `POST /file-grants` -> `fileUrl`) runs
// end to end.
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Asset, AssetFile, AssetFileLimits } from "../lib/api";
import { mintFileGrants } from "../lib/api/grants";
import {
  configureGrantMinter,
  grantedFileUrl,
  resetFileGrants,
} from "../lib/fileGrants";

import AssetCard from "./asset-grid/AssetCard";
import type { AssetCardProps } from "./asset-grid/assetCardProps";
import AssetFilePreview from "./asset-grid/AssetFilePreview";
import { useAssetActions } from "./asset-grid/useAssetActions";
import AssetPage from "./asset-page/AssetPage";

/**
 * The page's one read is mocked at the domain module, the way `AssetPage.test`
 * does it: `getAsset` lives in `../lib/api/assets` and `importOriginal` keeps
 * the real `AssetNotFoundError` the hook narrows on.
 */
const assetsApi = vi.hoisted(() => ({ getAsset: vi.fn() }));
vi.mock("../lib/api/assets", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/assets")>()),
  getAsset: assetsApi.getAsset,
}));

/** The server's `FILE_GRANT_TTL_SECONDS`; a grant is dead after this long. */
const GRANT_TTL_SECONDS = 60;

/** Everything `POST /file-grants` was asked for, one entry per request. */
let mintRequests: string[][] = [];

/** Every supporting-file GET path, so an unasked-for preview fetch is visible. */
let listRequests: string[] = [];

/** The rows the supporting-file list answers with; most tests want none. */
let supportingFiles: AssetFile[] = [];

/**
 * When set, `POST /file-grants` waits on it. The page's body gate is only
 * observable if the mint cannot resolve in the same microtask drain as the row,
 * so the test that asserts the gate holds the transport and releases it.
 */
let grantGate: Promise<void> | null = null;

/** Every minted URL gets a fresh `sig`, so a re-mint is distinguishable. */
let sigCounter = 0;

/** The `sig` query value of a rendered URL, or null when it carries none. */
function sigOf(url: string | null | undefined): string | null {
  if (!url) return null;
  const match = /[?&]sig=([^&]+)/.exec(url);
  return match ? match[1] : null;
}

/** A `Response`-shaped object: a real one is awkward to build under fake timers. */
function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
  };
}

const SUPPORTING_FILE: AssetFile = {
  id: "sf1",
  filename: "assembly.pdf",
  mime: "application/pdf",
  size: 2048,
  position: 0,
  url: "/asset/a1/files/sf1",
};

const FILE_LIMITS: AssetFileLimits = {
  count: 1,
  total_bytes: 2048,
  max_count: 10,
  max_file_bytes: 10_485_760,
  max_total_bytes: 104_857_600,
};

/**
 * The stub answers only the four endpoints these surfaces touch; `mintRequests`
 * is the record the tests assert on.
 */
function installFetchStub(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const path = url.split("?")[0];
      const method = (init?.method ?? "GET").toUpperCase();

      if (method === "POST" && path.endsWith("/file-grants")) {
        await grantGate;
        const body = JSON.parse(String(init?.body ?? "{}")) as { paths?: string[] };
        const paths = Array.isArray(body.paths) ? body.paths : [];
        mintRequests.push([...paths]);
        return jsonResponse({
          grants: paths.map(path => ({
            path,
            url: `${path}${path.includes("?") ? "&" : "?"}sig=${sigCounter++}`,
            expires_at: Math.floor(Date.now() / 1000) + GRANT_TTL_SECONDS,
          })),
        });
      }
      if (method === "GET" && /\/asset\/[^/]+\/files\/limits$/.test(path)) {
        listRequests.push(path);
        return jsonResponse(FILE_LIMITS);
      }
      if (method === "GET" && /\/asset\/[^/]+\/files$/.test(path)) {
        listRequests.push(path);
        return jsonResponse(supportingFiles);
      }
      // The page also fetches the folder tree for its folder control. Empty is
      // the honest answer here: this file is about grants, not folders.
      if (method === "GET" && /\/folders$/.test(path)) {
        return jsonResponse([]);
      }
      return jsonResponse({});
    }),
  );
}

/**
 * Drains the mint -> cache -> repaint chain. RTL's `waitFor`/`findBy*` poll on
 * timers and would hang under fake timers, so the tests flush microtasks
 * explicitly instead.
 */
async function flush(): Promise<void> {
  await act(async () => {
    for (let round = 0; round < 12; round += 1) {
      await Promise.resolve();
    }
  });
}

/** Advances the fake clock past the grant TTL, letting every armed timer fire. */
async function advance(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  await flush();
}

const PNG_ASSET: Asset = {
  id: "a1",
  name: "Cube",
  filename: "cube.png",
  mime: "image/png",
  size: 1024,
  tags: [],
  url: "/file/a1/cube.png",
  thumb_url: "/thumb/a1.jpg",
  supporting_file_count: 0,
};

const STL_ASSET: Asset = {
  id: "a2",
  name: "Cube",
  filename: "cube.stl",
  mime: "model/stl",
  size: 4096,
  tags: [],
  url: "/file/a2/cube.stl",
  thumb_url: "/thumb/a2.jpg",
  supporting_file_count: 0,
};

function cardProps(overrides: Partial<AssetCardProps> = {}): AssetCardProps {
  return {
    item: PNG_ASSET,
    canContribute: false,
    canDelete: false,
    onDownloadSingle: vi.fn(),
    onDownloadByTag: vi.fn(),
    downloading: false,
    onDelete: vi.fn(),
    onAddToProject: vi.fn(),
    selected: false,
    onToggleSelected: vi.fn(),
    slicerEnabled: false,
    slicerLabel: "Orca",
    onOpenInSlicer: vi.fn(),
    engravingEnabled: false,
    engraverLabel: "LightBurn",
    onOpenInEngraving: vi.fn(),
    theme: "dark",
    previewMode: "automatic",
    onAssetChanged: vi.fn(),
    onForgetMissing: vi.fn(),
    onRescanMissing: vi.fn(),
    onExtractArchive: vi.fn(),
    rescanning: false,
    onClearPreparedPrint: vi.fn(),
    preparedClearing: false,
    ...overrides,
  } satisfies AssetCardProps;
}

/** The page's props: the widest capability set, so every door is mounted. */
function pageProps() {
  return { assetId: PNG_ASSET.id, canContribute: true, canDelete: true, theme: "dark" as const };
}

function imgSrc(container: HTMLElement): string {
  const img = container.querySelector("img");
  if (!img) throw new Error("expected an <img>");
  return img.getAttribute("src") ?? "";
}

function downloadLink(): HTMLAnchorElement {
  return screen.getByRole("link", { name: "Download" }) as HTMLAnchorElement;
}

/** The supporting-file row's own Download link, distinct from the page's. */
function supportingDownloadLink(): HTMLAnchorElement {
  const match = screen
    .getAllByRole("link", { name: "Download" })
    .find(link => link.getAttribute("download") === SUPPORTING_FILE.filename);
  if (!match) throw new Error("expected the supporting file's Download link");
  return match as HTMLAnchorElement;
}

beforeEach(() => {
  vi.useFakeTimers();
  mintRequests = [];
  listRequests = [];
  supportingFiles = [];
  grantGate = null;
  sigCounter = 0;
  assetsApi.getAsset.mockReset();
  resetFileGrants();
  configureGrantMinter(mintFileGrants);
  installFetchStub();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(() => {
  configureGrantMinter(null);
  resetFileGrants();
});

describe("deferred file grants", () => {
  it("a virtualized-grid row remount mints for itself and ends up signed", async () => {
    // `AssetGridBody` keys rows by index, so a row that scrolls out unmounts its
    // cards and a row that scrolls back mounts them fresh — a remount, not a
    // re-render. That new mount has to mint for itself. The remount's first
    // paint is genuinely unsigned (the cache is empty and `fileUrl` is a
    // synchronous miss) and the browser does fire that request; this asserts the
    // end state, which is the contract. Only the two dialogs gate their body on
    // the first mint (ADR 0005, decision 10).
    const first = render(<AssetCard {...cardProps()} />);
    await flush();

    const firstSrc = imgSrc(first.container);
    expect(firstSrc.startsWith("http://localhost:8000/thumb/a1.jpg")).toBe(true);
    expect(sigOf(firstSrc)).not.toBeNull();
    expect(mintRequests).toHaveLength(1);
    expect([...mintRequests[0]].sort()).toEqual(["/file/a1/cube.png", "/thumb/a1.jpg"]);

    // Unmounting drops the card's refresh timer; 61 s later the cache is cold.
    first.unmount();
    await flush();
    await advance(61_000);
    expect(grantedFileUrl("/thumb/a1.jpg")).toBeNull();

    const second = render(<AssetCard {...cardProps()} />);
    await flush();

    expect(mintRequests).toHaveLength(2);
    expect(mintRequests[1]).toContain("/thumb/a1.jpg");
    expect(mintRequests[1]).toContain("/file/a1/cube.png");

    const secondSrc = imgSrc(second.container);
    expect(sigOf(secondSrc)).not.toBeNull();
    expect(sigOf(secondSrc)).not.toBe(sigOf(firstSrc));
  });

  it("a card that re-renders while mounted after the minute keeps a signed thumbnail", async () => {
    const view = render(<AssetCard {...cardProps()} />);
    await flush();

    const firstSrc = imgSrc(view.container);
    expect(sigOf(firstSrc)).not.toBeNull();

    // The mounted card's silent refresh re-mints without repainting the <img>.
    await advance(61_000);
    expect(imgSrc(view.container)).toBe(firstSrc);
    expect(grantedFileUrl("/thumb/a1.jpg")).not.toBeNull();

    // A selection toggle is the regression: the card re-reads the cache on every
    // render, so a warm cache is what keeps `src` signed.
    view.rerender(<AssetCard {...cardProps({ selected: true })} />);
    await flush();

    const rerenderedSrc = imgSrc(view.container);
    expect(sigOf(rerenderedSrc)).not.toBeNull();
    expect(sigOf(rerenderedSrc)).not.toBe(sigOf(firstSrc));
  });

  it("the asset page opened after the grant expired gates its body on the first mint", async () => {
    // Nothing is mounted, so the clock passes any earlier expiry unchecked.
    await advance(61_000);

    // Held, so the gate is observable: a mint that resolves in the same
    // microtask drain as the row would never paint "Preparing preview...".
    let release!: () => void;
    grantGate = new Promise<void>(resolve => {
      release = resolve;
    });
    assetsApi.getAsset.mockResolvedValue(PNG_ASSET);
    const view = render(<AssetPage {...pageProps()} />);

    await flush();
    // The row arrived (the heading names it) and the body is still gated.
    expect(screen.getByRole("heading", { name: PNG_ASSET.name })).toBeTruthy();
    expect(screen.getByText("Preparing preview...")).toBeTruthy();
    expect(view.container.querySelector("img")).toBeNull();

    grantGate = null;
    release();
    await flush();
    const img = view.container.querySelector("img");
    expect(sigOf(img?.getAttribute("src"))).not.toBeNull();

    const link = downloadLink();
    const firstHref = link.href;
    expect(sigOf(firstHref)).not.toBeNull();
    expect(link.getAttribute("download")).toBe(PNG_ASSET.filename);

    // The body is rendered by the silent variant, so its src is captured now.
    const bodySrc = imgSrc(view.container);

    // Held open past the TTL: the live anchor re-mints, the page body does not repaint.
    await advance(61_000);
    const refreshed = downloadLink();
    expect(sigOf(refreshed.href)).not.toBeNull();
    expect(sigOf(refreshed.href)).not.toBe(sigOf(firstHref));
    // A mounted model/image keeps the src it painted with: re-rendering it would
    // re-download bytes the browser already holds for a merely re-signed URL.
    expect(imgSrc(view.container)).toBe(bodySrc);
  });

  it("the supporting-file dialog's Download anchor re-mints rather than extending", async () => {
    render(<AssetFilePreview assetId="a1" file={SUPPORTING_FILE} onClose={() => {}} />);
    await flush();

    const link = downloadLink();
    expect(link.getAttribute("href")).toContain("sig=");
    expect(link.getAttribute("download")).toBe(SUPPORTING_FILE.filename);
    const firstSig = sigOf(link.href);

    await advance(61_000);

    const refreshed = downloadLink();
    expect(sigOf(refreshed.href)).not.toBeNull();
    expect(sigOf(refreshed.href)).not.toBe(firstSig);
  });

  it("the asset page's supporting-file row Download anchor re-mints rather than extending", async () => {
    supportingFiles = [SUPPORTING_FILE];
    assetsApi.getAsset.mockResolvedValue({ ...PNG_ASSET, supporting_file_count: 1 });
    render(<AssetPage {...pageProps()} />);
    await flush();
    // The page mounts the panel expanded, so the row is reachable without a
    // menu click - no dialog has to be opened first.
    expect(screen.getByRole("button", { name: `Preview ${SUPPORTING_FILE.filename}` })).toBeTruthy();

    const link = supportingDownloadLink();
    expect(link.getAttribute("href")).toContain("sig=");
    expect(link.getAttribute("download")).toBe(SUPPORTING_FILE.filename);
    const firstSig = sigOf(link.href);

    await advance(61_000);

    const refreshed = supportingDownloadLink();
    expect(sigOf(refreshed.href)).not.toBeNull();
    expect(sigOf(refreshed.href)).not.toBe(firstSig);
  });

  it("the page issues the supporting-file list once, because the panel is expanded by default", async () => {
    assetsApi.getAsset.mockResolvedValue(PNG_ASSET);
    render(<AssetPage {...pageProps()} />);

    // Nothing is listed before the row arrives: the request follows the page's
    // one read rather than racing it.
    expect(listRequests).toEqual([]);
    await flush();

    // Expanded by default means exactly one list and one quota read per page
    // open, which is also why the old "until the panel is expanded" case has no
    // collapsed state to assert on a page.
    expect(listRequests.filter(path => /\/files$/.test(path))).toHaveLength(1);
    expect(listRequests.filter(path => /\/files\/limits$/.test(path))).toHaveLength(1);
  });

  it("the slicer handoff re-mints at click time, not at fetch time", async () => {
    function SlicerHarness({ asset }: { asset: Asset }) {
      const actions = useAssetActions({
        items: [asset],
        setItems: () => {},
        refresh: async () => {},
        handleApiError: () => false,
        slicerSettings: { enabled: true, selected: "orca" },
        engravingSettings: { enabled: false, selected: "lightburn" },
        selectedIds: new Set<string>(),
        bulkSetTags: async () => {},
        onRequestDelete: () => {},
        onAddToProject: () => {},
      });
      return (
        <button type="button" onClick={() => void actions.openInSlicer(asset)}>
          Open in slicer
        </button>
      );
    }

    // The cache is cold and the clock is past any earlier expiry.
    await advance(61_000);

    render(<SlicerHarness asset={STL_ASSET} />);
    await flush();
    const mintsBeforeClick = mintRequests.length;

    // jsdom prints "Not implemented: navigation" when the handler assigns
    // `window.location.href`; that noise is expected and is not asserted on.
    fireEvent.click(screen.getByRole("button", { name: "Open in slicer" }));
    await flush();

    expect(mintRequests.length).toBeGreaterThan(mintsBeforeClick);
    expect(mintRequests[mintRequests.length - 1]).toContain(STL_ASSET.url);
    expect(grantedFileUrl(STL_ASSET.url)).not.toBeNull();
  });
});
