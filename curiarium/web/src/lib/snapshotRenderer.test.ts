// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";

import {
  SNAPSHOT_MAX_DEVICE_EDGE,
  SNAPSHOT_RENDERER_OPTIONS,
  SnapshotRendererPool,
  snapshotPixelRatio,
  snapshotSize,
} from "./snapshotRenderer";
import { PREVIEW_JOB_BUDGET_MS, PREVIEW_SESSION_BUDGET_MS } from "./previewQueue";

/**
 * Sources come from Vite's raw glob rather than `node:fs`, in the idiom of
 * `noNativeDialogs.test.ts` and `fileGrantRenderSites.test.ts`: the app has no
 * `@types/node` and must not gain one, so the glob keeps this file typechecked
 * by the `vite/client` types already configured.
 *
 * Keys are relative to this test file, e.g. `"../ui/ModelViewer.tsx"`.
 */
const RAW_SOURCES = import.meta.glob("../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** This test lives in `src/lib`, and glob keys are relative to it. */
const SELF_DIR = "lib";

/**
 * Glob keys are relative to this file (`"./snapshotRenderer.ts"`,
 * `"../ui/ModelViewer.tsx"`); resolve them to paths relative to `src` without
 * pulling in `node:path`.
 */
function toSourcePath(globKey: string): string {
  const resolved: string[] = [];
  for (const segment of `${SELF_DIR}/${globKey}`.split("/")) {
    if (segment === "..") resolved.pop();
    else if (segment && segment !== ".") resolved.push(segment);
  }
  return resolved.join("/");
}

const TEST_FILE = /\.test\.tsx?$/;

/** Every non-test `.ts`/`.tsx` source under `src`, keyed by `src`-relative path.
 *  Tests are excluded because a test legitimately stubs `devicePixelRatio`; the
 *  rule this guards is about production code. */
const SOURCES: Record<string, string> = {};
for (const [globKey, text] of Object.entries(RAW_SOURCES)) {
  const file = toSourcePath(globKey);
  if (!TEST_FILE.test(file)) SOURCES[file] = text;
}

/**
 * Reads one scanned source, refusing to continue on a missing key: a glob that
 * silently stopped matching would turn every source assertion below into a
 * vacuous pass.
 */
function source(file: string): string {
  const text = SOURCES[file];
  if (text === undefined) {
    const keys = Object.keys(SOURCES).sort().join(", ");
    throw new Error(`scanned source ${file} is missing; glob keys were: ${keys}`);
  }
  return text;
}

type FakeRenderer = {
  domElement: HTMLCanvasElement;
  setPixelRatio: ReturnType<typeof vi.fn>;
  setSize: ReturnType<typeof vi.fn>;
  render: ReturnType<typeof vi.fn>;
  renderLists: { dispose: ReturnType<typeof vi.fn> };
  forceContextLoss: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
};

function createFakeRenderer(): FakeRenderer {
  return {
    domElement: document.createElement("canvas"),
    setPixelRatio: vi.fn(),
    setSize: vi.fn(),
    render: vi.fn(),
    renderLists: { dispose: vi.fn() },
    forceContextLoss: vi.fn(),
    dispose: vi.fn(),
  };
}

/** The pool only touches the members above; a real renderer needs a live GL context. */
function asRenderer(fake: FakeRenderer): THREE.WebGLRenderer {
  return fake as unknown as THREE.WebGLRenderer;
}

type Harness = {
  pool: SnapshotRendererPool;
  factory: ReturnType<typeof vi.fn>;
  created: FakeRenderer[];
};

function harness(): Harness {
  const created: FakeRenderer[] = [];
  const factory = vi.fn((): THREE.WebGLRenderer => {
    const fake = createFakeRenderer();
    created.push(fake);
    return asRenderer(fake);
  });
  const pool = new SnapshotRendererPool({ createRenderer: factory });
  return { pool, factory, created };
}

function flush(): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, 0);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("SnapshotRendererPool renderer reuse", () => {
  it("reuses one renderer across 50 sequential previews", async () => {
    const { pool, factory } = harness();
    const seen = new Set<THREE.WebGLRenderer>();

    for (let i = 0; i < 50; i += 1) {
      const handle = await pool.acquire();
      seen.add(handle.renderer);
      handle.release();
    }

    expect(factory).toHaveBeenCalledTimes(1);
    expect(seen.size).toBe(1);
    pool.dispose();
  });

  it("creates the renderer lazily, not when the pool is constructed", async () => {
    const { pool, factory } = harness();

    expect(factory).not.toHaveBeenCalled();

    const handle = await pool.acquire();
    expect(factory).toHaveBeenCalledTimes(1);
    handle.release();
    pool.dispose();
  });

  it("frees the per-job render lists on release without disposing the renderer", async () => {
    const { pool, created } = harness();

    for (let i = 0; i < 3; i += 1) {
      const handle = await pool.acquire();
      handle.release();
    }

    const renderer = created[0];
    expect(renderer.renderLists.dispose).toHaveBeenCalledTimes(3);
    expect(renderer.forceContextLoss).not.toHaveBeenCalled();
    expect(renderer.dispose).not.toHaveBeenCalled();
    pool.dispose();
  });

  it("makes release idempotent", async () => {
    const { pool, created } = harness();
    const handle = await pool.acquire();

    handle.release();
    handle.release();

    expect(created[0].renderLists.dispose).toHaveBeenCalledTimes(1);

    // The lock chain still works after the double release.
    const next = await pool.acquire();
    expect(next.renderer).toBe(handle.renderer);
    next.release();
    pool.dispose();
  });
});

describe("SnapshotRendererPool lock", () => {
  it("serialises concurrent jobs so only one holds the renderer at a time", async () => {
    const { pool } = harness();
    let live = 0;
    let maxLive = 0;

    const acquireTracked = async () => {
      const handle = await pool.acquire();
      live += 1;
      maxLive = Math.max(maxLive, live);
      return {
        renderer: handle.renderer,
        release: () => {
          live -= 1;
          handle.release();
        },
      };
    };

    const first = await acquireTracked();
    let secondResolved = false;
    let thirdResolved = false;
    const secondPromise = acquireTracked().then(handle => {
      secondResolved = true;
      return handle;
    });
    const thirdPromise = acquireTracked().then(handle => {
      thirdResolved = true;
      return handle;
    });

    await flush();
    expect(secondResolved).toBe(false);
    expect(thirdResolved).toBe(false);

    first.release();
    const second = await secondPromise;
    expect(secondResolved).toBe(true);
    expect(thirdResolved).toBe(false);

    second.release();
    const third = await thirdPromise;
    expect(thirdResolved).toBe(true);
    third.release();

    expect(maxLive).toBe(1);
    pool.dispose();
  });

  it("does not poison the lock when the renderer cannot be created", async () => {
    const creationError = new Error("snapshot renderer could not be created");
    const created: FakeRenderer[] = [];
    let attempts = 0;
    const factory = vi.fn((): THREE.WebGLRenderer => {
      attempts += 1;
      if (attempts === 1) throw creationError;
      const fake = createFakeRenderer();
      created.push(fake);
      return asRenderer(fake);
    });
    const pool = new SnapshotRendererPool({ createRenderer: factory });

    await expect(pool.acquire()).rejects.toThrow(creationError.message);

    // Without the fix the second acquire waits on a lock chain that never
    // resolves. Race it against a real timer so a regression fails the test
    // instead of hanging the suite.
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const hung = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        reject(new Error("acquire() hung after a failed renderer creation"));
      }, 1000);
    });

    let handle: Awaited<ReturnType<SnapshotRendererPool["acquire"]>>;
    try {
      handle = await Promise.race([pool.acquire(), hung]);
    } finally {
      clearTimeout(timeoutId);
    }

    expect(factory).toHaveBeenCalledTimes(2);
    expect(handle.renderer).toBe(asRenderer(created[0]));
    handle.release();
    pool.dispose();
  });
});

describe("SnapshotRendererPool context loss", () => {
  it("builds a fresh renderer after the WebGL context is lost", async () => {
    const { pool, factory, created } = harness();
    const first = await pool.acquire();
    first.release();

    created[0].domElement.dispatchEvent(new Event("webglcontextlost"));

    // The dropped renderer is disposed, but never force-lost (already gone).
    expect(created[0].dispose).toHaveBeenCalledTimes(1);
    expect(created[0].forceContextLoss).not.toHaveBeenCalled();

    const second = await pool.acquire();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(second.renderer).not.toBe(first.renderer);
    second.release();
    pool.dispose();
  });
});

describe("SnapshotRendererPool dispose", () => {
  it("tears the renderer down, ignores later context loss, and can start over", async () => {
    const { pool, factory, created } = harness();
    const handle = await pool.acquire();
    handle.release();
    const renderer = created[0];

    pool.dispose();
    expect(renderer.forceContextLoss).toHaveBeenCalledTimes(1);
    expect(renderer.dispose).toHaveBeenCalledTimes(1);

    // The listener is detached: a stray event must not reach the pool.
    renderer.domElement.dispatchEvent(new Event("webglcontextlost"));
    expect(renderer.dispose).toHaveBeenCalledTimes(1);

    const fresh = await pool.acquire();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(fresh.renderer).not.toBe(handle.renderer);
    fresh.release();
    pool.dispose();
  });
});

describe("SNAPSHOT_RENDERER_OPTIONS", () => {
  it("keeps the three factory options verbatim", () => {
    expect(SNAPSHOT_RENDERER_OPTIONS).toEqual({
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
  });
});

describe("snapshotPixelRatio", () => {
  it("passes dpr 1 and dpr 2 through unchanged (AC-2)", () => {
    vi.stubGlobal("devicePixelRatio", 1);
    expect(snapshotPixelRatio()).toBe(1);

    vi.stubGlobal("devicePixelRatio", 2);
    expect(snapshotPixelRatio()).toBe(2);
  });

  it("caps a 3x display at 2 (AC-2)", () => {
    vi.stubGlobal("devicePixelRatio", 3);
    expect(snapshotPixelRatio()).toBe(2);
  });

  it("treats a zero and an absent devicePixelRatio as 1 (AC-2)", () => {
    vi.stubGlobal("devicePixelRatio", 0);
    expect(snapshotPixelRatio()).toBe(1);

    vi.stubGlobal("devicePixelRatio", undefined);
    expect(snapshotPixelRatio()).toBe(1);
  });
});

describe("snapshotSize", () => {
  it("leaves a 1024x1024 cover alone at ratio 1: a 1024x1024 device buffer, 4.0 MiB (AC-1)", () => {
    expect(snapshotSize(1024, 1024, 1)).toEqual({ width: 1024, height: 1024 });
  });

  it("halves a 1024x1024 cover at ratio 2 so the DEVICE buffer stays 1024x1024 (AC-1)", () => {
    // A second multiplier at the call site would ask for a 2048x2048 buffer -
    // 16.0 MiB and 47.8 ms per frame, the measured wrong answer. The renderer
    // already multiplies by the ratio, so the clamp has to divide by it.
    expect(snapshotSize(1024, 1024, 2)).toEqual({ width: 512, height: 512 });
  });

  it("preserves the aspect ratio of a wide box (AC-1)", () => {
    expect(snapshotSize(2400, 1800, 1)).toEqual({ width: 1024, height: 768 });
  });

  it("never upscales a small card at ratio 2 (AC-1)", () => {
    expect(snapshotSize(240, 180, 2)).toEqual({ width: 240, height: 180 });
  });

  it("leaves a 300x225 card untouched at ratio 1, so its bytes do not change (AC-3)", () => {
    expect(snapshotSize(300, 225, 1)).toEqual({ width: 300, height: 225 });
  });

  it("never returns 0 for a 1x1 box (AC-1)", () => {
    expect(snapshotSize(1, 1, 2)).toEqual({ width: 1, height: 1 });
  });

  it("yields a 1px buffer, not NaN, for a degenerate box (AC-1)", () => {
    const boxes: Array<[number, number]> = [
      [0, 0],
      [Number.NaN, Number.NaN],
      [0, 300],
      [Number.POSITIVE_INFINITY, 10],
    ];
    for (const [width, height] of boxes) {
      const size = snapshotSize(width, height, 2);
      expect(Number.isNaN(size.width)).toBe(false);
      expect(Number.isNaN(size.height)).toBe(false);
      expect(size.width).toBeGreaterThanOrEqual(1);
      expect(size.height).toBeGreaterThanOrEqual(1);
    }
  });

  // The renderer keeps `Math.floor(logical * ratio)` device pixels and the ratio
  // is capped at 2, so a clamped size can never round its way past the ceiling.
  it.each([
    { width: 1024, height: 1024, ratio: 1 },
    { width: 1024, height: 1024, ratio: 2 },
    { width: 2400, height: 1800, ratio: 1 },
    { width: 2400, height: 1800, ratio: 2 },
    { width: 3000, height: 500, ratio: 1.5 },
    { width: 4096, height: 2160, ratio: 2 },
  ])(
    "keeps the device long edge at the ceiling for $width x $height at ratio $ratio (AC-1)",
    ({ width, height, ratio }) => {
      const size = snapshotSize(width, height, ratio);
      const deviceLongEdge = Math.floor(Math.max(size.width, size.height) * ratio);

      expect(Math.max(width, height) * ratio).toBeGreaterThanOrEqual(SNAPSHOT_MAX_DEVICE_EDGE);
      expect(deviceLongEdge).toBeLessThanOrEqual(SNAPSHOT_MAX_DEVICE_EDGE);
      // Rounded, so the clamped edge may land one logical pixel short of the
      // ceiling but never on the wrong side of it.
      expect(deviceLongEdge).toBeGreaterThan(SNAPSHOT_MAX_DEVICE_EDGE - ratio);
    },
  );
});

describe("one producer of the dense-display multiplier (AC-2)", () => {
  it("mentions devicePixelRatio in exactly one source file, lib/snapshotRenderer.ts", () => {
    const files = Object.keys(SOURCES)
      .filter(file => SOURCES[file].includes("devicePixelRatio"))
      .sort();

    expect(files).toEqual(["lib/snapshotRenderer.ts"]);
  });

  it("wires the interactive viewer's renderer through snapshotPixelRatio()", () => {
    const text = source("ui/ModelViewer.tsx");

    expect(text).toContain("renderer.setPixelRatio(snapshotPixelRatio())");
  });

  it("clamps generateModelSnapshot with snapshotSize() imported from ../lib/snapshotRenderer", () => {
    const text = source("ui/ModelViewer.tsx");

    expect(text).toContain("snapshotSize(");
    expect(text).toMatch(
      /import\s*\{[^}]*\bsnapshotSize\b[^}]*\}\s*from\s*["'][^"']*snapshotRenderer["']/,
    );
  });

  it("hands snapshotSize the LOGICAL box, never a pre-multiplied one", () => {
    // The ticket's literal item 1 was to multiply width and height by
    // `min(dpr, 2)` at the call site. That is the one change this design must
    // never make: the renderer already multiplies, so a second multiplier
    // compounds and a 1024 cover becomes a 2048x2048 buffer at dpr 2 (measured
    // 16.0 MiB / 47.8 ms instead of 4.0 MiB / 13.6 ms). The arguments are the
    // caller's own logical pixels; the clamp is where the ratio is applied.
    const text = source("ui/ModelViewer.tsx");

    expect(text).toContain("const size = snapshotSize(width, height, ratio);");
    expect(text).not.toMatch(/snapshotSize\(\s*[\w.]*\s*\*\s*ratio/);
  });

  it("sets the ratio immediately before the size, in that order, inside generateModelSnapshot", () => {
    const text = source("ui/ModelViewer.tsx");
    const ratioCall = "renderer.setPixelRatio(ratio)";
    const sizeCall = "renderer.setSize(size.width, size.height, false)";

    const functionStart = text.indexOf("export async function generateModelSnapshot(");
    const ratioIndex = text.indexOf(ratioCall);
    const sizeIndex = text.indexOf(sizeCall);

    expect(functionStart).toBeGreaterThanOrEqual(0);
    expect(ratioIndex).toBeGreaterThan(functionStart);
    expect(sizeIndex).toBeGreaterThan(ratioIndex);
    // Adjacent on purpose: nothing may be slipped between them, because the
    // renderer is shared and a stale ratio silently changes the buffer size.
    expect(text.slice(ratioIndex + ratioCall.length, sizeIndex).trim()).toBe(";");
  });
});

describe("preview budgets absorb the snapshot ceiling (AC-10)", () => {
  it("pins the ceiling at 1024 device pixels", () => {
    expect(SNAPSHOT_MAX_DEVICE_EDGE).toBe(1024);
  });

  it("keeps the job and session budgets unchanged, with headroom over the worst snapshot", () => {
    // Measured: the worst realistic snapshot, 1024x768 at dpr 2, costs 34.4 ms,
    // and the clamped cover at dpr 2 costs 13.6 ms. Both are far inside a 6000 ms
    // job budget and a 30000 ms session budget, so the budgets do not move with
    // the ceiling - and a future raise of the ceiling cannot silently blow them
    // without this test being revisited.
    expect(PREVIEW_JOB_BUDGET_MS).toBe(6000);
    expect(PREVIEW_SESSION_BUDGET_MS).toBe(30000);
  });
});
