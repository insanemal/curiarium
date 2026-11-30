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
import {
  documentPreviewLabel,
  documentPreviewState,
  documentServesInline,
} from "../../lib/documentPreview";
import { formatBytes } from "../../lib/format";
import { navigate } from "../../lib/navigation";
import { libraryHref } from "../../lib/route";
import { loadSettings, type ResolvedTheme } from "../../lib/settings";
import { notifyError } from "../../lib/toast";
import { useFileGrants } from "../../lib/useFileGrants";
import { useStableCallback } from "../../lib/useStableCallback";
import AssetDeleteDialog, { type AssetDeleteFailure } from "../AssetDeleteDialog";
import ConfirmDialog from "../ConfirmDialog";
import FileDownloadLink from "../FileDownloadLink";
import NotFound from "../NotFound";
import ProjectPickerDialog from "../ProjectPickerDialog";
import TagBadge from "../TagBadge";
import ArchiveExtractAction from "../archive/ArchiveExtractAction";
import AssetDetailsEditor from "../asset-grid/AssetDetailsEditor";
import SupportingFilesPanel from "../asset-grid/SupportingFilesPanel";
import { PreparedPrintSummary, renderPreviewContent } from "../asset-grid/preview";
import { extOf, formatMissingSince } from "../asset-grid/assetGridMeta";
import { useAssetActions } from "../asset-grid/useAssetActions";
import AssetFacts from "./AssetFacts";
import AssetNav from "./AssetNav";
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
 * The PDF frame's availability check. `documentServesInline` says whether the
 * server WOULD serve the bytes inline; only a request can say whether the bytes
 * are still there, which is the state this page paints.
 */
type PdfProbeStatus = "idle" | "checking" | "available" | "unavailable";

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

  // The folder tree is fetched once, here, for the folder control in the editor.
  // A failure leaves an empty list: the control then has nothing to offer, which
  // is honest, and a broken `/folders` must not take the whole page down.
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
  // threaded (`GuidedImportPanel`'s precedent). Only the two capability flags are
  // read, and the page offers no slicer/engraving door of its own.
  const [settings] = useState(() => loadSettings());

  const [deleteTargets, setDeleteTargets] = useState<Asset[] | null>(null);
  const [projectPickerIds, setProjectPickerIds] = useState<string[] | null>(null);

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
  // `<img>`/`<iframe>`/model request 401s, which is exactly why this body is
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

  /**
   * The preview body, in one branching function rather than a nested ternary: the
   * PDF path alone has four states (too large, probe pending, unavailable,
   * framed) and the chain was already at the limit of what a reader can hold.
   */
  function renderPreviewBody(previewed: Asset): ReactElement {
    if (!grantsReady) return <p className="text-sm opacity-70">Preparing preview...</p>;
    if (!document) return renderPreviewContent(previewed, "modal", theme);
    if (document.kind === "text") {
      // `/file/` refuses markup inline (a same-origin frame would be stored
      // XSS), and this page never hands bytes to a frame anyway: the readable
      // case is READ HERE and painted as text, exactly like the supporting-file
      // modal does - no Markdown parsing, because `/file/?inline=1` answers
      // `text/plain; charset=utf-8` and a parser would only re-open the door the
      // route closed. Markup keeps the download it has always had.
      if (!documentServesInline(previewed, "file")) {
        return (
          <div className="flex flex-col items-center gap-2 p-4 text-center text-sm text-muted">
            <p>This is a web page: the API never serves one inline. Download it instead.</p>
            <FileDownloadLink
              className="underline underline-offset-2"
              rel={previewed.url}
              filename={previewed.filename}
            >
              {documentPreviewLabel(previewed, "text")}
            </FileDownloadLink>
          </div>
        );
      }
      // The cap is a client-side gate BEFORE the fetch, so an over-cap row never
      // pulls a megabyte it would refuse to paint.
      if (document.tooLarge) {
        return (
          <div className="flex flex-col items-center gap-2 p-4 text-center text-sm text-muted">
            <p>This text file is too large to preview inline.</p>
            <FileDownloadLink
              className="underline underline-offset-2"
              rel={previewed.url}
              filename={previewed.filename}
            >
              {documentPreviewLabel(previewed, "text")}
            </FileDownloadLink>
          </div>
        );
      }
      if (textError !== null) {
        return (
          <div className="flex flex-col items-center gap-2 p-4 text-center text-sm text-muted">
            <p role="alert" className="text-sm text-red-700 dark:text-red-300">
              {textError}
            </p>
            <FileDownloadLink
              className="underline underline-offset-2"
              rel={previewed.url}
              filename={previewed.filename}
            >
              {documentPreviewLabel(previewed, "text")}
            </FileDownloadLink>
          </div>
        );
      }
      if (textBody === null) {
        return <p className="text-sm opacity-70">Loading preview...</p>;
      }
      // `<pre>` is load-bearing: preflight makes it monospace, and its content is
      // text, never markup. `whitespace-pre-wrap` keeps a log's line breaks
      // without the horizontal scroll a single long CSV line would force.
      return (
        <pre className="h-full w-full overflow-auto whitespace-pre-wrap break-words p-4 text-left text-xs">
          {textBody}
        </pre>
      );
    }
    if (document.kind !== "pdf") return renderPreviewContent(previewed, "modal", theme);
    if (document.tooLarge) {
      return (
        <div className="flex flex-col items-center gap-2 p-4 text-center text-sm text-muted">
          <p>This PDF is too large to preview inline.</p>
          <FileDownloadLink
            rel={previewed.url}
            filename={previewed.filename}
            className="underline underline-offset-2"
          >
            {documentPreviewLabel(previewed, "pdf")}
          </FileDownloadLink>
        </div>
      );
    }
    if (pdfProbe === "unavailable") {
      // The row points at bytes the API cannot serve (a 404 from the probe, or a
      // network failure). An iframe here would paint the browser's own error page
      // inside our chrome, so the page is honest and offers the download.
      return (
        <div className="flex flex-col items-center gap-2 p-4 text-center text-sm text-muted">
          <p>This record points at a file the API cannot serve right now.</p>
          <FileDownloadLink
            rel={previewed.url}
            filename={previewed.filename}
            className="underline underline-offset-2"
          >
            {documentPreviewLabel(previewed, "pdf")}
          </FileDownloadLink>
        </div>
      );
    }
    if (pdfProbe !== "available") {
      return <p className="text-sm opacity-70">Checking whether the file is available...</p>;
    }
    return (
      // The browser's own viewer on a SAME-ORIGIN signed URL. `inline=1` is
      // already grantable (`lib/fileGrants.ts` accepts `/file/{a}/{n}` and its
      // `inline` query key), so this page needs NO new endpoint, no PDF.js and no
      // third-party script: the bytes come from our own API under a 60-second,
      // path-scoped, read-only grant, which the browser carries because it is the
      // URL in the `src` - never the session JWT, which is the leak Mf-16tc closed.
      <iframe
        src={assetFilePreviewUrl(previewed.url)}
        title={previewed.filename}
        className="h-[70vh] w-full"
      />
    );
  }

  return (
    <section className="flex flex-col gap-4">
      <AssetNav name={asset.name} folderId={asset.folder_id ?? null} folders={folders} />
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">{asset.name}</h1>
        {/* The grid card's two-line identity, at page scale. */}
        <p className="text-sm text-muted">
          {asset.filename} · {formatBytes(asset.size)}
        </p>
      </div>

      {/* Prepared print lives HERE and nowhere else on the page: the summary owns
          that vocabulary (and the Clear action, which is a delete of the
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
        <p role="status" className="text-xs text-red-700 dark:text-red-300">
          File missing from storage since {formatMissingSince(asset.missing_since)}.
        </p>
      )}

      <div className="h-[70vh] min-h-[400px] w-full">
        <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-lg bg-panel-soft">
          {renderPreviewBody(asset)}
        </div>
      </div>

      <AssetFacts asset={asset} />

      <div className="flex flex-wrap gap-1">
        {asset.tags.length ? (
          asset.tags.map(tag => <TagBadge key={tag} tag={tag} />)
        ) : (
          <span className="text-xs opacity-60">No tags</span>
        )}
      </div>

      <AssetDetailsEditor
        asset={asset}
        canContribute={canContribute}
        canDelete={canDelete}
        onSaveTags={actions.onSaveTags}
        onSaveDetails={actions.onSaveDetails}
        onRename={actions.onRename}
        onMoveFolder={actions.onMoveFolder}
        folders={folders}
        // A page is never a project view, so the folder axis always applies.
        showFolderControls
        moving={actions.movingId === asset.id}
      />

      <SupportingFilesPanel
        asset={asset}
        canContribute={canContribute}
        canDelete={canDelete}
        onAssetChanged={actions.replaceAsset}
        onRequestConfirm={actions.requestConfirm}
        // Documents are a headline feature of this page, not a disclosure a
        // visitor has to find.
        defaultExpanded
      />

      <div className="flex flex-wrap gap-3">
        <FileDownloadLink
          className="rounded-md bg-accent px-3 py-2 text-sm"
          rel={asset.url}
          filename={asset.filename}
        >
          Download
        </FileDownloadLink>
        {/* The same predicate the card menu (`AssetCard`) uses: `storage_path`
            is filled in by a scan or an upload but is absent on mount/reference
            rows, whose file is not the library's own copy, so a reference-row
            `.zip` gets no action rather than a wrong path. */}
        {extOf(asset.filename) === "zip" && asset.storage_path && canContribute && (
          <ArchiveExtractAction
            canContribute={canContribute}
            path={asset.storage_path}
            label={asset.filename}
            variant="detail"
            onExtracted={result => {
              void refreshExtracted([result]);
            }}
          />
        )}
        {/* The page is not a card, so it needs its own door to the delete
            dialog. It routes through the same hook method the card menu calls,
            which is what keeps the target set (and the capability) identical. */}
        {canDelete && (
          <button
            type="button"
            className="rounded-md border border-red-400/70 px-3 py-2 text-sm text-red-700 dark:text-red-300"
            onClick={() => actions.removeAsset(asset)}
          >
            Delete…
          </button>
        )}
      </div>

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
