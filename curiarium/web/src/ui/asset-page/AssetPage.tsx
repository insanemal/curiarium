import { useEffect, useRef, useState, type ReactElement } from "react";

// Domain modules, never the `../../lib/api` barrel: App's own suites
// (`AppRole.test.tsx` and its siblings) replace that barrel with a fixed object,
// and a named import the mock lacks throws "No export is defined on the mock" in
// files outside this ticket's touch-set. The barrel's `getAsset` export stays for
// the rest of the app.
import {
  AssetNotFoundError,
  deleteAsset,
  type Asset,
} from "../../lib/api/assets";
import { UnauthorizedError } from "../../lib/api/http";
import { listFolders, type Folder } from "../../lib/api/folders";
import type { ArchiveExtractResult } from "../../lib/api/imports";
import { assetFilePreviewUrl } from "../../lib/api/mediaUrls";
import type { Project } from "../../lib/api/projects";
import { fileKindLabel } from "../../lib/assetKinds";
import { documentPreviewState, documentServesInline } from "../../lib/documentPreview";
import { formatBytes } from "../../lib/format";
import { navigate } from "../../lib/navigation";
import { libraryHref } from "../../lib/route";
import { loadSettings, type ResolvedTheme } from "../../lib/settings";
import { notifyError } from "../../lib/toast";
import { useFileGrants } from "../../lib/useFileGrants";
import { useStableCallback } from "../../lib/useStableCallback";
import AssetDeleteDialog, { type AssetDeleteFailure } from "../AssetDeleteDialog";
import ConfirmDialog from "../ConfirmDialog";
import NotFound from "../NotFound";
import ProjectPickerDialog from "../ProjectPickerDialog";
import { PreparedPrintSummary } from "../asset-grid/preview";
import { formatMissingSince } from "../asset-grid/assetGridMeta";
import { useAssetActions } from "../asset-grid/useAssetActions";
import MoveDialog from "../library/MoveDialog";
import AssetHeaderActions from "./AssetHeaderActions";
import AssetInspector from "./AssetInspector";
import AssetNav from "./AssetNav";
import AssetPreviewPane, { type PdfProbeStatus } from "./AssetPreviewPane";
import { useAssetDetail } from "./useAssetDetail";

export type AssetPageProps = {
  /** The row the URL names (`parseRoute` yields `{ name: "asset", assetId }`). */
  assetId: string;
  /** Contribute capability: upload, import, tag and organise. Required, no
   *  default, so a missed call site is a type error rather than a silent false. */
  canContribute: boolean;
  /** Delete capability: destroy, rename and move. Separate from
   *  `canContribute` because the API splits CONTRIBUTE from WRITE. */
  canDelete: boolean;
  theme: ResolvedTheme;
  onUnauthorized?: () => void;
  /** A mutation changed the library (an extract wrote rows, a delete removed
   *  one), so App's counts must refetch. */
  onAssetsChanged?: () => void;
  /** The row a project picker created, passed straight through, exactly as the
   *  grid does: the picker's own append is only half of the contract. */
  onProjectCreated?: (project: Project) => void;
  onProjectsChanged?: () => void;
};

/** A page has no selection, so `useAssetActions`'s bulk branch is unreachable.
 *  A module-level set keeps its identity stable across renders. */
const EMPTY_SET: Set<string> = new Set<string>();

/** The bulk tag write a page can never reach: `EMPTY_SET` has no selection, so
 *  `onSaveTags` always takes the single-row branch. */
async function noopBulkSetTags(): Promise<void> {}

/** The grid's own sentence for a delete whose session died mid-request. */
const SIGNED_OUT_DELETE = "You were signed out. The delete may still have been applied.";

/**
 * One ranged `GET`, answering whether the API can serve this row's bytes at all.
 *
 * The MEASURED FACTS that shape it:
 *
 * - `HEAD` on `/file/` answers 405 (allow: GET), so a cheap existence check is
 *   not on offer; a ranged `GET` with `Range: bytes=0-0` answers 206 when the
 *   row's bytes exist and 404 JSON when they do not.
 * - 34 of 300 sampled live rows answered 404, because a row can outlive its
 *   bytes (a re-scan or a storage move drops the file, not the row). Framing one
 *   of those paints the browser's own error page inside our chrome.
 * - Server CORS exposes no `Content-Disposition`, so the STATUS is the only thing
 *   the client can judge - which is all this reads.
 *
 * A rejection is a network failure, which is as unavailable as a 404.
 */
async function probePdfAvailability(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { headers: { Range: "bytes=0-0" }, cache: "no-store" });
    return res.status >= 200 && res.status < 300;
  } catch (err) {
    console.error(err);
    return false;
  }
}

/**
 * The inline rel a PDF's grant is minted for. `fileUrl` reads the grant cache by
 * the EXACT rel string, query included, so priming has to name the same rel
 * `assetFilePreviewUrl` builds, not just the bare path. Without it the iframe
 * would be handed the unsigned fallback and 401 (the reason the old modal froze
 * its body behind "Preparing preview...").
 */
function inlinePreviewRel(rel: string): string {
  return `${rel}${rel.includes("?") ? "&" : "?"}inline=1`;
}

/**
 * One asset's page: the row a `/asset/<id>` deep link names, in full.
 *
 * It is its own screen and owns its own dialogs: the detail dialog that used to
 * hold them was deleted with the grid's large-preview modal (ADR 0013), so there
 * is no second surface to keep in step.
 *
 * The page renders a `<section>` and NOT the shell: App owns the status bar, the
 * rail and `<main>`, so `NotFound`, the loading line and the error surface all
 * paint INSIDE a screen whose chrome stays put.
 *
 * The section is two columns - the preview and the title's column on the left,
 * the inspector rail on the right - and NOTHING below the fold. The page owns
 * no presentation of its own beyond that layout: the preview's ten states live
 * in `AssetPreviewPane`, the header's commands in `AssetHeaderActions`, the
 * four inspector sections in `AssetInspector` / `AssetFacts` /
 * `AssetDetailsEditor` / `SupportingFilesPanel`. What stays HERE is exactly the
 * state the writes need - the row, the folders it could move to, the dialogs'
 * targets, the grant mint and the two byte reads.
 *
 * WRITES GO THROUGH THE GRID'S OWN HOOK. `useAssetActions` is handed the row as
 * a one-element `items` list and this page's owning setters, so rename, tags,
 * details, folder moves, prepared-print clears, supporting-file changes and the
 * delete request all run the grid's optimistically-reconciled code rather than a
 * copy of it. That is load-bearing: "the same function with the same arguments"
 * is only true because it is literally the same code path.
 */
export default function AssetPage({
  assetId,
  canContribute,
  canDelete,
  theme,
  onUnauthorized,
  onAssetsChanged,
  onProjectCreated,
  onProjectsChanged,
}: AssetPageProps): ReactElement {
  const { items, setItems, asset, loading, notFound, error, reload } = useAssetDetail(assetId, {
    onUnauthorized,
  });

  // The folder tree is fetched once, here, because the trail, the File fact row
  // and the Move… dialog all name folders and none of them may cost a request of
  // its own. A failure leaves an empty list: the trail then reads
  // "Library / <name>" and the dialog has nothing to offer, which is honest, and
  // a broken `/folders` must not take the whole page down.
  const [folders, setFolders] = useState<Folder[]>([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const list = await listFolders();
        if (!cancelled) setFolders(list);
      } catch (err) {
        if (cancelled) return;
        console.error(err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // The page has no settings prop: App holds them in state and `saveSettings` is
  // the only writer, so the store read at mount is the same value App would have
  // threaded (`GuidedImportPanel`'s precedent). The slicer flag gates the title
  // row's "Open in slicer"; the engraving settings reach the hook below, which is
  // what actually opens an editor.
  const [settings] = useState(() => loadSettings());

  const [deleteTargets, setDeleteTargets] = useState<Asset[] | null>(null);
  const [projectPickerIds, setProjectPickerIds] = useState<string[] | null>(null);
  const [moveOpen, setMoveOpen] = useState(false);
  // The title row's Rename… cannot reach into the inspector's form, so it bumps
  // a counter and the form opens on the change. A number, not a boolean: two
  // consecutive renames must both land.
  const [renameSignal, setRenameSignal] = useState(0);

  const handleApiError = useStableCallback((err: unknown, message?: string) => {
    if (err instanceof UnauthorizedError) {
      onUnauthorized?.();
      return true;
    }
    console.error(err);
    if (message) notifyError(message);
    return false;
  });

  const actions = useAssetActions({
    items,
    setItems,
    // The page has no listing to refetch, so its "refresh" is one more read of
    // its one row.
    refresh: reload,
    handleApiError,
    onUnauthorized,
    slicerSettings: settings.slicer,
    engravingSettings: settings.engraving,
    selectedIds: EMPTY_SET,
    bulkSetTags: noopBulkSetTags,
    // A move changes which pile a row belongs to, and the page reconciles it in
    // place exactly like the grid does, so App's counts (the sidebar's Unfiled
    // row) would keep the old numbers without this signal. Same reason, same
    // callback as the grid's.
    onAssetsFiled: onAssetsChanged,
    onRequestDelete: targets => setDeleteTargets(targets),
    onAddToProject: ids => setProjectPickerIds(ids),
  });

  // The Move… dialog's one write, through the grid's own move path: it
  // reconciles `items` in place, sets `movingId` for the dialog's busy state and
  // fires `onAssetsFiled`, so App's counts stay right. The dialog closes FIRST so
  // the row behind it is never a dialog over a list that changed underneath.
  const confirmMove = useStableCallback((folderId: string | null) => {
    if (!asset) return;
    setMoveOpen(false);
    void actions.onMoveFolder(asset.id, folderId);
  });

  // `refreshAfterExtract` refetches the grid's LISTING; a page has no listing, so
  // the equivalent signal is App's counts. The bump is idempotent, so it fires
  // even for an extract that found everything already present.
  const refreshExtracted = useStableCallback(async (results: ArchiveExtractResult[]) => {
    await actions.refreshAfterExtract(results);
    onAssetsChanged?.();
  });

  // The delete, exactly as the grid's single-row path runs it: the same
  // `deleteAsset(id, filename)` call and the same two arguments. The page has no
  // row to rewind, so every outcome but a failure leaves it: the address it is
  // showing now names nothing.
  const runDelete = useStableCallback(
    async (targets: Asset[]): Promise<{ failed: AssetDeleteFailure[] }> => {
      const [target] = targets;
      try {
        await deleteAsset(target.id, target.filename);
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          onUnauthorized?.();
          // No navigation: the session is gone and the delete may still have
          // applied, so the dialog keeps the failure on screen.
          return { failed: [{ id: target.id, message: SIGNED_OUT_DELETE }] };
        }
        if (!(err instanceof AssetNotFoundError)) {
          return {
            failed: [
              {
                id: target.id,
                message:
                  err instanceof Error && err.message.trim() ? err.message : "Delete failed.",
              },
            ],
          };
        }
        // Already gone server-side: that is where the delete was trying to get
        // to, so it succeeds below.
      }
      onAssetsChanged?.();
      navigate(libraryHref());
      return { failed: [] };
    },
  );

  const document = asset ? documentPreviewState(asset) : null;
  // Both readers on this page load SIGNED bytes: the PDF frame and the text
  // body. `/file/` refuses markup inline, so an html/svg row gets no inline rel
  // at all and its download link keeps the unsigned base path.
  const inlineRel =
    asset &&
    document &&
    (document.kind === "pdf" || document.kind === "text") &&
    !document.tooLarge &&
    documentServesInline(asset, "file")
      ? inlinePreviewRel(asset.url)
      : null;
  // Prime what the body is about to ask the browser to load. An unsigned
  // `<img>`/`<iframe>`/model request 401s, which is exactly why the body is
  // gated on the first mint rather than painted unsigned.
  const grantsReady = useFileGrants([asset?.url, asset?.thumb_url, inlineRel]);

  // A PDF is the only thing this page frames, and framing needs both halves of
  // the answer: the server's policy (`documentServesInline(asset, "file")` - false
  // for markup and for types outside the preview table, so the probe below stays
  // completely inert for them) AND the bytes actually being there.
  const assetUrl = asset?.url ?? null;
  const framedPdf = Boolean(
    asset &&
      document &&
      document.kind === "pdf" &&
      !document.tooLarge &&
      documentServesInline(asset, "file"),
  );
  const [pdfProbe, setPdfProbe] = useState<PdfProbeStatus>("idle");

  /**
   * The reader this page owns: `/file/` serves this row as plain text and the cap
   * allows it. Markup is excluded by the route predicate, which is why the whole
   * body of the effect below can be a plain fetch of `text/plain`.
   */
  const textReadable = Boolean(
    asset &&
      document &&
      document.kind === "text" &&
      !document.tooLarge &&
      documentServesInline(asset, "file"),
  );
  const [textBody, setTextBody] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);

  // One read per URL, AFTER `grantsReady`: the URL is signed, so this request is
  // also the body's grant warm-up. Aborted on cleanup, because a superseded read
  // must not repaint a page that has already moved on.
  useEffect(() => {
    if (!textReadable || !grantsReady || assetUrl === null) {
      setTextBody(null);
      setTextError(null);
      return;
    }
    const controller = new AbortController();
    let cancelled = false;
    setTextBody(null);
    setTextError(null);
    (async () => {
      try {
        const res = await fetch(assetFilePreviewUrl(assetUrl), { signal: controller.signal });
        if (!res.ok) throw new Error(`Failed to load preview (HTTP ${res.status})`);
        const body = await res.text();
        if (!cancelled) setTextBody(body);
      } catch (err) {
        if (cancelled || controller.signal.aborted) return;
        console.error(err);
        setTextError(
          err instanceof Error && err.message ? err.message : "Failed to load preview",
        );
      }
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [assetUrl, textReadable, grantsReady]);

  /**
   * The one probe per URL. React 18 StrictMode runs effects twice on mount in
   * development, and the guard is a ref keyed on the URL rather than the cleanup,
   * so the FIRST request stays alive and its answer is the one that paints
   * (`useAssetList`'s `walked` ref is the precedent: a cleanup-driven reset would
   * discard the only result).
   */
  const pdfProbeRef = useRef<{ url: string; answer: Promise<boolean> } | null>(null);

  // The probe itself, run only AFTER `grantsReady`: the URL is signed, so this
  // same request doubles as grant warm-up for the frame that follows it.
  useEffect(() => {
    if (!framedPdf || !grantsReady || assetUrl === null) {
      setPdfProbe("idle");
      return;
    }
    let active = true;
    setPdfProbe("checking");
    if (pdfProbeRef.current === null || pdfProbeRef.current.url !== assetUrl) {
      pdfProbeRef.current = {
        url: assetUrl,
        answer: probePdfAvailability(assetFilePreviewUrl(assetUrl)),
      };
    }
    void pdfProbeRef.current.answer.then(canServe => {
      // A late answer must not land: this page unmounts on navigation, and a
      // superseded probe has already been replaced by a newer one.
      if (active) setPdfProbe(canServe ? "available" : "unavailable");
    });
    return () => {
      active = false;
    };
  }, [assetUrl, framedPdf, grantsReady]);

  if (notFound) {
    // The rail and the status bar stay: App renders them outside every screen.
    return <NotFound pathname={`/asset/${encodeURIComponent(assetId)}`} />;
  }
  if (loading) {
    return <p className="text-sm opacity-70">Loading asset…</p>;
  }
  if (error) {
    return (
      <div className="text-sm" role="alert">
        <p className="font-medium">Could not load this asset</p>
        <p className="opacity-70">{error}</p>
        <button
          type="button"
          className="mt-2 rounded-md border border-panel-strong px-3 py-2 text-sm"
          onClick={() => void reload()}
        >
          Try again
        </button>
      </div>
    );
  }
  if (!asset) {
    // A write the page ran (a folder move out of view, a re-scan that dropped
    // the row) can empty `items` with no 404 behind it. The address names
    // nothing now, so it gets the same honest screen.
    return <NotFound pathname={`/asset/${encodeURIComponent(assetId)}`} />;
  }

  return (
    // Two columns, and nothing below the fold: the preview takes the remainder
    // of the page's height, the inspector is the fixed rail beside it. Both are
    // their own component, so this tree states the arrangement once and the
    // stylesheet owns the geometry (`index.css`, `3c`).
    <section className="asset-layout">
      <div className="asset-main">
        <AssetNav
          name={asset.name}
          kind={fileKindLabel(asset)}
          size={formatBytes(asset.size)}
          folderId={asset.folder_id ?? null}
          folders={folders}
          actions={
            <AssetHeaderActions
              asset={asset}
              canContribute={canContribute}
              canDelete={canDelete}
              slicerEnabled={Boolean(settings.slicer?.enabled)}
              onOpenInSlicer={actions.openInSlicer}
              onMove={() => setMoveOpen(true)}
              onRename={() => setRenameSignal(signal => signal + 1)}
              onDelete={actions.removeAsset}
              onExtracted={result => {
                void refreshExtracted([result]);
              }}
            />
          }
        />

        {/* Prepared print lives HERE and nowhere else on the page: the summary
            owns that vocabulary (and the Clear action, which is a delete of the
            attachment, not of the file). `AssetFacts` deliberately lists no
            prepared-print row, so nothing is stated twice. */}
        {asset.prepared_print && (
          <PreparedPrintSummary
            prepared={asset.prepared_print}
            onClear={
              asset.prepared_print.removable && canDelete
                ? () => actions.clearPreparedPrint(asset)
                : undefined
            }
            clearing={actions.preparedClearingId === asset.id}
          />
        )}

        {asset.missing_since && (
          <p role="status" className="text-xs text-danger">
            File missing from storage since {formatMissingSince(asset.missing_since)}.
          </p>
        )}

        <AssetPreviewPane
          asset={asset}
          theme={theme}
          grantsReady={grantsReady}
          pdfProbe={pdfProbe}
          textBody={textBody}
          textError={textError}
        />
      </div>

      <AssetInspector
        asset={asset}
        canContribute={canContribute}
        canDelete={canDelete}
        folders={folders}
        onSaveTags={actions.onSaveTags}
        onSaveDetails={actions.onSaveDetails}
        onRename={actions.onRename}
        onAssetChanged={actions.replaceAsset}
        onRequestConfirm={actions.requestConfirm}
        renameSignal={renameSignal}
      />

      {moveOpen && (
        <MoveDialog
          folders={folders}
          count={1}
          busy={actions.movingId === asset.id}
          headline={`Move “${asset.name}”`}
          onCancel={() => setMoveOpen(false)}
          onConfirm={confirmMove}
        />
      )}

      {actions.pendingConfirm && (
        <ConfirmDialog
          title={actions.pendingConfirm.title}
          body={actions.pendingConfirm.body}
          confirmLabel={actions.pendingConfirm.confirmLabel}
          danger={actions.pendingConfirm.danger}
          busy={actions.confirmBusy}
          onCancel={() => actions.setPendingConfirm(null)}
          onConfirm={() => {
            void actions.runPendingConfirm();
          }}
        />
      )}
      {deleteTargets && (
        <AssetDeleteDialog
          assets={deleteTargets}
          onDelete={runDelete}
          onCancel={() => setDeleteTargets(null)}
          onClosed={() => setDeleteTargets(null)}
        />
      )}
      {projectPickerIds && (
        <ProjectPickerDialog
          assetIds={projectPickerIds}
          onClose={() => setProjectPickerIds(null)}
          onChanged={onProjectsChanged}
          onProjectCreated={onProjectCreated}
          onUnauthorized={onUnauthorized}
        />
      )}
    </section>
  );
}
