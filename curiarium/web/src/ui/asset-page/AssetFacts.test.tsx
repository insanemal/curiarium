// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import type { Asset } from "../../lib/api/assets";
import type { Folder } from "../../lib/api/folders";
import { formatMissingSince } from "../asset-grid/assetGridMeta";
import AssetFacts from "./AssetFacts";

/** The folder list the page already fetched: the Folder row and the trail share
 *  it, so the row costs no request of its own. */
const FOLDERS: Folder[] = [{ id: "f1", name: "Brackets", tags: [] }];

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "a1",
    name: "Calibration cube",
    filename: "calibration-cube.stl",
    mime: "model/stl",
    size: 2048,
    tags: ["calibration"],
    url: "/file/a1/calibration-cube.stl",
    creator: "Ada",
    notes: "Print at 0.2 mm.",
    created_by: "ada",
    created_via: "upload",
    // A scanned/uploaded row owns its bytes; a reference row has no path, and
    // `Path` would then be a third `Not set` that has nothing to do with the
    // provenance claim below.
    storage_path: "calibration-cube.stl",
    supporting_file_count: 3,
    ...overrides,
  };
}

afterEach(cleanup);

describe("AssetFacts", () => {
  it("keeps every fact it renders in the parsed half of the inspector", () => {
    const { container } = render(<AssetFacts asset={makeAsset()} folders={FOLDERS} />);

    // No element may stand in both halves: "a person typed this" and "the app
    // read this" are exclusive claims, and an attribute-carrying row is the only
    // place either is made.
    for (const element of Array.from(container.querySelectorAll("*"))) {
      expect(
        element.hasAttribute("data-asset-fact") && element.hasAttribute("data-asset-parsed"),
      ).toBe(false);
    }

    const block = container.querySelector("[data-asset-parsed-block]");
    expect(block).toBeTruthy();
    const parsedRows = Array.from(container.querySelectorAll("[data-asset-parsed]"));
    // ONE home for every parsed row: a second block would be a second place the
    // provenance marker could be forgotten.
    expect(parsedRows.length).toBeGreaterThan(0);
    for (const row of parsedRows) {
      expect(block?.contains(row)).toBe(true);
    }

    // Every row this component renders, and exactly these: Filename, Kind,
    // Size, Folder, Path, Added via, Added by (Missing since only when missing).
    expect(
      Array.from(block!.querySelectorAll("[data-asset-parsed] dt")).map(
        term => term.textContent,
      ),
    ).toEqual(["Filename", "Kind", "Size", "Folder", "Path", "Added via", "Added by"]);

    // The human half is `AssetDetailsEditor`'s now: this component makes no
    // "a person typed this" claim at all, so the marker cannot be found here.
    expect(container.querySelector("[data-asset-fact]")).toBeNull();
  });

  it("names licence and source as project facts and links to the projects destination", () => {
    const { container } = render(<AssetFacts asset={makeAsset()} folders={FOLDERS} />);
    const block = container.querySelector("[data-asset-project-facts]") as HTMLElement | null;
    expect(block).toBeTruthy();
    const text = block?.textContent ?? "";
    expect(text).toMatch(/licence/i);
    expect(text).toMatch(/source/i);
    expect(text).toMatch(/projects/i);
    // The honest sentence: these are not columns on an asset, so the block says
    // where they DO live instead of rendering an empty row for each.
    expect(text).toContain("not on single files");

    const link = within(block as HTMLElement).getByRole("link", { name: "Browse projects" });
    expect(link.getAttribute("href")).toBe("/projects");

    // A sentence, never a fact list: no row of any kind stands in the block.
    expect(block?.querySelector("[data-asset-fact], [data-asset-parsed]")).toBeNull();
    expect(block?.querySelector("dl")).toBeNull();
    expect(text).not.toContain("undefined");
  });

  it("an auth-disabled row names no uploader and never says local", () => {
    // With auth off, `require_auth` returns None, so an uploaded asset is written
    // `created_by = NULL` while an OPERATION row gets `submitted_by = "local"`
    // from the audit context. The asset page reports the server's own column: a
    // missing uploader is `Not set`, and the client never guesses an identity of
    // its own.
    const { container } = render(
      <AssetFacts
        asset={makeAsset({ created_by: null, created_via: null })}
        folders={FOLDERS}
      />,
    );
    expect(container.textContent).not.toMatch(/local/i);
    // EXACTLY the two provenance rows: `Added by` and `Added via`. The designer
    // and the notes that used to say it too live in `AssetDetailsEditor` now, so
    // a third here would mean this component grew a human fact back.
    expect(screen.getAllByText("Not set")).toHaveLength(2);
    expect(container.textContent).not.toMatch(/undefined/);
  });

  it("reads a 3MF kind and both sizes from the extension, never the MIME type", () => {
    // AC-3: `application/octet-stream` is the API's fallback for a type it does
    // not recognise, and printing it in a fact row tells a reader nothing. The
    // rounded size is what a reader scans; the exact byte count is what a scan
    // reconciliation compares, and "5.2 MB" alone cannot tell 5,423,279 from
    // 5,199,999.
    const { container } = render(
      <AssetFacts
        asset={makeAsset({ filename: "part.3mf", mime: "application/octet-stream", size: 5423279 })}
        folders={FOLDERS}
      />,
    );

    const rows = (): HTMLElement[] =>
      Array.from(container.querySelectorAll<HTMLElement>("[data-asset-parsed]"));
    const rowFor = (label: string): HTMLElement => {
      const row = rows().find(entry => entry.querySelector("dt")?.textContent === label);
      if (!row) throw new Error(`no ${label} row`);
      return row;
    };

    expect(rowFor("Kind").textContent).toBe("Kind3MF model");
    expect(rowFor("Size").textContent).toContain("5.2 MB");
    expect(rowFor("Size").textContent).toContain("(5,423,279 bytes)");
    // The MIME never appears anywhere, in any row.
    expect(container.textContent).not.toContain("application/octet-stream");
  });

  it("names a kind it has no label for by its extension, never by its MIME", () => {
    // The fallback label is still a kind a person reads: `SKP file` says what the
    // file is, `application/octet-stream` says what the API failed to guess.
    const { container } = render(
      <AssetFacts
        asset={makeAsset({ filename: "widget.skp", mime: "application/octet-stream" })}
        folders={FOLDERS}
      />,
    );

    const kind = Array.from(container.querySelectorAll("[data-asset-parsed]")).find(
      row => row.querySelector("dt")?.textContent === "Kind",
    );
    expect(kind?.textContent).toBe("KindSKP file");
    expect(container.textContent).not.toContain("application/octet-stream");
  });

  it("states when the file went missing only when it has", () => {
    // Absence is the normal case: a row reading "not missing" on every healthy
    // asset would be noise, so the row does not exist at all.
    const healthy = render(<AssetFacts asset={makeAsset()} folders={FOLDERS} />);
    expect(within(healthy.container).queryByText("Missing since")).toBeNull();
    healthy.unmount();

    const missingSince = "2026-10-27T11:31:34+00:00";
    render(<AssetFacts asset={makeAsset({ missing_since: missingSince })} folders={FOLDERS} />);

    const label = screen.getByText("Missing since");
    const row = label.closest("[data-asset-parsed]");
    expect(row?.textContent).toContain(formatMissingSince(missingSince));
  });

  it("links the Folder row to the folder the row sits in", () => {
    render(<AssetFacts asset={makeAsset({ folder_id: "f1" })} folders={FOLDERS} />);

    const link = screen.getByRole("link", { name: "Brackets" });
    expect(link.getAttribute("href")).toBe("/library/folders/f1");
  });

  it("links a root-level row to Unfiled, the scope that names the root", () => {
    render(<AssetFacts asset={makeAsset({ folder_id: null })} folders={FOLDERS} />);

    const link = screen.getByRole("link", { name: "Unfiled" });
    expect(link.getAttribute("href")).toBe("/library/unfiled");
  });
});
