import { useEffect, useState, type ReactElement } from "react";

import type { Folder } from "../../lib/api/folders";
import { folderPath } from "../../lib/folderTree";
import { goBack } from "../../lib/navigation";
import { folderHref, libraryHref, unfiledHref } from "../../lib/route";
import Breadcrumbs, { type Crumb } from "../Breadcrumbs";
import { filesScope } from "../filesScope";

export type AssetNavProps = {
  /** The row's own name: the page's last crumb, never a link. */
  name: string;
  /** The folder the row sits in, or `null` for the library root. */
  folderId: string | null;
  /** The folder list the page already fetched for its folder control, so the
   *  trail costs no second request. */
  folders: readonly Folder[];
};

/**
 * Where this page sits, and the one way back off it.
 *
 * The trail is `Breadcrumbs` and Back is a fragment rather than a wrapper so
 * the page's own `<section>` layout decides the spacing, and a hidden page
 * disturbs nothing.
 */
export default function AssetNav({ name, folderId, folders }: AssetNavProps): ReactElement {
  // State, not a ref: the page loads its row asynchronously, so Back can arrive
  // in a later commit and the effect has to re-run when it does.
  const [backButton, setBackButton] = useState<HTMLButtonElement | null>(null);

  useEffect(() => {
    backButton?.focus();
  }, [backButton]);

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

  // The row itself: the last crumb, so `Breadcrumbs` renders it as the page.
  crumbs.push({ label: name });

  return (
    <>
      <Breadcrumbs items={crumbs} />
      <div>
        <button
          ref={setBackButton}
          type="button"
          onClick={() => goBack(folderId ? folderHref(folderId) : libraryHref())}
          aria-label="Back"
          className="px-3 py-2 rounded-md border border-panel-strong text-sm"
        >
          ← Back
        </button>
      </div>
    </>
  );
}
