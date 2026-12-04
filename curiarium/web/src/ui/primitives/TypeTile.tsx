import type { ReactElement } from "react";
import type { LucideIcon } from "lucide-react";

import { cn } from "./cn";

type Props = {
  /** The file extension, shown as a mono chip. `null` when there is not one. */
  ext: string | null;
  icon: LucideIcon;
  /**
   * The one sentence: why this tile is here instead of a picture. It comes from
   * `previewTile()` in `ui/asset-grid/assetGridMeta.ts`, because a primitive must
   * not import from a feature folder.
   */
  line: string;
  className?: string;
  /**
   * Sets `role="img"` and names the tile, for call sites where it stands inside
   * a link or replaces a picture that named one. Omitted where the tile is
   * decorative (a row whose own text names it).
   */
  ariaLabel?: string;
};

/**
 * The ONE placeholder for "there is no preview here". It replaces the two
 * constants this lane retired (`PREVIEW_MISSING`, `PREVIEW_THUMB_MISSING`) and
 * `preview.tsx`'s third spelling, because those three strings answered one
 * question with three different amounts of truth. They are not quoted here on
 * purpose: a comment that spells a retired string makes every later `git grep`
 * for it lie.
 *
 * Two measured contract clauses, carried over verbatim from the chip it
 * replaces, because they are measurements and not taste:
 *
 * 1. It NEVER owns the layout box. The caller passes `h-full w-full`, so the
 *    grid's fixed cell never moves when a preview appears or disappears.
 * 2. It carries NO `opacity-*` modifier. `text-muted` alone measures 4.71 light /
 *    7.22 dark / 10.62 purple on `bg-panel-soft`; at 60 % opacity that drops to
 *    2.30 / 3.34 / 4.36 and fails AA.
 */
export default function TypeTile({ ext, icon: Icon, line, className, ariaLabel }: Props): ReactElement {
  const naming: { role?: "img"; "aria-label"?: string } = ariaLabel
    ? { role: "img", "aria-label": ariaLabel }
    : {};

  return (
    <div className={cn("typetile", className)} {...naming}>
      <Icon aria-hidden="true" />
      {ext ? <span className="ext">{ext.toUpperCase()}</span> : null}
      <span className="why">{line}</span>
    </div>
  );
}
