import type { ReactElement } from "react";

import type { Folder } from "../../lib/api/folders";
import { folderPath } from "../../lib/folderTree";
import { goBack } from "../../lib/navigation";
import { folderHref, libraryHref, unfiledHref } from "../../lib/route";
import { type Crumb } from "../Breadcrumbs";
import PageHeader from "../primitives/PageHeader";
import { filesScope } from "../filesScope";

export type AssetNavProps = {
  /** The row's own name: the page's title and its last crumb, never a link. */
  name: string;
  /** The row's file name, which is what the API stores and what a user types. */
  filename: string;
  /** The already-formatted size, e.g. "2.1 MB". */
  size: string;
  /** The folder the row sits in, or `null` for the library root. */
  folderId: string | null;
  /** The folder list the page already fetched for its folder control, so the
   *  trail costs no second request. */
  folders: readonly Folder[];
};

/**
 * Where this page sits, and the one way back off it: the whole page header.
 *
 * The trail is `Breadcrumbs` inside `PageHeader`, and Back is the header's
 * leading `.back` control rather than a block of its own below the trail. It is
 * a `<button>` and not a link because it is history-aware: `lib/navigation.goBack`
 * prefers the recorded opener, so an asset opened from a project page returns to
 * that project rather than to the folder the asset happens to live in.
 *
 * It deliberately does NOT focus anything. The page heading owns the route-change
 * focus contract (`primitives/PageHeader.tsx`); before phase 2c this component
 * focused its own Back button on mount, which took a keyboard user off the title
 * of the page they had just opened.
 */
export default function AssetNav({
  name,
  filename,
  size,
  folderId,
  folders,
}: AssetNavProps): ReactElement {
  const crumbs: Crumb[] = [{ label: "Library", to: libraryHref() }];

  if (folderId === null) {
    // The library root is the Unfiled scope, and its label comes from
    // `filesScope` so the trail and the grid name it the same way.
    const unfiledScope = filesScope({ folderId, unfiled: true, folders });
    crumbs.push({ label: unfiledScope.label, to: unfiledHref() });
  } else {
    // An unknown folder and a list that has not loaded both make `folderPath`
    // return `[]`, which is exactly the "Library / <name>" trail. No special
    // case, and none should be added.
    for (const segment of folderPath(folders, folderId)) {
      crumbs.push({ label: segment.name, to: folderHref(segment.id) });
    }
  }

  // The row itself closes the trail: the last crumb is the page on screen, so it
  // is plain text with `aria-current`, exactly as `Breadcrumbs` has always drawn
  // it. The h1 states the same name in the title row, which is the header's job.
  crumbs.push({ label: name });

  return (
    <PageHeader
      crumbs={crumbs}
      title={name}
      titleSize="object"
      back={
        <button
          type="button"
          onClick={() => goBack(folderId ? folderHref(folderId) : libraryHref())}
          aria-label="Back"
          className="text-xs text-muted hover:text-foreground"
        >
          ← Back
        </button>
      }
      meta={
        <>
          {filename}
          <span className="sep" aria-hidden="true">
            ·
          </span>
          {size}
        </>
      }
    />
  );
}
