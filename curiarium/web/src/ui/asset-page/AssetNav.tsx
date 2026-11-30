import { Fragment, useEffect, useState, type ReactElement, type ReactNode } from "react";

import type { Folder } from "../../lib/api/folders";
import { folderPath } from "../../lib/folderTree";
import { goBack } from "../../lib/navigation";
import { folderHref, libraryHref, unfiledHref } from "../../lib/route";
import { filesScope } from "../filesScope";
import Link from "../Link";

export type AssetNavProps = {
  /** The row's own name: the page's last crumb, never a link. */
  name: string;
  /** The folder the row sits in, or `null` for the library root. */
  folderId: string | null;
  /** The folder list the page already fetched for its folder control, so the
   *  trail costs no second request. */
  folders: readonly Folder[];
};

type Crumb = { key: string; node: ReactNode };

/** The link in every intermediate crumb, identical down to the classes: the
 *  trail's whole style vocabulary lives here rather than at each call site. */
function crumbLink(to: string, label: ReactNode): Crumb {
  return {
    key: to,
    node: (
      <Link to={to} className="truncate hover:underline">
        {label}
      </Link>
    ),
  };
}

/**
 * Where this page sits, and the one way back off it.
 *
 * The trail and Back are a fragment rather than a wrapper so the page's own
 * `<section>` layout decides the spacing, and a hidden page disturbs nothing.
 */
export default function AssetNav({ name, folderId, folders }: AssetNavProps): ReactElement {
  // State, not a ref: the page loads its row asynchronously, so Back can arrive
  // in a later commit and the effect has to re-run when it does.
  const [backButton, setBackButton] = useState<HTMLButtonElement | null>(null);

  useEffect(() => {
    backButton?.focus();
  }, [backButton]);

  const crumbs: Crumb[] = [crumbLink(libraryHref(), "Library")];

  if (folderId === null) {
    crumbs.push(crumbLink(unfiledHref(), filesScope({ folderId, unfiled: true, folders }).label));
  } else {
    // An unknown folder and a list that has not loaded both make `folderPath`
    // return `[]`, which is exactly the "Library / <name>" trail. No special
    // case, and none should be added.
    for (const segment of folderPath(folders, folderId)) {
      crumbs.push(crumbLink(folderHref(segment.id), segment.name));
    }
  }

  crumbs.push({
    key: "current",
    node: (
      <span aria-current="page" className="truncate font-medium">
        {name}
      </span>
    ),
  });

  return (
    <>
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm text-muted">
        {crumbs.map((crumb, index) => (
          <Fragment key={crumb.key}>
            {index > 0 && <span aria-hidden="true">/</span>}
            {crumb.node}
          </Fragment>
        ))}
      </nav>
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
