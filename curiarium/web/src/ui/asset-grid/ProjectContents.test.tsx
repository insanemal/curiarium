// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

import type { Asset } from "../../lib/api";
import { classifyMemberRole } from "../../lib/assetKinds";
import ProjectContents from "./ProjectContents";

let assetCounter = 0;

function makeAsset(filename: string, storagePath: string | null = null): Asset {
  assetCounter += 1;
  const id = `asset-${assetCounter}`;
  return {
    id,
    name: filename,
    filename,
    mime: "application/octet-stream",
    size: 1024,
    tags: [],
    url: `/api/assets/${id}/file`,
    thumb_url: `/api/assets/${id}/thumb`,
    supporting_file_count: 0,
    storage_path: storagePath,
  };
}

function renderCard(item: Asset): ReactNode {
  return <div data-asset-id={item.id}>{item.filename}</div>;
}

/** The flat Models grid the body builds: every model card, no virtualization here. */
function flatModelsGrid(members: readonly Asset[]): ReactNode {
  return (
    <div data-flat-models-grid>
      {members
        .filter(member => classifyMemberRole(member) === "model")
        .map(member => (
          <div key={member.id}>{renderCard(member)}</div>
        ))}
    </div>
  );
}

type Props = {
  members: readonly Asset[];
  hasMore?: boolean;
  projectAssetCount?: number;
};

function renderContents({
  members,
  hasMore = false,
  projectAssetCount = members.length,
}: Props) {
  return render(
    <ProjectContents
      members={members}
      modelsGrid={flatModelsGrid(members)}
      renderCard={renderCard}
      hasMore={hasMore}
      projectAssetCount={projectAssetCount}
    />,
  );
}

function sectionKinds(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-project-kind]")).map(
    section => section.dataset.projectKind ?? "",
  );
}

function section(kind: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-project-kind="${kind}"]`);
}

function countIn(element: HTMLElement): number {
  return element.querySelectorAll("[data-asset-id]").length;
}

afterEach(cleanup);

describe("ProjectContents sections", () => {
  it("renders Models, Images, Documents, Archives and Other in that order", () => {
    renderContents({
      members: [
        makeAsset("part.stl"),
        makeAsset("photo.png"),
        makeAsset("manual.pdf"),
        makeAsset("bundle.zip"),
        makeAsset("tool.gcode"),
      ],
    });

    expect(sectionKinds()).toEqual(["models", "images", "documents", "archives", "other"]);
    expect(screen.getByRole("heading", { name: /^Models/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: /^Documents/ })).toBeTruthy();
  });

  it("a section with no members renders nothing at all (no wrapper, no heading)", () => {
    renderContents({ members: [makeAsset("part.stl"), makeAsset("photo.png")] });

    expect(sectionKinds()).toEqual(["models", "images"]);
    expect(section("documents")).toBeNull();
    expect(section("archives")).toBeNull();
    expect(section("other")).toBeNull();
    expect(screen.queryByRole("heading", { name: /^Documents/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: /^Archives/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: /^Other/ })).toBeNull();
  });

  it("renders no Documents heading when the project has no documents", () => {
    renderContents({ members: [makeAsset("part.stl")] });

    expect(screen.queryByText("Documents")).toBeNull();
    expect(document.querySelector("[data-document-list]")).toBeNull();
  });

  it("a PDF is a document row linking to /asset/:id and is not in the Models section", () => {
    const pdf = makeAsset("manual.pdf");
    renderContents({ members: [makeAsset("part.stl"), pdf] });

    const documents = section("documents");
    if (!documents) throw new Error("Documents section is not rendered");
    const link = documents.querySelector("a");
    expect(link?.getAttribute("href")).toBe(`/asset/${pdf.id}`);
    expect(link?.textContent).toContain("manual.pdf");
    expect(link?.textContent).toContain("1.0 KB");

    // A document is never a model card, and never a `fileUrl` link.
    const models = section("models");
    expect(models?.querySelector(`[data-asset-id="${pdf.id}"]`)).toBeNull();
    expect(document.querySelector(`[data-asset-id="${pdf.id}"]`)).toBeNull();
  });

  it("a document member is a Documents row linking to /asset/:id", () => {
    const doc = makeAsset("notes.md");
    renderContents({ members: [doc] });

    const row = document.querySelector<HTMLElement>(`[data-document-id="${doc.id}"]`);
    if (!row) throw new Error("document row is not rendered");
    expect(row.querySelector("a")?.getAttribute("href")).toBe(`/asset/${doc.id}`);
    expect(screen.queryByRole("heading", { name: /^Models/ })).toBeNull();
  });

  it("every section count equals the number of cards it renders", () => {
    renderContents({
      members: [
        makeAsset("one.stl"),
        makeAsset("two.stl"),
        makeAsset("photo.png"),
        makeAsset("bundle.zip"),
        makeAsset("tool.gcode"),
      ],
    });

    for (const kind of ["models", "images", "archives", "other"]) {
      const element = section(kind);
      if (!element) throw new Error(`${kind} section is missing`);
      const count = element.querySelector("[data-kind-count]")?.textContent;
      expect(Number(count)).toBe(countIn(element));
    }
  });

  it("a .obj member is in Models, never in Other", () => {
    const obj = makeAsset("figure.obj");
    renderContents({ members: [obj] });

    // `.obj` is a member `model` since 6.12.0 (`Mf-m378`): the import door
    // accepts the suffix, so the backend's role table calls it `model`. The page
    // follows the backend's role table, not the slicer affordance alone.
    expect(section("models")?.querySelector(`[data-asset-id="${obj.id}"]`)).toBeTruthy();
    expect(section("other")).toBeNull();
  });

  it("a .ctb member is in Models and a .gif member is in Images", () => {
    // New in 6.13.0 (`Mf-4yp4`): a Chitubox project is an importable member
    // model (class B, newly reachable) and a `.gif` is an importable image.
    const ctb = makeAsset("print.ctb");
    const gif = makeAsset("loop.gif");
    renderContents({ members: [ctb, gif] });

    expect(section("models")?.querySelector(`[data-asset-id="${ctb.id}"]`)).toBeTruthy();
    expect(section("images")?.querySelector(`[data-asset-id="${gif.id}"]`)).toBeTruthy();
    expect(section("other")).toBeNull();
  });
});

// The group-tree cases that used to live here - "one group renders the flat
// grid", "two groups render the tree", "root and outside buckets" and "a
// truncated tree still renders every loaded member" - belong to the component
// that now owns the structure: `project-page/ProjectTreePane.tsx`, tested by
// `ProjectTreePane.test.tsx` in another lane. ProjectContents no longer takes a
// `tree` prop and no longer draws a tree of its own.

describe("ProjectContents loaded-vs-total", () => {
  it("the Models heading states the loaded total against the project total when the listing has more", () => {
    renderContents({
      members: [makeAsset("one.stl"), makeAsset("two.stl")],
      hasMore: true,
      projectAssetCount: 2500,
    });

    // The listing is one page: it never claims the 2500 as loaded, and never
    // prints the loaded two as the project's total.
    expect(document.querySelector("[data-kind-loaded-of]")?.textContent).toBe(
      "2 of 2500 files loaded",
    );
    expect(document.querySelector("[data-kind-count]")?.textContent).toBe("2");
  });

  it("a project with zero members renders no section and leaves the empty sentence to the grid", () => {
    const view = renderContents({ members: [] });

    expect(view.container.firstChild).toBeNull();
    expect(sectionKinds()).toEqual([]);
    expect(screen.queryByRole("heading")).toBeNull();
  });
});
