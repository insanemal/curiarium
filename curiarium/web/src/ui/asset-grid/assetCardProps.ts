import type { Asset } from "../../lib/api";
import { navigate } from "../../lib/navigation";
import { assetHref } from "../../lib/route";
import type { PreviewSettings, ResolvedTheme } from "../../lib/settings";
import type { CardMenuItem, CardMenuSection } from "./CardMenu";
import { ENGRAVING_EXTS, MODEL_EXTS, extOf } from "./assetGridMeta";

export type AssetCardProps = {
  item: Asset;
  /**
   * Contribute capability: upload, import, tag and organise. Required, no
   * default, so a missed call site is a type error rather than a silent false.
   */
  canContribute: boolean;
  /**
   * Delete capability: destroy, rename and move. Separate from
   * `canContribute` because the API splits CONTRIBUTE from WRITE.
   */
  canDelete: boolean;
  onDownloadSingle: (asset: Asset) => void;
  onDownloadByTag: (tag: string) => void;
  downloading: boolean;
  onDelete: (asset: Asset) => void;
  onAddToProject: (asset: Asset) => void;
  selected: boolean;
  onToggleSelected: (id: string) => void;
  slicerEnabled: boolean;
  slicerLabel: string;
  onOpenInSlicer: (asset: Asset) => void;
  engravingEnabled: boolean;
  engraverLabel: string;
  onOpenInEngraving: (asset: Asset) => void;
  theme: ResolvedTheme;
  previewMode: PreviewSettings["mode"];
  onAssetChanged: (asset: Asset) => void;
  onForgetMissing: (asset: Asset) => void;
  onRescanMissing: (asset: Asset) => void;
  /**
   * Opens the shared archive-extract dialog for a library `.zip`. Required, no
   * default, so a missed call site is a type error rather than a card menu that
   * silently loses the door.
   */
  onExtractArchive: (asset: Asset) => void;
  rescanning: boolean;
  onClearPreparedPrint: (asset: Asset) => void;
  preparedClearing: boolean;
};

/**
 * Everything the two card-shaped surfaces (the grid's card and the list's row)
 * need in order to offer the SAME menu. It lives beside the prop type so the two
 * cannot drift into offering different doors for the same asset: a door that
 * exists on the card but not on the row is a bug the design would never notice.
 */
export type CardMenuActions = {
  item: Asset;
  canContribute: boolean;
  canDelete: boolean;
  downloading: boolean;
  rescanning: boolean;
  preparedClearing: boolean;
  slicerEnabled: boolean;
  slicerLabel: string;
  engravingEnabled: boolean;
  engraverLabel: string;
  onDownloadSingle: (asset: Asset) => void;
  onDownloadByTag: (tag: string) => void;
  onAddToProject: (asset: Asset) => void;
  /** Project mode only: contributor-level membership removal, never a destroy. */
  onRemoveFromProject?: (asset: Asset) => void;
  onOpenInSlicer: (asset: Asset) => void;
  onOpenInEngraving: (asset: Asset) => void;
  onExtractArchive: (asset: Asset) => void;
  onForgetMissing: (asset: Asset) => void;
  onRescanMissing: (asset: Asset) => void;
  onClearPreparedPrint: (asset: Asset) => void;
  onDelete: (asset: Asset) => void;
};

/**
 * The card/row kebab's sections, in one place.
 *
 * The order is load-bearing and is the order the old card shipped: the plain
 * doors, the tag downloads, the tool doors, the project group, then the
 * destructive group with Re-scan before Forget before Delete. The two repair
 * actions sit at different ranks (the rescan is CONTRIBUTE, Forget is WRITE), so
 * a contributor gains the Re-scan and a viewer gets neither.
 */
export function cardMenuSections({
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
}: CardMenuActions): CardMenuSection[] {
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
  if (canContribute) {
    toolItems.push({ label: "Add to project…", onSelect: () => onAddToProject(item) });
    // The same predicate the asset page's footer uses: `storage_path` is filled
    // in by a scan or an upload but is absent on mount/reference rows, whose file
    // is not the library's own copy. A reference-row `.zip` therefore gets no
    // item rather than a wrong path.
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
  if (toolItems.length) sections.push({ items: toolItems });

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
  if (destructiveItems.length) sections.push({ items: destructiveItems });

  return sections;
}
