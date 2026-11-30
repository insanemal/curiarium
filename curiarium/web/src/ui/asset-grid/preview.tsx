import React from "react";
import { type Asset, type PreparedPrint, fileUrl } from "../../lib/api";
import { isImageAsset } from "../../lib/assetKinds";
import type { PreviewSettings, ResolvedTheme } from "../../lib/settings";
import ErrorBoundary from "../ErrorBoundary";
import LightBurnPreview from "../LightBurnPreview";
import {
  PREVIEW_MISSING,
  PREVIEW_THUMB_MISSING,
  PreviewPlaceholder,
  PreviewThumb,
} from "../PreviewThumb";
import {
  LIGHTBURN_EXTS,
  MODEL_EXTS,
  extOf,
  type PreviewVariant,
} from "./assetGridMeta";

/**
 * The shared preview renderer: one pure dispatcher from "an asset plus a
 * variant" to the element that shows it, used by BOTH the grid card (`card`)
 * and the asset page (`modal` scale). It mounts no dialog of its own - the
 * detail dialog moved to `ui/asset-page/AssetPage.tsx` (ADR 0013) - so its only
 * job is the tree it returns. Every caller that mounts that tree holds
 * `useFileGrants` over the same rels, because a render function cannot call a
 * hook: the keeper belongs to the component that owns the mount.
 */

// Three.js is the single largest dependency in the app and only 3D assets need
// it, so the viewer and the snapshot renderer are fetched on demand. Both live
// in `../ModelViewer`; the named export is adapted to `lazy`'s default-export
// contract.
const ModelViewer = React.lazy(() => import("../ModelViewer"));
const ModelSnapshot = React.lazy(() =>
  import("../ModelViewer").then((module) => ({ default: module.ModelSnapshot })),
);

// A failed `ModelViewer-*.js` chunk must replace only this preview cell, not
// the whole library view or asset page, which the `<main>`-level boundary
// would do.

/** Visible stand-in while a lazily loaded 3D chunk is on the wire. */
export function PreviewLoading({ label = "Loading 3D preview…" }: { label?: string }) {
  return <div className="flex h-full w-full items-center justify-center text-xs text-muted">{label}</div>;
}

function formatPreparedDuration(totalSeconds?: number | null) {
  if (!totalSeconds || totalSeconds < 1) return null;
  const roundedMinutes = Math.max(1, Math.round(totalSeconds / 60));
  const days = Math.floor(roundedMinutes / 1440);
  const hours = Math.floor((roundedMinutes % 1440) / 60);
  const minutes = roundedMinutes % 60;
  return [
    days ? `${days}d` : "",
    hours ? `${hours}h` : "",
    minutes ? `${minutes}m` : "",
  ].filter(Boolean).join(" ");
}

/** Mirrors the backend's literal marker for an undetected slicer. */
const UNKNOWN_SLICER = "unknown";

function nonEmptyString(value?: string | null) {
  if (typeof value !== "string") return null;
  return value.trim() || null;
}

function preparedTitle(prepared: PreparedPrint) {
  const printer = nonEmptyString(prepared.printer);
  return printer ? `Prepared for ${printer}` : "Prepared print";
}

function preparedSlicer(prepared: PreparedPrint) {
  const slicer = nonEmptyString(prepared.slicer);
  if (!slicer || slicer === UNKNOWN_SLICER) return "Unknown slicer";
  return slicer;
}

function preparedMaterial(prepared: PreparedPrint) {
  return nonEmptyString(prepared.material) ?? "Unknown material";
}

function preparedNozzle(prepared: PreparedPrint) {
  const nozzle = prepared.nozzle_mm;
  if (typeof nozzle !== "number" || !Number.isFinite(nozzle)) return "Unknown nozzle";
  return `${nozzle} mm`;
}

function preparedTime(prepared: PreparedPrint) {
  return formatPreparedDuration(prepared.estimated_seconds) ?? "Unknown time";
}

export function PreparedPrintSummary({
  prepared,
  onClear,
  clearing = false,
}: {
  prepared: PreparedPrint;
  onClear?: () => void;
  clearing?: boolean;
}) {
  // Fixed four-slot layout: missing facts render as placeholders so the line
  // never reflows when a payload is partially populated.
  const facts = [
    preparedSlicer(prepared),
    preparedMaterial(prepared),
    preparedNozzle(prepared),
    preparedTime(prepared),
  ];
  return (
    <div className="flex items-start justify-between gap-2 rounded-md border border-accent-soft bg-accent-soft px-2.5 py-2 text-xs text-foreground">
      <span>
        <span className="font-semibold">{preparedTitle(prepared)}</span>
        <span> · {facts.join(" · ")}</span>
      </span>
      {onClear && (
        <button type="button" className="shrink-0 underline-offset-2 hover:underline disabled:opacity-60" onClick={onClear} disabled={clearing}>
          {clearing ? "Clearing..." : "Clear"}
        </button>
      )}
    </div>
  );
}

export function renderPreviewContent(
  asset: Asset,
  variant: PreviewVariant,
  theme: ResolvedTheme,
  previewMode: PreviewSettings["mode"] = "automatic",
  onThumbnailSaved?: (asset: Asset) => void
) {
  const ext = extOf(asset.filename);
  const assetUrl = fileUrl(asset.url);
  const thumbUrl = asset.thumb_url ? fileUrl(asset.thumb_url) : null;
  const imgClass =
    variant === "card"
      ? "w-full h-full object-cover"
      : "w-full h-full object-contain bg-panel-strong";
  const is3d = MODEL_EXTS.has(ext);
  const isLightBurn = LIGHTBURN_EXTS.has(ext);

  if (variant === "card") {
    if (thumbUrl) {
      return (
        <PreviewThumb
          src={thumbUrl}
          alt={asset.filename}
          loading="lazy"
          decoding="async"
          className={imgClass}
          fallback={
            <PreviewPlaceholder
              className="h-full w-full"
              label={is3d ? PREVIEW_MISSING : PREVIEW_THUMB_MISSING}
            />
          }
        />
      );
    }
    if (ext === "svg") {
      return <img src={assetUrl} alt={asset.filename} loading="lazy" decoding="async" className={imgClass} />;
    }
    if (is3d) {
      if (previewMode === "disabled") {
        return <div className="flex h-full w-full items-center justify-center text-xs text-muted">Preview generation disabled</div>;
      }
      // Keyed per asset: switching to another asset clears a previous asset's failure.
      return (
        <ErrorBoundary compact key={asset.id}>
          <React.Suspense fallback={<PreviewLoading />}>
            <ModelSnapshot
              url={assetUrl}
              ext={ext}
              assetId={asset.id}
              theme={theme}
              mode={previewMode}
              onThumbnailSaved={onThumbnailSaved}
            />
          </React.Suspense>
        </ErrorBoundary>
      );
    }
    if (isLightBurn) {
      return (
        <LightBurnPreview
          url={assetUrl}
          assetId={asset.id}
          filename={asset.filename}
          imgClass={imgClass}
          size={asset.size}
          variant="card"
          mode={previewMode}
        />
      );
    }
    if (isImageAsset(asset)) {
      return <PreviewPlaceholder className="h-full w-full" label={PREVIEW_THUMB_MISSING} />;
    }
    return (
      <div className="flex items-center justify-center w-full h-full text-sm opacity-60">
        No preview
      </div>
    );
  }

  if (is3d) {
    // Keyed per asset: switching to another asset clears a previous asset's failure.
    return (
      <ErrorBoundary compact key={asset.id}>
        <React.Suspense fallback={<PreviewLoading />}>
          <ModelViewer key={`${variant}-${asset.id}`} url={assetUrl} ext={ext} assetId={asset.id} theme={theme} />
        </React.Suspense>
      </ErrorBoundary>
    );
  }
  if (thumbUrl) {
    return (
      <PreviewThumb
        src={thumbUrl}
        alt={asset.filename}
        decoding="async"
        className={imgClass}
        fallback={<PreviewPlaceholder className="h-full w-full" label={PREVIEW_THUMB_MISSING} />}
      />
    );
  }
  if (ext === "svg") {
    return <img src={assetUrl} alt={asset.filename} decoding="async" className={imgClass} />;
  }
  if (isLightBurn) {
    return (
      <LightBurnPreview
        url={assetUrl}
        assetId={asset.id}
        filename={asset.filename}
        imgClass={imgClass}
        size={asset.size}
        variant="modal"
      />
    );
  }
  return (
    <div className="flex items-center justify-center w-full h-full text-sm opacity-60">
      Preview unavailable
    </div>
  );
}
