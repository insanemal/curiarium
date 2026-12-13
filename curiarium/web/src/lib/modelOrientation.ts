import * as THREE from "three";

export type SourceUpAxis = "y" | "z";

/**
 * The up-axis this app assumes when a format cannot say. Keyed by the
 * lower-cased extension, and a documented DEFAULT rather than a claim about a
 * given file: 3MF mandates +Z by spec, while STL, OBJ and STEP carry no
 * readable global up-axis metadata at all.
 *
 * `src` here is the loader's own coordinate system, not the world's.
 */
const SOURCE_UP_AXIS: Record<string, SourceUpAxis> = {
  stl: "z",
  "3mf": "z",
  step: "z",
  stp: "z",
  obj: "y",
};

/**
 * Which way a file's own coordinates point up, after normalising the extension
 * (trimmed, lower-cased, one leading dot tolerated). `null` means unknown, and
 * unknown means the object is left exactly as the loader produced it.
 */
export function sourceUpAxis(ext?: string | null): SourceUpAxis | null {
  const key = (ext ?? "").trim().toLowerCase().replace(/^\./, "");
  return SOURCE_UP_AXIS[key] ?? null;
}

/**
 * The ONE place a preview root is turned from its source orientation into the
 * viewer's Y-up world. This function owns the returned root's X rotation and
 * nothing else: callers must not rotate as well, or a model gets turned twice.
 *
 * The table above is what this trusts. It is right for the common case and
 * knowingly wrong for a minority: SolidWorks and Inventor write STL and STEP
 * Y-up by default, and 3ds Max writes OBJ Z-up, so those exports will now lie
 * on their side where they happened to be upright before. Per-file up-axis
 * metadata would be needed to tell them apart, and STL/OBJ/STEP do not carry
 * it; 3MF is the only format here whose spec mandates +Z.
 *
 * ASSIGNMENT of `rotation.x`, never `rotateX(...)`: the funnel may be reached
 * again for the same object (a re-render, a snapshot after a live view), and
 * applying the same angle twice must land in the same place as applying it
 * once.
 *
 * 3MF's own units (micron through metre, millimetres when unspecified) are NOT
 * scaled to the viewer: this only fixes which way is up, so the preview is
 * correctly oriented but not necessarily to scale.
 *
 * A preview persisted by an older build keeps whatever orientation it was
 * rendered with; that re-render is out of scope here (the README carries the
 * caveat, and a follow-up ticket tracks it).
 */
export function applySourceOrientation(object: THREE.Object3D, ext: string): THREE.Object3D {
  if (sourceUpAxis(ext) === "z") {
    // Model +Z -> world +Y and model +Y -> world -Z.
    object.rotation.x = -Math.PI / 2;
  }
  return object;
}
