// One spelling of "has a usable thumbnail", and the one placeholder a screen
// shows when it does not. The predicate has two halves answering two different
// questions. The ROW half is whether the API sent a thumb at all: `thumb_url`
// is null until a thumbnail exists, and its `?v=` query carries the version -
// `thumb_version` itself is never on the wire. The DISK half is whether the
// served bytes actually load, which only the browser's `error` event can
// answer: a library copied without its `thumbs/` directory still has
// `thumb_url` rows, so the row half alone would keep painting a broken glyph.
import { useState, type ReactElement, type ReactNode } from "react";
import { ImageOff } from "lucide-react";

/** What a screen says when the row has no thumbnail, or its file is gone. */
export const PREVIEW_THUMB_MISSING = "No thumbnail yet";
/** What a screen says for a model whose thumbnail cannot be shown. */
export const PREVIEW_MISSING = "No preview yet";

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

type PlaceholderProps = {
  label: string;
  className?: string;
  /**
   * Sets `role="img"` and names the placeholder, for call sites where it
   * stands inside a link or replaces a picture that named one. Omitted where
   * the placeholder is decorative (a picker row whose own text names it).
   */
  ariaLabel?: string;
};

/**
 * The one chip every missing preview uses: a centred lucide `ImageOff` and a
 * one-line sentence. It carries no `opacity-*` modifier on purpose: measured on
 * `bg-panel-soft`, `text-muted` alone is AA (4.71 light / 7.22 dark / 10.62
 * purple) while 60 % opacity drops to 2.30 / 3.34 / 4.36 and fails. It has no
 * focusable descendant - the card that holds it is already one tab stop. It
 * never owns the layout box: the caller passes the size classes, so the grid's
 * fixed cell never moves.
 */
export function PreviewPlaceholder({
  label,
  className = "",
  ariaLabel,
}: PlaceholderProps): ReactElement {
  const naming: { role?: "img"; "aria-label"?: string } = ariaLabel
    ? { role: "img", "aria-label": ariaLabel }
    : {};
  return (
    <div
      className={`flex flex-col items-center justify-center gap-1 overflow-hidden bg-panel-strong text-xs text-muted ${className}`}
      {...naming}
    >
      <ImageOff className="h-5 w-5 shrink-0" aria-hidden="true" />
      <span className="px-1 text-center">{label}</span>
    </div>
  );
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
