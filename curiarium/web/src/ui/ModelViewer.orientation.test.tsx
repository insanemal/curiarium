// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { strToU8, zipSync } from "fflate";

import type { StepGeometryPayload } from "../lib/step/protocol";

/**
 * The loaders are always reached by a dynamic `await import(...)` inside
 * ModelViewer, so these factories intercept that import. `three` itself is not
 * mocked: every assertion below measures real `THREE.Box3`/`Vector3` output.
 *
 * The fixture is a wedge with three distinct extents, 8 (X) x 2 (Y) x 20 (Z),
 * and it holds the vertex (0, 0, 10). Only that 20-unit axis can land on Y, so
 * a sphere, a cube or a 20x20x20 box could not pass these cases.
 */
const APEX: readonly [number, number, number] = [0, 0, 10];
const BASE: readonly (readonly [number, number, number])[] = [
  [-4, -1, -10],
  [4, -1, -10],
  [4, 1, -10],
  [-4, 1, -10],
];

function flat(points: readonly (readonly [number, number, number])[]): number[] {
  return points.flatMap(point => [...point]);
}

function fixturePositions(): number[] {
  return flat([
    BASE[0],
    BASE[1],
    BASE[2],
    BASE[0],
    BASE[2],
    BASE[3],
    BASE[0],
    BASE[1],
    APEX,
    BASE[1],
    BASE[2],
    APEX,
    BASE[2],
    BASE[3],
    APEX,
    BASE[3],
    BASE[0],
    APEX,
  ]);
}

function fixtureGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(fixturePositions(), 3));
  geometry.computeBoundingBox();
  return geometry;
}

function fixtureMesh(): THREE.Mesh {
  return new THREE.Mesh(fixtureGeometry(), new THREE.MeshStandardMaterial());
}

function fixtureGroup(): THREE.Group {
  const group = new THREE.Group();
  group.add(fixtureMesh());
  return group;
}

function stepPayload(): StepGeometryPayload {
  const positions = fixturePositions();
  return {
    meshes: [
      {
        positions: new Float32Array(positions),
        normals: null,
        indices: Uint32Array.from(positions, (_coordinate, index) => index),
        color: null,
      },
    ],
  };
}

const loaderStubs = vi.hoisted(() => ({
  stl: null as unknown,
  obj: null as unknown,
  threeMf: null as unknown,
  threeMfLoads: 0,
  stepPayload: null as unknown,
}));

vi.mock("three/examples/jsm/loaders/STLLoader.js", () => ({
  STLLoader: class {
    load(_url: string, onLoad: (geometry: unknown) => void) {
      onLoad(loaderStubs.stl);
    }
  },
}));

vi.mock("three/examples/jsm/loaders/OBJLoader.js", () => ({
  OBJLoader: class {
    load(_url: string, onLoad: (group: unknown) => void) {
      onLoad(loaderStubs.obj);
    }
  },
}));

vi.mock("three/examples/jsm/loaders/3MFLoader.js", () => ({
  ThreeMFLoader: class {
    load(_url: string, onLoad: (group: unknown) => void) {
      loaderStubs.threeMfLoads += 1;
      onLoad(loaderStubs.threeMf);
    }
  },
}));

vi.mock("../lib/step/parseStepInWorker", () => ({
  parseStepInWorker: vi.fn(async () => loaderStubs.stepPayload),
  stepSizeNotice: vi.fn(() => null),
}));

import { parseStepInWorker } from "../lib/step/parseStepInWorker";
import { loadObjectFromAsset } from "./ModelViewer";
import bundleCoversSource from "./review/bundleCovers.ts?raw";
import modelViewerSource from "./ModelViewer.tsx?raw";

const parseStepMock = vi.mocked(parseStepInWorker);

/** An exact `ArrayBuffer`, not a view over a larger one: loaders take bytes. */
function exactBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function threeMfModelXml(): string {
  const vertices = [...BASE, APEX]
    .map(([x, y, z]) => `<vertex x="${x}" y="${y}" z="${z}"/>`)
    .join("");
  const triangles = [
    [0, 1, 2],
    [0, 2, 3],
    [0, 1, 4],
    [1, 2, 4],
    [2, 3, 4],
    [3, 0, 4],
  ]
    .map(([v1, v2, v3]) => `<triangle v1="${v1}" v2="${v2}" v3="${v3}"/>`)
    .join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" type="model">
      <mesh>
        <vertices>${vertices}</vertices>
        <triangles>${triangles}</triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1" transform="1 0 0 0 1 0 0 0 1 0 0 10"/>
  </build>
</model>`;
}

function threeMfArchive(xml: string): ArrayBuffer {
  // `new Uint8Array(...)`: fflate's own `strToU8` output comes from the Node
  // realm, which `zipSync`'s `instanceof` check rejects under jsdom.
  const entries: Record<string, Uint8Array> = { "3D/3dmodel.model": new Uint8Array(strToU8(xml)) };
  return exactBuffer(zipSync(entries));
}

/** Stubs the one network call the 3MF/STEP downloaders make. */
function stubFetch(bytes: ArrayBuffer): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "1024" },
      arrayBuffer: async () => bytes,
    }))
  );
}

function worldSize(object: THREE.Object3D): THREE.Vector3 {
  return new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3());
}

function worldCenter(object: THREE.Object3D): THREE.Vector3 {
  return new THREE.Box3().setFromObject(object).getCenter(new THREE.Vector3());
}

function expectOrientedStanding(object: THREE.Object3D): void {
  const size = worldSize(object);
  expect(size.x).toBeCloseTo(8);
  expect(size.y).toBeCloseTo(20);
  expect(size.z).toBeCloseTo(2);
}

/** The region of `source` from `declaration` to the next top-level `export`. */
function exportedRegion(source: string, declaration: string): string {
  const start = source.indexOf(declaration);
  expect(start).toBeGreaterThanOrEqual(0);
  const nextExport = source.indexOf("\nexport ", start + declaration.length);
  return nextExport === -1 ? source.slice(start) : source.slice(start, nextExport);
}

beforeEach(() => {
  loaderStubs.stl = fixtureGeometry();
  loaderStubs.obj = fixtureGroup();
  loaderStubs.threeMf = fixtureGroup();
  loaderStubs.threeMfLoads = 0;
  loaderStubs.stepPayload = stepPayload();
  // The 3MF fallback and the STEP size report both log on the way through.
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("loadObjectFromAsset source orientation", () => {
  it("AC2: stands a Z-up STL on Y and keeps it centred", async () => {
    const object = await loadObjectFromAsset("stl", "blob:stl");
    if (!object) throw new Error("STL preview loaded nothing");

    expectOrientedStanding(object);
    const center = worldCenter(object);
    expect(center.x).toBeCloseTo(0);
    expect(center.y).toBeCloseTo(0);
    expect(center.z).toBeCloseTo(0);

    const apex = object.localToWorld(new THREE.Vector3(0, 0, 10));
    expect(apex.x).toBeCloseTo(0);
    expect(apex.y).toBeCloseTo(10);
    expect(apex.z).toBeCloseTo(0);
  });

  it("AC3a: stands a real 3MF archive up through the simple parser", async () => {
    stubFetch(threeMfArchive(threeMfModelXml()));

    const object = await loadObjectFromAsset("3mf", "blob:3mf");
    if (!object) throw new Error("3MF preview loaded nothing");

    expectOrientedStanding(object);
    // The build item translates +10 in Z, so the centre proves the whole build
    // item turned with the root rather than the geometry being stood up alone.
    const center = worldCenter(object);
    expect(center.x).toBeCloseTo(0);
    expect(center.y).toBeCloseTo(10);
    expect(center.z).toBeCloseTo(0);
    // The real `loadSimple3MFGroup` path ran; the fallback loader never did.
    expect(loaderStubs.threeMfLoads).toBe(0);
  });

  it("AC3b: stands a 3MF up when it falls back to ThreeMFLoader", async () => {
    stubFetch(exactBuffer(new TextEncoder().encode("this is not a 3MF archive")));

    const object = await loadObjectFromAsset("3mf", "blob:3mf-unreadable");
    if (!object) throw new Error("3MF preview loaded nothing");

    expect(loaderStubs.threeMfLoads).toBe(1);
    expect(object.rotation.x).toBe(-Math.PI / 2);
    expectOrientedStanding(object);
  });

  for (const ext of ["step", "stp"]) {
    it(`AC4: stands a Z-up ${ext.toUpperCase()} on Y`, async () => {
      stubFetch(exactBuffer(new TextEncoder().encode("ISO-10303-21;")));

      const object = await loadObjectFromAsset(ext, `blob:${ext}`);
      if (!object) throw new Error(`${ext} preview loaded nothing`);

      expect(parseStepMock).toHaveBeenCalledTimes(1);
      expectOrientedStanding(object);
    });
  }

  it("AC5: leaves a Y-up OBJ exactly as the loader produced it", async () => {
    const object = await loadObjectFromAsset("obj", "blob:obj");
    if (!object) throw new Error("OBJ preview loaded nothing");

    expect(object.rotation.x).toBe(0);
    const size = worldSize(object);
    expect(size.x).toBeCloseTo(8);
    expect(size.y).toBeCloseTo(2);
    expect(size.z).toBeCloseTo(20);

    const apex = object.localToWorld(new THREE.Vector3(0, 0, 10));
    expect(apex.x).toBeCloseTo(0);
    expect(apex.y).toBeCloseTo(0);
    expect(apex.z).toBeCloseTo(10);
  });
});

describe("orientation funnel coverage", () => {
  it("AC7: snapshots render through the same loadObjectFromAsset funnel", () => {
    const snapshotRegion = exportedRegion(
      modelViewerSource,
      "export async function generateModelSnapshot"
    );
    expect(snapshotRegion).toContain("loadObjectFromAsset");
    expect(bundleCoversSource).toContain("render = generateModelSnapshot");
  });
});
