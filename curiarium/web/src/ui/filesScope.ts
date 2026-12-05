export type FilesScopeKind = "all" | "unfiled" | "folder";
export type FilesDropPolicy = "refuse" | "upload";

export type FilesScope = {
  kind: FilesScopeKind;
  label: string;
  note: string;
  dropPolicy: FilesDropPolicy;
  /** The folder a write from this scope lands in; `null` for the library root. */
  folderId: string | null;
};

export type FilesScopeInput = {
  folderId: string | null;
  unfiled: boolean;
  // Only the id and the name matter here; the full `Folder` rows are accepted
  // structurally so the sidebar and the grid can pass what they already hold.
  folders: readonly { id: string; name: string }[];
};

/** Where an upload started from a Files scope actually lands. */
export type UploadDestination = { folderId: string | null; label: string };

/**
 * The single answer to "which Files scope is on screen, what is it called, what
 * does it contain and may files be dropped on it". The breadcrumb, the sidebar
 * drop policy and the empty-state copy all read this so they cannot disagree.
 *
 * `folderId` makes the same answer usable as a destination: it is the folder
 * the scope writes into, and `null` means the library root.
 */
export function filesScope({ folderId, unfiled, folders }: FilesScopeInput): FilesScope {
  if (folderId !== null) {
    // An unknown id is the folder list mid-load, not an empty folder, so the
    // label falls back instead of rendering blank.
    const label = folders.find(folder => folder.id === folderId)?.name || "this folder";
    return {
      kind: "folder",
      label,
      // The page head prints the subfolder count as its own fact beside this
      // one, so the note says what the list is and leaves the number to it.
      note: "Files placed directly in this folder",
      dropPolicy: "upload",
      folderId,
    };
  }

  if (unfiled) {
    // Unfiled is the library root, which is a real upload destination.
    return {
      kind: "unfiled",
      label: "Unfiled",
      note: "Files at the library root: no folder owns them.",
      dropPolicy: "upload",
      folderId: null,
    };
  }

  // "All files" is a result scope: it spans every folder, so no single folder
  // could own an upload dropped there.
  return {
    kind: "all",
    label: "All files",
    // The missing count and the last scan time are printed beside this note by
    // the page head; this scope never sees either, so it claims neither.
    note: "Every folder in the library",
    dropPolicy: "refuse",
    folderId: null,
  };
}

/**
 * Where an upload started from this scope lands, and what to call it.
 *
 * All files owns no folder, but the library root is a real destination and an
 * upload must still have one - the episode's rule is that the entry prints
 * where the bytes go, so it names the root instead of pretending the result
 * scope is a place.
 */
export function uploadDestination(scope: FilesScope): UploadDestination {
  switch (scope.kind) {
    case "folder":
      return { folderId: scope.folderId, label: scope.label };
    case "unfiled":
      return { folderId: null, label: "Unfiled" };
    case "all":
      return { folderId: null, label: "the library root" };
  }
}

/**
 * The identity of a Library scope for state that must die with it (the
 * selection). Projects and the missing queue use their own keys; inside the
 * Library this is the only thing that changes when the operator moves.
 */
export function libraryScopeKey({
  folderId,
  unfiled,
}: {
  folderId: string | null;
  unfiled: boolean;
}): string {
  if (folderId !== null) return `folder:${folderId}`;
  return unfiled ? "unfiled" : "all";
}
