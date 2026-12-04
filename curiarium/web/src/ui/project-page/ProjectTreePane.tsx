import type { ReactElement } from "react";

import type { Asset } from "../../lib/api";
import {
  attributeMembers,
  usesGroupTree,
  type GroupAttribution,
  type ProjectGroupTree as GroupTree,
} from "../../lib/projectGroups";
import ProjectGroupTree, { ROOT_SELECTION } from "../asset-grid/ProjectGroupTree";
import { loadedOf, nodeCounts, subtreeCounts, type PendingRow } from "./projectPageCounts";

type Props = {
  /** The served tree, or null when the server could not measure the folder. */
  tree: GroupTree | null;
  /** The page's one attribution of the loaded members. */
  attribution: GroupAttribution<Asset>;
  /** The plan's pending rows, already ordered and non-zero (see `pendingRowsOf`). */
  pendingRows: readonly PendingRow[];
  /** The project row's own count. */
  projectAssetCount: number;
  /** The selected node's path, or `ROOT_SELECTION` for the whole project. */
  selected: string;
  onSelect: (selection: string) => void;
};

/**
 * The project page's 288px group pane.
 *
 * It only exists when the folder has real structure - two or more top-level
 * groups, the one threshold `usesGroupTree` has always used - so a project whose
 * files all sit in one place is the flat layout the design asks for and its files
 * start immediately under the header (CRITIQUE F18). A second threshold here
 * would let the pane and the page disagree about what "structured" means.
 *
 * The pane is the shell: the width, the divider and the honest "N of M loaded"
 * note. The tree itself is `ProjectGroupTree`, which owns the rows, the keyboard
 * contract and the selection.
 */
export default function ProjectTreePane({
  tree,
  attribution,
  pendingRows,
  projectAssetCount,
  selected,
  onSelect,
}: Props): ReactElement | null {
  if (!usesGroupTree(tree) || tree === null) return null;

  const counts = nodeCounts(attribution);
  const subtrees = subtreeCounts(tree.groups, counts.own);
  // The member listing is one page, so the tree's counts are counts of loaded
  // rows. Saying so is the only honest option; a silent shortfall would read as
  // the project's own totals.
  const loadedNote = loadedOf(counts.total, projectAssetCount);
  // A selection that is no longer on screen (the folder changed under it) reads
  // as the whole project rather than as an empty table with no explanation.
  const shownSelection =
    selected === ROOT_SELECTION || subtrees.has(selected) ? selected : ROOT_SELECTION;

  return (
    <nav aria-label="Project groups" className="project-tree-pane" data-project-tree>
      {loadedNote !== null && (
        <p className="project-tree-note" data-tree-note>
          {loadedNote}
        </p>
      )}
      <ProjectGroupTree
        tree={tree}
        counts={subtrees}
        projectAssetCount={projectAssetCount}
        loadedMembers={counts.total}
        pendingRows={pendingRows}
        selected={shownSelection}
        onSelect={onSelect}
      />
    </nav>
  );
}

/**
 * The members the given tree selection holds, or `null` for "every file".
 *
 * The page computes this once and the file pane narrows the listing by it, so the
 * tree's counts and the table's rows are two views of one attribution rather than
 * two filters. `null` (and not an empty set) is what "no filter" means: an empty
 * set would be a table with nothing in it.
 */
export function memberIdsFor(
  tree: GroupTree | null,
  attribution: GroupAttribution<Asset>,
  selection: string,
): ReadonlySet<string> | null {
  if (tree === null || selection === ROOT_SELECTION) return null;
  // A node's files include everything under it, which is what the row's count
  // says too: the same `attribution` produced both.
  const ids = new Set<string>();
  const prefix = `${selection}/`;
  for (const [nodePath, bucket] of attribution.byNode) {
    if (nodePath !== selection && !nodePath.startsWith(prefix)) continue;
    for (const member of bucket) ids.add(member.id);
  }
  return ids;
}

/** Attribute the loaded members for a served tree, or an empty attribution. */
export function attributionOf(
  tree: GroupTree | null,
  members: readonly Asset[],
): GroupAttribution<Asset> {
  if (tree === null) {
    return { byNode: new Map(), root: [...members], outside: [], total: members.length };
  }
  return attributeMembers(tree, members);
}
