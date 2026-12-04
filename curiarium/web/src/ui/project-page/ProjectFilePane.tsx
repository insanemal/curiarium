import { useMemo, type ReactElement, type RefObject } from "react";

import type { Asset, Project } from "../../lib/api";
import { formatBytes } from "../../lib/format";
import type { GroupAttribution, ProjectGroupTree as GroupTree } from "../../lib/projectGroups";
import type {
  EngravingSettings,
  PreviewSettings,
  ResolvedTheme,
  SlicerSettings,
} from "../../lib/settings";
import AssetGrid from "../asset-grid/AssetGrid";
import { ROOT_SELECTION } from "../asset-grid/ProjectGroupTree";
import { groupLabelsOf } from "./projectPageCounts";
import { memberIdsFor } from "./ProjectTreePane";

type Props = {
  project: Project;
  tree: GroupTree | null;
  /** The selection the tree reported, or `ROOT_SELECTION`. */
  selection: string;
  attribution: GroupAttribution<Asset>;
  assetsVersion: number;
  canContribute: boolean;
  canDelete: boolean;
  onAssetsChanged: () => void;
  onUnauthorized?: () => void;
  slicerSettings?: SlicerSettings;
  engravingSettings?: EngravingSettings;
  previewSettings?: PreviewSettings;
  theme: ResolvedTheme;
  scrollElementRef?: RefObject<HTMLElement | null>;
};

/**
 * The project page's file pane: the selected node's trail and totals, then the
 * project's listing.
 *
 * The listing is `AssetGrid`, unchanged and unmocked, because it is the app's one
 * file surface: one `useAssetList`, one sort, one selection, one
 * `useVirtualRows({ mode: "list" })` call site, and the shared table grammar
 * (`.table` / `.namecell` / `.rowthumb` / `tr.is-selected`). A project does not
 * get a second table; it gets the same one with the project variant of the
 * columns (Name · Group · Ext · Size) and a scope the tree sets.
 */
export default function ProjectFilePane({
  project,
  tree,
  selection,
  attribution,
  assetsVersion,
  canContribute,
  canDelete,
  onAssetsChanged,
  onUnauthorized,
  slicerSettings,
  engravingSettings,
  previewSettings,
  theme,
  scrollElementRef,
}: Props): ReactElement {
  // The scope is one Set built from the attribution the tree's counts came from,
  // so a node's row count and its row list can never disagree.
  const memberIds = useMemo(
    () => memberIdsFor(tree, attribution, selection),
    [tree, attribution, selection],
  );

  const scope = useMemo(() => {
    if (selection === ROOT_SELECTION) {
      return { key: ROOT_SELECTION, label: `All files in ${project.name}`, memberIds: null };
    }
    const node = findNode(tree, selection);
    return {
      key: selection,
      label: node?.name ?? selection,
      memberIds,
    };
  }, [selection, project.name, tree, memberIds]);

  // The node's own totals, from the same loaded members the counts come from.
  // `null` for the whole project: the project row already states its total, and a
  // second one here would be the same number said twice.
  const totals = useMemo(() => {
    if (memberIds === null) return null;
    let files = 0;
    let size = 0;
    for (const bucket of attribution.byNode.values()) {
      for (const member of bucket) {
        if (!memberIds.has(member.id)) continue;
        files += 1;
        size += member.size;
      }
    }
    return { files, size };
  }, [attribution, memberIds]);

  // The Group column's labels, from the same attribution the tree's counts come
  // from: `Top level`, an explicit `Not in this folder`, or the deepest declared
  // node's own name.
  const groupLabels = useMemo(
    () => groupLabelsOf(tree?.groups ?? [], attribution),
    [tree, attribution],
  );
  const groupOf = useMemo(() => {
    const labels = groupLabels;
    return (item: Asset): string => labels.get(item.id) ?? "";
  }, [groupLabels]);

  return (
    <section aria-label="Project files" data-project-files>
      {scope.key !== ROOT_SELECTION && (
        <div className="toolbar-crumbs" data-file-scope>
          <span className="muted">{trailOf(tree, scope.key)}</span>
          {totals !== null && (
            <span className="subtle num" data-scope-totals>
              {totals.files} file{totals.files === 1 ? "" : "s"} · {formatBytes(totals.size)}
            </span>
          )}
        </div>
      )}
      <AssetGrid
        canContribute={canContribute}
        canDelete={canDelete}
        projectId={project.id}
        projectName={project.name}
        assetsVersion={assetsVersion}
        groupTree={tree}
        projectAssetCount={project.asset_count}
        projectScope={scope}
        projectGroupOf={groupOf}
        onProjectsChanged={onAssetsChanged}
        onUnauthorized={onUnauthorized}
        scrollElementRef={scrollElementRef}
        slicerSettings={slicerSettings}
        engravingSettings={engravingSettings}
        previewSettings={previewSettings}
        theme={theme}
      />
    </section>
  );
}

/** The declared node for a path, children included. */
function findNode(
  tree: GroupTree | null,
  path: string,
): { name: string; path: string } | null {
  if (tree === null) return null;
  const walk = (
    nodes: readonly { name: string; path: string; children: readonly unknown[] }[],
  ): { name: string; path: string } | null => {
    for (const node of nodes) {
      if (node.path === path) return node;
      const found = walk(node.children as readonly { name: string; path: string; children: readonly unknown[] }[]);
      if (found !== null) return found;
    }
    return null;
  };
  return walk(tree.groups);
}

/** The selected node's ancestors, for the pane's trail. */
function trailOf(tree: GroupTree | null, path: string): string {
  if (tree === null) return path;
  const walk = (nodes: readonly { path: string; children: readonly unknown[] }[], prefix: string[]): string[] | null => {
    for (const node of nodes) {
      if (node.path === path) return [...prefix, path];
      const found = walk(
        node.children as readonly { path: string; children: readonly unknown[] }[],
        [...prefix, node.path],
      );
      if (found !== null) return found;
    }
    return null;
  };
  const chain = walk(tree.groups, []);
  return chain === null ? path : chain.join(" › ");
}
