// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import {
  EXTENSION_ROWS,
  VIEWER_DRIVER_IDS,
  type ExtensionRow,
  type UpAxis,
  type ViewerDriverId,
} from "../generated/extensionTable";
import { loadObjectFromAsset } from "../ui/ModelViewer";
import { sourceUpAxis } from "./modelOrientation";
import {
  UnknownViewerDriverError,
  VIEWER_DRIVERS,
  driverErrors,
  driverForExt,
  requireDriverForExt,
  type ViewerDriver,
} from "./viewerDrivers";
// Vite's raw import rather than `node:fs`: the tree ships without `@types/node`,
// and this is how the other source-shape guards under `lib/` read a module's own
// text. The lazy-loading assertions below are greps over exactly this string.
import viewerDriversSource from "./viewerDrivers.ts?raw";

describe("the driver map and the generated artifact agree", () => {
  it("keys the map by exactly the declared driver IDs", () => {
    const keys = Object.keys(VIEWER_DRIVERS);
    expect(VIEWER_DRIVER_IDS.length).toBe(4);
    expect(keys.length).toBe(VIEWER_DRIVER_IDS.length);
    expect(keys.length).toBeGreaterThan(0);
    expect(new Set(keys)).toEqual(new Set(VIEWER_DRIVER_IDS));
  });

  it("gives every viewer row the up-axis its driver reports", () => {
    const viewerRows = EXTENSION_ROWS.filter(row => row.viewer);
    expect(viewerRows.length).toBe(5);
    for (const row of viewerRows) {
      expect(row.viewerDriver).not.toBeNull();
      const driver = row.viewerDriver === null ? null : VIEWER_DRIVERS[row.viewerDriver];
      expect(driver).not.toBeNull();
      expect(driver?.upAxis).toBe(row.upAxis);
      expect(driver?.id).toBe(row.viewerDriver);
    }
  });

  it("shares one driver for .step and .stp, so one parser and one axis", () => {
    expect(driverForExt("step")).toBe(VIEWER_DRIVERS.step);
    expect(driverForExt("stp")).toBe(VIEWER_DRIVERS.step);
    expect(driverForExt("png")).toBeNull();
    expect(driverForExt(undefined)).toBeNull();
  });

  it("reports nothing about the shipped map", () => {
    expect(driverErrors()).toEqual([]);
  });
});

describe("the map is pinned to its type, not to a convention", () => {
  it("cannot lose a driver without a compile error", () => {
    // The type IS the enforcement here: a fifth driver ID in the generated
    // vocabulary, or a driver removed from the map, makes this literal red at
    // `npm run typecheck`. The assertion only keeps the value used.
    // @ts-expect-error - the map is missing the "stl" driver on purpose.
    const incomplete: Record<ViewerDriverId, ViewerDriver> = {
      "3mf": VIEWER_DRIVERS["3mf"],
      obj: VIEWER_DRIVERS.obj,
      step: VIEWER_DRIVERS.step,
    };
    expect(Object.keys(incomplete)).not.toContain("stl");
  });

  it("cannot give one ID two implementations", () => {
    // TS1117: a repeated key means the second loader silently wins, and the key
    // set is what `driverErrors()` walks. No `eslint-disable no-dupe-keys` here
    // on purpose: `typescript-eslint`'s eslint-recommended turns that core rule
    // off precisely because TypeScript already owns it, and a disable for a rule
    // that cannot fire is itself a lint warning.
    const duplicated: Record<string, ViewerDriver> = {
      stl: VIEWER_DRIVERS.stl,
      // @ts-expect-error - an object literal cannot declare the same key twice.
      stl: VIEWER_DRIVERS.stl,
    };
    expect(Object.keys(duplicated)).toEqual(["stl"]);
  });
});

describe("lazy loading stays lazy", () => {
  it("reaches every three.js loader through a dynamic import", () => {
    expect(viewerDriversSource).toContain('await import("three/examples/jsm/loaders/STLLoader.js")');
    expect(viewerDriversSource).toContain('await import("three/examples/jsm/loaders/OBJLoader.js")');
    expect(viewerDriversSource).toContain('await import("three/examples/jsm/loaders/3MFLoader.js")');
    // A static `from "three/examples/jsm..."` would put a loader in the initial
    // bundle of every page that merely names this module.
    expect(viewerDriversSource).not.toMatch(/^import[^;]*three\/examples\/jsm/m);
  });

  it("reaches STEP parsing only through the worker module", () => {
    expect(viewerDriversSource).toContain("parseStepInWorker");
    expect(viewerDriversSource).not.toContain("occt-import-js");
    expect(viewerDriversSource).not.toContain("readStepMeshes");
    expect(viewerDriversSource).not.toContain('from "./occt"');
  });
});

describe("an unknown suffix fails loudly", () => {
  it("names the suffix no driver opens", () => {
    expect(() => requireDriverForExt("zzz")).toThrow(/zzz/);
    expect(() => requireDriverForExt("zzz")).toThrow(/"\.zzz"/);
    expect(() => requireDriverForExt("zzz")).toThrow(UnknownViewerDriverError);
    for (const ext of [undefined, null, "", "   "]) {
      expect(() => requireDriverForExt(ext)).toThrow(UnknownViewerDriverError);
    }
  });

  it("rejects through the real doorway instead of rendering nothing", async () => {
    // Before the driver map this resolved to `null` and the viewer rendered an
    // empty canvas under a "Preview unsupported" overlay. It must reject now,
    // and the rejection has to name the suffix the caller passed.
    await expect(loadObjectFromAsset("zzz", "blob:zzz")).rejects.toThrow(/zzz/);
  });
});

describe("driverErrors bites on a drifted map", () => {
  const syntheticRow = {
    ...EXTENSION_ROWS[0],
    suffix: ".zzz",
    viewer: true,
    viewerDriver: "zzz",
    upAxis: "z",
  } as unknown as ExtensionRow;

  function complaintsFor(rows: readonly ExtensionRow[]): string {
    return driverErrors(rows).join("\n");
  }

  it("names the suffix and the ID a row declares but no driver implements", () => {
    const complaints = complaintsFor([...EXTENSION_ROWS, syntheticRow]);
    expect(complaints).toContain('".zzz"');
    expect(complaints).toContain('"zzz"');
  });

  it("refuses an empty map outright", () => {
    expect(driverErrors(EXTENSION_ROWS, {})).toEqual(["the viewer driver map is empty"]);
  });

  it("names the declared ID the map is missing", () => {
    const { stl: omitted, ...withoutStl } = VIEWER_DRIVERS;
    expect(omitted).toBe(VIEWER_DRIVERS.stl);
    expect(driverErrors(EXTENSION_ROWS, withoutStl).join("\n")).toContain('"stl"');
  });

  it("names an implementation the vocabulary does not declare", () => {
    // The other half of the key-set equality: a driver the artifact never names is
    // dead code at best and a renamed ID at worst, and the equality test above
    // only sees the real map. This is the synthetic that walks the extra-key loop.
    const stray = {
      ...VIEWER_DRIVERS,
      zzz: { id: "zzz" as ViewerDriverId, upAxis: "z" as UpAxis, load: VIEWER_DRIVERS.stl.load },
    };
    expect(driverErrors(EXTENSION_ROWS, stray).join("\n")).toContain(
      'the map carries viewer driver "zzz", which the vocabulary does not declare',
    );
  });

  it("names a viewer row that declares no driver at all", () => {
    // The generator refuses such a row, so this can only be reached by a hand-edit
    // of the artifact or a drifted copy of it - which is exactly when a guard is
    // the only thing left saying so.
    const undriven = {
      ...EXTENSION_ROWS[0],
      suffix: ".zzz",
      viewer: true,
      viewerDriver: null,
      upAxis: null,
    } as unknown as ExtensionRow;
    expect(driverErrors([...EXTENSION_ROWS, undriven]).join("\n")).toContain(
      'the ".zzz" row is a viewer and declares no viewer driver',
    );
  });

  it("names the suffix, the ID and both axes when they disagree", () => {
    const drifted = {
      ...VIEWER_DRIVERS,
      stl: { ...VIEWER_DRIVERS.stl, upAxis: "y" as UpAxis },
    };
    const complaints = driverErrors(EXTENSION_ROWS, drifted).join("\n");
    expect(complaints).toContain('".stl"');
    expect(complaints).toContain('"stl"');
    expect(complaints).toContain("z-up");
    expect(complaints).toContain("y-up");
  });

  it("names a driver whose own id disagrees with its key", () => {
    const drifted = {
      ...VIEWER_DRIVERS,
      stl: { ...VIEWER_DRIVERS.stl, id: "obj" as ViewerDriverId },
    };
    expect(driverErrors(EXTENSION_ROWS, drifted).join("\n")).toContain(
      'the driver under "stl" carries the id "obj"',
    );
  });
});

describe("sourceUpAxis answers through the driver map", () => {
  it("reads the five viewer suffixes off their drivers, and null for the rest", () => {
    expect(sourceUpAxis("stl")).toBe("z");
    expect(sourceUpAxis("3mf")).toBe("z");
    expect(sourceUpAxis("obj")).toBe("y");
    expect(sourceUpAxis("step")).toBe("z");
    expect(sourceUpAxis("stp")).toBe("z");
    expect(sourceUpAxis("zzz")).toBeNull();
    expect(sourceUpAxis(".OBJ")).toBe("y");
  });
});
