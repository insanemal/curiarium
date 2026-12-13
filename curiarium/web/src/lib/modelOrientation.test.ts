import { describe, expect, it } from "vitest";
import * as THREE from "three";

import modelViewerSource from "../ui/ModelViewer.tsx?raw";
import { applySourceOrientation, sourceUpAxis } from "./modelOrientation";

/** A cuboid with three distinct extents, so the 20-unit axis can only be Z. */
function cuboidMesh(): THREE.Mesh {
  return new THREE.Mesh(new THREE.BoxGeometry(8, 2, 20));
}

function worldSize(object: THREE.Object3D): THREE.Vector3 {
  return new THREE.Box3().setFromObject(object).getSize(new THREE.Vector3());
}

describe("sourceUpAxis", () => {
  it("AC1: reads STL, 3MF and STEP as Z-up and OBJ as Y-up", () => {
    expect(sourceUpAxis("stl")).toBe("z");
    expect(sourceUpAxis("3mf")).toBe("z");
    expect(sourceUpAxis("step")).toBe("z");
    expect(sourceUpAxis("stp")).toBe("z");
    expect(sourceUpAxis("obj")).toBe("y");
  });

  it("AC1: answers null for an empty, unknown or missing extension", () => {
    expect(sourceUpAxis("")).toBeNull();
    expect(sourceUpAxis("zzz")).toBeNull();
    expect(sourceUpAxis(undefined)).toBeNull();
    expect(sourceUpAxis(null)).toBeNull();
  });

  it("AC1: normalises mixed case, a leading dot and surrounding space", () => {
    expect(sourceUpAxis("STL")).toBe("z");
    expect(sourceUpAxis(".Stl")).toBe("z");
    expect(sourceUpAxis(" .OBJ ")).toBe("y");
  });
});

describe("applySourceOrientation", () => {
  it("AC1: stands an STL cuboid up so its 20-unit Z extent lands on Y", () => {
    const mesh = cuboidMesh();
    const returned = applySourceOrientation(mesh, "stl");

    expect(returned).toBe(mesh);
    expect(mesh.rotation.x).toBe(-Math.PI / 2);
    const size = worldSize(mesh);
    expect(size.x).toBeCloseTo(8);
    expect(size.y).toBeCloseTo(20);
    expect(size.z).toBeCloseTo(2);
  });

  it("AC1: stands a 3MF group up through its root", () => {
    const group = new THREE.Group();
    group.add(cuboidMesh());
    const returned = applySourceOrientation(group, "3mf");

    expect(returned).toBe(group);
    expect(group.rotation.x).toBe(-Math.PI / 2);
    const size = worldSize(group);
    expect(size.x).toBeCloseTo(8);
    expect(size.y).toBeCloseTo(20);
    expect(size.z).toBeCloseTo(2);
  });

  it("AC1: leaves a Y-up OBJ and an unknown extension untouched", () => {
    for (const ext of ["obj", "zzz"]) {
      const mesh = cuboidMesh();
      expect(applySourceOrientation(mesh, ext)).toBe(mesh);
      expect(mesh.rotation.x).toBe(0);
      const size = worldSize(mesh);
      expect(size.x).toBeCloseTo(8);
      expect(size.y).toBeCloseTo(2);
      expect(size.z).toBeCloseTo(20);
    }
  });

  it("AC6: applying twice lands byte-identically to applying once", () => {
    const mesh = cuboidMesh();
    mesh.position.set(1, 2, 3);
    mesh.scale.set(1.5, 0.5, 2);
    mesh.rotation.y = 0.25;
    mesh.rotation.z = -0.5;

    applySourceOrientation(mesh, "3mf");
    const once = {
      x: mesh.rotation.x,
      y: mesh.rotation.y,
      z: mesh.rotation.z,
      position: mesh.position.clone(),
      scale: mesh.scale.clone(),
    };

    applySourceOrientation(mesh, "3mf");
    expect(mesh.rotation.x).toBe(once.x);
    expect(mesh.rotation.y).toBe(once.y);
    expect(mesh.rotation.z).toBe(once.z);
    expect(mesh.position.x).toBe(once.position.x);
    expect(mesh.position.y).toBe(once.position.y);
    expect(mesh.position.z).toBe(once.position.z);
    expect(mesh.scale.x).toBe(once.scale.x);
    expect(mesh.scale.y).toBe(once.scale.y);
    expect(mesh.scale.z).toBe(once.scale.z);
  });
});

describe("ModelViewer keeps the rotation in this module only", () => {
  it("AC6: reaches applySourceOrientation exactly once", () => {
    // The import has no paren after the identifier, so this counts call sites.
    expect(modelViewerSource.split("applySourceOrientation(").length - 1).toBe(1);
  });

  it("AC6: carries no rotation angle of its own", () => {
    expect(modelViewerSource.split("Math.PI").length - 1).toBe(0);
  });
});
