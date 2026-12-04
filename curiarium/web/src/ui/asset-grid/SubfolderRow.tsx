import { useState, type ReactElement } from "react";
import { ChevronRight, Folder as FolderIcon } from "lucide-react";

import type { Folder } from "../../lib/api";
import { childFolders, folderPath } from "../../lib/folderTree";
import { folderHref } from "../../lib/route";
import Link from "../Link";
import Count from "../primitives/Count";

type Props = {
  folders: readonly Folder[];
  folderId: string | null;
};

/** The first names shown beside the count before the list is cut. */
const NAME_PREVIEW = 3;

/**
 * The open folder's direct subfolders, as ONE collapsible group row.
 *
 * The panel this replaces drew every subfolder as its own 220px tile above the
 * grid. With 161 children that was 161 cards of chrome between the operator and
 * the files they opened the folder for, and it pushed the grid itself below the
 * fold. The design collapses the lot into the table's first row - the count, the
 * first few names, and a disclosure - so the files stay where the eye already is
 * and the subfolders are one keypress away.
 *
 * It renders OUTSIDE `[data-virtual-grid]` on purpose. Two reasons: the grid's
 * height cache is keyed by row index and would treat this row as a card row, and
 * a disclosure that unmounts as the operator scrolls would lose its own open
 * state. Being outside the virtualiser is what lets it be stateful.
 */
export default function SubfolderRow({ folders, folderId }: Props): ReactElement | null {
  const [open, setOpen] = useState(false);
  const children = folderId ? childFolders(folders, folderId) : [];
  if (!children.length) return null;

  const preview = children
    .slice(0, NAME_PREVIEW)
    .map(child => child.name || "Untitled")
    .join(", ");

  return (
    <div className="subfolder-row" data-subfolder-row={folderId}>
      <button
        type="button"
        className="subfolder-row-head"
        aria-expanded={open}
        onClick={() => setOpen(current => !current)}
      >
        <ChevronRight className="subfolder-row-chevron" aria-hidden="true" data-open={open ? "true" : "false"} />
        <FolderIcon aria-hidden="true" />
        <span className="n">Subfolders</span>
        <Count value={children.length} noun="subfolders" reason="The folder list has not loaded" />
        <span className="subtle" aria-hidden="true">
          — {preview}
          {children.length > NAME_PREVIEW ? ", …" : ""}
        </span>
      </button>
      {open && (
        <ul className="subfolder-row-list">
          {children.map(child => {
            const noDirectory = !child.storage_path;
            const trail = folderPath(folders, child.id)
              .map(segment => segment.name)
              .join(" / ");
            return (
              <li key={child.id} data-subfolder-item={child.id}>
                <Link to={folderHref(child.id)} title={trail || child.name}>
                  {child.name || "Untitled"}
                </Link>
                {/* Legacy rows migrated from v3 keep a NULL storage path by
                    design when their assets cannot be pinned to one directory,
                    so the row says so instead of implying every folder owns one.
                    The tooltip alone would not be an accessible note. */}
                {noDirectory && <span className="text-subtle"> · No directory on disk</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
