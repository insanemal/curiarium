import { describe, expect, it } from "vitest";

import type { Asset } from "../../lib/api";
import type { Folder } from "../../lib/api/folders";
import {
  MISSING_COLUMNS,
  ROOT_FOLDER_LABEL,
  folderLabel,
  folderNameOf,
  kindLabel,
  missingSortKey,
  rescanLabel,
} from "./missingRows";

function asset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "a1",
    name: "Lost bracket",
    filename: "lost-bracket.stl",
    mime: "model/stl",
    size: 2048,
    tags: [],
    url: "/api/x",
    thumb_url: null,
    supporting_file_count: 0,
    ...overrides,
  };
}

const FOLDERS: Folder[] = [{ id: "f1", name: "Brackets", tags: [] }];

describe("kindLabel", () => {
  it.each([
    ["model.stl", "Model"],
    ["photo.png", "Image"],
    ["manual.pdf", "Text"],
    ["archive.zip", "Archive"],
    ["weird.skp", "File"],
  ])("labels %s as %s", (filename, label) => {
    expect(kindLabel(asset({ filename }))).toBe(label);
  });
});

describe("folderLabel", () => {
  it("names the library root for a falsy id", () => {
    expect(folderLabel(null, FOLDERS)).toBe(ROOT_FOLDER_LABEL);
    expect(folderLabel(undefined, FOLDERS)).toBe(ROOT_FOLDER_LABEL);
    expect(folderLabel("", FOLDERS)).toBe(ROOT_FOLDER_LABEL);
  });

  it("resolves a known id to the folder's name", () => {
    expect(folderLabel("f1", FOLDERS)).toBe("Brackets");
  });

  it("uses an en dash, never a blank cell, for an unknown id", () => {
    expect(folderLabel("gone", FOLDERS)).toBe("\u2013");
    expect(folderLabel("f1", [])).toBe("\u2013");
  });
});

describe("folderNameOf and rescanLabel", () => {
  it("reads the folder off the asset", () => {
    expect(folderNameOf(asset({ folder_id: "f1" }), FOLDERS)).toBe("Brackets");
    expect(folderNameOf(asset({ folder_id: null }), FOLDERS)).toBe(ROOT_FOLDER_LABEL);
  });

  it("states the folder a Re-scan will walk", () => {
    expect(rescanLabel(asset({ folder_id: "f1" }), FOLDERS)).toBe("Re-scan Brackets");
    expect(rescanLabel(asset({ folder_id: null }), FOLDERS)).toBe("Re-scan Library root");
  });
});

describe("MISSING_COLUMNS", () => {
  it("is the design's column set in order", () => {
    expect(MISSING_COLUMNS).toEqual([
      { key: "name", label: "Name", sortKey: "name", sortLabel: "Name" },
      { key: "kind", label: "Kind", className: "fit" },
      { key: "size", label: "Size", className: "num fit", sortKey: "size", sortLabel: "Size" },
      { key: "path", label: "Last known path" },
      { key: "folder", label: "Folder", className: "fit" },
      { key: "actions", label: "", className: "fit" },
    ]);
  });
});

describe("missingSortKey", () => {
  it("maps only the two server sorts", () => {
    expect(missingSortKey("name")).toBe("name");
    expect(missingSortKey("size")).toBe("size");
  });

  it("refuses every other header key", () => {
    expect(missingSortKey("kind")).toBeNull();
    expect(missingSortKey("path")).toBeNull();
    expect(missingSortKey("folder")).toBeNull();
    expect(missingSortKey("actions")).toBeNull();
  });
});
