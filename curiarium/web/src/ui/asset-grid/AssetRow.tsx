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
 * The project row's tooltip: the cells that survive plus the filename.
 *
 * Group is dropped at 768px and below (`.col-group`), so the row has to carry
 * it somewhere or a phone loses the one fact the tree was asked for. The
 * identity leads with the name and adds the filename only when it differs: when
 * the name IS the filename the two would print as "part-0.stl · part-0.stl",
 * which is noise, not information. Every later part uses the same fallback as
 * its cell (`|| "–"`), so the tooltip can never contradict a cell still on
 * screen.
 *
 * The same string is the row's `title` and its `aria-label`, deliberately: at
 * 768px and below `display: none` on `.col-group` takes the Group cell out of
 * the accessibility tree entirely, so the hover tooltip is unreachable with a
 * pointer that is not there - the accessible name is what a screen-reader user
 * gets. One string, both attributes, so the two can never disagree.
 */
function projectRowTitle(
  item: Asset,
  ext: string,
  groupLabel: string | undefined,
): string {
  const identity =
    item.filename === item.name ? item.name : `${item.name} · ${item.filename}`;
  return [
    identity,
    groupLabel || "\u2013",
    ext || "\u2013",
    formatBytes(item.size),
  ].join(" · ");
}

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
  // The row's whole story in one string: an anchor's own `title` would otherwise
  // sit on top of it at exactly the spot the pointer rests, so the Link below
  // reuses this instead of its filename in project mode.
  const rowTitle =
    variant === "project" ? projectRowTitle(item, ext, groupLabel) : undefined;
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
      title={rowTitle}
      aria-label={rowTitle}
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
          {/* The innermost `title` wins, so in project mode the anchor carries
              the row's title rather than masking it with the filename alone. */}
          <Link
            to={assetHref(item.id)}
            className="n"
            title={variant === "project" ? rowTitle : item.filename}
          >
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
              place with the same words. `.col-group` drops header and cell
              together at 768px and below; the row's `title` keeps the value.
              `|| "–"` rather than `?? "–"`: `groupOf` can answer "", and an
              empty cell is not a fallback. */}
          <td className="fit muted col-group" data-row-group>
            {groupLabel || "\u2013"}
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
