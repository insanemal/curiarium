import type { ReactElement } from "react";

import type { Folder } from "../lib/api";
import { folderPath } from "../lib/folderTree";
import { folderHref, libraryHref } from "../lib/route";
import Breadcrumbs, { type Crumb } from "./Breadcrumbs";
import { filesScope } from "./filesScope";

type FolderBreadcrumbsProps = {
  folders: readonly Folder[];
  folderId: string | null;
  /** The library-root scope is the active one, so the trail names it. */
  unfiled?: boolean;
};

/**
 * The Files-scope trail: the current scope, plus its ancestors when a folder is
 * open. The trail is an adapter from a scope to `Breadcrumbs` crumbs, and the
 * label comes from `filesScope`, so the trail cannot name a different scope than
 * the grid accepts drops for.
 *
 * The scope's sentence ("Direct contents of X. Subfolders are listed first.")
 * moved to the Library page header's meta line in 3b, where the design puts it
 * beside the count it describes. It is not repeated here: one scope, one note,
 * one place - `data-scope-note` is the marker and the header owns it.
 */
export default function FolderBreadcrumbs({
  folders,
  folderId,
  unfiled = false,
}: FolderBreadcrumbsProps): ReactElement | null {
  const scope = filesScope({ folderId, unfiled, folders });
  const segments = folderId ? folderPath(folders, folderId) : [];
  // Only the folder scope depends on the folder list: a lone "Library" crumb
  // while it loads would misdescribe the trail. The All-files and Unfiled
  // scopes are knowable without it, so they always render.
  if (folderId && !segments.length) return null;

  const items: Crumb[] = [];

  if (scope.kind === "all") {
    // The result scope spans every folder, so there is no level above it: the
    // library crumb is also the page, and a self-link there would be a tab stop
    // that goes nowhere.
    items.push({ label: "Library" });
  } else if (scope.kind === "unfiled") {
    items.push({ label: "Library", to: libraryHref() });
    items.push({ label: scope.label });
  } else {
    items.push({ label: "Library", to: libraryHref() });
    for (const [index, segment] of segments.entries()) {
      // Title is the full trail up to this crumb, which disambiguates
      // same-named folders living in different branches.
      const title = segments
        .slice(0, index + 1)
        .map(part => part.name)
        .join(" / ");
      const isCurrent = index === segments.length - 1;
      if (isCurrent) {
        items.push({ label: segment.name, title });
      } else {
        items.push({ label: segment.name, to: folderHref(segment.id), title });
      }
    }
  }

  return <Breadcrumbs items={items} />;
}
