// @vitest-environment jsdom
import { useState, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { AssetFile } from "../../lib/api";
import { PDF_INLINE_MAX_BYTES } from "../../lib/documentPreview";
import ConfirmDialog from "../ConfirmDialog";
import AssetFilePreview from "./AssetFilePreview";

vi.mock("../../lib/api", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api")>()),
  // Mirrors production's `?inline=1`: the URL the component asks for is part of
  // the claim under test, so the mock must not flatten it away.
  assetFilePreviewUrl: vi.fn((rel: string) => `${rel}${rel.includes("?") ? "&" : "?"}inline=1`),
}));

afterEach(() => {
  cleanup();
  // Restores the transport the setup file installed, not the browser's: the
  // network guard is what `stubGlobal` found when this file first shadowed it.
  vi.unstubAllGlobals();
});

/** The shape `mintFileGrants` reads out of `POST /file-grants`. */
function grantsAnswer(): Response {
  return {
    ok: true,
    status: 200,
    json: async () => ({ grants: [] }),
    text: async () => "",
  } as unknown as Response;
}

beforeEach(() => {
  // The one network touch this file has is the grant mint a preview's render
  // queues: `flushPending` POSTs `/file-grants` and swallows the failure, so an
  // unstubbed run reached the host's API (4 requests) and looked exactly like
  // "no grant". Answering "no grants" is the honest default - every URL here is
  // a plain one - and the test that asserts the inline read installs its own
  // stub on top of this one. Anything else is refused rather than answered, so
  // a read this file did not intend stays loud instead of hiding in the stub.
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown) => {
      if (String(input).endsWith("/file-grants")) return grantsAnswer();
      throw new Error(
        `AssetFilePreview.test.tsx answers only /file-grants; it was asked for ${String(input)}`,
      );
    }),
  );
});

// `.stl` under `application/octet-stream` has no preview kind, so the body never
// fetches and the dialog is a stable target for the Escape assertions.
const FILE: AssetFile = {
  id: "sf1",
  filename: "model.stl",
  mime: "application/octet-stream",
  size: 2048,
  position: 0,
  url: "/asset/a1/files/sf1",
};

/**
 * A sibling surface that consumes one Escape, standing in for the shell's
 * disclosure: the claim under test is the PREVIEW's Escape ownership, so the
 * harness owns its own control instead of importing a header that no longer
 * exists (the shell's `...` disclosure went away with `WorkspaceHeader`).
 */
function Host(): ReactElement {
  const [open, setOpen] = useState(true);
  const [menuOpen, setMenuOpen] = useState(true);
  return (
    <>
      <header className="status-bar">
        <button
          type="button"
          aria-expanded={menuOpen}
          aria-controls="harness-menu"
          onClick={() => setMenuOpen(true)}
        >
          More destinations
        </button>
        {menuOpen && (
          <div
            id="harness-menu"
            onKeyDown={event => {
              if (event.key !== "Escape") return;
              event.preventDefault();
              setMenuOpen(false);
            }}
          >
            <button type="button">Review</button>
          </div>
        )}
      </header>
      {open && <AssetFilePreview assetId="a1" file={FILE} onClose={() => setOpen(false)} />}
    </>
  );
}

const PREVIEW_UNAVAILABLE = "Preview is not available for this file type.";

function Stacked({
  onCancel,
  onConfirm,
}: {
  onCancel: () => void;
  onConfirm: () => void;
}): ReactElement {
  const [open, setOpen] = useState(true);
  return (
    <>
      {open && <AssetFilePreview assetId="a1" file={FILE} onClose={() => setOpen(false)} />}
      <ConfirmDialog
        title="Remove instructions.pdf from this model?"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    </>
  );
}

/**
 * A PDF one byte over the inline cap. The browser's viewer is the renderer, so
 * over the cap the modal must not hand it the bytes at all - a tab that stalls
 * rasterising a 32 MiB manual is worse than a download.
 */
const OVERSIZE_PDF: AssetFile = {
  id: "sf2",
  filename: "manual.pdf",
  mime: "application/pdf",
  size: PDF_INLINE_MAX_BYTES + 1,
  position: 0,
  url: "/asset/a1/files/sf2",
};

describe("AssetFilePreview inline caps", () => {
  it("a PDF over the inline cap offers the download", async () => {
    const { container } = render(
      <AssetFilePreview assetId="a1" file={OVERSIZE_PDF} onClose={vi.fn()} />,
    );

    // Wait for the grant gate to settle first: before it does the body is the
    // placeholder, and "no iframe yet" would prove nothing.
    await waitFor(() => expect(screen.queryByText("Preparing preview...")).toBeNull());

    // No iframe at all: the cap decides BEFORE a URL is handed to the viewer.
    expect(container.querySelector("iframe")).toBeNull();

    // The replacement is a named link, not "click here": out of context it has
    // to say which file, how big and what type.
    const link = screen.getByRole("link", { name: /manual\.pdf/ });
    expect(link.textContent).toBe("manual.pdf (32.0 MB, PDF)");
  });
});

describe("AssetFilePreview Escape ownership", () => {
  it("one Escape closes only the innermost surface", async () => {
    render(<Host />);
    await screen.findByText("Preview is not available for this file type.");
    expect(screen.getByRole("dialog")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "More destinations" }));
    const reviewButton = screen.getByRole("button", { name: "Review" });

    // The disclosure consumes this Escape, so the preview underneath must stay.
    fireEvent.keyDown(reviewButton, { key: "Escape" });
    expect(screen.queryByRole("button", { name: "Review" })).toBeNull();
    expect(screen.getByRole("dialog")).toBeTruthy();

    // Nothing in the tree claims the second one, so it reaches the document.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps the preview open when a sibling ConfirmDialog consumes Escape", async () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    render(<Stacked onCancel={onCancel} onConfirm={onConfirm} />);
    await screen.findByText(PREVIEW_UNAVAILABLE);

    // Two dialogs are mounted, so target the confirmation by its accessible name.
    fireEvent.keyDown(
      screen.getByRole("dialog", { name: "Remove instructions.pdf from this model?" }),
      { key: "Escape" },
    );

    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    // The dialog claimed the key, so the preview underneath must stay.
    expect(screen.getByText(PREVIEW_UNAVAILABLE)).toBeTruthy();

    // Nothing in the tree claims the second one, so it reaches the document.
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(screen.queryByText(PREVIEW_UNAVAILABLE)).toBeNull();
  });
});

/**
 * A supporting file the `/file/` route would refuse to frame. The modal reads
 * it through `/asset/{id}/files/{file_id}` instead, whose policy is the
 * permissive one: markup is served `text/plain` and inline. That asymmetry with
 * `/file/` is the whole reason the two routes exist.
 */
const HTML_FILE: AssetFile = {
  id: "sf3",
  filename: "readme.html",
  mime: "text/html",
  size: 512,
  position: 0,
  url: "/asset/a1/files/sf3",
};

describe("AssetFilePreview supporting-file policy", () => {
  it("previews a text/html supporting file as plain text through ?inline=1", async () => {
    const fetchMock = vi.fn(async (input: unknown) => {
      const url = String(input);
      if (url.endsWith("/file-grants")) {
        return { ok: true, status: 200, json: async () => ({ grants: [] }), text: async () => "" };
      }
      return {
        ok: true,
        status: 206,
        json: async () => ({}),
        text: async () => "<h1>Hi</h1>",
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<AssetFilePreview assetId="a1" file={HTML_FILE} onClose={vi.fn()} />);

    // The stored markup arrives as TEXT and is rendered as text: no parser, no
    // element, so nothing in it can execute.
    const body = await screen.findByText("<h1>Hi</h1>");
    expect(body.tagName).toBe("PRE");
    expect(screen.queryByText(PREVIEW_UNAVAILABLE)).toBeNull();

    // And the request that fetched it asked for the inline variant, which is what
    // makes the server answer `Content-Disposition: inline` for the `<pre>`.
    const urls = fetchMock.mock.calls.map(call => String(call[0]));
    expect(urls).toContain(`${HTML_FILE.url}?inline=1`);
  });
});
