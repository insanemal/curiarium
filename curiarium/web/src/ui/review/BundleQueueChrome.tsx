// The queue's two pieces of chrome that are not the list and not the panel: the
// row's cover cell and the duplicate-archive notice.
//
// Both are module-level and take no host callbacks on purpose: a parent
// re-render must not remount either of them, because a remount would start the
// cover's snapshot job over or collapse the operator's expanded list.

import React from "react";

import { type BundleCover, type BundleReport } from "../../lib/api/bundles";
import { fileUrl } from "../../lib/api/mediaUrls";
import { extOf } from "../../lib/assetKinds";
import { copyText } from "../../lib/clipboard";
import { formatBytes } from "../../lib/format";
import type { ResolvedTheme } from "../../lib/settings";
import { notifyError, notifyInfo } from "../../lib/toast";
import { useFileGrants } from "../../lib/useFileGrants";
import ErrorBoundary from "../ErrorBoundary";
import { ModelSnapshot } from "../ModelViewer";
import { PreviewThumb } from "../PreviewThumb";
import { countLabel } from "./bundleRows";
import {
  duplicateGroupCount,
  duplicateGroupLine,
  duplicateReclaimableBytes,
  duplicateReportText,
  duplicateSummaryLine,
  showsDuplicateReport,
} from "./duplicateArchives";
import { formatReviewCount } from "./useReviewCounts";

const SECONDARY_BUTTON =
  "text-xs px-2.5 py-1.5 rounded-md border border-panel-strong disabled:opacity-60";

/**
 * The row's face: a served thumbnail when one exists, otherwise the bundle's own
 * model rendered into one, otherwise nothing at all.
 */
export function CoverThumb({
  cover,
  theme,
}: {
  cover: BundleCover;
  theme: ResolvedTheme;
}): React.ReactElement {
  // The `<img>`/snapshot re-reads the grant cache on every render, so the cache
  // has to stay warm while the row is mounted (`preview.tsx`'s idiom, where the
  // same hook gates the modal's own preview). The result gates the image: the
  // first request must never be unsigned.
  const ready = useFileGrants([cover.url, cover.thumb_url]);
  // A thumbnail saved after mount (the renderer's callback) replaces the served
  // one without a refetch of the report.
  const [thumb, setThumb] = React.useState<string | null>(null);
  // The empty shell, never `null`: the row is a six-track grid, and a null child
  // reserves no track at all, so a skipped cell would shift every cell after it
  // one track left. This holds the cell from the first paint too - `useFileGrants`
  // answers false on a cold cache while the grant is minted.
  if (!ready) return <span className="review-thumb" aria-hidden="true" />;
  const path = thumb ?? cover.thumb_url;
  if (path) {
    return (
      <span className="review-thumb" aria-hidden="true">
        <PreviewThumb
          src={fileUrl(path)}
          alt=""
          loading="lazy"
          decoding="async"
          className="review-thumb-img"
          fallback={null}
        />
      </span>
    );
  }
  if (cover.reason === "model-preview" && cover.asset_id && cover.url) {
    return (
      <span className="review-thumb" aria-hidden="true">
        <ErrorBoundary compact>
          <React.Suspense fallback={null}>
            <ModelSnapshot
              url={fileUrl(cover.url)}
              ext={extOf(cover.rel_path ?? "")}
              assetId={cover.asset_id}
              theme={theme}
              // A 2.5rem cell has no room for "Preview budget reached", and the
              // status is not what the operator is looking at: the face is.
              showStatus={false}
              onThumbnailSaved={saved => setThumb(saved.thumb_url ?? null)}
            />
          </React.Suspense>
        </ErrorBoundary>
      </span>
    );
  }
  // No cover is a real answer (`reason === "none"`), not a broken image: the
  // empty square keeps the cell, and with it the six-track grid, reserved.
  return <span className="review-thumb" aria-hidden="true" />;
}

/** Why the group list can be short even though it is never capped by `limit`. */
const TRUNCATED_DUPLICATES =
  "The scan stopped at the report limit, so this list is a lower bound: some duplicate groups may be missing.";

/** The meta line's link: the groups and their reclaimable size, in the report's
 *  own two numbers. `–` stands where the report cannot prove one. */
export function duplicatesLinkLabel(report: BundleReport): string {
  const groups = duplicateGroupCount(report);
  const bytes = duplicateReclaimableBytes(report);
  const groupsText =
    groups === null
      ? `${formatReviewCount(null)} duplicate groups`
      : countLabel(groups, "duplicate group", "duplicate groups");
  const bytesText = bytes === null ? formatReviewCount(null) : formatBytes(bytes);
  return `${groupsText} (${bytesText})`;
}

/**
 * The duplicate-archive notice's BODY: what the walk found on disk, and its
 * report text to carry out of the app. It renders only while the meta line's
 * link has it open, so the queue is not a stack of full-width cards.
 */
export function DuplicateArchivesPanel({
  report,
  open,
}: {
  report: BundleReport;
  open: boolean;
}): React.ReactElement | null {
  if (!open || !showsDuplicateReport(report)) return null;

  const groups = report.duplicates ?? [];
  const count = duplicateGroupCount(report);
  const bytes = duplicateReclaimableBytes(report);
  const text = duplicateReportText(report);

  // The server's string, not one rebuilt from the groups: two formatters drift.
  // It arrives as an argument rather than being closed over so the only call
  // site is the button that proves the text exists.
  const copyReport = async (reportText: string) => {
    try {
      await copyText(reportText);
      notifyInfo("Copied the duplicate report to the clipboard");
    } catch {
      notifyError("Could not copy the duplicate report to the clipboard");
    }
  };

  return (
    <div className="review-panel" data-duplicate-report="">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-medium">{duplicateSummaryLine(count, bytes)}</span>
        {/* Only offered when the server sent text: a copy that copies nothing
            would only toast a lie. */}
        {text !== null && (
          <button type="button" className={SECONDARY_BUTTON} onClick={() => void copyReport(text)}>
            Copy report
          </button>
        )}
      </div>
      {report.truncated && <p className="review-notice">{TRUNCATED_DUPLICATES}</p>}
      {groups.length > 0 && (
        <ul className="flex flex-col gap-1 text-[11px]">
          {groups.map(group => (
            <li key={group.sha256}>
              <span className="flex flex-col gap-0.5">
                <span>{duplicateGroupLine(group)}</span>
                {group.paths.map(path => (
                  <span key={path} className="font-mono break-all">
                    {path}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
      )}
      {/* The notice's whole point: it is a reading aid. Nothing here touches
          the files, so it says so, and names the only next step there is. */}
      <p className="text-[11px] opacity-70">
        Report only — nothing here deletes files. Copy the report and act outside the app.
      </p>
    </div>
  );
}
