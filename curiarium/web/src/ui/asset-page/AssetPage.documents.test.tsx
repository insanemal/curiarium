// @vitest-environment jsdom
import { StrictMode } from "react";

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

/**
 * Every request the page issued, in order. The availability probe's ordering
 * claim ("only AFTER the grant mint") is a claim about this list, so it records
 * both kinds rather than counting either alone.
 */
type RequestRecord = {
  kind: "mint" | "probe";
  url: string;
  method: string;
  range: string | null;
};

let requests: RequestRecord[] = [];

function probeRequests(): RequestRecord[] {
  return requests.filter(record => record.kind === "probe");
}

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

/** The PDF fixture with the identity fields a non-PDF case needs. */
function makeDoc(overrides: Partial<Asset>): Asset {
  return { ...makePdf(2 * 1024 * 1024), ...overrides };
}

/**
 * The page's fetch surface: `POST /file-grants` mints, everything else is the
 * PDF availability probe. `probeStatus` is how a test makes the row's bytes
 * missing (404) or present (206, the real answer to `Range: bytes=0-0`).
 */
function installFetch(probeStatus = 206): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const path = url.split("?")[0];
    const method = (init?.method ?? "GET").toUpperCase();
    if (path.endsWith("/file-grants") && method === "POST") {
      const paths = ((JSON.parse(String(init?.body ?? "{}")) as { paths?: string[] }).paths ?? []);
      if (paths.length) mintRequests.push(paths);
      requests.push({ kind: "mint", url, method, range: null });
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
    }
    requests.push({
      kind: "probe",
      url,
      method,
      range: new Headers(init?.headers ?? {}).get("Range"),
    });
    return {
      ok: probeStatus >= 200 && probeStatus < 300,
      status: probeStatus,
      json: async () => ({}),
      text: async () => "",
    };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderAsset(asset: Asset) {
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
  requests = [];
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
  it("a PDF asset renders the browser viewer through a signed, inline URL and a separate download", async () => {
    const pdf = makePdf(2 * 1024 * 1024);
    // 206 is what the real server answers to `Range: bytes=0-0` when the bytes exist.
    const fetchMock = installFetch(206);
    renderAsset(pdf);

    const frame = await screen.findByTitle(pdf.filename);
    const src = frame.getAttribute("src") ?? "";
    // Same-origin, the asset's own url, and signed: the grant is what makes the
    // browser's request authorised, and `inline=1` is what makes the server
    // answer with `Content-Disposition: inline` instead of a download.
    expect(src).toContain(pdf.url);
    expect(src).toContain("sig=");
    expect(src).toContain("inline=1");

    // The download asks for the OPPOSITE: the same rel with no inline flag, so
    // the server answers an attachment and the browser saves the file.
    const download = screen.getByRole("link", { name: "Download" });
    const href = download.getAttribute("href") ?? "";
    expect(href).toContain(pdf.url);
    expect(href).not.toContain("inline");

    // The minter was asked for the asset's own url (the inline rel too, because
    // that is the rel `fileUrl` looks the grant up by).
    expect(mintRequests.flat()).toContain(pdf.url);

    // The probe is exactly one request, a ranged GET, and it went out only after
    // the mint that signed it: the URL is signed, so the probe is also the
    // frame's grant warm-up.
    const probes = probeRequests();
    expect(probes).toHaveLength(1);
    expect(probes[0].method).toBe("GET");
    expect(probes[0].range).toBe("bytes=0-0");
    expect(probes[0].url).toContain(`${pdf.url}?inline=1`);
    const mintIndex = requests.findIndex(record => record.kind === "mint");
    expect(mintIndex).toBeGreaterThanOrEqual(0);
    expect(requests.indexOf(probes[0])).toBeGreaterThan(mintIndex);

    // No new endpoint: every request the page issued was either the ONE existing
    // grant call or that one probe. No PDF.js chunk, no third-party script, no
    // second viewer backend.
    const urls = fetchMock.mock.calls.map(call => String(call[0]));
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every(url => url.endsWith("/file-grants") || url.includes("inline=1"))).toBe(true);
  });

  it("issues exactly one probe in a StrictMode tree and still frames the PDF", async () => {
    // Measured: this suite does NOT reproduce React 18's dev-only double effect
    // invocation (one effect run is what the probe records either way), so this
    // pins the count rather than proving the ref guard. The guard itself is there
    // for the real dev bundle, where a second ranged GET of the same signed URL
    // would be a duplicate request and the FIRST answer must be the one that
    // paints.
    const pdf = makePdf(2 * 1024 * 1024);
    installFetch(206);
    api.getAsset.mockResolvedValue(pdf);
    render(
      <StrictMode>
        <AssetPage assetId={pdf.id} canContribute canDelete theme="light" />
      </StrictMode>,
    );

    await screen.findByTitle(pdf.filename);
    expect(probeRequests()).toHaveLength(1);
  });

  it("a PDF over the inline cap renders a named download instead of an iframe", async () => {
    const pdf = makePdf(PDF_INLINE_MAX_BYTES + 1);
    installFetch();
    const { container } = renderAsset(pdf);

    const label = documentPreviewLabel(pdf, "pdf");
    // The link's own text is the name, the size and the kind: a reader knows
    // which attachment this is without opening it.
    const link = await screen.findByRole("link", { name: label });
    expect(link.getAttribute("href")).toContain(pdf.url);
    expect(container.querySelector("iframe")).toBeNull();
  });

  it("an html asset renders a named download and no frame at all", async () => {
    // `/file/` refuses markup inline (an inline `text/html` on our own origin
    // would be stored XSS), so the client never frames it: no iframe, and no
    // probe either, because there is no frame to ask about.
    const html = makeDoc({
      id: "html1",
      name: "Old README",
      filename: "readme.html",
      mime: "text/html",
      url: "/file/html1/readme.html",
    });
    installFetch();
    const { container } = renderAsset(html);

    // The sentence names the real reason: the ROUTE refuses markup inline, which
    // is a different reason from a plain text file simply having no reader here.
    await screen.findByText(
      "This is a web page: the API never serves one inline. Download it instead.",
    );
    const link = screen.getByRole("link", { name: documentPreviewLabel(html, "text") });
    expect(link.getAttribute("href")).toContain(html.url);
    expect(link.getAttribute("href")).not.toContain("inline");
    expect(container.querySelector("iframe")).toBeNull();
    expect(probeRequests()).toHaveLength(0);
  });

  it("a plain text asset is a download for the page's own reason, not the route's", async () => {
    // Same affordance, different cause: `text/plain` IS served inline, it just has
    // no reader on this page - so the sentence must not claim the API refused it.
    const notes = makeDoc({
      id: "txt1",
      name: "Notes",
      filename: "notes.txt",
      mime: "text/plain",
      url: "/file/txt1/notes.txt",
    });
    installFetch();
    renderAsset(notes);

    await screen.findByText("Text documents download rather than preview on this page.");
    const link = screen.getByRole("link", { name: documentPreviewLabel(notes, "text") });
    expect(link.getAttribute("href")).toContain(notes.url);
    expect(probeRequests()).toHaveLength(0);
  });

  it("an unrenderable type keeps the plain placeholder: no frame, no probe, no download", async () => {
    const sketch = makeDoc({
      id: "a4",
      name: "Sketch",
      filename: "widget.skp",
      mime: "application/octet-stream",
      url: "/file/a4/widget.skp",
    });
    installFetch();
    const { container } = renderAsset(sketch);

    await screen.findByText("Preview unavailable");
    expect(container.querySelector("iframe")).toBeNull();
    expect(probeRequests()).toHaveLength(0);
    // "No download" is about the PREVIEW BODY (the page's own Download button is
    // always there): the body offers no named link for this file.
    expect(screen.queryByRole("link", { name: documentPreviewLabel(sketch, "unsupported") })).toBeNull();
  });

  it("a probe that answers 404 renders no iframe, an honest sentence and the download", async () => {
    // MEASURED FACT: 34 of 300 sampled live rows answered 404 - the row outlived
    // its bytes - and a frame on one of those paints the browser's own error page
    // inside our chrome.
    const pdf = makePdf(2 * 1024 * 1024);
    installFetch(404);
    const { container } = renderAsset(pdf);

    await screen.findByText("This record points at a file the API cannot serve right now.");
    expect(container.querySelector("iframe")).toBeNull();

    const link = screen.getByRole("link", { name: documentPreviewLabel(pdf, "pdf") });
    expect(link.getAttribute("href")).toContain(pdf.url);
    // A download, not a preview: no inline flag on the honest fallback either.
    expect(link.getAttribute("href")).not.toContain("inline");
    expect(probeRequests()).toHaveLength(1);
  });
});
