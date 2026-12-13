/**
 * The web's composition root for the viewer capability (Mf-akdr).
 *
 * `../generated/extensionTable.ts` is the DECLARATION: one row per suffix, each
 * viewer row naming a stable driver ID and that driver's own up-axis. This file
 * is the IMPLEMENTATION of those IDs: one explicit map, no second handwritten
 * suffix list, and no place for a loader and its axis to disagree.
 *
 * The map is keyed by DRIVER ID and not by suffix on purpose. `.step` and `.stp`
 * are one parser, and `.3mf`, `.stl` and `.step` share one +Z story; a suffix
 * table would let two rows that share a driver drift into two versions of it.
 *
 * The up-axis lives here, next to the loader that produces the coordinates it
 * describes, so the two travel together: `lib/modelOrientation.ts` rotates by
 * whatever `driverForExt()` answers and owns nothing else.
 *
 * Everything heavy stays lazy. `three` itself is eager everywhere in this tree,
 * but every `three/examples/jsm/loaders/*` module is reached through an
 * `await import(...)` INSIDE the driver that needs it, and the STEP parser is
 * reached only through its worker module, so the occt WASM heap never lands on
 * the main thread.
 */
import * as THREE from "three";

import {
  EXTENSION_ROWS,
  VIEWER_DRIVER_IDS,
  type ExtensionRow,
  type UpAxis,
  type ViewerDriverId,
} from "../generated/extensionTable";
import { buildStepGroup } from "./step/buildStepGroup";
import { parseStepInWorker } from "./step/parseStepInWorker";
import { STEP_MAX_BYTES } from "./step/protocol";

/**
 * Thrown when a preview job is cancelled rather than failed: its card is gone,
 * or the load that was feeding it was aborted. Callers treat it as silence.
 */
export class PreviewCancelledError extends Error {
  constructor() {
    super("Preview generation cancelled");
    this.name = "PreviewCancelledError";
  }
}

/** The only way a cooperative cancel is spelled; nothing here swallows an abort. */
export function ensureNotCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new PreviewCancelledError();
}

/**
 * The progress the STEP path reports while it runs. The viewer wires this to its
 * own state and every callback is optional at the call site, because a snapshot
 * render wants no UI at all.
 */
export type StepLoadReport = {
  onSize(bytes: number): void;
  onStatus(status: string | null): void;
};

/**
 * One driver: how a file of this ID is turned into an object, and which way that
 * object's own coordinates point up. `upAxis` is the LOADER's coordinate system,
 * not the world's; `load` hands the object back in it, untouched.
 */
export type ViewerDriver = {
  readonly id: ViewerDriverId;
  readonly upAxis: UpAxis;
  load(url: string, signal?: AbortSignal, report?: StepLoadReport): Promise<THREE.Object3D>;
};

/** Thrown when a caller asks for a preview this build cannot produce. */
export class UnknownViewerDriverError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnknownViewerDriverError";
  }
}

// --- the drivers -----------------------------------------------------------

/**
 * STL carries no up-axis metadata at all; the vocabulary's default is +Z, which
 * is what every slicer and most exporters write. Geometry is centred here so a
 * far-off origin cannot push the model out of frame.
 */
async function loadStlObject(
  url: string,
  _signal?: AbortSignal,
  _report?: StepLoadReport
): Promise<THREE.Object3D> {
  const { STLLoader } = await import("three/examples/jsm/loaders/STLLoader.js");
  const geometry = await new Promise<THREE.BufferGeometry>((resolve, reject) => {
    new STLLoader().load(url, resolve, undefined, reject);
  });
  geometry.computeBoundingBox();
  const box = geometry.boundingBox ?? new THREE.Box3();
  const center = box.getCenter(new THREE.Vector3());
  geometry.translate(-center.x, -center.y, -center.z);
  return new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ metalness: 0.2, roughness: 0.8, color: 0xdddddd })
  );
}

/**
 * OBJ carries no up-axis metadata; the vocabulary's default is +Y, which is what
 * Blender, Fusion and most exporters write.
 */
async function loadObjObject(
  url: string,
  _signal?: AbortSignal,
  _report?: StepLoadReport
): Promise<THREE.Object3D> {
  const { OBJLoader } = await import("three/examples/jsm/loaders/OBJLoader.js");
  return await new Promise<THREE.Group>((resolve, reject) => {
    new OBJLoader().load(url, resolve, undefined, reject);
  });
}

/**
 * The four drivers, one per ID in `VIEWER_DRIVER_IDS`. The `id` field is not
 * decoration: `driverErrors()` pins it to its key, so a driver cannot be moved
 * to another slot and keep its old story about which file it loads.
 */
export const VIEWER_DRIVERS: Record<ViewerDriverId, ViewerDriver> = {
  "3mf": { id: "3mf", upAxis: "z", load: load3MFObject },
  obj: { id: "obj", upAxis: "y", load: loadObjObject },
  step: { id: "step", upAxis: "z", load: loadStepObject },
  stl: { id: "stl", upAxis: "z", load: loadStlObject },
};

// --- the lookup ------------------------------------------------------------

/** The suffix a caller's `ext` names, normalised: trimmed, lower-cased, one leading dot stripped. */
function normaliseSuffix(ext?: string | null): string {
  return (ext ?? "").trim().toLowerCase().replace(/^\./, "");
}

/**
 * The driver for a suffix, or `null` when no viewer opens it. Lenient on
 * purpose: `modelOrientation.sourceUpAxis()` documents `null` as "unknown, leave
 * the object as the loader produced it".
 *
 * The suffix is resolved through the generated rows, never through a suffix
 * list of this file's own: the artifact says which driver owns a suffix, and
 * this only asks whether that driver exists.
 */
export function driverForExt(ext?: string | null): ViewerDriver | null {
  const suffix = normaliseSuffix(ext);
  if (!suffix) return null;
  const row = EXTENSION_ROWS.find(candidate => candidate.suffix === `.${suffix}`);
  if (!row?.viewer || row.viewerDriver === null) return null;
  return VIEWER_DRIVERS[row.viewerDriver] ?? null;
}

/**
 * The driver for a suffix, or a throw NAMING the suffix (and the ID when the
 * suffix declares one no driver implements). This is the load path: a preview
 * that cannot be loaded must say so, not render nothing.
 */
export function requireDriverForExt(ext?: string | null): ViewerDriver {
  const suffix = normaliseSuffix(ext);
  const declared = suffix ? `.${suffix}` : "";
  const row = suffix ? EXTENSION_ROWS.find(candidate => candidate.suffix === declared) : undefined;
  if (row?.viewer && row.viewerDriver !== null) {
    const driver = VIEWER_DRIVERS[row.viewerDriver];
    if (driver) return driver;
    throw new UnknownViewerDriverError(
      `"${declared}" declares viewer driver "${row.viewerDriver}", ` +
        "which this build does not implement"
    );
  }
  const viewerRows = EXTENSION_ROWS.filter(candidate => candidate.viewer).length;
  throw new UnknownViewerDriverError(
    `no viewer driver for "${declared}": the vocabulary declares ` +
      `${viewerRows} viewer formats and none is "${declared}"`
  );
}

/** Resolve a driver and hand it the file. The one doorway every loader is reached through. */
export async function loadUntransformedForExt(
  ext: string,
  url: string,
  signal?: AbortSignal,
  report?: StepLoadReport
): Promise<THREE.Object3D> {
  return await requireDriverForExt(ext).load(url, signal, report);
}

// --- the map <-> artifact guard --------------------------------------------

/**
 * The TypeScript half of bidirectional equality between the map and the
 * generated rows.
 *
 * Scope, deliberately narrow: this guards MAP-SIDE relations only - the key set,
 * a row naming a driver that does not exist, and the two copies of an up-axis
 * agreeing. The table's OWN clauses (what a suffix may be, which role it plays,
 * which capabilities it has) are `curiarium/api/extension_policy.py`'s, checked
 * by its Python guards and by `make verify-version`; restating them here would
 * be a second, drifting opinion about the artifact.
 *
 * Empty result means clean. Every complaint names the suffix or ID at fault so a
 * failure reads like a sentence, not like a diff.
 */
export function driverErrors(
  rows: readonly ExtensionRow[] = EXTENSION_ROWS,
  drivers: Record<string, ViewerDriver> = VIEWER_DRIVERS
): readonly string[] {
  const complaints: string[] = [];
  const implemented = Object.keys(drivers);
  if (!implemented.length) {
    return ["the viewer driver map is empty"];
  }

  for (const id of VIEWER_DRIVER_IDS) {
    if (!Object.prototype.hasOwnProperty.call(drivers, id)) {
      complaints.push(`the map implements no viewer driver for the declared ID "${id}"`);
    }
  }
  for (const id of implemented) {
    if (!VIEWER_DRIVER_IDS.includes(id as ViewerDriverId)) {
      complaints.push(
        `the map carries viewer driver "${id}", which the vocabulary does not declare`
      );
    }
  }
  for (const [key, driver] of Object.entries(drivers)) {
    if (driver.id !== key) {
      complaints.push(`the driver under "${key}" carries the id "${driver.id}"`);
    }
  }

  for (const row of rows) {
    if (row.viewer && row.viewerDriver === null) {
      complaints.push(`the "${row.suffix}" row is a viewer and declares no viewer driver`);
      continue;
    }
    if (row.viewerDriver === null) continue;
    const driver = drivers[row.viewerDriver];
    if (!driver) {
      complaints.push(
        `the "${row.suffix}" row declares viewer driver "${row.viewerDriver}", ` +
          "which the map does not implement"
      );
      continue;
    }
    if (row.upAxis !== driver.upAxis) {
      const declaredAxis = row.upAxis === null ? "no up-axis" : `${row.upAxis}-up`;
      complaints.push(
        `the "${row.suffix}" row says "${row.viewerDriver}" is ${declaredAxis} ` +
          `and the driver says ${driver.upAxis}-up`
      );
    }
  }
  return complaints;
}

// --- 3MF: the simple parser, then the three.js fallback ---------------------

type Simple3MFMesh = {
  positions: Float32Array;
  indices: Uint32Array;
};

type Simple3MFComponent = {
  objectId: string;
  transform?: THREE.Matrix4 | null;
  sourcePath?: string | null;
};

type Simple3MFBuildItem = {
  objectId: string;
  transform?: THREE.Matrix4 | null;
  sourcePath?: string | null;
};

type Simple3MFObject = {
  id: string;
  mesh?: Simple3MFMesh;
  components?: Simple3MFComponent[];
};

type Simple3MFDocument = {
  path: string;
  objects: Map<string, Simple3MFObject>;
  buildItems: Simple3MFBuildItem[];
};

type NamespacedNode = {
  getElementsByTagNameNS: (namespaceURI: string, localName: string) => NodeListOf<Element>;
};

/**
 * 3MF mandates +Z by spec, which is the one format here that can say so.
 *
 * A small in-house reader runs first because `ThreeMFLoader` has to be imported
 * before it can run, and most archives only need meshes, components and build
 * items. A file this cannot read falls through to the real loader.
 */
async function load3MFObject(url: string, signal?: AbortSignal) {
  try {
    return await loadSimple3MFGroup(url, signal);
  } catch (err) {
    ensureNotCancelled(signal);
    console.warn("Simple 3MF parse failed, falling back to ThreeMFLoader", err);
    return await loadViaThreeMFLoader(url);
  }
}

async function loadViaThreeMFLoader(url: string) {
  const { ThreeMFLoader } = await import("three/examples/jsm/loaders/3MFLoader.js");
  return await new Promise<THREE.Group>((resolve, reject) => {
    new ThreeMFLoader().load(url, resolve, undefined, reject);
  });
}

async function loadSimple3MFGroup(url: string, signal?: AbortSignal): Promise<THREE.Group> {
  const resp = await fetch(url, { signal });
  if (!resp.ok) {
    throw new Error(`3MF fetch failed with status ${resp.status}`);
  }
  const raw = new Uint8Array(await resp.arrayBuffer());
  const decoder = new TextDecoder();
  const documents = new Map<string, Simple3MFDocument>();

  const enqueueDocument = (label: string, data: Uint8Array | string) => {
    const xml = typeof data === "string" ? data : decoder.decode(data);
    try {
      const doc = buildSimple3MFDocument(xml, label);
      if (doc.objects.size || doc.buildItems.length) {
        documents.set(doc.path, doc);
      }
    } catch (err) {
      console.warn(`3MF fallback parse failed for ${label}`, err);
    }
  };

  let archiveParsed = false;
  try {
    const { unzipSync } = await import("fflate");
    const zipEntries = unzipSync(raw);
    const modelEntries = Object.keys(zipEntries).filter(key => /\.model$/i.test(key));
    if (modelEntries.length) {
      archiveParsed = true;
      for (const entry of modelEntries) {
        enqueueDocument(entry, zipEntries[entry]);
      }
    }
  } catch (err) {
    console.warn("3MF fallback unzip failed, attempting inline parse", err);
  }

  if (!archiveParsed) {
    enqueueDocument("/3D/3dmodel.model", raw);
  }

  if (!documents.size) {
    throw new Error("3MF fallback: no printable geometry found");
  }

  const root = buildSceneFromDocuments(documents);
  if (!root.children.length) {
    throw new Error("3MF fallback: no printable geometry found");
  }
  return root;
}

function buildSceneFromDocuments(documents: Map<string, Simple3MFDocument>): THREE.Group {
  const root = new THREE.Group();
  const cache = new Map<string, THREE.Object3D>();

  const instantiateFromDoc = (
    docPath: string,
    objectId: string,
    stack: Set<string>
  ): THREE.Object3D | null => {
    const normalizedPath = normalizeModelPath(docPath);
    const cacheKey = `${normalizedPath}::${objectId}`;
    const cached = cache.get(cacheKey);
    if (cached) {
      return cached.clone(true);
    }
    const doc = documents.get(normalizedPath);
    if (!doc) {
      return null;
    }
    if (stack.has(cacheKey)) {
      console.warn("3MF fallback: detected recursive reference for %s", cacheKey);
      return null;
    }
    stack.add(cacheKey);
    const data = doc.objects.get(objectId);
    if (!data) {
      stack.delete(cacheKey);
      return null;
    }

    let created: THREE.Object3D | null = null;
    if (data.mesh) {
      created = meshToThreeObject(data.mesh);
    } else if (data.components?.length) {
      const group = new THREE.Group();
      for (const component of data.components) {
        const child = instantiateFromDoc(
          component.sourcePath ?? doc.path,
          component.objectId,
          stack
        );
        if (!child) continue;
        if (component.transform) {
          child.applyMatrix4(component.transform.clone());
        }
        group.add(child);
      }
      created = group;
    }
    stack.delete(cacheKey);

    if (!created) return null;
    cache.set(cacheKey, created);
    return created.clone(true);
  };

  for (const doc of documents.values()) {
    if (!doc.buildItems.length) continue;
    const docGroup = new THREE.Group();
    for (const item of doc.buildItems) {
      const built = instantiateFromDoc(
        item.sourcePath ?? doc.path,
        item.objectId,
        new Set<string>()
      );
      if (!built) continue;
      if (item.transform) {
        built.applyMatrix4(item.transform.clone());
      }
      docGroup.add(built);
    }
    if (docGroup.children.length) {
      root.add(docGroup);
    }
  }

  return root;
}

function buildSimple3MFDocument(xml: string, label: string): Simple3MFDocument {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xml, "application/xml");
  if (doc.querySelector("parsererror")) {
    throw new Error("3MF fallback: invalid XML");
  }

  const path = normalizeModelPath(label);
  const objects = new Map<string, Simple3MFObject>();
  for (const objectNode of findElements(doc, "object")) {
    const id = objectNode.getAttribute("id");
    if (!id) continue;
    const entry: Simple3MFObject = { id };
    const meshNode = findFirstElement(objectNode, "mesh");
    if (meshNode) {
      const mesh = parseSimple3MFMesh(meshNode);
      if (mesh) entry.mesh = mesh;
    }
    const componentsNode = findFirstElement(objectNode, "components");
    if (componentsNode) {
      const components = parseSimple3MFComponents(componentsNode);
      if (components.length) entry.components = components;
    }
    objects.set(id, entry);
  }

  const buildNode = findFirstElement(doc, "build");
  const buildItems = buildNode ? parseSimple3MFBuildItems(buildNode) : [];
  return { path, objects, buildItems };
}

function meshToThreeObject(mesh: Simple3MFMesh): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(mesh.positions, 3));
  geometry.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  return new THREE.Mesh(
    geometry,
    new THREE.MeshStandardMaterial({ color: 0xf1f5f9, metalness: 0.2, roughness: 0.8 })
  );
}

function parseSimple3MFMesh(meshNode: Element): Simple3MFMesh | null {
  const vertexNodes = findElements(meshNode, "vertex");
  const triangleNodes = findElements(meshNode, "triangle");
  if (!vertexNodes.length || !triangleNodes.length) return null;

  const positions = new Float32Array(vertexNodes.length * 3);
  vertexNodes.forEach((vertex, idx) => {
    positions[idx * 3 + 0] = parseFloat(vertex.getAttribute("x") || "0");
    positions[idx * 3 + 1] = parseFloat(vertex.getAttribute("y") || "0");
    positions[idx * 3 + 2] = parseFloat(vertex.getAttribute("z") || "0");
  });

  const indices = new Uint32Array(triangleNodes.length * 3);
  triangleNodes.forEach((tri, idx) => {
    indices[idx * 3 + 0] = parseInt(tri.getAttribute("v1") || "0", 10);
    indices[idx * 3 + 1] = parseInt(tri.getAttribute("v2") || "0", 10);
    indices[idx * 3 + 2] = parseInt(tri.getAttribute("v3") || "0", 10);
  });

  return { positions, indices };
}

function parseSimple3MFComponents(node: Element): Simple3MFComponent[] {
  const components: Simple3MFComponent[] = [];
  for (const componentNode of findElements(node, "component")) {
    const objectId = componentNode.getAttribute("objectid");
    if (!objectId) continue;
    const transformAttr = componentNode.getAttribute("transform");
    const pathAttr = getAttributeByLocalName(componentNode, "path");
    components.push({
      objectId,
      transform: transformAttr ? parse3MFMatrix(transformAttr) : undefined,
      sourcePath: pathAttr ? normalizeModelPath(pathAttr) : undefined,
    });
  }
  return components;
}

function parseSimple3MFBuildItems(node: Element): Simple3MFBuildItem[] {
  const items: Simple3MFBuildItem[] = [];
  for (const itemNode of findElements(node, "item")) {
    const objectId = itemNode.getAttribute("objectid");
    if (!objectId) continue;
    const transformAttr = itemNode.getAttribute("transform");
    const pathAttr = getAttributeByLocalName(itemNode, "path");
    items.push({
      objectId,
      transform: transformAttr ? parse3MFMatrix(transformAttr) : undefined,
      sourcePath: pathAttr ? normalizeModelPath(pathAttr) : undefined,
    });
  }
  return items;
}

function parse3MFMatrix(transform: string): THREE.Matrix4 | null {
  const parts = transform
    .trim()
    .split(/\s+/)
    .map(v => parseFloat(v))
    .filter(v => !Number.isNaN(v));
  if (parts.length !== 12) return null;
  const matrix = new THREE.Matrix4();
  matrix.set(
    parts[0],
    parts[3],
    parts[6],
    parts[9],
    parts[1],
    parts[4],
    parts[7],
    parts[10],
    parts[2],
    parts[5],
    parts[8],
    parts[11],
    0,
    0,
    0,
    1
  );
  return matrix;
}

function getAttributeByLocalName(node: Element, localName: string): string | null {
  const direct = node.getAttribute(localName);
  if (direct !== null) {
    return direct;
  }
  if (typeof node.getAttributeNames === "function") {
    for (const attrName of node.getAttributeNames()) {
      const idx = attrName.indexOf(":");
      if (idx === -1) continue;
      if (attrName.slice(idx + 1) === localName) {
        const value = node.getAttribute(attrName);
        if (value !== null) {
          return value;
        }
      }
    }
  } else {
    for (const prefix of ["p", "m", "s"]) {
      const fallback = node.getAttribute(`${prefix}:${localName}`);
      if (fallback !== null) {
        return fallback;
      }
    }
  }
  return null;
}

function normalizeModelPath(path: string): string {
  const trimmed = (path || "").trim();
  if (!trimmed) return "/3D/3dmodel.model";
  let normalized = trimmed.replace(/\\/g, "/");
  normalized = normalized.replace(/^\/+/, "/");
  if (!normalized.startsWith("/")) {
    normalized = `/${normalized}`;
  }
  return normalized;
}

function findElements(node: Document | Element, localName: string) {
  const direct = Array.from(node.getElementsByTagName(localName));
  if (direct.length) return direct;
  if ("getElementsByTagNameNS" in node) {
    const nsMatches = (node as unknown as NamespacedNode).getElementsByTagNameNS("*", localName);
    return Array.from(nsMatches ?? []);
  }
  return [];
}

function findFirstElement(node: Document | Element, localName: string) {
  return findElements(node, localName)[0] ?? null;
}

// --- STEP: download, refuse on the header, parse off-thread -----------------

/**
 * Downloads a STEP file and hands the bytes to the worker, so the parser's WASM
 * module is never instantiated on this thread; only transferable geometry comes
 * back.
 */
async function loadStepObject(
  url: string,
  signal?: AbortSignal,
  report?: StepLoadReport
): Promise<THREE.Group> {
  report?.onStatus("Downloading STEP file...");
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`STEP fetch failed with status ${response.status}`);
  }

  const declared = Number(response.headers.get("content-length"));
  const declaredBytes = Number.isFinite(declared) && declared > 0 ? declared : null;
  if (declaredBytes !== null) {
    report?.onSize(declaredBytes);
    // Refuse from the header alone: a 1 GB body must never be pulled into memory.
    if (declaredBytes > STEP_MAX_BYTES) {
      throw new Error(
        `STEP preview is limited to ${Math.floor(STEP_MAX_BYTES / (1024 * 1024))} MB`
      );
    }
  }

  const bytes = new Uint8Array(await response.arrayBuffer());
  ensureNotCancelled(signal);
  if (declaredBytes === null) {
    // No content-length: still warn on the real size, and still before parsing.
    report?.onSize(bytes.byteLength);
  }

  report?.onStatus("Parsing STEP off the main thread...");
  const geometry = await parseStepInWorker(bytes, { signal });
  ensureNotCancelled(signal);
  report?.onStatus(null);
  return buildStepGroup(geometry);
}
