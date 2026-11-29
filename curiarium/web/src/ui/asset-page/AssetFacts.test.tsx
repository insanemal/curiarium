// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import type { Asset } from "../../lib/api/assets";
import AssetFacts from "./AssetFacts";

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
    supporting_file_count: 3,
    ...overrides,
  };
}

afterEach(cleanup);

describe("AssetFacts", () => {
  it("separates human facts from app-parsed facts", () => {
    const { container } = render(<AssetFacts asset={makeAsset()} />);

    // No element may stand in both halves: "a person typed this" and "the app
    // read this" are exclusive claims, and an attribute-carrying row is the only
    // place either is made.
    for (const element of Array.from(container.querySelectorAll("*"))) {
      expect(
        element.hasAttribute("data-asset-fact") && element.hasAttribute("data-asset-parsed"),
      ).toBe(false);
    }

    const parsedRows = Array.from(container.querySelectorAll("[data-asset-parsed]"));
    expect(parsedRows.length).toBeGreaterThan(0);
    const holder = parsedRows[0].closest("[data-asset-parsed-block]");
    expect(holder).toBeTruthy();
    for (const row of parsedRows) {
      expect(holder?.contains(row)).toBe(true);
    }
    // ONE provenance line, inside the same container as every parsed row.
    expect(within(holder as HTMLElement).getAllByText("Parsed from the file").length).toBe(1);

    // The human half keeps the human facts and nothing the app could derive.
    const humanRows = Array.from(container.querySelectorAll("[data-asset-fact]"));
    const humanText = humanRows.map(row => row.textContent ?? "").join(" ");
    expect(humanText).toContain("Designer or source");
    expect(humanText).toContain("Notes");
    expect(humanText).not.toContain("model/stl");
  });

  it("names licence and source as project facts and links to the projects destination", () => {
    const { container } = render(<AssetFacts asset={makeAsset()} />);
    const block = container.querySelector("[data-asset-project-facts]") as HTMLElement | null;
    expect(block).toBeTruthy();
    const text = block?.textContent ?? "";
    expect(text).toMatch(/licence/i);
    expect(text).toMatch(/source/i);
    expect(text).toMatch(/on a project/i);
    expect(text).toMatch(/not on a file/i);

    const link = within(block as HTMLElement).getByRole("link", { name: "Projects" });
    expect(link.getAttribute("href")).toBe("/projects");

    // Honest absence: no invented value, no blank row standing in for one.
    expect(block?.querySelector("[data-asset-fact], [data-asset-parsed]")).toBeNull();
    expect(text).not.toContain("undefined");
    expect(text).not.toMatch(/licence:\s*$/i);
  });

  it("an unknown count is an en dash", () => {
    // A row written before the count existed has no number at all: rendering
    // `0` would claim there are no supporting files, which nobody knows.
    const asset = makeAsset({ supporting_file_count: undefined as unknown as number });
    render(<AssetFacts asset={asset} />);

    const row = screen.getByText("Supporting files").closest("[data-asset-parsed]");
    expect(row?.textContent).toContain("\u2013");
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.queryByText("undefined")).toBeNull();
  });

  it("an auth-disabled row names no uploader and never says local", () => {
    // With auth off, `require_auth` returns None, so an uploaded asset is written
    // `created_by = NULL` while an OPERATION row gets `submitted_by = "local"`
    // from the audit context. The asset page reports the server's own column: a
    // missing uploader is `Not recorded`, and the client never guesses an
    // identity of its own.
    const { container } = render(
      <AssetFacts asset={makeAsset({ created_by: null, created_via: null })} />,
    );
    expect(container.textContent).not.toMatch(/local/i);
    expect(screen.getAllByText("Not recorded").length).toBeGreaterThanOrEqual(2);
    expect(container.textContent).not.toMatch(/undefined/);
  });
});
