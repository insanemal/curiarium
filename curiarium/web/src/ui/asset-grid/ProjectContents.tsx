// The project page's contents: five fixed, ordered file-kind sections, with the
// engine's group tree as the only structure the Models section carries.
//
// The order is the backend's own role order (`library_scan.py`, mirrored by
// `classifyMemberRole`) and is FIXED: a section that holds nothing renders
// nothing at all, so a project of models is one section with no gaps and no
// empty headings. Counts are the loaded rows behind each heading - the listing
// is one page, so nothing here may claim a total it does not hold.

import { useMemo, type CSSProperties, type ReactElement, type ReactNode } from "react";

import type { Asset } from "../../lib/api";
import { classifyMemberRole, type MemberRole } from "../../lib/assetKinds";
import { formatBytes } from "../../lib/format";
import {
  attributeMembers,
  usesGroupTree,
  type ProjectGroupTree as GroupTree,
} from "../../lib/projectGroups";
import { assetHref } from "../../lib/route";
import Link from "../Link";
import ProjectGroupTree from "./ProjectGroupTree";

type Props = {
  /** The loaded listing (one page, `PROJECT_PAGE_SIZE`). */
  members: readonly Asset[];
  /** The served tree, when the server could measure it. */
  tree: GroupTree | null;
  /** The flat, virtualized Models grid built by the body (see `AssetGridBody`). */
  modelsGrid: ReactNode;
  renderCard: (item: Asset) => ReactNode;
  hasMore: boolean;
  /** The project row's asset_count: the honest total the listing may be short of. */
  projectAssetCount: number;
};

/** The five kinds, in the one order the page renders them. */
const SECTIONS: readonly { kind: string; heading: string; role: MemberRole }[] = [
  { kind: "models", heading: "Models", role: "model" },
  { kind: "images", heading: "Images", role: "image" },
  { kind: "documents", heading: "Documents", role: "text" },
  { kind: "archives", heading: "Archives", role: "archive" },
  { kind: "other", heading: "Other", role: "other" },
];

/** The grouped-row grid the cards use everywhere in the project view. */
const CARD_GRID_STYLE: CSSProperties = {
  gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))",
};

type Partition = Record<MemberRole, Asset[]>;

function partitionByRole(members: readonly Asset[]): Partition {
  const partition: Partition = { model: [], image: [], text: [], archive: [], other: [] };
  for (const member of members) partition[classifyMemberRole(member)].push(member);
  return partition;
}

/** One flat card grid; no cap and no silent truncation. */
function cardGrid(items: readonly Asset[], renderCard: (item: Asset) => ReactNode): ReactElement {
  return (
    <div className="grid gap-4" style={CARD_GRID_STYLE}>
      {items.map(item => (
        <div key={item.id}>{renderCard(item)}</div>
      ))}
    </div>
  );
}

/** A secondary bucket of the Models section (root or out-of-root members). */
function bucket(
  label: string,
  items: readonly Asset[],
  renderCard: (item: Asset) => ReactNode,
  marker: string,
): ReactElement | null {
  if (items.length === 0) return null;
  return (
    <div data-project-bucket={marker} className="space-y-2">
      <h3 className="font-medium">
        {label}
        <span className="ml-2 text-xs opacity-70" data-bucket-count>
          {items.length}
        </span>
      </h3>
      {cardGrid(items, renderCard)}
    </div>
  );
}

export default function ProjectContents({
  members,
  tree,
  modelsGrid,
  renderCard,
  hasMore,
  projectAssetCount,
}: Props): ReactElement | null {
  // Classification and attribution run ONCE for the whole page: the group tree
  // and the section counts read the same buckets, so they cannot disagree.
  const { partition, attribution } = useMemo(() => {
    const byRole = partitionByRole(members);
    return {
      partition: byRole,
      attribution: tree === null ? null : attributeMembers(tree, byRole.model),
    };
  }, [members, tree]);

  if (members.length === 0) return null;

  // One group is not structure: the flat grid stays for exactly the threshold
  // the deleted path-derived view used, so a one-group project looks unchanged.
  const groupTree = usesGroupTree(tree) ? tree : null;

  return (
    <div className="space-y-4" data-project-contents>
      {SECTIONS.map(section => {
        const items = partition[section.role];
        if (items.length === 0) return null;
        return (
          <section key={section.kind} data-project-kind={section.kind} className="space-y-3">
            <h2 className="font-medium">
              {section.heading}
              <span className="ml-2 text-xs opacity-70" data-kind-count>
                {items.length}
              </span>
              {/* The listing is one page, so a "total" it does not cover is never
                  stated: the loaded rows are named against the project's own
                  count instead. */}
              {section.role === "model" && hasMore && (
                <span className="ml-2 text-xs opacity-70" data-kind-loaded-of>
                  {projectAssetCount > items.length
                    ? `${items.length} of ${projectAssetCount} files loaded`
                    : "more to load"}
                </span>
              )}
            </h2>
            {section.role === "model" ? (
              groupTree !== null && attribution !== null ? (
                <>
                  {groupTree.truncated && (
                    <p className="text-xs opacity-70" data-tree-truncated>
                      This folder was too large to measure completely, so the groups below
                      describe only the part the scan reached.
                    </p>
                  )}
                  <ProjectGroupTree
                    tree={groupTree}
                    byNode={attribution.byNode}
                    renderCard={renderCard}
                  />
                  {bucket("At the top level", attribution.root, renderCard, "root")}
                  {bucket("Not in this folder", attribution.outside, renderCard, "outside")}
                </>
              ) : (
                modelsGrid
              )
            ) : section.role === "text" ? (
              <ul className="space-y-1" data-document-list>
                {items.map(asset => (
                  // A document is never a model card and never a `fileUrl` link:
                  // the asset page owns the in-browser viewer and the grant.
                  <li key={asset.id} data-document-id={asset.id}>
                    <Link
                      to={assetHref(asset.id)}
                      className="flex items-baseline justify-between gap-2 rounded-md border border-panel bg-panel-soft px-3 py-2 text-sm hover:border-panel-strong"
                    >
                      <span className="truncate">{asset.filename}</span>
                      <span className="shrink-0 text-xs opacity-70">{formatBytes(asset.size)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              cardGrid(items, renderCard)
            )}
          </section>
        );
      })}
    </div>
  );
}
