// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The default renderer pulls in three.js; these tests pass their own, so the
// module is only mocked to keep the import graph light and to make the default
// explicit rather than accidental.
vi.mock("../ModelViewer", () => ({
  ModelSnapshot: () => null,
  generateModelSnapshot: vi.fn(),
}));

import type { BundleCover, BundleDetectItem } from "../../lib/api/bundles";
import { SNAPSHOT_MAX_DEVICE_EDGE, snapshotSize } from "../../lib/snapshotRenderer";
import { COVER_SNAPSHOT_SIZE, primeModelCovers } from "./bundleCovers";

/** A detected bundle whose only interesting field here is its cover. */
function makeRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return {
    key: "Gear_bearing",
    rel_path: "Gear_bearing",
    title: "Gear bearing",
    name_suggestion: "Gear bearing",
    creator: null,
    licence: null,
    licence_url: null,
    source_url: null,
    detector: "thingiverse-readme",
    confidence: "high",
    metadata_shape: "root-docs",
    description_excerpt: null,
    model_count: 2,
    image_count: 0,
    text_count: 1,
    other_count: 0,
    cover: {
      asset_id: null,
      rel_path: null,
      reason: "none",
      url: null,
      thumb_url: null,
    },
    assets_total: 3,
    status: "ready",
    blocked_reason: null,
    archive: null,
    existing_project_id: null,
    existing_project_name: null,
    dismissed: false,
    ...overrides,
  };
}

function previewCover(overrides: Partial<BundleCover> = {}): BundleCover {
  return {
    asset_id: "asset-9",
    rel_path: "models/gear.stl",
    reason: "model-preview",
    url: "/file/asset-9/gear.stl",
    thumb_url: null,
    ...overrides,
  };
}

/** A real 1x1 PNG (69 bytes): the server's image check accepts these bytes, so
 *  the persisted cover can be asserted byte-for-byte. */
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQD3A0FDAAAAAElFTkSuQmCC";

/** The fixture's bytes, derived from the same constant rather than retyped. */
function decode(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function expectBytes(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i += 1) {
    expect(actual[i]).toBe(expected[i]);
  }
}

/** jsdom's `Blob` has no `arrayBuffer()`, so the bytes are read its way. */
function readBytes(blob: Blob): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

/** The recorded requests of a stubbed transport, understood the same way the
 *  production client makes them. */
type TransportCall = { url: string; method: string; body: FormData | null };

/** Serves the API from memory and records every request, so the REAL default
 *  `save` (`uploadGeneratedThumbnail`) can be exercised end to end. */
function stubThumbnailTransport(status: number, payload: unknown): TransportCall[] {
  const calls: TransportCall[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const body = init?.body instanceof FormData ? init.body : null;
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase(), body });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
      text: async () => (typeof payload === "string" ? payload : JSON.stringify(payload)),
    } as Response;
  });
  return calls;
}

/** The regression pin: the render's own URL must never become a request. */
function dataUrlCalls(calls: TransportCall[]): TransportCall[] {
  return calls.filter(call => call.url.startsWith("data:"));
}

/** The browser-loadable form of a cover path: the production-safety assertion is
 *  that the renderer receives this, never the raw API-relative path. */
function mediaUrl(rel: string): string {
  return `https://api.example.test${rel}?sig=1`;
}

const consoleWarn = vi.spyOn(console, "warn");

beforeEach(() => {
  consoleWarn.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("primeModelCovers", () => {
  it("generates and persists a derived preview exactly once", async () => {
    const render = vi.fn(async () => `data:image/png;base64,${PNG_1X1_BASE64}`);
    const save = vi.fn(async () => ({}));

    const saved = await primeModelCovers([makeRow({ cover: previewCover() })], {
      mediaUrl,
      render,
      save,
    });

    expect(saved).toBe(1);
    expect(render).toHaveBeenCalledTimes(1);
    const [url, ext, width, height, theme] = render.mock.calls[0] as unknown as [
      string,
      string,
      number,
      number,
      string,
    ];
    expect(url).toBe(mediaUrl("/file/asset-9/gear.stl"));
    expect(ext).toBe("stl");
    expect(width).toBe(COVER_SNAPSHOT_SIZE);
    expect(height).toBe(COVER_SNAPSHOT_SIZE);
    expect(theme).toBe("light");

    expect(save).toHaveBeenCalledTimes(1);
    const [assetId, blob] = save.mock.calls[0] as unknown as [string, Blob];
    expect(assetId).toBe("asset-9");
    expect(blob).toBeInstanceOf(Blob);
    expect(blob.type).toBe("image/png");
    expectBytes(await readBytes(blob), decode(PNG_1X1_BASE64));
  });

  it("persists a cover through the real upload endpoint, never the rendered data URL", async () => {
    const calls = stubThumbnailTransport(200, { id: "asset-9" });
    const render = vi.fn(async () => `data:image/png;base64,${PNG_1X1_BASE64}`);

    // No `save`: the default is the production `uploadGeneratedThumbnail`.
    const saved = await primeModelCovers([makeRow({ cover: previewCover() })], { mediaUrl, render });

    expect(saved).toBe(1);
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.url).toMatch(/\/asset\/asset-9\/thumbnail-generated$/);
    expect(call.method).toBe("POST");
    expect(dataUrlCalls(calls)).toEqual([]);

    const file = call.body?.get("file");
    expect(file).toBeInstanceOf(Blob);
    const blob = file as Blob;
    expect(blob.type).toBe("image/png");
    expectBytes(await readBytes(blob), decode(PNG_1X1_BASE64));
  });

  it("skips a served image, an unregistered path and an empty cover", async () => {
    const render = vi.fn(async () => `data:image/png;base64,${PNG_1X1_BASE64}`);
    const save = vi.fn(async () => ({}));

    const saved = await primeModelCovers(
      [
        // Already has a thumbnail: nothing to derive.
        makeRow({
          key: "Served",
          cover: previewCover({ thumb_url: "/thumb/asset-9.jpg?v=4" }),
        }),
        // The image is referenced but never registered: no asset to save onto.
        makeRow({
          key: "Unregistered",
          cover: {
            asset_id: null,
            rel_path: "images/hero.jpg",
            reason: "largest-image-unregistered",
            url: null,
            thumb_url: null,
          },
        }),
        // Genuinely nothing renderable.
        makeRow({
          key: "Nothing",
          cover: previewCover({ asset_id: null, rel_path: null, reason: "none", url: null }),
        }),
      ],
      { mediaUrl, render, save },
    );

    expect(saved).toBe(0);
    expect(render).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();
  });

  it("keeps going after a failed save and never rejects", async () => {
    const render = vi.fn(async () => `data:image/png;base64,${PNG_1X1_BASE64}`);
    const save = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({});

    const rows = [
      makeRow({
        key: "First",
        cover: previewCover({ asset_id: "asset-1", url: "/file/asset-1/a.stl" }),
      }),
      makeRow({
        key: "Second",
        cover: previewCover({ asset_id: "asset-2", url: "/file/asset-2/b.stl" }),
      }),
    ];

    await expect(primeModelCovers(rows, { mediaUrl, render, save })).resolves.toBe(1);
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0]).toBe("asset-2");
    expect(consoleWarn).toHaveBeenCalledTimes(1);
  });
});

describe("COVER_SNAPSHOT_SIZE", () => {
  it("asks for exactly the shared ceiling: one number, no drift", () => {
    expect(COVER_SNAPSHOT_SIZE).toBe(SNAPSHOT_MAX_DEVICE_EDGE);
  });

  it("stays bit-for-bit identical on a dpr 2 display, where the renderer already doubled", () => {
    // 1024 logical at dpr 2 is clamped back to 512 logical = 1024 device, which
    // is exactly the buffer a cover produced before this ticket. Only the 1x
    // display changes.
    expect(snapshotSize(COVER_SNAPSHOT_SIZE, COVER_SNAPSHOT_SIZE, 2)).toEqual({
      width: 512,
      height: 512,
    });
  });

  it("is the one real win on a dpr 1 display: 512 device becomes 1024", () => {
    expect(snapshotSize(COVER_SNAPSHOT_SIZE, COVER_SNAPSHOT_SIZE, 1)).toEqual({
      width: 1024,
      height: 1024,
    });
  });
});
