// The project page's group tree: the detection engine's nested groups, as the
// server serves them, plus the membership question the page asks of every
// loaded member. Pure functions of the wire - no React, no requests - so the
// page can be unit-tested without mounting and `lib/` never imports `ui/`.
//
// The page renders the five flat file-kind sections and hands the Models
// section this tree. Nothing here decides that; `usesGroupTree` is the one
// threshold, kept identical to the path-derived view this tree replaced so a
// one-group project still looks exactly as it did before.

import type { ProjectBundleDrift, ProjectGroupNode } from "./api/projects";

/** The tree the page may render: the served groups plus the root they hang off. */
export type ProjectGroupTree = {
  root: string;
  groups: ProjectGroupNode[];
  root_members: number;
  truncated: boolean;
};

/** The bundle folder still holds parts the project does not have, and the
 *  server could measure it - the only state that carries a tree. */
export const DRIFT_KNOWN = "known";
/** The server cannot tell: the marker's identity is not a path to walk. */
export const DRIFT_UNKNOWN = "unknown";
/** The project has no `_bundle` marker, so the question does not apply. */
export const DRIFT_NOT_APPLICABLE = "not_applicable";

/**
 * The tree to render, or null. Null for anything the server could not measure -
 * `unknown` (a vanished folder, a zip identity), `not_applicable` (no marker),
 * a state this client does not know, a missing root, or an empty group list -
 * so the page renders the five flat sections instead of guessing a hierarchy.
 * A marker written BEFORE this change answers a tree here: the server measures
 * it from disk, so nothing is backfilled and no migration runs.
 */
export function treeOf(drift: ProjectBundleDrift): ProjectGroupTree | null {
  if (drift.state !== DRIFT_KNOWN) return null;
  if (typeof drift.root !== "string" || drift.root.trim() === "") return null;
  // `groups` is a wire array, but a malformed payload must read as "no tree"
  // rather than throw on the page that renders it.
  if (!Array.isArray(drift.groups) || drift.groups.length === 0) return null;
  return {
    root: drift.root,
    groups: drift.groups,
    root_members: drift.root_members,
    truncated: drift.truncated,
  };
}

/**
 * The drift state before (or without) a server answer: `unknown` for a project
 * that carries a folder marker, so the not-yet-fetched case reads as the en
 * dash rather than a false zero; `not_applicable` for one that carries no
 * marker, which has no question to answer and renders nothing at all.
 *
 * Moved here from `ProjectLanding.tsx` because the wire type gained required
 * tree fields: every builder has to answer them, and this is the one builder.
 */
export function idleDrift(hasMarker: boolean): ProjectBundleDrift {
  return {
    state: hasMarker ? DRIFT_UNKNOWN : DRIFT_NOT_APPLICABLE,
    count: null,
    asset_ids: [],
    root: null,
    groups: [],
    root_members: 0,
    truncated: false,
  };
}

/**
 * Whether the served tree is structure worth rendering. Exactly the threshold
 * the deleted path-derived view used: two or more top-level groups are a tree,
 * one group is the flat grid the project already had.
 */
export function usesGroupTree(tree: ProjectGroupTree | null): boolean {
  return tree !== null && tree.groups.length >= 2;
}

/** One member as `attributeMembers` reads it: an id and where its file lives. */
export type GroupMember = { id: string; storage_path?: string | null };

/**
 * The three buckets every loaded member lands in, plus the member list they
 * partition. Named so the page's arithmetic module (`projectPageCounts`) can
 * take it as a parameter instead of re-deriving the shape.
 */
export type GroupAttribution<T extends GroupMember = GroupMember> = {
  byNode: Map<string, T[]>;
  root: T[];
  outside: T[];
  total: number;
};

/**
 * Which bucket each member belongs to. Every member lands in exactly ONE of
 * `byNode`, `root` and `outside` - never two, never dropped - so the page can
 * state a count per group and still account for every loaded row:
 *
 * - a member whose `storage_path` is under `tree.root` is attributed to the
 *   DEEPEST declared node that is an ancestor of its walk-root-relative
 *   directory; a directory that declares no node climbs to its nearest declared
 *   ancestor, and the walk root itself is the last ancestor standing;
 * - a member whose path is not under the root is `outside` (membership is
 *   independent of where the bytes live);
 * - a member with no usable `storage_path` is `outside` too, named rather than
 *   dropped.
 *
 * `byNode` carries an entry for EVERY declared node, children included, so the
 * tree renders a node holding zero members rather than a missing one.
 * `total === members.length === byNode sums + root.length + outside.length`.
 */
export function attributeMembers<T extends GroupMember>(
  tree: ProjectGroupTree,
  members: readonly T[],
): GroupAttribution<T> {
  const declared = declaredIndex(tree.groups);
  const byNode = new Map<string, T[]>();
  for (const path of declared.values()) byNode.set(path, []);
  const rootMembers: T[] = [];
  const outside: T[] = [];
  const prefix = `${tree.root.replace(/\/+$/, "")}/`;

  for (const member of members) {
    const storagePath = member.storage_path;
    if (typeof storagePath !== "string" || storagePath.trim() === "") {
      outside.push(member);
      continue;
    }
    if (!storagePath.startsWith(prefix)) {
      outside.push(member);
      continue;
    }
    const directory = directoryOf(storagePath.slice(prefix.length));
    const nodePath = directory === "" ? null : deepestDeclaredAncestor(directory, declared);
    if (nodePath === null) {
      rootMembers.push(member);
      continue;
    }
    const bucket = byNode.get(nodePath);
    if (bucket) {
      bucket.push(member);
    } else {
      // Unreachable: `nodePath` was returned BY the declared index that seeded
      // `byNode`. Named as outside rather than dropped if that ever changes.
      outside.push(member);
    }
  }

  return { byNode, root: rootMembers, outside, total: members.length };
}

/**
 * Every declared node path (children included), keyed by its normalised form so
 * a served `"./Core/"` still matches a member's `Core` directory. The value is
 * the path exactly as served, because that is the key the page and the tree
 * share.
 */
function declaredIndex(groups: readonly ProjectGroupNode[]): Map<string, string> {
  const index = new Map<string, string>();
  const walk = (nodes: readonly ProjectGroupNode[]): void => {
    for (const node of nodes) {
      index.set(normalisePath(node.path), node.path);
      walk(node.children);
    }
  };
  walk(groups);
  return index;
}

/** `"./Core/"` and `"Core"` are the same directory; a leading `/` is not. */
function normalisePath(path: string): string {
  return path.replace(/^\.\/+/, "").replace(/^\/+/, "").replace(/\/+$/, "");
}

/** The directory part of a relative file path; "" for a file at the walk root. */
function directoryOf(relativePath: string): string {
  const slash = relativePath.lastIndexOf("/");
  return slash < 0 ? "" : relativePath.slice(0, slash);
}

/** The served path of the deepest declared ancestor of `directory`, or null. */
function deepestDeclaredAncestor(
  directory: string,
  declared: ReadonlyMap<string, string>,
): string | null {
  let candidate = normalisePath(directory);
  while (candidate !== "") {
    const served = declared.get(candidate);
    if (served !== undefined) return served;
    const slash = candidate.lastIndexOf("/");
    candidate = slash < 0 ? "" : candidate.slice(0, slash);
  }
  return null;
}
