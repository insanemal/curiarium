// @vitest-environment jsdom
import { StrictMode } from "react";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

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
import {
  MAX_INLINE_TEXT_BYTES,
  PDF_INLINE_MAX_BYTES,
  documentPreviewLabel,
} from "../../lib/documentPreview";
import AssetPage, { type AssetPageProps } from "./AssetPage";
import { previewTile } from "../asset-grid/assetGridMeta";

/** Every `POST /file-grants` body path list, one entry per request. */
let mintRequests: string[][] = [];

/**
 * Every request the page issued, in order. The availability probe's ordering
 * claim ("only AFTER the grant mint") is a claim about this list, so it records
 * every kind rather than counting any one alone.
 *
 * A text document adds a third kind: the body read. It is told apart from the
 * probe by the header, because both are GETs of a signed `inline=1` URL and only
 * the probe asks for a range.
 */
type RequestRecord = {
  kind: "mint" | "probe" | "body";
  url: string;
  method: string;
  range: string | null;
};

let requests: RequestRecord[] = [];

function probeRequests(): RequestRecord[] {
  return requests.filter(record => record.kind === "probe");
}

function bodyRequests(): RequestRecord[] {
  return requests.filter(record => record.kind === "body");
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
 * The page's fetch surface: `POST /file-grants` mints, a ranged GET is the PDF
 * availability probe, and any other GET is a text body read.
 *
 * `probeStatus` is how a test makes the row's bytes missing (404) or present
 * (206, the real answer to `Range: bytes=0-0`); `body` is what a text read
 * answers, decoded the way a real response body would be (a `Uint8Array` goes
 * through `Response.text()`, so invalid UTF-8 surfaces as U+FFFD rather than a
 * hand-written string).
 */
function installFetch(
  probeStatus = 206,
  body: string | Uint8Array | null = null,
): ReturnType<typeof vi.fn> {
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
    const range = new Headers(init?.headers ?? {}).get("Range");
    if (range !== null) {
      requests.push({ kind: "probe", url, method, range });
      return {
        ok: probeStatus >= 200 && probeStatus < 300,
        status: probeStatus,
        json: async () => ({}),
        text: async () => "",
      };
    }
    requests.push({ kind: "body", url, method, range: null });
    if (body === null) {
      // No body supplied: the read fails the way a missing row does, which no
      // text case here should reach (the cap and the markup predicate gate it).
      return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    }
    const text = typeof body === "string" ? body : await new Response(body).text();
    return { ok: true, status: 200, json: async () => ({}), text: async () => text };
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

  it("renders a .txt body inline, through the same signed inline grant the download uses", async () => {
    // `/file/?inline=1` answers `text/plain; charset=utf-8`, so the body is read
    // here and painted as text. The page mints the body's inline rel in the SAME
    // batch as the download's: the server 401s an `?inline` request the grant was
    // not signed for, and a second mint would be a round trip this page does not
    // need.
    // Real markup sits in the body on purpose: a text read must paint it as
    // source, never hand it to the HTML parser. The `onerror` payload calls a
    // NAME, not a native dialog: `noNativeDialogs.test.ts` scans every source for
    // a native alert/confirm call, and this file must not be the exception that
    // breaks it.
    const body = "first line\n<img src=x onerror=steal()>\n<b>not bold</b>\nsecond line\n";
    const notes = makeDoc({
      id: "txt1",
      name: "Notes",
      filename: "notes.txt",
      mime: "text/plain",
      size: body.length,
      url: "/file/txt1/notes.txt",
    });
    installFetch(206, body);
    const { container } = renderAsset(notes);

    const pre = await waitFor(() => {
      const found = container.querySelector("pre");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(pre.textContent).toBe(body);
    // The source is what a reader sees, markup and all.
    expect(pre.textContent).toContain("<img src=x onerror=steal()>");
    expect(pre.textContent).toContain("<b>not bold</b>");
    // Nothing was parsed into an element. This is what makes the "render as
    // HTML" mutation red for the right reason: `dangerouslySetInnerHTML` (or any
    // parser) would produce an `img`/`b` element here, and the page would be
    // executing a stored script rather than showing text.
    expect(pre.querySelector("img")).toBeNull();
    expect(pre.querySelector("b")).toBeNull();

    const bodies = bodyRequests();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].url).toContain(`${notes.url}?inline=1`);
    expect(bodies[0].url).toContain("sig=");
    // The inline read is signed, not a bare GET: that is what the grant buys.
    expect(bodies[0].url).not.toBe(`${notes.url}?inline=1`);

    expect(mintRequests.flat()).toContain(`${notes.url}?inline=1`);
    expect(requests.filter(record => record.kind === "mint")).toHaveLength(1);
    // No probe: nothing here is framed, so there is no availability question.
    expect(probeRequests()).toHaveLength(0);
  });

  it("renders a .md body literally: the modal's Markdown branch is not reused", async () => {
    // The supporting-file modal parses markdown into an `<h1>` and a `<strong>`;
    // `/file/` answers plain text and this page never parses it, so the source
    // itself is what a reader sees.
    const body = "# Title\n\n**bold**";
    const readme = makeDoc({
      id: "md1",
      name: "README",
      filename: "readme.md",
      mime: "text/markdown",
      size: body.length,
      url: "/file/md1/readme.md",
    });
    installFetch(206, body);
    const { container } = renderAsset(readme);

    const pre = await waitFor(() => {
      const found = container.querySelector("pre");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(pre.textContent).toContain("# Title");
    expect(pre.textContent).toBe(body);

    // Scoped to the preview pane: the PAGE's own `<h1>` is the asset name, so a
    // container-wide "no h1" would fail for a reason that has nothing to do with
    // markdown. A reused Markdown branch would put both of these inside the pane.
    const pane = pre.parentElement as HTMLElement;
    expect(pane.querySelector("h1")).toBeNull();
    expect(pane.querySelector("strong")).toBeNull();
  });

  it("a .txt over the inline cap renders a named download and reads no body at all", async () => {
    // The cap is a client-side gate BEFORE the fetch: an over-cap row costs the
    // same one request as a download link and never pulls a megabyte the page
    // would refuse to paint.
    const notes = makeDoc({
      id: "txt2",
      name: "Huge notes",
      filename: "huge.txt",
      mime: "text/plain",
      size: MAX_INLINE_TEXT_BYTES + 1,
      url: "/file/txt2/huge.txt",
    });
    installFetch(206, "never read");
    const { container } = renderAsset(notes);

    const link = await screen.findByRole("link", { name: documentPreviewLabel(notes, "text") });
    expect(link.getAttribute("href")).toContain(notes.url);
    expect(container.querySelector("pre")).toBeNull();
    expect(bodyRequests()).toHaveLength(0);
    expect(probeRequests()).toHaveLength(0);

    // The page's own Download button survives the fallback.
    expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
    expect(await screen.findByText("This text file is too large to preview inline.")).toBeTruthy();
  });

  it("paints invalid UTF-8 as replacement characters, never an alert", async () => {
    // MEASURED FACT: a `.txt` row can hold bytes that are not UTF-8 (a renamed
    // binary, a latin-1 log). The decoder replaces them rather than throwing, so
    // the read succeeds and the page has an honest body instead of an error.
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0xff, 0xfe, 0x00, 0x81, 0x41]);
    // Decoded for real, never hand-written: this is the same string the browser's
    // `Response.text()` produces for these bytes.
    const body = await new Response(bytes).text();
    expect(body).toContain("\uFFFD");

    const notes = makeDoc({
      id: "txt3",
      name: "Odd bytes",
      filename: "notes.txt",
      mime: "text/plain",
      size: bytes.length,
      url: "/file/txt3/notes.txt",
    });
    installFetch(206, bytes);
    const { container } = renderAsset(notes);

    const pre = await waitFor(() => {
      const found = container.querySelector("pre");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(pre.textContent).toBe(body);
    expect(pre.textContent).toContain("\uFFFD");
    // Not an error: replacement characters ARE the body, so no alert paints and
    // the download fallback does not take the pane over - the page's own
    // "Download" button is what a reader saves the file with from here.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      screen.queryByRole("link", { name: documentPreviewLabel(notes, "text") }),
    ).toBeNull();
    expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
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

    // The modal fallback is the ONE placeholder the card face also draws
    // (`previewTile`), so the page's sentence is read from the same function the
    // grid reads: a page-local sentence would fail this lookup.
    await screen.findByText(previewTile(sketch).line);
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
