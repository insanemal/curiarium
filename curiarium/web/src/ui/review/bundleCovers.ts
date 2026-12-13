// The create-time half of a derived cover: a bundle with no image is still
// renderable from its own model, so the project it becomes gets a face. The
// render is the same client-side snapshot job the asset grid already runs
// (Mf-5915), queued and persisted through the same endpoint - the only new
// decision here is that it can be asked for before the project exists, because
// the asset the cover is rendered from is registered already.

import { extOf } from "../../lib/assetKinds";
import type { BundleDetectItem } from "../../lib/api/bundles";
import { uploadGeneratedThumbnail } from "../../lib/api/upload";
import { primeGrants } from "../../lib/fileGrants";
import { previewQueue } from "../../lib/previewQueue";
import { snapshotDataUrlToBlob } from "../../lib/snapshotDataUrl";
import { generateModelSnapshot, type SnapshotJob } from "../ModelViewer";

/** The DESIRED **DEVICE** long edge of a persisted cover. Not a CSS size: the
 *  value is handed to `generateModelSnapshot` as a logical size, and the renderer
 *  multiplies a logical size by `snapshotPixelRatio()` itself - `snapshotSize`
 *  only divides that product back down when it would overrun the ceiling. So at
 *  dpr 1 a cover is rendered at 1024 device px (up from 512), and at dpr 2 the
 *  clamp brings it back to 512 logical = 1024 device, i.e. bit-for-bit what it
 *  produced before this change.
 *
 *  1024 is the same ceiling as `SNAPSHOT_MAX_DEVICE_EDGE` and the server's
 *  `asset_service.THUMB_MAX_EDGE`, so a persisted cover no longer exceeds what
 *  the thumbnail pipeline would store. A 1024 PNG measures 43.5 KB against the
 *  14.9 KB of the old 512 render. */
export const COVER_SNAPSHOT_SIZE = 1024;

type PrimeModelCoverOptions = {
  /** Resolves an API-relative cover path into a browser-loadable, grant-signed
   *  URL. Required, not defaulted: this module must not learn the API base, and
   *  a silent identity default would fetch `/file/...` off the page origin and
   *  fail only in production. The render site's owner supplies `fileUrl`. */
  mediaUrl: (rel: string) => string;
  render?: SnapshotJob;
  save?: (id: string, blob: Blob) => Promise<unknown>;
};

/** The one row shape this module acts on: a model-preview cover whose asset is
 *  registered and whose thumbnail is not generated yet. */
function needsRender(row: BundleDetectItem): boolean {
  const cover = row.cover;
  return (
    cover.reason === "model-preview" &&
    Boolean(cover.asset_id) &&
    !cover.thumb_url &&
    Boolean(cover.url)
  );
}

/**
 * Renders and persists a cover for every row that only has a model preview,
 * returning how many were saved.
 *
 * Fire-and-forget by design: a cover must never block or fail a create, so each
 * row's failure is a warning and the next row still runs. Never throws.
 */
export async function primeModelCovers(
  rows: readonly BundleDetectItem[],
  options: PrimeModelCoverOptions,
): Promise<number> {
  const { mediaUrl, render = generateModelSnapshot, save = uploadGeneratedThumbnail } = options;
  let saved = 0;
  for (const row of rows) {
    if (!needsRender(row)) continue;
    // Read once and narrowed here, so the closure and the save below need no
    // non-null assertion: `needsRender` cannot narrow for the compiler. The two
    // paths are kept apart on purpose - `servedPath` is where the bytes are
    // fetched from, `storagePath` is what names the file's type.
    const { asset_id: assetId, url: servedPath, rel_path: storagePath } = row.cover;
    if (!assetId || !servedPath) continue;
    try {
      // The render fetches the model with a browser request, so the grant has to
      // be minted first, exactly as the grid's card preview does.
      await primeGrants([servedPath]);
      // Nobody cancels a create-time cover: an unmounted row has no owner left
      // to cancel it, and the queue's own job budget is the bound. The signal is
      // constructed anyway because `enqueue` requires one - deleting it would
      // break the queue's contract, not save a line.
      const controller = new AbortController();
      const image = await previewQueue.enqueue({
        signal: controller.signal,
        run: signal =>
          render(
            mediaUrl(servedPath),
            extOf(storagePath ?? ""),
            COVER_SNAPSHOT_SIZE,
            COVER_SNAPSHOT_SIZE,
            "light",
            signal,
          ),
      });
      // `null` means no result will ever arrive (budget spent, job dropped or
      // timed out): nothing to persist, and retrying would only burn the budget.
      if (image === null) continue;
      const blob = snapshotDataUrlToBlob(image);
      await save(assetId, blob);
      saved += 1;
    } catch (err) {
      console.warn(`Cover preview for ${row.key} could not be saved:`, err);
    }
  }
  return saved;
}
