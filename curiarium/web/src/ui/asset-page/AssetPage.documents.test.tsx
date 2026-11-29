// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

/**
 * The grant machinery here is the REAL one: `lib/api/grants` installs itself as
 * the minter on import (exactly as in the app), and only `fetch` is stubbed -
 * `ui/deferredFileGrants.test.tsx`'s precedent. That is what makes "the minter
 * was called with the asset's url" a claim about the production path rather than
 * about a mock.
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
  uploadAssetFile: vi.fn(),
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

import { resetFileGrants } from "../../lib/fileGrants";
import { type Asset } from "../../lib/api/assets";
import { PDF_INLINE_MAX_BYTES, documentPreviewLabel } from "../../lib/documentPreview";
import AssetPage, { type AssetPageProps } from "./AssetPage";

/** Every `POST /file-grants` body path list, one entry per request. */
let mintRequests: string[][] = [];

function makePdf(size: number): Asset {
  return {
    id: "pdf1",
    name: "Prusa manual",
    filename: "prusa-manual.pdf",
    mime: "application/pdf",
    size,
    tags: [],
    url: "/file/pdf1/prusa-manual.pdf",
    supporting_file_count: 0,
  };
}

function installFetch(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const path = String(input).split("?")[0];
    const paths =
      path.endsWith("/file-grants") && (init?.method ?? "GET").toUpperCase() === "POST"
        ? ((JSON.parse(String(init?.body ?? "{}")) as { paths?: string[] }).paths ?? [])
        : [];
    if (paths.length) mintRequests.push(paths);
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
      text: async () => "",
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPdf(asset: Asset) {
  api.getAsset.mockResolvedValue(asset);
  const props: AssetPageProps = {
    assetId: asset.id,
    canContribute: true,
    canDelete: true,
    theme: "light",
  };
  return render(<AssetPage {...props} />);
}

beforeEach(() => {
  resetFileGrants();
  mintRequests = [];
  for (const mock of Object.values(api)) mock.mockReset();
  foldersApi.listFolders.mockReset();
  foldersApi.listFolders.mockResolvedValue([]);
  api.listAssetFiles.mockResolvedValue([]);
  api.listAssetFileLimits.mockResolvedValue({
    count: 0,
    total_bytes: 0,
    max_count: 10,
    max_file_bytes: 0,
    max_total_bytes: 0,
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AssetPage documents", () => {
  it("a PDF asset renders the browser viewer through a file grant and asks for no new endpoint", async () => {
    const pdf = makePdf(2 * 1024 * 1024);
    const fetchMock = installFetch();
    renderPdf(pdf);

    const frame = await screen.findByTitle(pdf.filename);
    const src = frame.getAttribute("src") ?? "";
    // Same-origin, the asset's own url, and signed: the grant is what makes the
    // browser's request authorised, and `inline=1` is what makes the server
    // answer with `Content-Disposition: inline` instead of a download.
    expect(src).toContain(pdf.url);
    expect(src).toContain("sig=");
    expect(src).toContain("inline=1");

    // The minter was asked for the asset's own url (the inline rel too, because
    // that is the rel `fileUrl` looks the grant up by).
    expect(mintRequests.flat()).toContain(pdf.url);

    // No new endpoint: every request the page issued was the ONE existing grant
    // call. No PDF.js chunk, no third-party script, no second viewer backend.
    const urls = fetchMock.mock.calls.map(call => String(call[0]));
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every(url => url.endsWith("/file-grants"))).toBe(true);
  });

  it("a PDF over the inline cap renders a named download instead of an iframe", async () => {
    const pdf = makePdf(PDF_INLINE_MAX_BYTES + 1);
    installFetch();
    const { container } = renderPdf(pdf);

    const label = documentPreviewLabel(pdf, "pdf");
    // The link's own text is the name, the size and the kind: a reader knows
    // which attachment this is without opening it.
    const link = await screen.findByRole("link", { name: label });
    expect(link.getAttribute("href")).toContain(pdf.url);
    expect(container.querySelector("iframe")).toBeNull();
  });
});
