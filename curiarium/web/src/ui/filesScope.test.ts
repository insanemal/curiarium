import { describe, expect, it } from "vitest";

import { filesScope, libraryScopeKey, uploadDestination } from "./filesScope";

describe("filesScope", () => {
  it("resolves the All-files scope and refuses a drop there", () => {
    expect(filesScope({ folderId: null, unfiled: false, folders: [] })).toEqual({
      kind: "all",
      label: "All files",
      note: "Every file in the library, in every folder.",
      dropPolicy: "refuse",
      folderId: null,
    });
  });

  it("resolves the Unfiled scope as the root upload destination", () => {
    expect(filesScope({ folderId: null, unfiled: true, folders: [] })).toEqual({
      kind: "unfiled",
      label: "Unfiled",
      note: "Files at the library root: no folder owns them.",
      dropPolicy: "upload",
      folderId: null,
    });
  });

  it("names the open folder in the label and the note", () => {
    expect(
      filesScope({
        folderId: "p",
        unfiled: false,
        folders: [{ id: "p", name: "Parts" }],
      }),
    ).toEqual({
      kind: "folder",
      label: "Parts",
      note: "Direct contents of Parts. Subfolders are tiles, not included here.",
      dropPolicy: "upload",
      folderId: "p",
    });
  });

  it("falls back to a placeholder label when the folder id cannot be resolved", () => {
    expect(
      filesScope({
        folderId: "ghost",
        unfiled: false,
        folders: [{ id: "p", name: "Parts" }],
      }),
    ).toEqual({
      kind: "folder",
      label: "this folder",
      note: "Direct contents of this folder. Subfolders are tiles, not included here.",
      dropPolicy: "upload",
      folderId: "ghost",
    });
  });

  it("refuses drops in exactly one of the three scopes", () => {
    const policies = [
      filesScope({ folderId: null, unfiled: false, folders: [] }).dropPolicy,
      filesScope({ folderId: null, unfiled: true, folders: [] }).dropPolicy,
      filesScope({
        folderId: "p",
        unfiled: false,
        folders: [{ id: "p", name: "Parts" }],
      }).dropPolicy,
    ];

    expect(policies).toEqual(["refuse", "upload", "upload"]);
  });

  it("answers where Add files lands from the same scope", () => {
    const all = filesScope({ folderId: null, unfiled: false, folders: [] });
    const unfiled = filesScope({ folderId: null, unfiled: true, folders: [] });
    const folder = filesScope({ folderId: "p", unfiled: false, folders: [{ id: "p", name: "Parts" }] });

    // All files owns no folder, but the root is a real destination: a result
    // scope is not a place, so the answer names the root instead of "All files".
    expect(uploadDestination(all)).toEqual({ folderId: null, label: "the library root" });
    expect(uploadDestination(unfiled)).toEqual({ folderId: null, label: "Unfiled" });
    expect(uploadDestination(folder)).toEqual({ folderId: "p", label: "Parts" });

    expect(libraryScopeKey({ folderId: null, unfiled: false })).toBe("all");
    expect(libraryScopeKey({ folderId: null, unfiled: true })).toBe("unfiled");
    expect(libraryScopeKey({ folderId: "p", unfiled: false })).toBe("folder:p");
  });
});
