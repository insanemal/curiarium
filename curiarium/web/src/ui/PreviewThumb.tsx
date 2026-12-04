// One spelling of "has a usable thumbnail". The predicate has two halves
// answering two different questions. The ROW half is whether the API sent a
// thumb at all: `thumb_url` is null until a thumbnail exists, and its `?v=`
// query carries the version - `thumb_version` itself is never on the wire. The
// DISK half is whether the served bytes actually load, which only the browser's
// `error` event can answer: a library copied without its `thumbs/` directory
// still has `thumb_url` rows, so the row half alone would keep painting a broken
// glyph.
//
// The PLACEHOLDER is no longer here: it is `primitives/TypeTile` fed by
// `previewTile()` in `asset-grid/assetGridMeta.ts`, which is the one decision
// about what a missing preview says. All three of the strings this file used to
// export or render retired into that one sentence, so there is no fourth
// spelling, no alias and no wrapper left behind.
import { useState, type ReactElement, type ReactNode } from "react";

/**
 * True when `src` is a thumbnail this browser can show: the row has one, and
 * this mount has not already watched it fail. Comparing the failed `src`
 * string (rather than a boolean) means a `?v=` bump re-arms the image and a
 * remount starts clean, while a silent grant re-mint - which does not repaint
 * the `<img>` - cannot re-arm it into a request loop.
 */
export function thumbIsUsable(
  src: string | null | undefined,
  failedSrc: string | null,
): boolean {
  return Boolean(src) && failedSrc !== src;
}

type PreviewThumbProps = {
  /** The signed thumbnail URL, or a null/empty one when the row has no thumb. */
  src: string | null | undefined;
  alt: string;
  className?: string;
  loading?: "eager" | "lazy";
  decoding?: "async" | "sync" | "auto";
  /** Painted in the same box when `src` is missing or fails to load. */
  fallback: ReactNode;
};

/**
 * A thumbnail `<img>` that replaces itself, in place, when its bytes fail to
 * load. It renders NO wrapper element: the caller's box (grid cell, asset-page
 * frame, gallery tile) already exists and the `<img>` or the fallback fills it.
 * An empty `alt` is decorative, so the image is hidden from assistive tech.
 */
export function PreviewThumb({
  src,
  alt,
  className,
  loading,
  decoding,
  fallback,
}: PreviewThumbProps): ReactElement {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const shown = thumbIsUsable(src, failedSrc) ? src : null;
  if (!shown) return <>{fallback}</>;
  return (
    <img
      src={shown}
      alt={alt}
      aria-hidden={alt ? undefined : true}
      className={className}
      loading={loading}
      decoding={decoding}
      onError={() => setFailedSrc(shown)}
    />
  );
}
