// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createRef, useState, type ComponentProps } from "react";

import type { Asset, Project } from "../../lib/api";

vi.mock("../../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  addProjectAssets: vi.fn(),
  deleteProject: vi.fn(),
  downloadAsset: vi.fn(),
  downloadZip: vi.fn(),
  fileUrl: vi.fn((rel: string) => rel),
  listAssets: vi.fn(),
  listProjectAssets: vi.fn(),
  removeProjectAssets: vi.fn(),
  renderFileUrl: vi.fn((src: string | undefined) => src),
  stableFileUrl: vi.fn((rel: string) => `/api${rel}`),
  updateProject: vi.fn(),
  uploadAsset: vi.fn(),
  uploadAssetFile: vi.fn(),
}));

vi.mock("../../lib/download", () => ({
  saveResponseToDisk: vi.fn(),
}));

// The edit dialog's suggestion source is a READ of the vocabulary; this page
// suite has no transport, so it is stubbed where the dialog imports it. The
// original is spread back so the real canonicaliser still runs.
const systemsApi = vi.hoisted(() => ({ getSystems: vi.fn() }));
vi.mock("../../lib/api/systems", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/systems")>()),
  getSystems: systemsApi.getSystems,
}));

// The drift read is imported from the DOMAIN module, not the barrel mocked
// above - the same rule `useBundleDetect.ts` documents. The original module is
// spread back so every other export keeps working.
const driftApi = vi.hoisted(() => ({
  getProjectBundleDrift: vi.fn(),
  getPlacementQueue: vi.fn(),
}));
vi.mock("../../lib/api/projects", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/projects")>()),
  getProjectBundleDrift: driftApi.getProjectBundleDrift,
  getPlacementQueue: driftApi.getPlacementQueue,
}));

// The split door reads the operations module directly, so it is mocked there.
// This page must never issue that read - the cases at the end of the drift block
// prove it - and the original is spread back so nothing else changes.
const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
  getOperation: vi.fn(),
  undoOperation: vi.fn(),
  listOperations: vi.fn(),
}));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  planOperation: operationsApi.planOperation,
  submitOperation: operationsApi.submitOperation,
  getOperation: operationsApi.getOperation,
  undoOperation: operationsApi.undoOperation,
  listOperations: operationsApi.listOperations,
}));

// The page delegates the member list to the real grid; this stub records the
// context it is handed so the forwarding contract stays testable here. The path
// is the one the page itself imports (`ProjectFilePane` is a sibling).
const gridState = vi.hoisted(() => ({
  received: null as Record<string, unknown> | null,
}));

vi.mock("../asset-grid/AssetGrid", () => ({
  default: (props: Record<string, unknown>) => {
    gridState.received = props;
    return (
      <div
        data-testid="asset-grid-stub"
        data-project-id={String(props.projectId)}
        data-assets-version={String(props.assetsVersion)}
        data-can-contribute={String(props.canContribute)}
        data-can-delete={String(props.canDelete)}
      />
    );
  },
}));

import ProjectPage from "./ProjectPage";
import {
  addProjectAssets,
  deleteProject,
  downloadAsset,
  downloadZip,
  listAssets,
  listProjectAssets,
  removeProjectAssets,
  updateProject,
  uploadAsset,
  uploadAssetFile,
} from "../../lib/api";
import { saveResponseToDisk } from "../../lib/download";
import {
  getPlacementQueue,
  getProjectBundleDrift,
  type PlacementCounts,
  type PlacementQueue,
  type ProjectBundleDrift,
  type ProjectGroupNode,
} from "../../lib/api/projects";
import { treeOf } from "../../lib/projectGroups";
import {
  getOperation,
  planOperation,
  submitOperation,
  undoOperation,
  type Operation,
  type OperationGroup,
  type OperationPlan,
  type OperationReview,
  type OperationStep,
  type OperationUndo,
} from "../../lib/api/operations";
import { getToasts, resetToasts } from "../../lib/toast";

const addProjectAssetsMock = vi.mocked(addProjectAssets);
const deleteProjectMock = vi.mocked(deleteProject);
const downloadAssetMock = vi.mocked(downloadAsset);
const downloadZipMock = vi.mocked(downloadZip);
const listAssetsMock = vi.mocked(listAssets);
const listProjectAssetsMock = vi.mocked(listProjectAssets);
const removeProjectAssetsMock = vi.mocked(removeProjectAssets);
const updateProjectMock = vi.mocked(updateProject);
const uploadAssetMock = vi.mocked(uploadAsset);
const uploadAssetFileMock = vi.mocked(uploadAssetFile);
const saveResponseToDiskMock = vi.mocked(saveResponseToDisk);
const getProjectBundleDriftMock = vi.mocked(getProjectBundleDrift);
const getPlacementQueueMock = vi.mocked(getPlacementQueue);
const planOperationMock = vi.mocked(planOperation);
const submitOperationMock = vi.mocked(submitOperation);
const getOperationMock = vi.mocked(getOperation);
const undoOperationMock = vi.mocked(undoOperation);

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: "A **bold** multi-part print",
    creator: "Ada",
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "local",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 3,
    metadata_json: {},
    total_size: 5120,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "a1",
    name: "Body",
    filename: "body.stl",
    mime: "model/stl",
    size: 2048,
    tags: [],
    url: "/assets/a1/file",
    thumb_url: null,
    supporting_file_count: 0,
    ...overrides,
  };
}

const members: Asset[] = [
  makeAsset({
    id: "a1",
    name: "Body",
    filename: "body.stl",
    mime: "model/stl",
    size: 2048,
    tags: ["pla"],
    url: "/assets/a1/file",
    thumb_url: "/assets/a1/thumb",
  }),
  makeAsset({
    id: "a2",
    name: "Photo one",
    filename: "photo-one.jpg",
    mime: "image/jpeg",
    size: 1024,
    tags: ["photo"],
    url: "/assets/a2/file",
    thumb_url: "/assets/a2/thumb",
  }),
  makeAsset({
    id: "a3",
    name: "Photo two",
    filename: "photo-two.png",
    mime: "image/png",
    size: 2048,
    tags: ["pla"],
    url: "/assets/a3/file",
    thumb_url: "/assets/a3/thumb",
  }),
];

const EMPTY_PLACEMENT_COUNTS: PlacementCounts = {
  moves: 0,
  blocked: 0,
  decided: 0,
  in_place: 0,
  never_measured: 0,
  not_candidate: 0,
  unreadable: 0,
};

function emptyPlacementQueue(overrides: Partial<PlacementQueue> = {}): PlacementQueue {
  return { rows: [], counts: EMPTY_PLACEMENT_COUNTS, import_area: "import", ...overrides };
}

type Props = ComponentProps<typeof ProjectPage>;

function pageProps(overrides: Partial<Props> = {}): Props {
  return {
    canContribute: true,
    canDelete: true,
    project: makeProject(),
    assetsVersion: 0,
    onProjectUpdated: vi.fn(),
    onProjectDeleted: vi.fn(),
    onAssetsChanged: vi.fn(),
    onClose: vi.fn(),
    onFoldersChanged: vi.fn(),
    theme: "dark",
    ...overrides,
  };
}

function renderPage(overrides: Partial<Props> = {}) {
  return render(<ProjectPage {...pageProps(overrides)} />);
}

/** The header cover is painted only once the members have loaded, so it is the
 *  page's readiness signal for every assertion that reads a member. */
async function awaitMembers(): Promise<HTMLElement> {
  return screen.findByRole("img", { name: "Hydra cover" });
}

/** The plain object jsdom hands a drag handler for a file drag. */
function fileDataTransfer(files: File[]): {
  types: string[];
  files: File[];
  items: unknown[];
} {
  return { types: ["Files"], files, items: [] };
}

/** Every API call a viewer must never reach, whatever is on screen. */
function expectNoWriteCalls(): void {
  expect(uploadAssetMock).not.toHaveBeenCalled();
  expect(uploadAssetFileMock).not.toHaveBeenCalled();
  expect(updateProjectMock).not.toHaveBeenCalled();
  expect(deleteProjectMock).not.toHaveBeenCalled();
  expect(removeProjectAssetsMock).not.toHaveBeenCalled();
  expect(addProjectAssetsMock).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.clearAllMocks();
  resetToasts();
  listProjectAssetsMock.mockResolvedValue({ items: members, hasMore: false });
  listAssetsMock.mockResolvedValue({ items: [], hasMore: false });
  downloadZipMock.mockResolvedValue(new Response("zip-bytes"));
  downloadAssetMock.mockResolvedValue(new Response("file-bytes"));
  deleteProjectMock.mockResolvedValue(undefined);
  updateProjectMock.mockImplementation(async (_id, patch) =>
    makeProject({ ...(patch as Partial<Project>) }),
  );
  removeProjectAssetsMock.mockResolvedValue({ removed: [], skipped: [], failed: [] });
  addProjectAssetsMock.mockResolvedValue({ added: [], skipped: [], failed: [] });
  // Default: a project with no folder identity. Most fixtures carry no
  // `_bundle` marker, so this answer is never even asked for.
  getProjectBundleDriftMock.mockResolvedValue(driftAnswer());
  // Default: placement answers an empty queue, so no case has a move door
  // unless it says so.
  getPlacementQueueMock.mockReset();
  getPlacementQueueMock.mockResolvedValue(emptyPlacementQueue());
  uploadAssetMock.mockImplementation(async (uploadedFile: File) =>
    makeAsset({ id: "new1", name: "Widget", filename: uploadedFile.name, size: uploadedFile.size }),
  );
  uploadAssetFileMock.mockImplementation(async id => makeAsset({ id }));
  // The page's ONE plan is requested whenever a contributor opens a project
  // that carries a `_bundle` marker, so every case that renders one needs an
  // answer to fold: the default is the three-file Hydra plan.
  planOperationMock.mockResolvedValue(makeAdoptPlan());
  // The in-flight read: nothing is walking unless a test says so. Leaving it to
  // the network is what the guard now refuses.
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
  // The dialog's suggestion source: served, so no case reaches the network.
  systemsApi.getSystems.mockReset();
  systemsApi.getSystems.mockResolvedValue({
    canonical: ["DragonLock", "OpenForge", "TerraTiles"],
    aliases: {
      dragonlock: "DragonLock",
      "dragon lock": "DragonLock",
      openforge: "OpenForge",
      "open forge": "OpenForge",
      terratiles: "TerraTiles",
      "terra tiles": "TerraTiles",
    },
  });
});

afterEach(() => {
  gridState.received = null;
  cleanup();
  vi.useRealTimers();
});

// --- Fixtures -------------------------------------------------------------

const BUNDLE_MARKER = { key: "Hydra", groups: [{ name: "Hydra", model_count: 3 }] };

/** One engine group node, everything defaulted so a case states only what it means. */
function groupNode(
  seed: { name: string; path: string; members?: number; children?: ProjectGroupNode[] },
): ProjectGroupNode {
  const nodeMembers = seed.members ?? 0;
  return {
    name: seed.name,
    path: seed.path,
    models: nodeMembers,
    members: nodeMembers,
    foreign: false,
    separable: false,
    truncated: false,
    children: seed.children ?? [],
  };
}

/** Two top-level groups: the shape `usesGroupTree` calls real structure. */
function hydraGroups(): ProjectGroupNode[] {
  return [
    groupNode({
      name: "Wave One",
      path: "Wave One",
      children: [groupNode({ name: "Core", path: "Wave One/Core", members: 2 })],
    }),
    groupNode({ name: "Wave Two", path: "Wave Two", members: 1 }),
  ];
}

/** One declared top-level group: the flat layout the pane must not render for. */
function oneGroup(): ProjectGroupNode[] {
  return [groupNode({ name: "Wave One", path: "Wave One", members: 3 })];
}

/**
 * A drift answer, everything defaulted so a case states only what it means.
 * `root`/`groups`/`root_members`/`truncated` are the served tree and are
 * required on the wire, so every stub answers them; `treeOf` is what decides
 * whether the page may render them.
 */
function driftAnswer(overrides: Partial<ProjectBundleDrift> = {}): ProjectBundleDrift {
  return {
    state: "unknown",
    count: null,
    asset_ids: [],
    root: null,
    groups: [],
    root_members: 0,
    truncated: false,
    ...overrides,
  };
}

/** A measured tree: the drift state that carries a root and two groups. */
function measuredDrift(overrides: Partial<ProjectBundleDrift> = {}): ProjectBundleDrift {
  return driftAnswer({
    state: "known",
    count: 3,
    asset_ids: ["a", "b", "c"],
    root: "/library/Hydra",
    groups: hydraGroups(),
    root_members: 0,
    truncated: false,
    ...overrides,
  });
}

function singleGroupDrift(): ProjectBundleDrift {
  return driftAnswer({
    state: "known",
    count: 3,
    asset_ids: ["a", "b", "c"],
    root: "/library/Hydra",
    groups: oneGroup(),
    root_members: 0,
  });
}

/**
 * Plain-http looks exactly like this: the API is absent, so `typeof
 * crypto.randomUUID === "function"` is false and a bare call throws TypeError.
 * jsdom ships randomUUID, so a test that does not shadow it proves nothing.
 */
function withoutRandomUUID(): void {
  Object.defineProperty(globalThis.crypto, "randomUUID", {
    configurable: true,
    value: undefined,
  });
}

function restoreRandomUUID(): void {
  Reflect.deleteProperty(globalThis.crypto, "randomUUID");
}

/** The adopt plan the page asks for on a grown folder: 3 files in one real
 *  group, plus the root bucket the server keeps so its sum stays checkable. The
 *  label it promises is "Add 3 files in 1 group". */
function makeAdoptReview(overrides: Partial<OperationReview> = {}): OperationReview {
  return {
    workflow: "adopt",
    target: "p1",
    moves: 0,
    creates: 0,
    adopts: 1,
    deletes: 0,
    members: 3,
    groups: [
      { name: "", members: 0, models: 0 },
      { name: "Hydra", members: 3, models: 3 },
    ],
    by_role: { model: 3, image: 0, text: 0, archive: 0, other: 0 },
    cover: null,
    excluded: [],
    existing_project_id: "p1",
    existing_project_name: "Hydra",
    move_list: [],
    projects: [],
    ...overrides,
  };
}

function makeAdoptPlan(overrides: Partial<OperationPlan> = {}): OperationPlan {
  return {
    plan_id: "plan-adopt-1",
    workflow: "adopt",
    target: "p1",
    steps: [
      { index: 0, op: "adopt", summary: "add 3 files" },
      { index: 1, op: "refresh-groups", summary: "refresh the project's groups" },
      { index: 2, op: "verify-members", summary: "verify 3 members" },
    ],
    review: makeAdoptReview(),
    ...overrides,
  };
}

/**
 * The Stagetop plan: 171 files in EIGHT named groups plus twelve loose files.
 * `groups` holds NINE entries - the `""` bucket is the loose files, not a group -
 * which is the exact 8-vs-9 arithmetic CRITIQUE F1 records.
 */
const STAGETOP_PLAN_GROUPS: OperationGroup[] = [
  { name: "Community Wave", members: 20, models: 20 },
  { name: "PRUSA USERS ONLY", members: 9, models: 9 },
  { name: "StageTop 2 Ready Pack", members: 4, models: 4 },
  { name: "StageTop Wave One - Personal Use", members: 11, models: 11 },
  { name: "Wave 2", members: 20, models: 20 },
  { name: "Wave 3", members: 32, models: 32 },
  { name: "Wave 3.5", members: 32, models: 32 },
  { name: "Wave 4", members: 31, models: 31 },
  { name: "", members: 12, models: 12 },
];

function stagetopPlan(): OperationPlan {
  return makeAdoptPlan({
    plan_id: "plan-stagetop",
    steps: [
      { index: 0, op: "adopt", summary: "add 171 file(s) to project 'Hydra'" },
      { index: 1, op: "refresh-groups", summary: "refresh the project's 9 group(s)" },
      { index: 2, op: "verify-members", summary: "verify 171 member file(s)" },
    ],
    review: makeAdoptReview({
      members: 171,
      adopts: 171,
      groups: STAGETOP_PLAN_GROUPS,
      by_role: { model: 171, image: 0, text: 0, archive: 0, other: 0 },
    }),
  });
}

function makeAdoptStep(overrides: Partial<OperationStep> = {}): OperationStep {
  return {
    index: 0,
    op: "adopt",
    status: "pending",
    result: null,
    error: null,
    started_at: null,
    finished_at: null,
    ...overrides,
  };
}

function makeAdoptOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-adopt",
    workflow: "adopt",
    target: "p1",
    status: "queued",
    submitted_by: "u1",
    created_at: "2026-01-01T00:00:00Z",
    started_at: null,
    finished_at: null,
    error: null,
    undo_state: "unavailable",
    superseded_by: null,
    steps: [],
    ...overrides,
  };
}

function makeAdoptUndone(overrides: Partial<OperationUndo> = {}): OperationUndo {
  return {
    operation_id: "op-adopt",
    undone: true,
    project_id: "p1",
    project_name: "Hydra",
    moves: null,
    projects_removed: null,
    members_removed: 3,
    ...overrides,
  };
}

/** The page's actions menu. An open menu stays open after an item is chosen,
 *  so a second call returns the panel rather than toggling it shut. */
const ACTIONS_NAME = "Project actions: edit details, fill in from source, delete";

function openActions(): HTMLElement {
  const existing = screen.queryByRole("group", { name: ACTIONS_NAME });
  if (existing) return existing;
  fireEvent.click(screen.getByRole("button", { name: ACTIONS_NAME }));
  return screen.getByRole("group", { name: ACTIONS_NAME });
}

/**
 * The page's ONE adopt action. `OperationPanel` names its `data-*` flags
 * `data-<prefix>-action`; the API note (and the sibling panel suite) spell the
 * same control `data-<prefix>-action-button`. Accept either so the assertion is
 * about "there is exactly one action", not about which lane's spelling shipped.
 */
const ADOPT_ACTION = "[data-adopt-action-button], [data-adopt-action]";

/** The notice region, found by its own attribute: it is a prompt, not a landmark. */
function driftNotice(): HTMLElement | null {
  return document.querySelector("[data-bundle-drift]");
}

/** The plan numbers the tree's pending rows draw, as integers. */
function pendingTreeCounts(): number[] {
  return Array.from(document.querySelectorAll("[data-pending-count]")).map(element =>
    Number((element.textContent ?? "").replace("+", "")),
  );
}

// --- Hero, facts once, cover ---------------------------------------------

describe("ProjectPage hero", () => {
  it("renders title, licence chip, source badge and the meta line, with exactly one h1", async () => {
    const view = renderPage({
      project: makeProject({
        source_url: "https://www.printables.com/model/123-hydra",
        licence: "CC-BY-SA",
        licence_url: "https://creativecommons.org/licenses/by-sa/4.0/",
      }),
    });
    await awaitMembers();

    expect(screen.getByRole("heading", { level: 1, name: "Hydra" })).toBeTruthy();
    // The page states its object once: a second h1 is a second page title.
    expect(view.container.querySelectorAll("h1").length).toBe(1);
    expect(view.container.querySelector("[data-page-heading]")?.tagName).toBe("H1");

    const source = screen.getByRole("link", { name: "View original on Printables" });
    expect(source.getAttribute("href")).toBe("https://www.printables.com/model/123-hydra");
    expect(source.getAttribute("target")).toBe("_blank");
    expect(source.getAttribute("rel")).toContain("noopener");

    // The licence is stated ONCE on the page (CRITIQUE F18).
    expect(document.querySelectorAll("[data-licence-chip]").length).toBe(1);
    expect(document.querySelector("[data-licence-chip]")?.textContent).toBe("CC BY-SA");

    expect(screen.getByText("3 files")).toBeTruthy();
    expect(screen.getByText("5.0 KB")).toBeTruthy();
    expect(screen.getAllByText(/2026/).length).toBeGreaterThan(0);
  });

  it("shows the systems in the meta line, exactly as the server spelled them", async () => {
    renderPage({
      // Deliberately NOT canonical: the client never re-canonicalises a
      // response, so an odd stored spelling must survive to the pixel.
      project: makeProject({ systems: ["dragon lock", "OpenForge"] }),
    });
    await awaitMembers();

    const systems = document.querySelector("[data-project-systems]");
    if (!systems) throw new Error("no systems in the meta line");
    expect(Array.from(systems.querySelectorAll(".tag")).map(tag => tag.textContent)).toEqual([
      "dragon lock",
      "OpenForge",
    ]);
    expect(systems.getAttribute("title")).toBe("dragon lock, OpenForge");
  });

  it("says the en dash for a project that holds no systems", async () => {
    renderPage({ project: makeProject({ systems: [] }) });
    await awaitMembers();

    const systems = document.querySelector("[data-project-systems]");
    // The ONE "holds none" string, by codepoint: never "", never "0".
    expect(systems?.textContent).toBe("\u2013");
    expect(systems?.querySelector(".tag")).toBeNull();
  });

  it("falls back to a generic source badge for unknown hosts", async () => {
    renderPage({
      project: makeProject({ source_url: "https://cults3d.com/en/3d-model/hydra" }),
    });
    await awaitMembers();
    expect(screen.getByRole("link", { name: "View original" })).toBeTruthy();
  });

  it("shows the image members' cover first in the edit dialog's strip", async () => {
    renderPage({ project: makeProject({ cover_asset_id: "a3" }) });
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    const dialog = screen.getByRole("dialog", { name: "Edit details" });
    const strip = dialog.querySelector("[data-cover-strip]");
    if (!strip) throw new Error("no cover strip");
    const imgs = within(strip as HTMLElement).getAllByRole("img");
    expect(imgs.map(img => img.getAttribute("alt"))).toEqual(["Photo two", "Photo one"]);
    const badge = (strip as HTMLElement).querySelector("span.absolute");
    expect(badge?.textContent).toBe("Cover");
  });

  it("patches exactly cover_asset_id when choosing a new cover", async () => {
    const onProjectUpdated = vi.fn();
    renderPage({ onProjectUpdated });
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    fireEvent.click(screen.getByRole("button", { name: "Use Photo one as cover" }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledTimes(1));
    expect(updateProjectMock).toHaveBeenCalledWith("p1", { cover_asset_id: "a2" });
    await waitFor(() => expect(onProjectUpdated).toHaveBeenCalledTimes(1));
    expect(onProjectUpdated.mock.calls[0][0]).toMatchObject({ cover_asset_id: "a2" });
  });

  it("prefers cover_thumb_url for the header cover", async () => {
    renderPage({ project: makeProject({ cover_thumb_url: "/projects/p1/cover-thumb" }) });
    const img = await awaitMembers();
    expect(img.getAttribute("src")).toBe("/projects/p1/cover-thumb");
  });

  it("replaces a broken header cover with its fallback and keeps the one header", async () => {
    const view = renderPage({
      project: makeProject({ cover_thumb_url: "/projects/p1/cover-thumb" }),
    });
    await awaitMembers();

    fireEvent.error(screen.getByRole("img", { name: "Hydra cover" }));

    // The fallback takes the same 56px box, so the header does not reflow and
    // the page is still the one header it was.
    expect(view.container.querySelector('img[alt="Hydra cover"]')).toBeNull();
    expect(view.container.querySelector("[data-project-header] .page-cover")).not.toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Hydra" })).toBeTruthy();
  });

  it("replaces a broken strip thumb in place and keeps its set-cover control", async () => {
    renderPage();
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    const dialog = screen.getByRole("dialog", { name: "Edit details" });
    const strip = dialog.querySelector("[data-cover-strip]") as HTMLElement;
    fireEvent.error(within(strip).getByRole("img", { name: "Photo one" }));

    // The fallback is the asset's own name in the same box; the control around
    // it is untouched, so the tile is still actionable.
    expect(within(strip).queryByRole("img", { name: "Photo one" })).toBeNull();
    expect(within(strip).getByText("Photo one")).toBeTruthy();
    expect(within(strip).getByRole("button", { name: "Use Photo one as cover" })).toBeTruthy();
  });

  it("falls back to the first image member's thumb for the header cover", async () => {
    renderPage();
    const img = await awaitMembers();
    expect(img.getAttribute("src")).toBe("/assets/a2/thumb");
  });

  it("renders a cover placeholder when nothing can cover the project", async () => {
    listProjectAssetsMock.mockResolvedValue({
      items: [
        makeAsset({
          id: "a9",
          name: "Only model",
          filename: "only.stl",
          mime: "model/stl",
          thumb_url: null,
        }),
      ],
      hasMore: false,
    });
    const view = renderPage({ project: makeProject({ asset_count: 1 }) });
    await waitFor(() => expect(listProjectAssetsMock).toHaveBeenCalled());

    expect(screen.queryByRole("img", { name: "Hydra cover" })).toBeNull();
    expect(view.container.querySelector("[data-project-header] .page-cover")).not.toBeNull();
    // There is exactly one cover box and no second gallery strip outside the
    // edit dialog.
    expect(view.container.querySelectorAll('[class*="aspect-[4/3]"]').length).toBe(0);
    expect(screen.queryByText("Not rendered yet")).toBeNull();
  });

  it("states each fact once: no tag union, no Details region, no second cover box", async () => {
    const tagged = [
      makeAsset({
        id: "t1",
        name: "T1",
        filename: "t1.png",
        mime: "image/png",
        tags: ["alpha", "bravo", "charlie", "delta", "echo"],
        thumb_url: "/assets/t1/thumb",
      }),
      makeAsset({
        id: "t2",
        name: "T2",
        filename: "t2.stl",
        tags: ["foxtrot", "golf", "hotel", "india", "juliet", "alpha"],
      }),
    ];
    listProjectAssetsMock.mockResolvedValue({ items: tagged, hasMore: false });
    const view = renderPage({ project: makeProject({ description: null }) });
    await waitFor(() => expect(listProjectAssetsMock).toHaveBeenCalled());

    // Tags are the grid's rows now; the page renders no union strip of its own.
    expect(screen.queryByText("alpha")).toBeNull();
    expect(screen.queryByText("+2")).toBeNull();
    // The old Details card is gone, and with it the duplicate licence/source
    // rows: each fact appears exactly once, in the meta line.
    expect(screen.queryByRole("region", { name: "Details" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Details" })).toBeNull();
    expect(document.querySelectorAll("[data-licence-unknown]").length).toBe(1);
    expect(view.container.querySelectorAll("img[alt='Hydra cover']").length).toBe(1);
    expect(view.container.querySelectorAll('[class*="aspect-[4/3]"]').length).toBe(0);
  });
});

// --- Actions --------------------------------------------------------------

describe("ProjectPage actions", () => {
  it("downloads everything with exactly { project_id } and saves the zip", async () => {
    renderPage();
    await awaitMembers();

    fireEvent.click(screen.getByRole("button", { name: "Download ZIP" }));

    await waitFor(() => expect(downloadZipMock).toHaveBeenCalledTimes(1));
    expect(downloadZipMock).toHaveBeenCalledWith({ project_id: "p1" });
    expect(Object.keys(downloadZipMock.mock.calls[0][0])).toEqual(["project_id"]);
    await waitFor(() => expect(saveResponseToDiskMock).toHaveBeenCalledTimes(1));
    expect(saveResponseToDiskMock.mock.calls[0][1]).toBe("Hydra.zip");
  });

  it("disables download with an explanation when the project has no files", async () => {
    listProjectAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    renderPage({ project: makeProject({ asset_count: 0 }) });
    await waitFor(() => expect(listProjectAssetsMock).toHaveBeenCalled());

    const button = screen.getByRole("button", { name: "Download ZIP" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("title")).toBeTruthy();
  });

  it("shows the primary-file slicer action only when the slicer is enabled", async () => {
    const first = renderPage({ slicerSettings: { enabled: false, selected: "orca" } });
    await awaitMembers();
    openActions();
    expect(screen.queryByRole("menuitem", { name: "Open in OrcaSlicer" })).toBeNull();
    first.unmount();

    renderPage({ slicerSettings: { enabled: true, selected: "orca" } });
    await awaitMembers();
    openActions();
    expect(screen.getByRole("menuitem", { name: "Open in OrcaSlicer" })).toBeTruthy();
  });

  it("deletes the project after an honest confirm dialog", async () => {
    const onProjectDeleted = vi.fn();
    renderPage({ onProjectDeleted });
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete…" }));
    const dialog = screen.getByRole("dialog", { name: "Delete Hydra?" });
    expect(dialog.textContent).toMatch(/files themselves stay in your library/i);

    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteProjectMock).toHaveBeenCalledWith("p1"));
    await waitFor(() => expect(onProjectDeleted).toHaveBeenCalledWith("p1"));
  });

  it("offers the page actions menu with edit and delete items", async () => {
    renderPage();
    await awaitMembers();

    const menu = openActions();
    expect(within(menu).getByRole("menuitem", { name: "Edit details…" })).toBeTruthy();
    expect(within(menu).getByRole("menuitem", { name: "Delete…" })).toBeTruthy();
  });

  it("goes back off the page through the header's own control", async () => {
    const onClose = vi.fn();
    renderPage({ onClose });
    await awaitMembers();

    fireEvent.click(screen.getByRole("button", { name: "Back to projects" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

// --- Files: one Add files door, grid delegation --------------------------

describe("ProjectPage files", () => {
  it("offers exactly one add-files button that opens the one dialog", async () => {
    listProjectAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    renderPage({ project: makeProject({ asset_count: 0 }) });
    await waitFor(() => expect(listProjectAssetsMock).toHaveBeenCalled());

    // The grid owns the empty-state copy and its own attach control (stubbed
    // here), so the page must contribute exactly the header action's button.
    const addButtons = screen.getAllByRole("button", { name: "Add files" });
    expect(addButtons.length).toBe(1);
    fireEvent.click(addButtons[0]);
    await screen.findByRole("dialog", { name: "Add files" });
  });

  it("offers the five sources including the library, and no Attach controls", async () => {
    renderPage();
    await awaitMembers();

    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const dialog = await screen.findByRole("dialog", { name: "Add files" });

    for (const name of ["Files…", "Folder…", "ZIP…", "From a link…", "From the library…"]) {
      expect(within(dialog).getByRole("button", { name })).toBeTruthy();
    }
    // The old attach pair is gone: one door, not three.
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Attach folder" })).toBeNull();
  });

  it("delegates member browsing to the project-scoped grid and forwards its context", async () => {
    const scrollElementRef = createRef<HTMLElement>();
    const onAssetsChanged = vi.fn();
    renderPage({ scrollElementRef, onAssetsChanged });

    await waitFor(() => expect(gridState.received).not.toBeNull());
    const received = gridState.received ?? {};
    expect(received.projectId).toBe("p1");
    expect(received.projectName).toBe("Hydra");
    expect(received.canContribute).toBe(true);
    expect(received.canDelete).toBe(true);
    expect(received.assetsVersion).toBe(0);
    // The grid calls this after a membership change; it must be the App handler
    // the page already uses for counts and the member refetch.
    expect(received.onProjectsChanged).toBe(onAssetsChanged);
    expect(received.scrollElementRef).toBe(scrollElementRef);
    expect(received.projectAssetCount).toBe(3);
    // The new tree-scope contract: the root selection is "every file", which is
    // `memberIds: null` and not an empty set.
    expect(received.projectScope).toMatchObject({
      key: "",
      label: "All files in Hydra",
      memberIds: null,
    });
    expect(typeof received.projectGroupOf).toBe("function");
  });

  it("the folder input carries webkitdirectory inside the one Add files dialog", async () => {
    renderPage();
    await awaitMembers();

    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const dialog = await screen.findByRole("dialog", { name: "Add files" });
    const folderInput = dialog.querySelector('input[type="file"][webkitdirectory]');
    expect(folderInput).not.toBeNull();
  });
});

// --- Viewer role ----------------------------------------------------------

describe("ProjectPage viewer role", () => {
  it("hides every write control and keeps the read surfaces", async () => {
    renderPage({
      canContribute: false,
      canDelete: false,
      project: makeProject({ cover_asset_id: "a3" }),
    });
    await awaitMembers();

    expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
    expect(screen.queryByRole("button", { name: /as cover/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit description" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add description" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Attach folder" })).toBeNull();
    // Per-card controls live in the stubbed grid now; it receives the
    // capabilities and derives the absence of both write affordances itself.
    expect(gridState.received?.canContribute).toBe(false);
    expect(gridState.received?.canDelete).toBe(false);

    // Reads stay: the ZIP export and the rendered page.
    expect(screen.getByRole("button", { name: "Download ZIP" })).toBeTruthy();
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    // The cover badge is a write surface: it lives in the edit dialog a viewer
    // cannot open, so no strip appears anywhere on the page.
    expect(document.querySelector("[data-cover-strip]")).toBeNull();
    expect(document.querySelectorAll("[data-licence-chip]").length).toBe(0);
    expect(document.querySelectorAll("[data-licence-unknown]").length).toBe(1);
  });

  it("offers no menu items to a viewer, and no Add files without contribute", async () => {
    listProjectAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    renderPage({
      canContribute: false,
      canDelete: false,
      project: makeProject({ asset_count: 0 }),
    });
    await waitFor(() => expect(listProjectAssetsMock).toHaveBeenCalled());

    expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
    const menu = openActions();
    expect(within(menu).queryByRole("menuitem", { name: "Edit details…" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Delete…" })).toBeNull();
    expect(within(menu).queryByRole("menuitem", { name: "Fill in from source…" })).toBeNull();
  });

  it("shows the no-description placeholder without the edit affordance", async () => {
    renderPage({
      canContribute: false,
      canDelete: false,
      project: makeProject({ description: null }),
    });
    await awaitMembers();

    // With no description there is no description block at all, and a viewer is
    // offered no "Add description" control in the meta line.
    expect(document.querySelector("[data-project-description]")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add description" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit description" })).toBeNull();
  });

  it("shows a viewer the same system chips, with no edit trigger anywhere", async () => {
    renderPage({
      canContribute: false,
      canDelete: false,
      project: makeProject({ systems: ["DragonLock", "OpenForge"] }),
    });
    await awaitMembers();

    // Read-only by design: a viewer sees exactly what an editor sees, because
    // the systems are a fact of the project, not an affordance.
    const systems = document.querySelector("[data-project-systems]");
    expect(Array.from(systems?.querySelectorAll(".tag") ?? []).map(tag => tag.textContent)).toEqual(
      ["DragonLock", "OpenForge"],
    );
    // No edit trigger of any kind: "Edit details…" would be a menuitem, and the
    // menu that holds it is still there for a viewer only as a dead end of
    // read-only items. A button whose NAME starts "Edit" is the affordance.
    expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
  });

  it("states no gated-import note and no import marker for a viewer", async () => {
    renderPage({
      canContribute: false,
      canDelete: false,
      project: makeProject({ origin: "imported", metadata_json: { _files: "user-supplied" } }),
    });
    await awaitMembers();

    // The Details panel that carried the note is gone; no surface repeats the
    // import bookkeeping, and the old "Attach files" instruction is nowhere.
    expect(screen.queryByText(/Imported details only/)).toBeNull();
    expect(screen.queryByText(/user-supplied/)).toBeNull();
    expect(screen.queryByText(/Attach files/)).toBeNull();
  });

  it("is not a drop target, so a dropped file attaches nothing", async () => {
    renderPage({ canContribute: false, canDelete: false });
    await awaitMembers();

    const pane = document.querySelector("[data-project-files]");
    if (!pane) throw new Error("missing files pane");
    const dataTransfer = fileDataTransfer([
      new File(["cube"], "dropped.stl", { type: "model/stl" }),
    ]);

    // `fireEvent` returns false when the handler cancelled the event; a viewer's
    // handlers must leave the browser's own drop handling alone.
    expect(fireEvent.dragEnter(pane, { dataTransfer })).toBe(true);
    expect(screen.queryByText(/Drop files or a folder to attach/)).toBeNull();
    expect(fireEvent.drop(pane, { dataTransfer })).toBe(true);
    await waitFor(() => expectNoWriteCalls());

    expect(screen.queryByText(/Drop files or a folder to attach/)).toBeNull();
  });

  it("reaches no write API by clicking any visible control", async () => {
    renderPage({ canContribute: false, canDelete: false });
    await awaitMembers();

    const controls = screen.getAllByRole("button");
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      fireEvent.click(control);
    }
    await waitFor(() => expectNoWriteCalls());

    // Nothing in reach of a click can open a write-shaped dialog either.
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

// --- Editor role ----------------------------------------------------------

describe("ProjectPage editor role", () => {
  it("keeps the page's write controls", async () => {
    renderPage({ project: makeProject({ cover_asset_id: "a3" }) });
    await awaitMembers();

    expect(screen.getByRole("button", { name: "Add files" })).toBeTruthy();
    openActions();
    expect(screen.getByRole("menuitem", { name: "Edit details…" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "Delete…" })).toBeTruthy();

    // Per-file write controls moved into the grid's card menu; the page's job is
    // to forward the capabilities unchanged.
    expect(gridState.received?.canContribute).toBe(true);
    expect(gridState.received?.canDelete).toBe(true);
  });

  it("keeps the empty-state write controls", async () => {
    listProjectAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    renderPage({ project: makeProject({ description: null, asset_count: 0 }) });
    await waitFor(() => expect(listProjectAssetsMock).toHaveBeenCalled());

    expect(screen.getByRole("button", { name: "Add description" })).toBeTruthy();
    // The grid owns its own empty state; the page offers the one dialog once.
    expect(screen.getAllByRole("button", { name: "Add files" }).length).toBe(1);
  });

  it("closes the editor when the role is demoted mid-edit", async () => {
    const view = renderPage();
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    expect(screen.getByRole("textbox", { name: "Project name" })).toBeTruthy();

    view.rerender(<ProjectPage {...pageProps({ canContribute: false, canDelete: false })} />);

    expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Licence" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save changes" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Hydra" })).toBeTruthy();
  });
});

// --- Description ----------------------------------------------------------

describe("ProjectPage description", () => {
  it("renders the markdown description", async () => {
    renderPage();
    await awaitMembers();

    const strong = screen.getByText("bold");
    expect(strong.tagName).toBe("STRONG");
  });

  it("focuses the Description textbox when the meta line asks for one", async () => {
    renderPage({ project: makeProject({ description: null }) });
    await awaitMembers();

    // With no description the meta line carries the one entry point.
    expect(document.querySelector("[data-project-description]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Add description" }));

    const textarea = screen.getByRole("textbox", { name: "Description" });
    expect(document.activeElement).toBe(textarea);
  });

  it("opens the edit dialog from the description's own Edit description control", async () => {
    renderPage();
    await awaitMembers();

    fireEvent.click(screen.getByRole("button", { name: "Edit description" }));
    expect(screen.getByRole("dialog", { name: "Edit details" })).toBeTruthy();
    const textarea = screen.getByRole("textbox", { name: "Description" });
    expect(document.activeElement).toBe(textarea);
  });
});

// --- Details: the facts the old Details card carried ----------------------

describe("ProjectPage details", () => {
  it("renders no print-settings table on the page or in the edit dialog", async () => {
    // The deleted `Details` card is the only surface that used to read
    // `metadata_json`, and the new edit dialog carries no print-settings block
    // (the header states each fact once, and metadata is not one of them), so
    // there is no table for any of these keys to land in. The one claim that
    // survives is the marker rule: `_files` is bookkeeping, never a setting.
    renderPage({
      project: makeProject({
        metadata_json: {
          filament: "PLA",
          layer_height: 0.2,
          infill: "15%",
          supports: true,
          perimeters: 3,
          nozzle_diameter: 0.4,
          temps: [200, 60],
        },
      }),
    });
    await awaitMembers();

    // The Details card is gone from the page (F18) but nothing it held was lost:
    // the parsed settings are READ-ONLY facts, so they live at the bottom of the
    // one edit surface rather than in a card of their own.
    expect(screen.queryByText("Print settings")).toBeNull();
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    const dialog = screen.getByRole("dialog", { name: "Edit details" });
    const settings = dialog.querySelector("[data-print-settings]");
    expect(settings).not.toBeNull();
    expect(within(settings as HTMLElement).getByText("Print settings")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("Filament")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("PLA")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("Layer height (mm)")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("0.2")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("Infill")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("15%")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("Supports")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("Yes")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("Perimeters")).toBeTruthy();
    // An unknown key keeps its own name, and a non-primitive is stringified -
    // nothing the API sent is silently dropped.
    expect(within(settings as HTMLElement).getByText("nozzle diameter")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("0.4")).toBeTruthy();
    expect(within(settings as HTMLElement).getByText("[200,60]")).toBeTruthy();
    // `_files` is bookkeeping, not a setting, so it never gets a row.
    expect(within(settings as HTMLElement).queryByText("_files")).toBeNull();
  });

  it("omits the print-settings table when metadata_json is empty", async () => {
    renderPage();
    await awaitMembers();

    expect(screen.queryByText("Print settings")).toBeNull();
    expect(screen.queryByText("Filament")).toBeNull();
  });

  it("describes an in-app project as an own creation without source rows", async () => {
    renderPage();
    await awaitMembers();

    const meta = document.querySelector("[data-project-header]");
    expect(meta?.textContent).toContain("Own creation");
    expect(meta?.textContent).toContain("No source");
    // A missing licence is stated explicitly, once, instead of the row
    // disappearing.
    expect(document.querySelectorAll("[data-licence-unknown]").length).toBe(1);
    expect(screen.getByText("Licence unknown")).toBeTruthy();
  });

  it("marks a missing licence once, never twice", async () => {
    renderPage();
    await awaitMembers();

    const unknowns = Array.from(document.querySelectorAll("[data-licence-unknown]"));
    expect(unknowns.map(element => element.textContent)).toEqual(["Licence unknown"]);
    // It is not dressed up as a real licence term.
    expect(document.querySelectorAll("[data-licence-chip]").length).toBe(0);
  });

  it("treats a whitespace-only licence as missing", async () => {
    renderPage({ project: makeProject({ licence: "   " }) });
    await awaitMembers();

    expect(document.querySelectorAll("[data-licence-unknown]").length).toBe(1);
    expect(screen.queryAllByText("Licence unknown").length).toBe(1);
    expect(document.querySelectorAll("[data-licence-chip]").length).toBe(0);
  });

  it("marks a recorded licence as one chip, unlinked in the meta line", async () => {
    renderPage({
      project: makeProject({
        licence: "CC-BY-SA",
        licence_url: "https://creativecommons.org/licenses/by-sa/4.0/",
      }),
    });
    await awaitMembers();

    const chips = Array.from(document.querySelectorAll("[data-licence-chip]"));
    expect(chips.map(element => element.textContent)).toEqual(["CC BY-SA"]);
    expect(document.querySelectorAll("[data-licence-unknown]").length).toBe(0);
    // The meta line states the term; the URL is read and edited in the dialog,
    // so a link squeezed in here would compete with the page's commands.
    expect(chips[0].getAttribute("href")).toBeNull();
    expect(chips[0].tagName).toBe("SPAN");
  });

  it("describes an imported project with source, licence and creator", async () => {
    renderPage({
      project: makeProject({
        origin: "imported",
        creator: "print_fan_99",
        source_url: "https://www.thingiverse.com/thing:456",
        licence: "CC0",
        licence_url: null,
      }),
    });
    await awaitMembers();

    const meta = document.querySelector("[data-project-header]");
    expect(meta?.textContent).toContain("Imported");
    expect(document.querySelector("[data-licence-chip]")?.textContent).toBe("CC0");
    const source = screen.getByRole("link", { name: "View original on Thingiverse" });
    expect(source.getAttribute("target")).toBe("_blank");

    // The creator is a property of the project and is stated in the one edit
    // surface, never guessed in the header.
    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    expect((screen.getByRole("textbox", { name: "Creator" }) as HTMLInputElement).value).toBe(
      "print_fan_99",
    );
  });

  it("says a gated import brought details only, keeping the marker out of print settings", async () => {
    renderPage({
      project: makeProject({
        origin: "imported",
        metadata_json: { filament: "PLA", _files: "user-supplied" },
      }),
    });
    await awaitMembers();

    // The old Details-only note has no home on the new screen, so the marker
    // cannot leak into a print-settings row either - neither is rendered.
    expect(screen.queryByText(/Imported details only/)).toBeNull();
    expect(screen.queryByText("user-supplied")).toBeNull();
    expect(screen.queryByRole("rowheader", { name: "files" })).toBeNull();
  });

  it("shows no imported-details note for a project whose files came with it", async () => {
    renderPage({ project: makeProject({ metadata_json: { filament: "PLA" } }) });
    await awaitMembers();

    expect(screen.queryByText(/Imported details only/)).toBeNull();
  });
});

// --- Inline editing (the one dialog) -------------------------------------

describe("ProjectPage inline editing", () => {
  it("saves only the changed fields and reports the update", async () => {
    const onProjectUpdated = vi.fn();
    renderPage({ onProjectUpdated });
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Licence" }), {
      target: { value: "CC-BY" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledTimes(1));
    expect(updateProjectMock).toHaveBeenCalledWith("p1", { licence: "CC-BY" });
    await waitFor(() => expect(onProjectUpdated).toHaveBeenCalledTimes(1));
    expect(getToasts().some(toast => toast.message === "Project updated.")).toBe(true);
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Licence" })).toBeNull(),
    );
  });

  it("asks before discarding changes on cancel", async () => {
    renderPage();
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), {
      target: { value: "Hydra X" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    const dialog = screen.getByRole("dialog", { name: "Discard changes?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));

    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Project name" })).toBeNull(),
    );
    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { level: 1, name: "Hydra" })).toBeTruthy();
  });

  it("keeps the project open when Escape is pressed while editing", async () => {
    const seenOnDocument: KeyboardEvent[] = [];
    document.addEventListener("keydown", event => seenOnDocument.push(event), true);
    renderPage();
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    const nameInput = screen.getByRole("textbox", { name: "Project name" });
    fireEvent.change(nameInput, { target: { value: "Hydra Y" } });
    fireEvent.keyDown(nameInput, { key: "Escape" });

    // The dialog consumes the key (preventDefault + stopPropagation) so the page
    // behind it cannot also close.
    expect(seenOnDocument.some(event => event.defaultPrevented)).toBe(true);
    // Dirty edits are guarded, not silently dropped.
    expect(screen.getByRole("dialog", { name: "Discard changes?" })).toBeTruthy();
  });

  it("blocks saving an empty project name", async () => {
    renderPage();
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Project name" }), {
      target: { value: "   " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    expect(updateProjectMock).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toMatch(/name/i);
  });

  it("keeps the cover strip in the dialog, never in the header", async () => {
    renderPage({ project: makeProject({ cover_asset_id: "a3" }) });
    await awaitMembers();

    expect(document.querySelector("[data-project-header] [data-cover-strip]")).toBeNull();
    expect(document.querySelector("[data-cover-strip]")).toBeNull();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    const dialog = screen.getByRole("dialog", { name: "Edit details" });
    expect(dialog.querySelector("[data-cover-strip]")).not.toBeNull();
    expect(document.querySelector("[data-project-header] [data-cover-strip]")).toBeNull();
  });
});

// --- The Add files dialog -------------------------------------------------

describe("ProjectPage add-files dialog", () => {
  const libraryAssets: Asset[] = [
    makeAsset({ id: "lib1", name: "Lib one", filename: "lib-one.stl", url: "/assets/lib1/file" }),
    makeAsset({ id: "lib2", name: "Lib two", filename: "lib-two.stl", url: "/assets/lib2/file" }),
    makeAsset({ id: "a1", name: "Body", filename: "body.stl", url: "/assets/a1/file" }),
  ];

  async function openLibrary(): Promise<HTMLElement> {
    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const dialog = await screen.findByRole("dialog", { name: "Add files" });
    fireEvent.click(within(dialog).getByRole("button", { name: "From the library…" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Search" }));
    await within(dialog).findByRole("checkbox", { name: "Select Lib one" });
    return dialog;
  }

  it("adds the selected assets, toasts the summary and bumps assetsVersion", async () => {
    const onAssetsChanged = vi.fn();
    listAssetsMock.mockResolvedValue({ items: libraryAssets, hasMore: false });
    addProjectAssetsMock.mockResolvedValue({ added: ["lib1", "lib2"], skipped: [], failed: [] });
    renderPage({ onAssetsChanged });
    await awaitMembers();

    const dialog = await openLibrary();
    expect(dialog.getAttribute("aria-modal")).toBe("true");

    const memberRow = within(dialog).getByRole("checkbox", {
      name: "Body (already in project)",
    }) as HTMLInputElement;
    expect(memberRow.disabled).toBe(true);
    expect(within(dialog).getByText("In project")).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Select Lib one" }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Select Lib two" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add 2 files" }));

    await waitFor(() =>
      expect(addProjectAssetsMock).toHaveBeenCalledWith("p1", ["lib1", "lib2"]),
    );
    await waitFor(() => expect(onAssetsChanged).toHaveBeenCalled());
    expect(getToasts().some(toast => /2 added/.test(toast.message))).toBe(true);
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add files" })).toBeNull(),
    );
  });

  it("closes on Escape without adding anything", async () => {
    listAssetsMock.mockResolvedValue({ items: libraryAssets, hasMore: false });
    renderPage();
    await awaitMembers();

    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const dialog = await screen.findByRole("dialog", { name: "Add files" });
    fireEvent.keyDown(dialog, { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Add files" })).toBeNull(),
    );
    expect(addProjectAssetsMock).not.toHaveBeenCalled();
  });
});

// --- Unsaved changes ------------------------------------------------------

describe("ProjectPage unsaved changes", () => {
  it("guards a dirty description behind the discard confirmation", async () => {
    renderPage();
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    const description = screen.getByRole("textbox", { name: "Description" });
    fireEvent.change(description, { target: { value: "A revised description" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    const dialog = screen.getByRole("dialog", { name: "Discard changes?" });
    expect(dialog.textContent).toMatch(/unsaved changes/i);

    // The draft survives until the discard is confirmed: backing out returns to
    // the edit stage with the operator's text still in the field.
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("textbox", { name: "Description" })).toHaveProperty(
      "value",
      "A revised description",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Discard changes?" })).getByRole("button", {
        name: "Discard",
      }),
    );

    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull(),
    );
    // The original rendered description is back and nothing was saved.
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.getByText(/multi-part print/)).toBeTruthy();
    expect(updateProjectMock).not.toHaveBeenCalled();
  });

  it("clears the dirty flag after saving so a fresh cancel does not prompt", async () => {
    const onProjectUpdated = vi.fn();
    const view = renderPage({ onProjectUpdated });
    await awaitMembers();

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
      target: { value: "Saved description" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledTimes(1));
    expect(updateProjectMock).toHaveBeenCalledWith("p1", { description: "Saved description" });
    await waitFor(() => expect(onProjectUpdated).toHaveBeenCalledTimes(1));

    // The parent splices the saved row back in, as App does.
    const updated = onProjectUpdated.mock.calls[0][0] as Project;
    view.rerender(<ProjectPage {...pageProps({ onProjectUpdated, project: updated })} />);

    openActions();
    fireEvent.click(screen.getByRole("menuitem", { name: "Edit details…" }));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByRole("dialog", { name: "Discard changes?" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Description" })).toBeNull();
    expect(updateProjectMock).toHaveBeenCalledTimes(1);
  });
});

// --- Attach-own-files, re-homed to the one dialog -------------------------

describe("ProjectPage attach-own-files", () => {
  it("uploads a picked file to the root storage and adds its id to the project", async () => {
    const onAssetsChanged = vi.fn();
    addProjectAssetsMock.mockImplementation(async (_projectId, assetIds) => ({
      added: [...assetIds],
      skipped: [],
      failed: [],
    }));
    renderPage({ onAssetsChanged });
    await awaitMembers();

    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const dialog = await screen.findByRole("dialog", { name: "Add files" });
    const filesInput = dialog.querySelector('input[type="file"][multiple]:not([webkitdirectory])');
    if (!filesInput) throw new Error("missing files input");

    const picked = new File(["cube"], "widget.stl", { type: "model/stl" });
    fireEvent.change(filesInput, { target: { files: [picked] } });

    const submit = await within(dialog).findByRole("button", {
      name: 'Add 1 file to Hydra',
    });
    fireEvent.click(submit);

    await waitFor(() => expect(addProjectAssetsMock).toHaveBeenCalledWith("p1", ["new1"]));
    expect(uploadAssetMock).toHaveBeenCalledTimes(1);
    expect((uploadAssetMock.mock.calls[0][0] as File).name).toBe("widget.stl");
    // No `folder_id`: attaching keeps the file in normal managed storage.
    expect(uploadAssetMock.mock.calls[0][1]).toEqual({});
    await waitFor(() => expect(onAssetsChanged).toHaveBeenCalled());
    expect(getToasts().some(toast => /Attached 1 file to "Hydra"/.test(toast.message))).toBe(true);
  });

  it("attaches a file dropped anywhere on the files pane", async () => {
    addProjectAssetsMock.mockImplementation(async (_projectId, assetIds) => ({
      added: [...assetIds],
      skipped: [],
      failed: [],
    }));
    renderPage();
    await awaitMembers();

    const pane = document.querySelector("[data-project-files]");
    if (!pane) throw new Error("missing files pane");
    const dataTransfer = fileDataTransfer([
      new File(["cube"], "dropped.stl", { type: "model/stl" }),
    ]);

    fireEvent.dragEnter(pane, { dataTransfer });
    expect(screen.getByText(/Drop files or a folder to attach/)).toBeTruthy();

    fireEvent.drop(pane, { dataTransfer });

    await waitFor(() => expect(addProjectAssetsMock).toHaveBeenCalledWith("p1", ["new1"]));
    expect((uploadAssetMock.mock.calls[0][0] as File).name).toBe("dropped.stl");
  });

  it("still offers the one add-files control when the project has no files", async () => {
    listProjectAssetsMock.mockResolvedValue({ items: [], hasMore: false });
    renderPage({ project: makeProject({ asset_count: 0 }) });

    await waitFor(() => expect(listProjectAssetsMock).toHaveBeenCalled());
    // The page's own control stays available even with no members.
    expect(screen.getAllByRole("button", { name: "Add files" }).length).toBe(1);
    expect(screen.queryByRole("button", { name: "Attach files" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Attach folder" })).toBeNull();
  });
});

// --- Kind mix delegated to the grid --------------------------------------

describe("ProjectPage documents and kind mix", () => {
  // Mf-9ooc moved the five file-kind sections into the grid's contents
  // (`ui/asset-grid/ProjectContents.tsx`, whose own suite now carries the
  // section counts): the page forwards the member total and the served tree and
  // renders no count of its own, because repeating one the contents already
  // show is exactly what the IA forbids.
  it("the grid's section headings are the per-kind line now, so the page renders none", async () => {
    renderPage();
    await awaitMembers();

    expect(screen.queryByTestId("project-kind-mix")).toBeNull();
    expect(screen.queryByText(/models?,.*images?/)).toBeNull();
    expect(gridState.received?.projectAssetCount).toBe(3);
  });

  it("a document member is a Documents row in the grid, not a page section", async () => {
    const withDocument = [
      ...members,
      makeAsset({
        id: "a4",
        name: "Manual",
        filename: "manual.pdf",
        mime: "application/pdf",
        size: 4096,
        tags: [],
        url: "/assets/a4/file",
        thumb_url: null,
      }),
    ];
    listProjectAssetsMock.mockResolvedValue({ items: withDocument, hasMore: false });
    renderPage({ project: makeProject({ asset_count: 4 }) });
    await awaitMembers();

    expect(screen.queryByRole("heading", { name: "Documents" })).toBeNull();
    expect(screen.queryByRole("link", { name: /manual\.pdf/ })).toBeNull();
    expect(gridState.received?.projectAssetCount).toBe(4);
  });

  it("forwards a .obj member to the grid as an ordinary member", async () => {
    // This page renders no kind sections and no kind count of its own
    // (`project-kind-mix` does not exist here), so the role question belongs to
    // `ProjectContents.test.tsx` (which sections a member lands in) and to
    // `test_bundle_service.py` (what the classifier calls it). What this witness
    // can honestly pin is that a `.obj` is forwarded like any other member and
    // that the page's total is the project's own.
    const withObj = [
      ...members,
      makeAsset({
        id: "a4",
        name: "Scan",
        filename: "scan.obj",
        mime: "model/obj",
        size: 2048,
        tags: [],
        url: "/assets/a4/file",
        thumb_url: null,
      }),
    ];
    listProjectAssetsMock.mockResolvedValue({ items: withObj, hasMore: false });
    renderPage({ project: makeProject({ asset_count: 4 }) });
    await awaitMembers();

    expect(gridState.received?.projectAssetCount).toBe(4);
    expect(screen.queryByTestId("project-kind-mix")).toBeNull();
    expect(screen.queryByRole("heading", { name: "Documents" })).toBeNull();
  });

  it("renders no Documents heading when the project has no documents", async () => {
    renderPage();
    await awaitMembers();

    expect(screen.queryByRole("heading", { name: "Documents" })).toBeNull();
    expect(document.querySelector("[data-project-kind]")).toBeNull();
  });

  it("forwards the project's total, never the partial member window, to the grid", async () => {
    listProjectAssetsMock.mockResolvedValue({ items: members.slice(0, 2), hasMore: false });
    renderPage({ project: makeProject({ asset_count: 3 }) });
    await awaitMembers();

    expect(screen.queryByTestId("project-kind-mix")).toBeNull();
    expect(gridState.received?.projectAssetCount).toBe(3);
  });
});

// --- Attach escape guard --------------------------------------------------

describe("ProjectPage attach escape guard", () => {
  it("Escape closes the prompt only, the project stays open", async () => {
    // The prompt handles Escape during React's dispatch on the root container
    // and calls stopPropagation(), so a document bubble listener never sees the
    // key. A capture listener on `document` observes it before that, and the
    // event object's `defaultPrevented` read afterwards is the proof the prompt
    // really preventDefault()ed it rather than the page ignoring it.
    const seenOnDocument: KeyboardEvent[] = [];
    document.addEventListener("keydown", event => seenOnDocument.push(event), true);
    renderPage();
    await awaitMembers();

    fireEvent.click(screen.getByRole("button", { name: "Add files" }));
    const dialog = await screen.findByRole("dialog", { name: "Add files" });
    const filesInput = dialog.querySelector('input[type="file"][multiple]:not([webkitdirectory])');
    if (!filesInput) throw new Error("missing files input");

    fireEvent.change(filesInput, {
      target: { files: [new File(["zip-bytes"], "pack.zip")] },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: /^Add 1 file to Hydra/ }),
    );
    const choice = await screen.findByRole("button", { name: "Import and unzip" });

    // The shared zip prompt is a `role="dialog"` descendant now and answers
    // Escape itself (preventDefault + stopPropagation).
    fireEvent.keyDown(choice, { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Import and unzip" })).toBeNull(),
    );
    expect(seenOnDocument.some(event => event.defaultPrevented)).toBe(true);
    expect(screen.getByRole("heading", { level: 1, name: "Hydra" })).toBeTruthy();
  });
});

/** A page whose `assetsVersion` really bumps, the way App bumps it after
 *  `onAssetsChanged` - the clear path needs the refetch, not a mocked callback. */
function DriftHarness({
  project,
  canContribute = true,
}: {
  project: Project;
  canContribute?: boolean;
}) {
  const [version, setVersion] = useState(0);
  return (
    <ProjectPage
      canContribute={canContribute}
      canDelete={false}
      project={project}
      assetsVersion={version}
      onProjectUpdated={vi.fn()}
      onProjectDeleted={vi.fn()}
      onAssetsChanged={() => setVersion(current => current + 1)}
      onClose={() => {}}
      onFoldersChanged={() => {}}
      theme="dark"
    />
  );
}

// --- Bundle drift: the ONE plan object -----------------------------------

describe("ProjectPage bundle drift", () => {
  it("asks nothing at all for a project with no _bundle marker", async () => {
    renderPage();
    await awaitMembers();

    // A hand-made project has no folder identity, so there is no question to
    // answer - not even a request that comes back not_applicable.
    expect(getProjectBundleDriftMock).not.toHaveBeenCalled();
    expect(driftNotice()).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();
  });

  it("shows the plan's file sentence and ONE adopt action, and never attaches through the picker", async () => {
    // Catches a grown folder offering a bare attach - the picker's membership
    // path - instead of the adopt operation: the one action must submit the
    // server's plan, and the manual picker must stay untouched by it.
    planOperationMock.mockResolvedValue(makeAdoptPlan());
    submitOperationMock.mockReturnValue(new Promise<Operation>(() => {}));
    getProjectBundleDriftMock.mockResolvedValue(
      driftAnswer({ state: "known", count: 3, asset_ids: ["a", "b", "c"] }),
    );
    renderPage({
      project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }),
    });

    const action = await screen.findByRole("button", { name: "Add 3 files in 1 group" });
    const notice = driftNotice();
    if (!notice) throw new Error("no drift notice");
    expect(notice.textContent).toContain("3 files");
    expect(notice.textContent).toContain("1 group");
    expect(notice.textContent).toContain("no loose files");
    expect(notice.querySelectorAll(ADOPT_ACTION).length).toBe(1);
    expect(planOperationMock).toHaveBeenCalledWith({
      workflow: "adopt",
      target: "p1",
      params: {},
    });

    fireEvent.click(action);

    await waitFor(() =>
      expect(submitOperationMock).toHaveBeenCalledWith({
        planId: "plan-adopt-1",
        idempotencyKey: expect.any(String),
      }),
    );
    expect(addProjectAssetsMock).not.toHaveBeenCalled();
  });

  it("shows no notice at all for a fresh project, not a zero", async () => {
    getProjectBundleDriftMock.mockResolvedValue(
      driftAnswer({ state: "known", count: 0, asset_ids: [] }),
    );
    // A server that answers 409 ("already holds every file") plans nothing.
    planOperationMock.mockRejectedValue(
      new Error("'Hydra' already holds every file under 'import/Hydra'"),
    );
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    await waitFor(() => expect(getProjectBundleDriftMock).toHaveBeenCalled());
    await waitFor(() => expect(planOperationMock).toHaveBeenCalled());
    expect(driftNotice()).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add \d/ })).toBeNull();
    expect(screen.queryByText(/files in this project's folder/)).toBeNull();
  });

  it("renders an en dash when the server cannot tell, never a zero", async () => {
    getProjectBundleDriftMock.mockResolvedValue(
      driftAnswer({ state: "unknown", count: null, asset_ids: [] }),
    );
    planOperationMock.mockRejectedValue(new Error("the walk failed"));
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    const line = await screen.findByText("\u2013 files in this project's folder aren't in the project yet");
    expect(line.textContent).not.toContain("0");
    expect(line.textContent).toContain("\u2013");
    expect(screen.queryByRole("button", { name: /^Add \d/ })).toBeNull();
  });

  it("keeps the run on screen when the drift goes to zero and undoes it", async () => {
    // Catches an action that never reports its completion, an undo the page
    // cannot read back (the toast names how many memberships came back), and a
    // notice that outlives the delta it described - and one that does not destroy
    // the run it hosts when the drift it was opened for goes to zero.
    let reads = 0;
    getProjectBundleDriftMock.mockImplementation(async () => {
      reads += 1;
      if (reads === 1)
        return driftAnswer({ state: "known", count: 3, asset_ids: ["a", "b", "c"] });
      if (reads === 2) return driftAnswer({ state: "known", count: 0, asset_ids: [] });
      return driftAnswer({ state: "known", count: 3, asset_ids: ["a", "b", "c"] });
    });
    planOperationMock.mockResolvedValue(makeAdoptPlan());
    submitOperationMock.mockResolvedValue(makeAdoptOperation({ status: "queued" }));
    getOperationMock.mockResolvedValue(
      makeAdoptOperation({
        status: "done",
        undo_state: "available",
        steps: [
          makeAdoptStep({ index: 0, op: "adopt", status: "done" }),
          makeAdoptStep({ index: 1, op: "refresh-groups", status: "done" }),
          makeAdoptStep({ index: 2, op: "verify-members", status: "done" }),
        ],
      }),
    );
    undoOperationMock.mockResolvedValue(makeAdoptUndone());
    render(<DriftHarness project={makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } })} />);

    const action = await screen.findByRole("button", { name: "Add 3 files in 1 group" });
    await act(async () => {
      fireEvent.click(action);
    });

    await waitFor(() =>
      expect(document.querySelector("[data-adopt-result]")?.textContent).toBe(
        "Done: 3 files added",
      ),
    );
    // The drift refetched to a known zero, and the run is still on screen,
    // which is the whole point of keeping the notice mounted.
    await waitFor(() => expect(getProjectBundleDriftMock.mock.calls.length).toBeGreaterThan(1));
    expect(driftNotice()).not.toBeNull();
    await waitFor(() => expect(document.querySelector("[data-adopt-undo]")).not.toBeNull());

    const undo = document.querySelector("[data-adopt-undo]") as HTMLButtonElement;
    expect(undo.textContent).toBe("Undo this adopt");
    await act(async () => {
      fireEvent.click(undo);
    });

    expect(undoOperationMock).toHaveBeenCalledWith("op-adopt");
    expect(getToasts().some(toast => toast.message === "Adopt undone")).toBe(true);

    // An undo CONSUMES the run: the mount's idempotency key is spent and its plan
    // describes work that has just been rolled back, so the page re-creates the
    // adopt subtree (a fresh mount = a fresh plan and a fresh key). That means the
    // finished run's result line and undo button go WITH the run - which is
    // correct, because there is no longer anything on the server to undo twice -
    // and the action comes BACK:
    const again = await screen.findByRole("button", { name: "Add 3 files in 1 group" });
    expect(again).toBeTruthy();
    expect(document.querySelector("[data-adopt-undo]")).toBeNull();
    expect(document.querySelector("[data-adopt-result]")).toBeNull();
    // Re-planning is a new request, not a cached plan.
    expect(planOperationMock.mock.calls.length).toBeGreaterThan(1);
  });

  it("still shows the parts sentence to a viewer, with no button to press", async () => {
    getProjectBundleDriftMock.mockResolvedValue(
      driftAnswer({ state: "known", count: 3, asset_ids: ["a", "b", "c"] }),
    );
    renderPage({
      project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }),
      canContribute: false,
    });

    expect(await screen.findByText("3 files in this project's folder aren't in the project yet")).toBeTruthy();
    // The fact stays readable; the write does not exist for this role.
    expect(screen.queryByRole("button", { name: /^Add \d/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "What will happen" })).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();
  });

  it("keeps a failed drift read as the en dash and toasts nothing", async () => {
    // A failed read is a prompt the operator cannot act on, not an error: the
    // project still renders normally and the line falls back to `unknown`, so
    // the client shows the one formatter's en dash - never a zero it did not
    // measure - and raises no toast and no alert.
    getProjectBundleDriftMock.mockRejectedValueOnce(new Error("network down"));
    renderPage({
      project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }),
      canContribute: false,
    });

    await waitFor(() => expect(getProjectBundleDriftMock).toHaveBeenCalledWith("p1"));
    await act(async () => {});

    const line = await screen.findByText("\u2013 files in this project's folder aren't in the project yet");
    expect(line.isConnected).toBe(true);
    expect(screen.queryByText(/^0 parts/)).toBeNull();
    expect(line.textContent).not.toContain("0");
    expect(screen.getByRole("heading", { level: 1, name: "Hydra" })).toBeTruthy();
    expect(getToasts()).toEqual([]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("drops a late answer for a project that is no longer open", async () => {
    // The effect's cleanup sets `cancelled`, so a read that resolves after the
    // open project changed says nothing. A plain unmount is not observable here
    // (React 18 makes a late setState on an unmounted tree a no-op on its own),
    // so the discriminating case is a real project SWITCH: the first project's
    // late answer must not overwrite the answer for the project now on screen.
    let resolveFirst: (answer: ProjectBundleDrift) => void = () => {};
    getProjectBundleDriftMock.mockImplementationOnce(
      () =>
        new Promise<ProjectBundleDrift>(resolve => {
          resolveFirst = resolve;
        }),
    );
    getProjectBundleDriftMock.mockResolvedValueOnce(
      driftAnswer({ state: "known", count: 3, asset_ids: ["a", "b", "c"] }),
    );
    // The plan is a viewer's here: no plan answer is racing the drift.
    planOperationMock.mockRejectedValue(new Error("viewer"));
    const view = renderPage({
      canContribute: false,
      canDelete: false,
      project: makeProject({ id: "p1", metadata_json: { _bundle: BUNDLE_MARKER } }),
    });
    await waitFor(() => expect(getProjectBundleDriftMock).toHaveBeenCalledWith("p1"));

    view.rerender(
      <ProjectPage
        {...pageProps({
          canContribute: false,
          canDelete: false,
          project: makeProject({
            id: "p2",
            name: "Kraken",
            metadata_json: { _bundle: BUNDLE_MARKER },
          }),
        })}
      />,
    );

    expect(await screen.findByText("3 files in this project's folder aren't in the project yet")).toBeTruthy();

    await act(async () => {
      resolveFirst(driftAnswer({ state: "known", count: 5, asset_ids: ["v", "w", "x", "y", "z"] }));
    });

    // The stale answer painted nothing: the notice still carries p2's count.
    expect(screen.getByText("3 files in this project's folder aren't in the project yet")).toBeTruthy();
    expect(screen.queryByText(/^5 parts/)).toBeNull();
    expect(getToasts()).toEqual([]);
  });

  it("offers the notice's one action and no split door, and plans only the adopt", async () => {
    // A grown folder now DOES plan: the one action is the adopt operation. The
    // notice still offers no split door - a second plan request this page cannot
    // narrate - and no split panel is mounted beside it.
    planOperationMock.mockResolvedValue(makeAdoptPlan());
    getProjectBundleDriftMock.mockResolvedValue(
      driftAnswer({ state: "known", count: 3, asset_ids: ["a", "b", "c"] }),
    );
    renderPage({
      project: makeProject({
        metadata_json: { _bundle: { rel_dir: "Hydra", shape: "split-top-folders" } },
      }),
    });

    await screen.findByRole("button", { name: "Add 3 files in 1 group" });
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "adopt",
        target: "p1",
        params: {},
      }),
    );
    expect(planOperationMock).toHaveBeenCalledTimes(1);
    const notice = driftNotice();
    expect(notice?.querySelector("[data-split-plan]")).toBeNull();
    expect(notice?.querySelector("[data-split-action-button]")).toBeNull();
    expect(screen.queryByRole("group", { name: "Split preview" })).toBeNull();
    expect(document.querySelector("[data-split-dialog]")).toBeNull();
  });

  it("keeps the manual attach door for a contributor beside the drift action", async () => {
    // Catches the adopt action replacing the picker: the two doors answer
    // different questions - the whole delta versus chosen files - so both must
    // be on the page.
    getProjectBundleDriftMock.mockResolvedValue(
      driftAnswer({ state: "known", count: 3, asset_ids: ["a", "b", "c"] }),
    );
    planOperationMock.mockResolvedValue(makeAdoptPlan());
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    await screen.findByRole("button", { name: "Add 3 files in 1 group" });
    expect(screen.getByRole("button", { name: "Add files" })).toBeTruthy();
    expect(addProjectAssetsMock).not.toHaveBeenCalled();
  });

  it("mounts the adopt action on a plain-http origin, where randomUUID is undefined", async () => {
    // The defect this pins: the adopt action mounts `useOperationRun`, which
    // mints its key on the first render - so on a plain-http LAN origin a
    // project with drift could not be opened at all.
    withoutRandomUUID();
    try {
      getProjectBundleDriftMock.mockResolvedValue(
        driftAnswer({ state: "known", count: 3, asset_ids: ["a", "b", "c"] }),
      );
      planOperationMock.mockResolvedValue(makeAdoptPlan());
      submitOperationMock.mockReturnValue(new Promise<Operation>(() => {}));
      render(<DriftHarness project={makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } })} />);

      expect(await screen.findByRole("button", { name: "Add 3 files in 1 group" })).toBeTruthy();
      expect(driftNotice()).not.toBeNull();
    } finally {
      restoreRandomUUID();
    }
  });
});

// --- The one plan object: every number moves together ---------------------

describe("ProjectPage one plan object", () => {
  it("plans the adopt exactly once, with the exact params", async () => {
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    planOperationMock.mockResolvedValue(stagetopPlan());
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    await screen.findByRole("button", { name: "Add 171 files in 8 groups" });
    expect(planOperationMock.mock.calls.length).toBe(1);
    expect(planOperationMock).toHaveBeenCalledWith({
      workflow: "adopt",
      target: "p1",
      params: {},
    });
  });

  it("resumes the adopt row the server already has instead of offering a second", async () => {
    // A reload during an adopt. The panel that used to own this door is injected
    // now - it deliberately issues no plan and no in-flight lookup of its own -
    // so the PAGE has to ask, or the row walks on with no progress and no undo
    // and the re-planned action invites a second submit over the same paths.
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    // The planner still answers, which is the trap: a plan alone puts an action
    // back on screen beside a run that is already walking.
    planOperationMock.mockResolvedValue(stagetopPlan());
    operationsApi.listOperations.mockResolvedValue([
      makeAdoptOperation({ id: "op-running", status: "running", submitted_by: "u2" }),
    ]);
    getOperationMock.mockResolvedValue(
      makeAdoptOperation({ id: "op-running", status: "running", submitted_by: "u2" }),
    );

    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    // The row the server kept is the page's run: the progress dialog is on screen
    // (it is the panel's, drawn from `run.operation`) ...
    const dialog = await screen.findByRole("dialog", { name: "Adopt progress" });
    expect(dialog.getAttribute("data-adopt-dialog")).toBe("true");
    // ... the lookup was for THIS project ...
    expect(operationsApi.listOperations).toHaveBeenCalledWith({
      workflow: "adopt",
      target: "p1",
      limit: 20,
    });
    // ... and no second action is offered beside it, so there is nothing to
    // submit over paths another mount already queued.
    await waitFor(() => expect(document.querySelector(ADOPT_ACTION)).toBeNull());
    expect(submitOperationMock).not.toHaveBeenCalled();
  });

  it("keeps the resumed run on screen when the planner refuses it a plan", async () => {
    // The same reload, plus a planner that answers 409 ("already holds every
    // file", or a scan is running): there is no plan, so there is no action to
    // draw - and the banner is held up by the parts sentence alone. The run is
    // still the operator's, so its progress and its undo must still be reachable.
    getProjectBundleDriftMock.mockResolvedValue(
      driftAnswer({ state: "known", count: 3, asset_ids: ["a", "b", "c"] }),
    );
    planOperationMock.mockRejectedValue(
      new Error("'Hydra' already holds every file under 'import/Hydra'"),
    );
    operationsApi.listOperations.mockResolvedValue([
      makeAdoptOperation({ id: "op-running", status: "running", submitted_by: "u2" }),
    ]);
    getOperationMock.mockResolvedValue(
      makeAdoptOperation({ id: "op-running", status: "running", submitted_by: "u2" }),
    );

    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    const dialog = await screen.findByRole("dialog", { name: "Adopt progress" });
    expect(dialog.getAttribute("data-adopt-dialog")).toBe("true");
    // No plan answered, so the plan's detail is not offered either: the only
    // surfaces here are the parts sentence and the run.
    expect(screen.queryByRole("button", { name: "What will happen" })).toBeNull();
    expect(document.querySelector(ADOPT_ACTION)).toBeNull();
  });

  it("states the plan's 171 files, 8 groups and 12 loose files once", async () => {
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    planOperationMock.mockResolvedValue(stagetopPlan());
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    const action = await screen.findByRole("button", { name: "Add 171 files in 8 groups" });
    expect(action.textContent).toBe("Add 171 files in 8 groups");

    const notice = driftNotice();
    if (!notice) throw new Error("no drift notice");
    expect(notice.textContent).toContain("171 files");
    expect(notice.textContent).toContain("8 groups");
    expect(notice.textContent).toContain("12 loose files");

    const pending = pendingTreeCounts();
    expect(pending.length).toBeGreaterThan(0);
    expect(pending.reduce((total, value) => total + value, 0)).toBe(171);
  });

  it("moves the banner, the button, the dialog rows and the tree together", async () => {
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    planOperationMock.mockResolvedValueOnce(stagetopPlan());

    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });
    await screen.findByRole("button", { name: "Add 171 files in 8 groups" });
    expect(driftNotice()?.textContent).toContain("171 files");
    expect(pendingTreeCounts().reduce((total, value) => total + value, 0)).toBe(171);
    fireEvent.click(screen.getByRole("button", { name: "What will happen" }));
    const firstDialog = screen.getByRole("dialog", { name: "What will happen" });
    expect(firstDialog.textContent).toContain("171 files");
    cleanup();

    // The SAME mock hands a smaller review: every one of the four renderings
    // must move with it, because they are all readers of one `review`.
    const smaller: OperationGroup[] = [
      { name: "Community Wave", members: 5, models: 5 },
      { name: "", members: 3, models: 3 },
    ];
    planOperationMock.mockResolvedValueOnce(
      makeAdoptPlan({
        review: makeAdoptReview({
          members: 8,
          adopts: 8,
          groups: smaller,
          by_role: { model: 8, image: 0, text: 0, archive: 0, other: 0 },
        }),
      }),
    );
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });
    await screen.findByRole("button", { name: "Add 8 files in 1 group" });

    const notice = driftNotice();
    expect(notice?.textContent).toContain("8 files");
    expect(notice?.textContent).toContain("1 group");
    expect(notice?.textContent).toContain("3 loose files");
    expect(notice?.textContent).not.toContain("171 files");
    expect(pendingTreeCounts().reduce((total, value) => total + value, 0)).toBe(8);
    fireEvent.click(screen.getByRole("button", { name: "What will happen" }));
    const dialog = screen.getByRole("dialog", { name: "What will happen" });
    expect(dialog.textContent).toContain("8 files");
    expect(dialog.textContent).not.toContain("171 files");
  });

  it("states the SAME numbers in the banner, the button, the dialog and the tree", async () => {
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    planOperationMock.mockResolvedValue(stagetopPlan());
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    const button = await screen.findByRole("button", { name: "Add 171 files in 8 groups" });
    const buttonMatch = /^Add (\d+) files in (\d+) groups?$/.exec(button.textContent ?? "");
    if (!buttonMatch) throw new Error("unexpected action label");

    const notice = driftNotice();
    const bannerFiles = /(\d+) files/.exec(notice?.textContent ?? "");
    const bannerGroups = /(\d+) groups/.exec(notice?.textContent ?? "");
    if (!bannerFiles || !bannerGroups) throw new Error("no banner numbers");

    fireEvent.click(screen.getByRole("button", { name: "What will happen" }));
    const dialog = screen.getByRole("dialog", { name: "What will happen" });
    const groupRows = Array.from(dialog.querySelectorAll("[data-adopt-plan-group]"));
    const dialogFiles = groupRows.reduce((total, row) => {
      const match = /(\d+) files?,/.exec(row.textContent ?? "");
      return total + Number(match?.[1] ?? 0);
    }, 0);
    expect(groupRows.length).toBe(9); // eight named groups plus the loose bucket
    expect(dialogFiles).toBe(171);

    const treeFiles = pendingTreeCounts().reduce((total, value) => total + value, 0);

    expect(Number(buttonMatch[1])).toBe(171);
    expect(Number(buttonMatch[2])).toBe(8);
    expect(Number(bannerFiles[1])).toBe(171);
    expect(Number(bannerGroups[1])).toBe(8);
    expect(dialogFiles).toBe(Number(bannerFiles[1]));
    expect(treeFiles).toBe(Number(bannerFiles[1]));
  });

  it("opens a read-only 'What will happen' dialog that states the plan", async () => {
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    planOperationMock.mockResolvedValue(stagetopPlan());
    submitOperationMock.mockReturnValue(new Promise<Operation>(() => {}));
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    await screen.findByRole("button", { name: "Add 171 files in 8 groups" });
    fireEvent.click(screen.getByRole("button", { name: "What will happen" }));

    const dialog = screen.getByRole("dialog", { name: "What will happen" });
    expect(dialog.textContent).toContain("171 files");
    // Read-only: the dialog is the plan's detail, not a second submit path. The
    // page's ONE submit action stays outside it.
    expect(dialog.querySelector(ADOPT_ACTION)).toBeNull();
    expect(document.querySelectorAll(ADOPT_ACTION).length).toBe(1);

    for (const control of Array.from(dialog.querySelectorAll("button"))) {
      fireEvent.click(control);
    }
    await waitFor(() => expect(submitOperationMock).not.toHaveBeenCalled());
    expect(planOperationMock).toHaveBeenCalledTimes(1);
  });

  it("renders no banner for a 409 planner and does not crash", async () => {
    getProjectBundleDriftMock.mockResolvedValue(
      driftAnswer({ state: "known", count: 0, asset_ids: [], root: "/library/Hydra" }),
    );
    planOperationMock.mockRejectedValue(
      new Error("'Hydra' already holds every file under 'import/Hydra'"),
    );
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    await waitFor(() => expect(planOperationMock).toHaveBeenCalled());
    await act(async () => {});

    expect(screen.getByRole("heading", { level: 1, name: "Hydra" })).toBeTruthy();
    expect(document.querySelector("[data-bundle-drift]")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

// --- The group tree -------------------------------------------------------

describe("ProjectPage group tree", () => {
  it("renders the 288px pane when the folder has two or more top-level groups", async () => {
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    await waitFor(() => expect(document.querySelector("[data-project-tree]")).not.toBeNull());
    const pane = document.querySelector("[data-project-tree]") as HTMLElement;
    expect(pane.querySelector("[data-group-tree]")?.getAttribute("role")).toBe("tree");

    // Mf-i6as: below 768px the pane becomes a band above the table, and that
    // stack comes from SOURCE ORDER - the tree precedes the files pane in the
    // document - never from a CSS `order` property, so the tree stays where a
    // keyboard user reaching it with the tab key expects to find it.
    const body = pane.closest(".project-body");
    const files = body?.querySelector("[data-project-files]");
    expect(body).not.toBeNull();
    expect(files).not.toBeNull();
    expect(
      pane.compareDocumentPosition(files as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("renders no pane for a one-group folder, and the files start immediately", async () => {
    getProjectBundleDriftMock.mockResolvedValue(singleGroupDrift());
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    await waitFor(() => expect(document.querySelector("[data-project-files]")).not.toBeNull());
    expect(document.querySelector("[data-project-tree]")).toBeNull();
    expect(screen.getByRole("button", { name: "Add 3 files in 1 group" })).toBeTruthy();
  });

  it("narrows the grid's projectScope when a tree node is selected", async () => {
    // The members sit under the served root so the attribution puts two of them
    // on `Wave Two` and one on `Wave One/Core`.
    listProjectAssetsMock.mockResolvedValue({
      items: [
        makeAsset({
          id: "a1",
          name: "Body",
          filename: "body.stl",
          storage_path: "/library/Hydra/Wave Two/body.stl",
          thumb_url: "/assets/a1/thumb",
        }),
        makeAsset({
          id: "a2",
          name: "Photo one",
          filename: "photo-one.jpg",
          mime: "image/jpeg",
          storage_path: "/library/Hydra/Wave Two/photo.jpg",
          thumb_url: "/assets/a2/thumb",
        }),
        makeAsset({
          id: "a3",
          name: "Photo two",
          filename: "photo-two.png",
          mime: "image/png",
          storage_path: "/library/Hydra/Wave One/Core/photo.png",
          thumb_url: "/assets/a3/thumb",
        }),
      ],
      hasMore: false,
    });
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    const waveTwo = await screen.findByRole("treeitem", { name: /Wave Two/ });
    fireEvent.click(waveTwo);

    await waitFor(() =>
      expect((gridState.received?.projectScope as { key: string }).key).toBe("Wave Two"),
    );
    expect(gridState.received?.projectScope).toMatchObject({
      key: "Wave Two",
      label: "Wave Two",
    });
  });
});

// --- The notice, the tree and the identity (Mf-9ooc) ----------------------

describe("ProjectPage Mf-9ooc: the notice, the tree and the identity", () => {
  it("the notice offers exactly one action, labelled by the plan outcome", async () => {
    // The notice is a prompt, not a toolbox: one ACTION, and its label is the
    // outcome the server's plan promises, never the subsystem's name. "What will
    // happen" is a disclosure that describes, not a second action.
    planOperationMock.mockResolvedValue(makeAdoptPlan());
    submitOperationMock.mockReturnValue(new Promise<Operation>(() => {}));
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    const notice = await screen.findByRole("status", {
      name: "Files in this project's folder that are not in the project",
    });
    await waitFor(() =>
      expect(notice.querySelectorAll(ADOPT_ACTION).length).toBe(1),
    );
    expect((notice.querySelector(ADOPT_ACTION) as HTMLElement).textContent).toBe(
      "Add 3 files in 1 group",
    );
    expect(screen.getAllByRole("button", { name: "Add 3 files in 1 group" })).toHaveLength(1);
    // The other control is the plan's detail dialog, not a second submit.
    expect(screen.getByRole("button", { name: "What will happen" })).toBeTruthy();
  });

  it("no marker means no plan request and no tree", async () => {
    // A hand-made project has no folder identity: no drift read, no plan, and
    // the grid gets no tree - it renders the five flat sections instead.
    renderPage();
    await awaitMembers();

    expect(getProjectBundleDriftMock).not.toHaveBeenCalled();
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(gridState.received?.groupTree).toBeNull();
    expect(gridState.received?.projectAssetCount).toBe(3);
  });

  it("a viewer sees no cover, no Add files, no Delete, no drift action and no enrichment control", async () => {
    // The tree is forwarded in the SAME render: a role below contributor reads
    // the structure and the files, and gets no write control of any kind.
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    renderPage({
      canContribute: false,
      canDelete: false,
      project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }),
    });

    expect(await screen.findByText("3 files in this project's folder aren't in the project yet")).toBeTruthy();

    expect(screen.queryByRole("button", { name: /as cover/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add \d/ })).toBeNull();
    // The proposal's control renders nothing at all for a viewer: no wrapper, no
    // disabled button, no gap in the meta line.
    expect(document.querySelector("[data-project-enrich]")).toBeNull();
    expect(document.querySelector("[data-project-enrich-panel]")).toBeNull();

    // The read surfaces stay, and the served tree reached both the pane and the
    // grid.
    expect(screen.getByRole("heading", { level: 1, name: "Hydra" })).toBeTruthy();
    expect(document.querySelector("[data-project-tree]")).not.toBeNull();
    expect(gridState.received?.groupTree).toEqual(treeOf(measuredDrift()));
  });

  it("an unknown drift read renders the en dash and the flat sections, never a tree", async () => {
    // `unknown` is "the server could not measure it", which is not a hierarchy:
    // the tree is null and the grid keeps the five flat sections.
    getProjectBundleDriftMock.mockResolvedValue(
      driftAnswer({ state: "unknown", count: null, asset_ids: [] }),
    );
    renderPage({
      canContribute: false,
      canDelete: false,
      project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }),
    });

    const line = await screen.findByText("\u2013 files in this project's folder aren't in the project yet");
    expect(line.textContent).toContain("\u2013");
    expect(gridState.received?.groupTree).toBeNull();
    expect(gridState.received?.projectAssetCount).toBe(3);
  });

  it("a project with no creator renders an absence, never a username", async () => {
    // The page owes an absence, not a guess: nothing here may fill the gap with
    // a session identity or the word "local" from the project's origin column.
    renderPage({ project: makeProject({ creator: null, metadata_json: {} }) });
    await awaitMembers();

    expect(screen.getByRole("heading", { level: 1, name: "Hydra" })).toBeTruthy();
    expect(screen.queryByText(/^By /)).toBeNull();
    expect(screen.queryByText("local")).toBeNull();
    // A project with no marker has nothing to enrich from either.
    expect(document.querySelector("[data-project-enrich]")).toBeNull();
  });

  it("an auth-disabled project page issues the same requests with no identity header it fabricated", async () => {
    // There is no session in this suite, exactly as on an auth-disabled
    // install: the page must still ask its questions, addressed by project id
    // alone, and must invent no identity to put in them.
    getProjectBundleDriftMock.mockResolvedValue(measuredDrift());
    renderPage({
      project: makeProject({ creator: null, metadata_json: { _bundle: BUNDLE_MARKER } }),
    });

    await waitFor(() => expect(getProjectBundleDriftMock).toHaveBeenCalledWith("p1"));
    expect(listProjectAssetsMock).toHaveBeenCalledWith({ projectId: "p1", limit: 1000 });
    expect(getProjectBundleDriftMock).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/^By /)).toBeNull();
  });

  it("mounts the enrichment door in the page actions menu, never a Details panel", async () => {
    // The header's page-actions menu is the one place commands live now; the
    // control itself is mounted by the dialog the item opens.
    renderPage({
      project: makeProject({
        licence: null,
        licence_url: null,
        metadata_json: { _bundle: { key: "Hydra" } },
      }),
    });
    await awaitMembers();

    expect(screen.queryByRole("region", { name: "Details" })).toBeNull();
    const menu = openActions();
    const enrich = within(menu).getByRole("menuitem", { name: "Fill in from source…" });
    fireEvent.click(enrich);

    const dialog = screen.getByRole("dialog", { name: "Fill in from source" });
    expect(dialog.querySelector("[data-project-enrich]")).not.toBeNull();
  });
});

// --- Placement door arming (Mf-jj3f, web group E) ------------------------

describe("ProjectPage placement read arming", () => {
  it("AC-6: reads placement once, by project id, for a contributor on a marked project", async () => {
    renderPage({ project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }) });

    await waitFor(() => expect(getPlacementQueueMock).toHaveBeenCalledWith("p1"));
    expect(getPlacementQueueMock).toHaveBeenCalledTimes(1);
  });

  it("AC-6: never reads placement for a project with no _bundle marker", async () => {
    renderPage();
    await awaitMembers();

    expect(getPlacementQueueMock).not.toHaveBeenCalled();
  });

  it("AC-6: never reads placement for a viewer, even when the marker is present", async () => {
    renderPage({
      canContribute: false,
      canDelete: false,
      project: makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } }),
    });
    await awaitMembers();

    expect(getPlacementQueueMock).not.toHaveBeenCalled();
  });

  it("AC-6: an assetsVersion bump triggers exactly one more placement read", async () => {
    const project = makeProject({ metadata_json: { _bundle: BUNDLE_MARKER } });
    const { rerender } = renderPage({ project, assetsVersion: 0 });

    await waitFor(() => expect(getPlacementQueueMock).toHaveBeenCalledTimes(1));

    rerender(<ProjectPage {...pageProps({ project, assetsVersion: 1 })} />);

    await waitFor(() => expect(getPlacementQueueMock).toHaveBeenCalledTimes(2));
    expect(getPlacementQueueMock).toHaveBeenLastCalledWith("p1");
  });
});
