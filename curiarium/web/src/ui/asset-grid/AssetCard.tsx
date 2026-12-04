import React from "react";
import { AlertTriangle } from "lucide-react";

import type { Asset } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { assetHref } from "../../lib/route";
import { useFileGrants } from "../../lib/useFileGrants";
import Link from "../Link";
import Badge from "../primitives/Badge";
import Checkbox from "../primitives/Checkbox";
import CardMenu, { type CardMenuItem, type CardMenuSection } from "./CardMenu";
import { ENGRAVING_EXTS, MODEL_EXTS, extOf, formatMissingSince } from "./assetGridMeta";
import { cardFactSegments, preparedBadgeLine } from "./cardFacts";
import { renderPreviewContent } from "./preview";
import type { AssetCardProps } from "./assetCardProps";

type Props = AssetCardProps & {
  /**
   * Project mode only: contributor-level membership removal. Never a destroy
   * capability, so it is absent in Files mode by construction.
   */
  onRemoveFromProject?: (asset: Asset) => void;
};

/**
 * One asset in the grid: a square preview, the name, and ONE fact line.
 *
 * The card this replaced spent seven stacked blocks on the same asset - a
 * height-fixed preview, a "File missing" banner, a prepared-print summary box,
 * the name, the fact line, the filename, the attribution line, a tag row and a
 * footer holding a visible "Select" label. Every one of those was a second copy
 * of something the asset page already states, and together they made a card
 * three times the height of its own picture (SCREENS §1, F26).
 *
 * What is left is what the design asks for:
 *
 * - `.preview` is `aspect-ratio: 1/1`, so the card's height follows its column
 *   width. That is the whole reason `estimatedRowHeight` takes a width.
 * - `.over` carries the two controls: a `Select {name}` checkbox and the
 *   `More actions` menu. They are overlaid rather than stacked so they cost no
 *   height, and they are always reachable by keyboard - `.card:focus-within`
 *   reveals them, which is what stops a mouse-only affordance becoming a
 *   keyboard-only dead end.
 * - `.state` carries at most two badges, on the art: the danger `Missing` word
 *   and one neutral `Prepared` word whose full line lives in its `title`.
 * - `.body` is the name `Link` and one `.facts` line. The filename, the
 *   attribution, the tag row and the "No tags" placeholder are gone: the design
 *   puts all four on the asset page, and a card grid reads by picture and name.
 *
 * Nothing is hidden to look tidy. A missing file, a prepared print and a
 * supporting-file count all still announce themselves; they just say it in one
 * line instead of five.
 */
const AssetCard = React.memo(function AssetCard({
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
  theme,
  previewMode,
  onAssetChanged,
  onForgetMissing,
  onRescanMissing,
  onExtractArchive,
  rescanning,
  onClearPreparedPrint,
  preparedClearing,
}: Props) {
  // The card's own <img>/model preview re-reads the grant cache on every render,
  // so the cache has to stay warm while the card is mounted: a card that
  // re-renders after expiry (a selection toggle) would otherwise swap a working
  // `src` for an unsigned one, and a remounted row (the virtualized grid keys
  // rows by index, so scrolling out unmounts the cards) starts cold. The result
  // is discarded: a card must never hold back its layout.
  useFileGrants([item.url, item.thumb_url]);

  const ext = extOf(item.filename);
  const canOpenInSlicer = slicerEnabled && (Boolean(item.prepared_print) || MODEL_EXTS.has(ext));
  const canOpenInEngraving = engravingEnabled && ENGRAVING_EXTS.has(ext);

  const sections: CardMenuSection[] = [
    {
      items: [
        { label: "Open", onSelect: () => navigate(assetHref(item.id)) },
        { label: "Download", onSelect: () => onDownloadSingle(item), disabled: downloading },
      ],
    },
  ];

  if (item.tags.length) {
    sections.push({
      label: "Download by tag",
      items: item.tags.map(tag => ({
        label: `Download tag: ${tag}`,
        onSelect: () => onDownloadByTag(tag),
      })),
    });
  }

  const toolItems: CardMenuItem[] = [];
  // Adding a file to a project is a contribute write, exactly as it was on the
  // old card and as the bulk bar still gates it.
  if (canContribute) {
    toolItems.push({ label: "Add to project…", onSelect: () => onAddToProject(item) });
    // The same predicate the asset page's footer uses
    // (`ui/asset-page/AssetPage.tsx`): `storage_path` is filled in by a scan or
    // an upload but is absent on mount/reference rows, whose file is not the
    // library's own copy. A reference-row `.zip` therefore gets no item rather
    // than a wrong path.
    if (ext === "zip" && item.storage_path) {
      toolItems.push({ label: "Extract archive…", onSelect: () => onExtractArchive(item) });
    }
  }
  if (canOpenInSlicer) {
    toolItems.push({ label: `Open in ${slicerLabel}`, onSelect: () => onOpenInSlicer(item) });
  }
  if (canOpenInEngraving) {
    toolItems.push({ label: `Open in ${engraverLabel}`, onSelect: () => onOpenInEngraving(item) });
  }
  if (toolItems.length) {
    sections.push({ items: toolItems });
  }

  if (onRemoveFromProject) {
    // Its own labelled group, never the danger group and never the slot Delete
    // occupies in Files mode: unlinking a membership must not read as a delete.
    sections.push({
      label: "Project",
      items: [{ label: "Remove from project", onSelect: () => onRemoveFromProject(item) }],
    });
  }

  const destructiveItems: CardMenuItem[] = [];
  if (item.prepared_print && canDelete && item.prepared_print.removable) {
    destructiveItems.push({
      label: "Clear prepared print",
      onSelect: () => onClearPreparedPrint(item),
      disabled: preparedClearing,
    });
  }
  // The two repair actions now sit at different ranks - the rescan is
  // CONTRIBUTE, Forget is WRITE - so an editor's menu is unchanged and a
  // contributor gains the Re-scan. Order is preserved: Re-scan before Forget
  // before Delete.
  if (item.missing_since && canContribute) {
    destructiveItems.push({
      label: "Re-scan",
      onSelect: () => onRescanMissing(item),
      disabled: rescanning,
    });
  }
  if (item.missing_since && canDelete) {
    destructiveItems.push({ label: "Forget entry", onSelect: () => onForgetMissing(item) });
  }
  if (canDelete) {
    destructiveItems.push({ label: "Delete", onSelect: () => onDelete(item), danger: true });
  }
  if (destructiveItems.length) {
    sections.push({ items: destructiveItems });
  }

  const missingLine = item.missing_since
    ? `Missing since ${formatMissingSince(item.missing_since)}`
    : null;
  const preparedLine = item.prepared_print ? preparedBadgeLine(item.prepared_print) : null;

  return (
    <article
      className={[
        "card",
        selected ? "is-selected" : null,
        item.missing_since ? "is-missing" : null,
      ]
        .filter(Boolean)
        .join(" ")}
      data-asset-id={item.id}
      data-selected={selected ? "true" : undefined}
    >
      {/* ONE door, and it is the address. The title is a real `<a href>` (so it
          is copyable, openable in a new tab and readable by a link-aware app),
          and the double-click and the menu item push the same URL. No fragment,
          no query and no side-channel store: the URL is the only navigation
          state, which is what makes a card shareable (ADR 0012/0013). */}
      <div
        className="preview"
        onDoubleClick={() => navigate(assetHref(item.id))}
        title="Double-click to open"
      >
        {renderPreviewContent(item, "card", theme, previewMode, onAssetChanged)}
        <div className="over">
          <Checkbox
            checked={selected}
            onChange={() => onToggleSelected(item.id)}
            ariaLabel={`Select ${item.name}`}
            className="check"
          />
          <CardMenu label="More actions" sections={sections} />
        </div>
        {(missingLine || preparedLine) && (
          <div className="state">
            {/* The word, not a colour, and the art under it - never the word -
                loses contrast. A danger word at 50 % opacity would fail AA. */}
            {missingLine && (
              <Badge tone="danger" icon={AlertTriangle} title={missingLine} aria-label={missingLine}>
                Missing
              </Badge>
            )}
            {preparedLine && (
              <Badge tone="neutral" title={preparedLine} aria-label={preparedLine}>
                Prepared
              </Badge>
            )}
          </div>
        )}
      </div>
      <div className="body">
        <Link to={assetHref(item.id)} className="name" title={item.filename}>
          {item.name}
        </Link>
        <div className="facts num" data-card-facts>
          {cardFactSegments(item).map(segment => (
            <span key={segment}>{segment}</span>
          ))}
        </div>
      </div>
    </article>
  );
});

export default AssetCard;
