// The project page's nested model groups, one disclosure panel per node.
//
// Deliberately NOT `role="tree"`: every leaf of this tree is an asset card with
// its own checkbox, menu and links, and a `treeitem` containing focusable
// controls is neither valid ARIA nor operable. This is the APG disclosure
// pattern instead - a list of native buttons, one roving tab stop, arrows that
// move real focus and expand/collapse the node they are on.
//
// Attribution is NOT this component's job: `ProjectContents` calls
// `attributeMembers` once and hands the per-node buckets in, so the panel's own
// cards and the served subtree count on its header come from one place.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement, type ReactNode } from "react";

import type { Asset } from "../../lib/api";
import type { ProjectGroupNode } from "../../lib/api/projects";
import type { ProjectGroupTree as GroupTree } from "../../lib/projectGroups";

type Props = {
  tree: GroupTree;
  /** Every declared node's own members, children included, from `attributeMembers`. */
  byNode: Map<string, Asset[]>;
  renderCard: (item: Asset) => ReactNode;
};

/** One header in the visible (post-collapse) walk, in render order. */
type VisibleNode = {
  node: ProjectGroupNode;
  depth: number;
  parentPath: string | null;
};

/** The panel id `aria-controls` points at; unique per node path. */
function panelId(path: string): string {
  return `project-group-panel-${encodeURIComponent(path)}`;
}

/**
 * The headers a user can reach right now: children of a collapsed node are not
 * rendered, so they are not in this list either. One walk feeds both the
 * keyboard order and the DOM, so the two cannot disagree.
 */
function visibleNodes(
  nodes: readonly ProjectGroupNode[],
  open: ReadonlySet<string>,
  depth = 0,
  parentPath: string | null = null,
): VisibleNode[] {
  const rows: VisibleNode[] = [];
  for (const node of nodes) {
    rows.push({ node, depth, parentPath });
    if (open.has(node.path)) {
      for (const child of visibleNodes(node.children, open, depth + 1, node.path)) rows.push(child);
    }
  }
  return rows;
}

export default function ProjectGroupTree({ tree, byNode, renderCard }: Props): ReactElement {
  // Every node starts collapsed: the top level is the answer to "what is in this
  // project", and expanding is the user's own step.
  const [openPaths, setOpenPaths] = useState<Set<string>>(() => new Set());
  const [activePath, setActivePath] = useState<string | null>(tree.groups[0]?.path ?? null);
  // A header revealed by an expand does not exist until the next commit, so the
  // focus it owes is remembered here and taken by the effect below.
  const pendingFocusRef = useRef<string | null>(null);
  const headerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const rows = visibleNodes(tree.groups, openPaths);
  // The roving tab stop must land on a header that exists: a path hidden by a
  // collapse falls back to the first visible header, resolved on every render
  // rather than reset in an effect.
  const active = rows.some(row => row.node.path === activePath)
    ? activePath
    : (rows[0]?.node.path ?? null);

  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (pending === null) return;
    pendingFocusRef.current = null;
    headerRefs.current[pending]?.focus();
  });

  function toggle(path: string): void {
    setOpenPaths(previous => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function focusPath(path: string | null): void {
    if (path === null) return;
    setActivePath(path);
    headerRefs.current[path]?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const header = target.closest<HTMLElement>("[data-group-header]");
    const path = header?.dataset.groupHeader;
    if (!path) return;
    const index = rows.findIndex(row => row.node.path === path);
    if (index === -1) return;
    const row = rows[index];

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusPath(rows[Math.min(index + 1, rows.length - 1)].node.path);
        return;
      case "ArrowUp":
        event.preventDefault();
        focusPath(rows[Math.max(index - 1, 0)].node.path);
        return;
      case "ArrowRight": {
        event.preventDefault();
        const firstChild = row.node.children[0];
        if (!firstChild) return;
        if (!openPaths.has(row.node.path)) {
          // Expand, then move into the child this reveals. Its header is not in
          // the document yet, so only the tab stop moves now and the focus
          // follows in the effect above once the commit has produced it.
          setOpenPaths(previous => new Set(previous).add(row.node.path));
          setActivePath(firstChild.path);
          pendingFocusRef.current = firstChild.path;
          return;
        }
        focusPath(firstChild.path);
        return;
      }
      case "ArrowLeft":
        event.preventDefault();
        if (openPaths.has(row.node.path)) toggle(row.node.path);
        focusPath(row.parentPath);
        return;
      case "Home":
        event.preventDefault();
        focusPath(rows[0]?.node.path ?? null);
        return;
      case "End":
        event.preventDefault();
        focusPath(rows[rows.length - 1]?.node.path ?? null);
        return;
      case "Enter":
      case " ":
        event.preventDefault();
        toggle(row.node.path);
        return;
      default:
        return;
    }
  }

  /** Visible children of a node: the same list `visibleNodes` produced. */
  function childrenOf(path: string): VisibleNode[] {
    return rows.filter(row => row.parentPath === path);
  }

  function renderNode(row: VisibleNode): ReactNode {
    const { node } = row;
    const open = openPaths.has(node.path);
    const id = panelId(node.path);
    // The header count is the SERVED subtree count: the node's own cards plus
    // everything under it, so a collapsed disclosure is honest about what is
    // inside. The panel still renders this node's own bucket only - the cards
    // total up across the whole tree, the count does not.
    const members = byNode.get(node.path) ?? [];
    return (
      <div key={node.path} data-group-node={node.path}>
        <div style={{ paddingLeft: row.depth * 16 }}>
          <h3 className="font-medium">
            <button
              type="button"
              ref={element => {
                headerRefs.current[node.path] = element;
              }}
              data-group-header={node.path}
              aria-expanded={open}
              aria-controls={id}
              tabIndex={node.path === active ? 0 : -1}
              className="flex w-full items-center gap-2 text-left"
              onClick={() => {
                setActivePath(node.path);
                toggle(node.path);
              }}
            >
              <span className="truncate">{node.name}</span>
              <span className="text-xs opacity-70" data-group-count>
                {node.members}
              </span>
              {node.foreign && (
                <span
                  className="rounded-full border border-panel-strong px-2 py-0.5 text-[10px] uppercase tracking-wide opacity-80"
                  data-group-foreign
                >
                  foreign
                </span>
              )}
              {node.separable && (
                <span
                  className="rounded-full border border-panel-strong px-2 py-0.5 text-[10px] uppercase tracking-wide opacity-80"
                  data-group-separable
                >
                  separable
                </span>
              )}
            </button>
          </h3>
        </div>
        {open && (
          <div
            id={id}
            data-group-members
            className="mt-2 space-y-3"
            style={{ paddingLeft: row.depth * 16 }}
          >
            <div
              className="grid gap-4"
              style={{ gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}
            >
              {members.map(item => (
                <div key={item.id}>{renderCard(item)}</div>
              ))}
            </div>
            {childrenOf(node.path).map(child => renderNode(child))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div data-group-tree className="space-y-2" onKeyDown={handleKeyDown}>
      {rows.filter(row => row.depth === 0).map(row => renderNode(row))}
    </div>
  );
}
