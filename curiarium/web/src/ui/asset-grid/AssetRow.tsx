import { memo, type ReactElement } from "react";
import { AlertTriangle } from "lucide-react";

import { fileUrl, type Asset } from "../../lib/api";
import { classifyMemberRole } from "../../lib/assetKinds";
import { formatBytes } from "../../lib/format";
import { assetHref } from "../../lib/route";
import { useFileGrants } from "../../lib/useFileGrants";
import Link from "../Link";
import Badge from "../primitives/Badge";
import Checkbox from "../primitives/Checkbox";
import { PreviewThumb } from "../PreviewThumb";
import CardMenu from "./CardMenu";
import { extOf } from "./assetGridMeta";
import { cardMenuSections, type AssetCardProps } from "./assetCardProps";

export type AssetRowProps = AssetCardProps & {
  /** Project mode only: contributor-level membership removal. */
  onRemoveFromProject?: (asset: Asset) => void;
  /** The virtual row this `<tr>` occupies, mirrored to `data-row-index`. */
  rowIndex: number;
  /** The virtualiser's row ref: it measures this element and caches its height. */
  rowRef: (element: HTMLTableRowElement | null) => void;
  /**
   * Which table the row belongs to.
   *
   * `library` is the Library's list: Name · Kind · Ext · Size · Tags.
   * `project` is the project page's: Name · Group · Ext · Size, because a project
   * listing is one kind mix by definition and its useful second column is the
   * folder the file came from, not what kind of file it is.
   *
   * It is ONE component and one set of cells rather than a second table: the
   * brief's rule is that a project mounts the shared grammar
   * (`.table` / `.namecell` / `.rowthumb` / `tr.is-selected`) and never a table of
   * its own.
   */
  variant?: "library" | "project";
  /** Project mode only: the declared node the file belongs to. */
  groupLabel?: string;
};

/** The kind word the list's Kind column states; `classifyMemberRole`'s answer. */
const KIND_LABEL: Record<string, string> = {
  model: "Model",
  image: "Image",
  text: "Text",
  archive: "Archive",
  other: "File",
};

/**
 * One file as a table row: checkbox, thumbnail, name, kind, extension, size,
 * tags, kebab.
 *
 * The list exists because a grid of square previews is the wrong shape for
 * "which of these 249 files is the 446 MB ZIP". It is the SAME data in the same
 * order as the grid - one `useAssetList`, one sort, one selection - and it holds
 * the same keepers, because a row that forgot `useFileGrants` would silently
 * swap its thumbnail for an unsigned URL after the grant cache expired.
 */
const AssetRow = memo(function AssetRow({
  item,
  canContribute,
  canDelete,
  onDownloadSingle,
  onDownloadByTag,
  downloading,
  onDelete,
  onAddToProject,
  onRemoveFromProject,
  selected,
  onToggleSelected,
  slicerEnabled,
  slicerLabel,
  onOpenInSlicer,
  engravingEnabled,
  engraverLabel,
  onOpenInEngraving,
  onForgetMissing,
  onRescanMissing,
  onExtractArchive,
  rescanning,
  onClearPreparedPrint,
  preparedClearing,
  rowIndex,
  rowRef,
  variant = "library",
  groupLabel,
}: AssetRowProps): ReactElement {
  // Same contract as the card: the row renders a `fileUrl()` src, so the grant
  // cache must stay warm for as long as the row is mounted.
  useFileGrants([item.url, item.thumb_url]);

  const ext = extOf(item.filename);
  const kind = KIND_LABEL[classifyMemberRole(item)] ?? "File";
  const sections = cardMenuSections({
    item,
    canContribute,
    canDelete,
    downloading,
    rescanning,
    preparedClearing,
    slicerEnabled,
    slicerLabel,
    engravingEnabled,
    engraverLabel,
    onDownloadSingle,
    onDownloadByTag,
    onAddToProject,
    onRemoveFromProject,
    onOpenInSlicer,
    onOpenInEngraving,
    onExtractArchive,
    onForgetMissing,
    onRescanMissing,
    onClearPreparedPrint,
    onDelete,
  });

  return (
    <tr
      ref={rowRef}
      data-row-index={rowIndex}
      className={selected ? "is-selected" : undefined}
      data-asset-id={item.id}
      data-selected={selected ? "true" : undefined}
    >
      <td className="fit">
        <Checkbox
          checked={selected}
          onChange={() => onToggleSelected(item.id)}
          ariaLabel={`Select ${item.name}`}
          className="check"
        />
      </td>
      <td>
        <div className="namecell">
          <span className="rowthumb" aria-hidden="true">
            {item.thumb_url ? (
              <PreviewThumb
                src={fileUrl(item.thumb_url)}
                alt=""
                decoding="async"
                loading="lazy"
                fallback={ext ? ext.toUpperCase() : "FILE"}
              />
            ) : ext ? (
              ext.toUpperCase()
            ) : (
              "FILE"
            )}
          </span>
          <Link to={assetHref(item.id)} className="n" title={item.filename}>
            {item.name}
          </Link>
          {item.missing_since && (
            <Badge
              tone="danger"
              icon={AlertTriangle}
              title={`Missing since ${item.missing_since}`}
              aria-label={`Missing since ${item.missing_since}`}
            >
              Missing
            </Badge>
          )}
        </div>
      </td>
      {variant === "project" ? (
        <>
          {/* Name · Group · Ext · Size. The Group cell is the deepest declared
              node the file sits in, so the table and the tree describe a file's
              place with the same words. */}
          <td className="fit muted" data-row-group>
            {groupLabel ?? "\u2013"}
          </td>
          <td className="fit">
            <span className="font-mono text-subtle">{ext || "\u2013"}</span>
          </td>
          <td className="num fit">{formatBytes(item.size)}</td>
        </>
      ) : (
        <>
          <td className="fit">{kind}</td>
          <td className="fit">
            <span className="font-mono text-subtle">{ext || "\u2013"}</span>
          </td>
          <td className="num fit">{formatBytes(item.size)}</td>
          <td className="text-subtle">
            {item.tags.length ? item.tags.join(", ") : "\u2013"}
          </td>
        </>
      )}
      <td className="fit">
        <CardMenu label="More actions" sections={sections} />
      </td>
    </tr>
  );
});
export default AssetRow;
