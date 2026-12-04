import type { ReactElement } from "react";

import type { Asset } from "../../lib/api/assets";
import { assetFilePreviewUrl } from "../../lib/api/mediaUrls";
import {
  documentPreviewLabel,
  documentPreviewState,
  documentServesInline,
} from "../../lib/documentPreview";
import type { ResolvedTheme } from "../../lib/settings";
import FileDownloadLink from "../FileDownloadLink";
import { renderPreviewContent } from "../asset-grid/preview";

export type PdfProbeStatus = "idle" | "checking" | "available" | "unavailable";

export type AssetPreviewPaneProps = {
  asset: Asset;
  theme: ResolvedTheme;
  /** The page's one grant mint has answered: nothing signed renders unsigned. */
  grantsReady: boolean;
  pdfProbe: PdfProbeStatus;
  textBody: string | null;
  textError: string | null;
};

/**
 * The page's preview well: every state a row's bytes can be in, in one branching
 * function.
 *
 * The page used to own this tree inline, between its hooks and its metadata
 * blocks; it lives here now so the page's returned tree is two children (the
 * preview column and the inspector) and so the branch comments sit beside the
 * branch they explain. It owns no state and fetches nothing: `AssetPage` runs
 * the grant mint, the text read and the PDF probe, and hands the answers in.
 */
export default function AssetPreviewPane({
  asset,
  theme,
  grantsReady,
  pdfProbe,
  textBody,
  textError,
}: AssetPreviewPaneProps): ReactElement {
  // Pure, and called once per render: the branch tree below reads it four times.
  const document = documentPreviewState(asset);

  /**
   * A nested ternary would hide the PDF path's four states (too large, probe
   * pending, unavailable, framed); the chain was already at the limit of what a
   * reader can hold, so it stays a branching function.
   */
  function renderBody(previewed: Asset): ReactElement {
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
            <p role="alert" className="text-sm text-danger">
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
      // Geometry lives in `index.css`'s `.preview-frame > iframe`, never here.
      <iframe src={assetFilePreviewUrl(previewed.url)} title={previewed.filename} />
    );
  }

  return <div className="preview-frame">{renderBody(asset)}</div>;
}
