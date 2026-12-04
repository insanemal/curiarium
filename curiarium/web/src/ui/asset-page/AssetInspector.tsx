import type { ReactElement } from "react";

// Domain modules, never the `../../lib/api` barrel: App's own suites replace
// that barrel with a fixed object, and a named import the mock lacks throws
// "No export is defined on the mock" in files outside this ticket's touch-set.
import type { Asset } from "../../lib/api/assets";
import type { Folder } from "../../lib/api/folders";
import AssetDetailsEditor from "../asset-grid/AssetDetailsEditor";
import SupportingFilesPanel from "../asset-grid/SupportingFilesPanel";
import type { ConfirmRequest } from "../ConfirmDialog";
import AssetFacts from "./AssetFacts";

export type AssetInspectorProps = {
  asset: Asset;
  canContribute: boolean;
  canDelete: boolean;
  folders: readonly Folder[];
  onSaveTags: (id: string, tags: string[]) => Promise<void>;
  onSaveDetails: (id: string, payload: { notes: string; creator: string }) => Promise<void>;
  onRename: (id: string, name: string) => Promise<void>;
  onAssetChanged: (asset: Asset) => void;
  onRequestConfirm: (request: ConfirmRequest) => void;
  renameSignal: number;
};

/**
 * The page's right rail.
 *
 * It composes and nothing more: it owns no state and performs no writes, because
 * every write belongs to the page's one `useAssetActions` hook and a second
 * holder of the same rows would be a second thing to keep in step. The sections
 * are Details (`AssetDetailsEditor`), File and Licence & source (`AssetFacts`),
 * and Supporting files (`SupportingFilesPanel`).
 */
export default function AssetInspector({
  asset,
  canContribute,
  canDelete,
  folders,
  onSaveTags,
  onSaveDetails,
  onRename,
  onAssetChanged,
  onRequestConfirm,
  renameSignal,
}: AssetInspectorProps): ReactElement {
  return (
    <aside className="inspector" aria-label="Asset details">
      <AssetDetailsEditor
        asset={asset}
        canContribute={canContribute}
        canDelete={canDelete}
        onSaveTags={onSaveTags}
        onSaveDetails={onSaveDetails}
        onRename={onRename}
        renameSignal={renameSignal}
      />
      <AssetFacts asset={asset} folders={folders} />
      <SupportingFilesPanel
        asset={asset}
        canContribute={canContribute}
        canDelete={canDelete}
        onAssetChanged={onAssetChanged}
        onRequestConfirm={onRequestConfirm}
        // Documents are a headline feature of this page, not a disclosure a
        // visitor has to find.
        defaultExpanded
      />
    </aside>
  );
}
