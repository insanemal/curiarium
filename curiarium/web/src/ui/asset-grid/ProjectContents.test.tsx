// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

import type { Asset } from "../../lib/api";
import { classifyMemberRole } from "../../lib/assetKinds";
import type { ProjectGroupNode } from "../../lib/api/projects";
import type { ProjectGroupTree } from "../../lib/projectGroups";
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
  tree?: ProjectGroupTree | null;
  hasMore?: boolean;
  projectAssetCount?: number;
};

function renderContents({
  members,
  tree = null,
  hasMore = false,
  projectAssetCount = members.length,
}: Props) {
  return render(
    <ProjectContents
      members={members}
      tree={tree}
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

function node(name: string, path: string, members: number, children: ProjectGroupNode[] = []): ProjectGroupNode {
  return {
    name,
    path,
    models: members,
    members,
    foreign: false,
    separable: false,
    truncated: false,
    children,
  };
}

const ROOT = "/library/Stagetop";

/** Two top-level groups under one walk root, both leaves. */
function twoGroupTree(truncated = false): ProjectGroupTree {
  return {
    root: ROOT,
    groups: [
      node("Wave One", "Wave One", 1),
      node("Wave Two", "Wave Two", 1),
    ],
    root_members: 0,
    truncated,
  };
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

  it("a .obj member is in Other, never in Models", () => {
    const obj = makeAsset("figure.obj");
    renderContents({ members: [obj] });

    // `.obj` opens in a slicer yet the backend's role table calls it `other`:
    // the page follows the backend, not the affordance.
    expect(section("models")).toBeNull();
    expect(section("other")?.querySelector(`[data-asset-id="${obj.id}"]`)).toBeTruthy();
  });
});

describe("ProjectContents Models structure", () => {
  it("a one-group project renders the same flat card grid as before", () => {
    const tree: ProjectGroupTree = {
      root: ROOT,
      groups: [node("Wave One", "Wave One", 1)],
      root_members: 0,
      truncated: false,
    };
    renderContents({ members: [makeAsset("part.stl")], tree });

    // One group is not structure: the virtualized grid keeps it, exactly as the
    // deleted path-derived view did.
    expect(document.querySelector("[data-flat-models-grid]")).toBeTruthy();
    expect(document.querySelector("[data-group-tree]")).toBeNull();
  });

  it("a two-group project renders the group tree", () => {
    renderContents({
      members: [
        makeAsset("a.stl", `${ROOT}/Wave One/a.stl`),
        makeAsset("b.stl", `${ROOT}/Wave Two/b.stl`),
      ],
      tree: twoGroupTree(),
    });

    const models = section("models");
    expect(models?.querySelector("[data-group-tree]")).toBeTruthy();
    expect(document.querySelector("[data-flat-models-grid]")).toBeNull();
    const headers = Array.from(document.querySelectorAll("[data-group-header]")).map(
      header => header.querySelector("span")?.textContent,
    );
    expect(headers).toEqual(["Wave One", "Wave Two"]);
  });

  it("renders the members the tree does not hold in the root and outside buckets", () => {
    const rootMember = makeAsset("loose.stl", `${ROOT}/loose.stl`);
    const outsideMember = makeAsset("elsewhere.stl", "/library/Elsewhere/elsewhere.stl");
    renderContents({
      members: [makeAsset("a.stl", `${ROOT}/Wave One/a.stl`), rootMember, outsideMember],
      tree: twoGroupTree(),
    });

    expect(screen.getByText("At the top level")).toBeTruthy();
    expect(screen.getByText("Not in this folder")).toBeTruthy();
    expect(
      document.querySelector(`[data-project-bucket="root"] [data-asset-id="${rootMember.id}"]`),
    ).toBeTruthy();
    expect(
      document
        .querySelector(`[data-project-bucket="outside"] [data-asset-id="${outsideMember.id}"]`),
    ).toBeTruthy();
  });

  it("a truncated tree says so and still renders every loaded member", () => {
    const waveOne = makeAsset("a.stl", `${ROOT}/Wave One/a.stl`);
    const waveTwo = makeAsset("b.stl", `${ROOT}/Wave Two/b.stl`);
    const rootMember = makeAsset("loose.stl", `${ROOT}/loose.stl`);
    const outsideMember = makeAsset("elsewhere.stl", "/library/Elsewhere/elsewhere.stl");
    renderContents({
      members: [waveOne, waveTwo, rootMember, outsideMember],
      tree: twoGroupTree(true),
    });

    expect(document.querySelector("[data-tree-truncated]")?.textContent).toContain("too large");

    // Expanding every group reveals the cards; the two buckets are always open.
    for (const header of Array.from(document.querySelectorAll<HTMLElement>("[data-group-header]"))) {
      fireEvent.click(header);
    }
    expect(document.querySelectorAll("[data-asset-id]")).toHaveLength(4);
  });
});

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
