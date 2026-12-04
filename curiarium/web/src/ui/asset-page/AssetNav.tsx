import type { MouseEvent, ReactElement, ReactNode } from "react";
import { ArrowLeft } from "lucide-react";

import type { Folder } from "../../lib/api/folders";
import { folderPath } from "../../lib/folderTree";
import { goBack, isPlainLeftClick } from "../../lib/navigation";
import { folderHref, libraryHref, unfiledHref } from "../../lib/route";
import { type Crumb } from "../Breadcrumbs";
import Link from "../Link";
import PageHeader from "../primitives/PageHeader";
import { filesScope } from "../filesScope";

export type AssetNavProps = {
  /** The row's own name: the page's title and its last crumb, never a link. */
  name: string;
  /** The humanised kind, e.g. "3MF model" (`lib/assetKinds.fileKindLabel`). */
  kind: string;
  /** The already-formatted size, e.g. "5.2 MB". */
  size: string;
  /** The folder the row sits in, or `null` for the library root. */
  folderId: string | null;
  /** The folder list the page already fetched, so the trail costs no request. */
  folders: readonly Folder[];
  /** The title row's commands. The page owns them; this component lays out. */
  actions?: ReactNode;
};

/**
 * Where this page sits, and the one way back off it: the whole page header.
 *
 * The trail is `Breadcrumbs` inside `PageHeader`, and Back is the header's
 * leading `.back` control rather than a block of its own below the trail. It is
 * an `<a href="/library">` and not a `<button>`, because it is a destination:
 * a plain click is history-aware through `goBack`.
 *
 * Nothing here focuses anything. `PageHeader` owns the route-change focus
 * contract; before phase 2c this component focused its own Back control on
 * mount, which took a keyboard user off the title of the page they had just
 * opened.
 */
export default function AssetNav({
  name,
  kind,
  size,
  folderId,
  folders,
  actions,
}: AssetNavProps): ReactElement {
  // An unknown folder and a list that has not loaded both make `folderPath`
  // return `[]`, which is exactly the "Library / <name>" trail. No special
  // case, and none should be added. The root is named in the meta line instead
  // of getting an "Unfiled" crumb: the row is not IN Unfiled, it is unfiled.
  const path = folderPath(folders, folderId);
  const crumbs: Crumb[] = [
    { label: "Library", to: libraryHref() },
    ...path.map(segment => ({ label: segment.name, to: folderHref(segment.id) })),
  ];

  // The row itself closes the trail: the last crumb is the page on screen, so it
  // is plain text with `aria-current`, exactly as `Breadcrumbs` has always drawn
  // it. The h1 states the same name in the title row, which is the header's job.
  crumbs.push({ label: name });

  // `filesScope` is the one namer of the library root, so the meta line and the
  // grid cannot call the same scope two things.
  const folderName =
    folderId === null
      ? filesScope({ folderId: null, unfiled: true, folders }).label
      : (path[path.length - 1]?.name ?? filesScope({ folderId, unfiled: false, folders }).label);

  /**
   * The opener this page came from, when there was one: F16's actual door.
   * `goBack` prefers the recorded opener, and a cold deep link falls back to
   * `/library` - a scope that renders its own trail - which is why the old
   * folder-id fallback (and ticket Mf-bx23) is moot.
   */
  const handleAllFiles = (event: MouseEvent<HTMLAnchorElement>) => {
    // A modifier click keeps the browser's own behaviour (new tab, new window),
    // and only a plain left click is ours to turn into a history move.
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    goBack(libraryHref());
  };

  return (
    <PageHeader
      crumbs={crumbs}
      title={name}
      titleSize="object"
      back={
        <a className="back" href={libraryHref()} onClick={handleAllFiles}>
          <ArrowLeft aria-hidden="true" />
          All files
        </a>
      }
      meta={
        <>
          {kind}
          <span className="sep" aria-hidden="true">
            ·
          </span>
          {size}
          <span className="sep" aria-hidden="true">
            ·
          </span>
          in{" "}
          <Link
            to={folderId === null ? unfiledHref() : folderHref(folderId)}
            className="underline underline-offset-2"
          >
            {folderName}
          </Link>
        </>
      }
      actions={actions}
    />
  );
}
