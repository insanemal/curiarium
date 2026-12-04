// The project page's group tree: an APG nav tree over the served group tree,
// with the plan's pending groups at the bottom.
//
// Two things this component exists to stop:
//
// - F2/F3: a group used to appear once with a project count and, elsewhere, with
//   a zero, while the banner above offered its files. Here the project's groups
//   and the plan's pending groups are two labelled SECTIONS, so a group that has
//   both reads "45" in one and "+11" in the other and neither number pretends to
//   be the other. A pending row is only rendered when the plan says it has files,
//   so `+0` cannot occur.
// - a second tree: the counts come from `attributeMembers` over the loaded
//   members (the same attribution the flat sections and the header use), never
//   from the wire's `node.members`, which is the engine's measurement of the
//   folder and counts files the project does not hold.
//
// It is `role="tree"` and not a set of disclosures because the rows are now
// commands, not containers: activating one selects it and the table beside the
// pane shows that node's files. There are no cards inside the tree, so a
// `treeitem` contains no focusable control and the role is honest (the old
// disclosure tree could not claim it for exactly that reason).

import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";

import type { ProjectGroupNode } from "../../lib/api/projects";
import type { ProjectGroupTree as GroupTree } from "../../lib/projectGroups";
import type { PendingRow } from "../project-page/projectPageCounts";
import Tag from "../primitives/Tag";

/** The selection's value for "every file in the project". */
export const ROOT_SELECTION = "";

type Props = {
  tree: GroupTree;
  /** Subtree member counts per declared node path, from the attribution. */
  counts: ReadonlyMap<string, number>;
  /** The project row's own file count, for the root row. */
  projectAssetCount: number;
  /** How many members that count covers; less than `projectAssetCount` when the
   *  listing is one page and the project is bigger. */
  loadedMembers: number;
  /** The plan's pending rows, already ordered and already filtered to non-zero. */
  pendingRows: readonly PendingRow[];
  /** The selected node's path, or `ROOT_SELECTION` for the whole project. */
  selected: string;
  onSelect: (selection: string) => void;
};

/** One row in the flat walk the keyboard order and the DOM both read. */
type Row =
  | { kind: "root"; key: string; level: number }
  | { kind: "divider"; key: string; label: string }
  | {
      kind: "node";
      key: string;
      node: ProjectGroupNode;
      level: number;
      parentPath: string | null;
      count: number;
    }
  | { kind: "pending"; key: string; row: PendingRow; level: number };

function nodeKey(path: string): string {
  return `node:${path}`;
}

/**
 * The rows to render, in order. One walk feeds the DOM and the keyboard order, so
 * they cannot disagree.
 *
 * The order is fixed and is what the pane promises a reader:
 *
 * 1. the root row ("All files in project 60");
 * 2. the IN THIS PROJECT divider;
 * 3. each top-level group the project HOLDS, and its children when expanded -
 *    a group holding nothing is omitted rather than drawn with a `0` (F3), so
 *    a folder with nine groups of which the project holds two shows two;
 * 4. the IN THE FOLDER divider - omitted when the plan has nothing pending;
 * 5. each named group the plan would add to, in the plan's own order;
 * 6. the loose bucket last, named as loose files and never counted as a group.
 */
export function visibleRows(
  tree: GroupTree,
  counts: ReadonlyMap<string, number>,
  open: ReadonlySet<string>,
  pendingRows: readonly PendingRow[],
): Row[] {
  const rows: Row[] = [{ kind: "root", key: "root", level: 1 }];
  rows.push({ kind: "divider", key: "divider-in-project", label: "IN THIS PROJECT" });

  const walk = (nodes: readonly ProjectGroupNode[], level: number, parentPath: string | null) => {
    for (const node of nodes) {
      const count = counts.get(node.path) ?? 0;
      // F3: a declared group this project holds NOTHING in is not an empty group,
      // it is one of the groups the footer offers to fill - so it belongs in the
      // pending section with `+n`, not here with `0`. The count is the SUBTREE
      // count, so this skips a node exactly when nothing under it is a member,
      // and a group holding members only in its children (PlayTiles) still
      // renders.
      if (count === 0) continue;
      rows.push({
        kind: "node",
        key: nodeKey(node.path),
        node,
        level,
        parentPath,
        count,
      });
      if (open.has(node.path)) walk(node.children, level + 1, node.path);
    }
  };
  walk(tree.groups, 2, null);

  if (pendingRows.length > 0) {
    rows.push({
      kind: "divider",
      key: "divider-pending",
      label: "IN THE FOLDER, NOT IN THE PROJECT",
    });
    pendingRows.forEach((row, index) => {
      rows.push({ kind: "pending", key: `pending:${index}:${row.name}`, row, level: 2 });
    });
  }
  return rows;
}

/** The key that identifies a row for focus purposes. */
function focusKey(row: Row): string | null {
  if (row.kind === "divider") return null;
  if (row.kind === "pending") return null;
  return row.key;
}

export default function ProjectGroupTree({
  tree,
  counts,
  projectAssetCount,
  loadedMembers,
  pendingRows,
  selected,
  onSelect,
}: Props): ReactElement {
  // Every node starts collapsed: the top level is the answer to "what is in this
  // project", and expanding is the reader's own step.
  const [openPaths, setOpenPaths] = useState<Set<string>>(() => new Set());
  // The row that owns the tree's single tab stop. This is FOCUS state, kept
  // apart from `selected`: the selection is the table's scope, and arrowing
  // around must not refilter the table under the reader.
  const [activeKey, setActiveKey] = useState<string>("root");
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const rows = visibleRows(tree, counts, openPaths, pendingRows);
  const focusable = rows.map(focusKey).filter((key): key is string => key !== null);
  // The roving tab stop must land on a row that exists: one hidden by a collapse
  // falls back to the root, resolved on every render rather than in an effect.
  const active = focusable.includes(activeKey) ? activeKey : "root";

  // A collapse can hide the row that owned the tab stop; the fallback above keeps
  // the RENDER honest, and this keeps the stored key from drifting away from it.
  const focusableKey = focusable.join("\u0000");
  useEffect(() => {
    if (!activeKeyValid(focusableKey, activeKey)) setActiveKey("root");
  }, [activeKey, focusableKey]);

  function toggle(path: string): void {
    setOpenPaths(previous => {
      const next = new Set(previous);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function focusRow(key: string): void {
    setActiveKey(key);
    rowRefs.current[key]?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>): void {
    const key = (event.target as Element | null)?.closest<HTMLElement>("[data-group-row]")?.dataset
      .groupRow;
    if (key === undefined) return;
    const index = focusable.indexOf(key);
    if (index < 0) return;
    const row = rows.find(candidate => focusKey(candidate) === key);
    if (row === undefined) return;

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusRow(focusable[Math.min(index + 1, focusable.length - 1)]);
        return;
      case "ArrowUp":
        event.preventDefault();
        focusRow(focusable[Math.max(index - 1, 0)]);
        return;
      case "ArrowRight": {
        event.preventDefault();
        if (row.kind !== "node") return;
        const firstChild = row.node.children[0];
        if (firstChild === undefined) return;
        if (!openPaths.has(row.node.path)) {
          toggle(row.node.path);
          return;
        }
        focusRow(nodeKey(firstChild.path));
        return;
      }
      case "ArrowLeft": {
        event.preventDefault();
        if (row.kind !== "node") return;
        if (openPaths.has(row.node.path)) {
          toggle(row.node.path);
          return;
        }
        if (row.parentPath !== null) focusRow(nodeKey(row.parentPath));
        return;
      }
      case "Home":
        event.preventDefault();
        focusRow(focusable[0]);
        return;
      case "End":
        event.preventDefault();
        focusRow(focusable[focusable.length - 1]);
        return;
      case "Enter":
      case " ":
        event.preventDefault();
        if (row.kind === "root") onSelect(ROOT_SELECTION);
        else if (row.kind === "node") onSelect(row.node.path);
        return;
      default:
        return;
    }
  }

  return (
    <div role="tree" aria-label="Project groups" data-group-tree onKeyDown={handleKeyDown}>
      {rows.map(row => {
        if (row.kind === "divider") {
          return (
            <div key={row.key} className="gtree-divider" role="presentation" data-tree-divider>
              {row.label}
            </div>
          );
        }
        if (row.kind === "root") {
          return (
            <TreeRow
              key={row.key}
              rowKey={row.key}
              level={1}
              selected={selected === ROOT_SELECTION}
              tabbable={active === row.key}
              rowRef={rowRefs}
              onSelect={() => onSelect(ROOT_SELECTION)}
              onFocus={() => setActiveKey(row.key)}
            >
              <span className="trunc">All files in project</span>
              <span className="count num" data-group-count>
                {projectAssetCount}
              </span>
              {loadedMembers < projectAssetCount && (
                <span className="subtle" data-tree-loaded-of>
                  {loadedMembers} loaded
                </span>
              )}
            </TreeRow>
          );
        }
        if (row.kind === "pending") {
          return (
            <TreeRow
              key={row.key}
              rowKey={row.key}
              level={row.level}
              selected={false}
              tabbable={false}
              disabled
              pending
              rowRef={rowRefs}
              onSelect={() => {}}
              onFocus={() => {}}
            >
              <span className="trunc">{row.row.name}</span>
              {/* `+n`: the count of files the plan would ADD here, which is a
                  different question from the project count above and is
                  therefore never drawn in the same shape. */}
              <span className="count num" data-pending-count>
                +{row.row.members}
              </span>
            </TreeRow>
          );
        }

        const { node, level, count } = row;
        const open = openPaths.has(node.path);
        const hasChildren = node.children.length > 0;
        return (
          <TreeRow
            key={row.key}
            rowKey={row.key}
            nodePath={node.path}
            level={level}
            selected={selected === node.path}
            tabbable={active === row.key}
            expanded={hasChildren ? open : undefined}
            rowRef={rowRefs}
            onSelect={() => onSelect(node.path)}
            onFocus={() => setActiveKey(row.key)}
            onToggle={() => {
              if (hasChildren) toggle(node.path);
            }}
            chevron={
              hasChildren ? (
                open ? (
                  <ChevronDown aria-hidden="true" />
                ) : (
                  <ChevronRight aria-hidden="true" />
                )
              ) : null
            }
          >
            <span className="trunc">{node.name}</span>
            {/* The count is what the PROJECT holds under this node, so a
                collapsed row is honest about its subtree. */}
            <span className="count num" data-group-count>
              {count}
            </span>
            {node.foreign && <Tag data-group-foreign>foreign</Tag>}
            {node.separable && <Tag data-group-separable>separable</Tag>}
          </TreeRow>
        );
      })}
    </div>
  );
}

type TreeRowProps = {
  rowKey: string;
  level: number;
  selected: boolean;
  tabbable: boolean;
  expanded?: boolean;
  disabled?: boolean;
  pending?: boolean;
  /** The declared node's path, for the rows that stand for one. */
  nodePath?: string;
  chevron?: React.ReactNode;
  rowRef: React.RefObject<Record<string, HTMLDivElement | null>>;
  onSelect: () => void;
  onFocus: () => void;
  onToggle?: () => void;
  children: React.ReactNode;
};

/**
 * One tree row.
 *
 * A `div` and not a `button`: a `treeitem` is the role that carries the
 * semantics (level, selection, expansion), and a native button inside the tree
 * would add a second, competing tab stop. Enter and Space are handled by the
 * tree's own key handler, which is what APG specifies.
 */
function TreeRow({
  rowKey,
  level,
  selected,
  tabbable,
  expanded,
  disabled,
  pending,
  nodePath,
  chevron,
  rowRef,
  onSelect,
  onFocus,
  onToggle,
  children,
}: TreeRowProps): ReactElement {
  return (
    <div
      role="treeitem"
      ref={element => {
        if (rowRef.current !== null) rowRef.current[rowKey] = element;
      }}
      data-group-row={rowKey}
      data-group-header={nodePath}
      aria-level={level}
      aria-selected={selected}
      aria-expanded={expanded}
      aria-disabled={disabled === true ? true : undefined}
      tabIndex={tabbable ? 0 : -1}
      className={["grow-row", selected ? "is-current" : null, pending ? "is-pending" : null]
        .filter(Boolean)
        .join(" ")}
      style={{ paddingLeft: 8 + (level - 1) * 14 }}
      onClick={() => {
        if (disabled === true) return;
        // A click both selects and toggles: the chevron and the row are one
        // control, exactly as the mockup draws them.
        if (onToggle) onToggle();
        onSelect();
      }}
      onFocus={onFocus}
    >
      <span className="chev">{chevron}</span>
      {children}
    </div>
  );
}

/** Whether the stored tab stop still names a row that is on screen. */
function activeKeyValid(focusableKey: string, activeKey: string): boolean {
  if (focusableKey === "") return false;
  return focusableKey.split("\u0000").includes(activeKey);
}
