// The project page's arithmetic, with no React in it.
//
// Every number the page states is computed HERE and nowhere else, because the
// screen's oldest defect (CRITIQUE F1/F2/F3) was four counts that each came
// from a different reader: the header counted the project row, the drift panel
// counted models, the plan counted files and the tree counted the groups it had
// loaded. One module, one set of readers, one reconciliation.
//
// The two wire shapes this module reads are fundamentally different and must
// never be swapped:
//
// - `OperationReview` (the adopt plan) counts FILES. `review.members` is the
//   number of files the run would add, and `review.groups[].members` partitions
//   that number - the server raises if the partition does not close.
// - `ProjectBundleDrift` counts MODELS. Its `count` and `groups[].members` are
//   `is_counted_model` answers, so they may only ever appear in a sentence that
//   says "parts". This module never returns them as file counts.

import type {
  OperationGroup,
  OperationPlan,
  OperationReview,
} from "../../lib/api/operations";
import type { ProjectGroupNode } from "../../lib/api/projects";
import type { GroupAttribution } from "../../lib/projectGroups";

/**
 * What the plan says the project is missing, in files.
 *
 * `groups` counts the NAMED groups only. The server keys the census by the
 * bundle-relative first path segment and uses `""` for the files sitting at the
 * walk root, so the loose bucket is a member of `review.groups` but is not a
 * group: `groups + loose` partitions the plan, `review.groups.length` does not.
 * `ui/operations/operationView.ts`'s `adoptActionLabel` draws the same
 * distinction for the button ("Add 171 files in 8 groups"), and
 * `projectPageCounts.test` is what keeps the two from drifting.
 */
export type PendingNumbers = {
  /** The plan's total: every file the run would add. */
  files: number;
  /** Named groups the plan would add files to. */
  groups: number;
  /** Files at the folder's root, which belong to no named group. */
  loose: number;
};

/** The plan's named groups, in the server's order, with their file counts. */
export function namedGroupsOf(groups: readonly OperationGroup[]): OperationGroup[] {
  return groups.filter(group => group.name !== "");
}

/** Files the plan would add at the folder's root. Zero when the bucket is absent. */
export function looseOf(groups: readonly OperationGroup[]): number {
  return groups.find(group => group.name === "")?.members ?? 0;
}

/**
 * The plan's numbers, or `null` when there is no plan.
 *
 * Null is the honest answer for "not planned yet", "the plan failed" and "the
 * operator may not plan at all" alike: the page renders the en dash for a count
 * it does not have and never a zero, so the three cases cannot be mistaken for
 * a project with nothing missing.
 */
export function pendingOf(plan: OperationPlan | null | undefined): PendingNumbers | null {
  if (plan === null || plan === undefined) return null;
  const review: OperationReview = plan.review;
  return {
    files: review.members,
    groups: namedGroupsOf(review.groups).length,
    loose: looseOf(review.groups),
  };
}

/**
 * The rows the tree's pending section renders: one per named group that has
 * files, then the loose bucket last when it has any.
 *
 * A group with nothing pending is omitted rather than rendered as `+0`, which is
 * the direct fix for F3 (the tree used to print "Community Wave 0" next to a
 * banner offering twenty of its files). The rows sum to `review.members` -
 * `projectPageCounts.test` is the proof.
 */
export type PendingRow = { name: string; members: number; loose: boolean };

export function pendingRowsOf(groups: readonly OperationGroup[]): PendingRow[] {
  const rows: PendingRow[] = namedGroupsOf(groups)
    .filter(group => group.members > 0)
    .map(group => ({ name: group.name, members: group.members, loose: false }));
  const loose = looseOf(groups);
  if (loose > 0) rows.push({ name: LOOSE_ROW_LABEL, members: loose, loose: true });
  return rows;
}

/** The loose bucket's row label. One spelling, so the tree and the banner agree. */
export const LOOSE_ROW_LABEL = "Loose files";

/**
 * How many members each declared node OWNS, plus the two catch-all buckets.
 *
 * `attributeMembers` returns the member lists, because the grid needs the rows.
 * The tree only needs the lengths, and reading them here keeps "the same
 * attribution feeds every count" true rather than hopeful.
 */
export type NodeCounts = {
  /** Own members per declared node path, children included as their own keys. */
  own: Map<string, number>;
  /** Members held directly at the walk root. */
  root: number;
  /** Members whose bytes live outside the folder. */
  outside: number;
  /** Every loaded member: `sum(own) + root + outside`. */
  total: number;
};

export function nodeCounts(attribution: GroupAttribution): NodeCounts {
  const own = new Map<string, number>();
  for (const [path, members] of attribution.byNode) own.set(path, members.length);
  return {
    own,
    root: attribution.root.length,
    outside: attribution.outside.length,
    total: attribution.total,
  };
}

/**
 * Each node's SUBTREE member count: its own members plus everything under it.
 *
 * A collapsed row has to be honest about what is inside it, so the tree shows
 * this number and not `node.members` from the wire: that one is the engine's
 * on-disk measurement of the folder, which counts files the project does not
 * hold. `own` is `nodeCounts(attribution).own`, so the subtree and the buckets
 * cannot disagree.
 */
export function subtreeCounts(
  groups: readonly ProjectGroupNode[],
  own: ReadonlyMap<string, number>,
): Map<string, number> {
  const counts = new Map<string, number>();
  const walk = (nodes: readonly ProjectGroupNode[]): number => {
    let total = 0;
    for (const node of nodes) {
      const subtree = (own.get(node.path) ?? 0) + walk(node.children);
      counts.set(node.path, subtree);
      total += subtree;
    }
    return total;
  };
  walk(groups);
  return counts;
}

/**
 * Every number the project page states, in one object.
 *
 * The page renders from this and `projectPageCounts.test` proves the
 * equalities that make the screen coherent:
 *
 * - `files === inNodes + root + outside` - the header's count is the attribution
 *   plus the two buckets, so membership is never lost between the two;
 * - `pending === pendingGroups + pendingLoose` - the plan partitions itself;
 * - `folder === inFolder + pending` - what the folder holds is what the project
 *   already has under it plus what the run would add.
 *
 * `loaded < files` is the one honest shortfall: the member listing is one page,
 * so every count the page states from `members` is a count of loaded rows and
 * says so (`loadedOf`).
 */
export type ProjectPageNumbers = {
  /** The project row's own count: the header's "N files". */
  files: number;
  /** How many members this page actually loaded. */
  loaded: number;
  /** Members inside a declared group. */
  inNodes: number;
  /** Members held at the folder's root (they belong to no group row). */
  root: number;
  /** Members whose bytes live outside the folder. */
  outside: number;
  /** `inNodes + root`: the project's files that are under the folder. */
  inFolder: number;
  /** Top-level groups in the served tree. */
  groups: number;
  /** The plan's file count, or null when no plan has answered. */
  pending: number | null;
  pendingGroups: number | null;
  pendingLoose: number | null;
  /** `inFolder + pending`: what the folder holds. Null without a plan. */
  folder: number | null;
};

export type ProjectPageInput = {
  projectAssetCount: number;
  attribution: GroupAttribution;
  tree: { groups: readonly ProjectGroupNode[] } | null;
  plan: OperationPlan | null;
};

export function projectPageNumbers({
  projectAssetCount,
  attribution,
  tree,
  plan,
}: ProjectPageInput): ProjectPageNumbers {
  const counts = nodeCounts(attribution);
  let inNodes = 0;
  for (const own of counts.own.values()) inNodes += own;
  const pending = pendingOf(plan);
  const inFolder = inNodes + counts.root;
  return {
    files: projectAssetCount,
    loaded: counts.total,
    inNodes,
    root: counts.root,
    outside: counts.outside,
    inFolder,
    groups: tree?.groups.length ?? 0,
    pending: pending === null ? null : pending.files,
    pendingGroups: pending === null ? null : pending.groups,
    pendingLoose: pending === null ? null : pending.loose,
    folder: pending === null ? null : inFolder + pending.files,
  };
}

/** The Group cell's words for a member held at the walk root. */
export const TOP_LEVEL_GROUP = "Top level";
/** The Group cell's words for a member whose bytes live outside the folder. */
export const OUTSIDE_GROUP = "Not in this folder";

/**
 * The Group cell's label, per member id: the DEEPEST declared node the file sits
 * in, `Top level` for a file at the walk root, and an explicit marker for one
 * outside the folder.
 *
 * It reads the attribution and not the paths, so the table's Group column and the
 * tree's rows are two renderings of one answer: a file that climbs to `Wave One`
 * because its own subfolder declares no node says `Wave One` in both places. A
 * member the attribution dropped would be a bug; one named `Not in this folder`
 * is a member from elsewhere in the library, and the table says so rather than
 * leaving the cell blank.
 */
export function groupLabelsOf(
  groups: readonly ProjectGroupNode[],
  attribution: GroupAttribution,
): Map<string, string> {
  const names = new Map<string, string>();
  const walk = (nodes: readonly ProjectGroupNode[]): void => {
    for (const node of nodes) {
      names.set(node.path, node.name);
      walk(node.children);
    }
  };
  walk(groups);

  const labels = new Map<string, string>();
  for (const [path, members] of attribution.byNode) {
    const label = names.get(path) ?? path;
    for (const member of members) labels.set(member.id, label);
  }
  for (const member of attribution.root) labels.set(member.id, TOP_LEVEL_GROUP);
  for (const member of attribution.outside) labels.set(member.id, OUTSIDE_GROUP);
  return labels;
}

/**
 * "N of M loaded", or null when the page holds every member.
 *
 * The member listing is one page (`MEMBER_PAGE_SIZE`), so a project larger than
 * that would otherwise let the tree's counts read as the project's totals. Naming
 * the shortfall is the only honest option: the counts are real, and they are
 * counts of what is on screen.
 */
export function loadedOf(loaded: number, files: number): string | null {
  if (loaded >= files) return null;
  return `${loaded} of ${files} loaded`;
}
