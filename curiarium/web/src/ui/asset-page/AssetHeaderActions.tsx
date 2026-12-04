import type { ReactElement } from "react";
import { Download, ExternalLink } from "lucide-react";

import type { Asset } from "../../lib/api/assets";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import FileDownloadLink from "../FileDownloadLink";
import ArchiveExtractAction from "../archive/ArchiveExtractAction";
import CardMenu from "../asset-grid/CardMenu";
import { extOf } from "../asset-grid/assetGridMeta";
import Button from "../primitives/Button";
import { disabledWithReason } from "../primitives/disabled";

export type AssetHeaderActionsProps = {
  asset: Asset;
  canContribute: boolean;
  canDelete: boolean;
  /** `settings.slicer.enabled` — the page reads the store once at mount. */
  slicerEnabled: boolean;
  onOpenInSlicer: (asset: Asset) => void;
  /** Open the page's Move… dialog. */
  onMove: (asset: Asset) => void;
  /** Ask the Details form to open and focus Name. */
  onRename: (asset: Asset) => void;
  /** The existing confirm-gated delete (`useAssetActions.removeAsset`). */
  onDelete: (asset: Asset) => void;
  /** A `.zip`'s extract wrote rows: the page bumps App's counts. */
  onExtracted: (result: ArchiveExtractResult) => void;
};

/**
 * The title row's commands.
 *
 * The page used to bury Download at the bottom of a ~1,800px column: the one
 * thing every visitor wants was the last thing on the screen (F17), and the
 * actions were three separate rows below the preview. This is the ONLY surface
 * that offers the download now, and it sits beside the title whose file it is.
 *
 * Every action is gated the way its write is: the slicer by its setting, the
 * extract and the menu by `canDelete`/`canContribute`. A contributor with no
 * WRITE gets no ⋯ at all rather than an empty menu, because a rename and a move
 * are writes and a menu whose three items are all refused is a lie.
 */
export default function AssetHeaderActions({
  asset,
  canContribute,
  canDelete,
  slicerEnabled,
  onOpenInSlicer,
  onMove,
  onRename,
  onDelete,
  onExtracted,
}: AssetHeaderActionsProps): ReactElement {
  return (
    <>
      <Button
        variant="secondary"
        onClick={() => onOpenInSlicer(asset)}
        {...disabledWithReason(
          slicerEnabled ? null : "Enable a slicer in Settings › Connected apps",
        )}
      >
        <ExternalLink aria-hidden="true" />
        Open in slicer
      </Button>
      {/* The same predicate the card menu (`AssetCard`) uses: `storage_path` is
          filled in by a scan or an upload but is absent on mount/reference rows,
          whose file is not the library's own copy, so a reference-row `.zip` gets
          no action rather than a wrong path. */}
      {extOf(asset.filename) === "zip" && asset.storage_path && canContribute && (
        <ArchiveExtractAction
          canContribute={canContribute}
          path={asset.storage_path}
          label={asset.filename}
          variant="detail"
          onExtracted={onExtracted}
        />
      )}
      <FileDownloadLink className="btn btn-primary" rel={asset.url} filename={asset.filename}>
        <Download aria-hidden="true" />
        Download
      </FileDownloadLink>
      {canDelete && (
        <CardMenu
          label="More actions"
          sections={[
            {
              items: [
                { label: "Move…", onSelect: () => onMove(asset) },
                { label: "Rename…", onSelect: () => onRename(asset) },
                { label: "Delete…", danger: true, onSelect: () => onDelete(asset) },
              ],
            },
          ]}
        />
      )}
    </>
  );
}
