// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// App's own imports from the barrel, as a fixed object: the review queue
// reaches the API through `useBundleDetect`'s domain module instead.
//
// `listProjects` is a hoisted spy rather than `async () => []`: the project-list
// witnesses below have to control what it answers per call, and one of them
// leaves it UNRESOLVED so the card on screen can only be App's own state. The
// list is read when the `/projects` destination is open - there is no boot seed
// any more, because the URL decides the destination - so every witness here
// counts the read at the moment a destination opens.
const { listProjectsSpy } = vi.hoisted(() => ({ listProjectsSpy: vi.fn() }));

vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  FORBIDDEN_MESSAGE: "Your role does not allow this action.",
  apiHealth: vi.fn(async () => ({ ok: true, auth_required: true })),
  fileUrl: vi.fn((rel: string) => rel),
  getApiBase: vi.fn(() => "http://localhost:8000"),
  getAssetCounts: vi.fn(async () => ({ total: 0, unfiled: 0, missing: 0 })),
  getMe: vi.fn(async () => ({
    id: "u1",
    username: "contributor",
    email: null,
    role: "contributor",
    disabled: false,
    kind: "local",
  })),
  listProjects: listProjectsSpy,
  // The Missing queue's table reads its rows from the barrel through
  // `useAssetList`, exactly as the Library grid does. Empty answers keep this
  // file about queue addressability and out of the network.
  listAssets: vi.fn(async () => ({ items: [], hasMore: false })),
  listTags: vi.fn(async () => []),
  listCreators: vi.fn(async () => []),
  listFolders: vi.fn(async () => []),
  logout: vi.fn(async () => {}),
  refreshToken: vi.fn(),
}));

vi.mock("../lib/api/bundles", () => ({
  // A value, not a type: `BundleReviewView` reads the cap to slice the bulk
  // request, so the mock has to answer it or the render throws.
  ENRICH_MAX_KEYS: 25,
  getBundleReport: vi.fn(),
  setBundleDismissed: vi.fn(),
}));

// The operations queue reads its ledger from the domain module, never the barrel
// mocked above, so the read lives here. `queueReads` is a hoisted spy for the
// reason `listProjects` is: the read count, and the page it asks for, are what
// these witnesses measure. The original is spread back so Cancel, Undo and the
// shared progress dialog keep their real behaviour.
//
// The same module ALSO backs the shell's active-work chip, which issues four
// `GET /operations?state=` probes at every app mount. Those are answered by
// their own spy, so the chip stays hidden and the probes never land in the
// queue's read counts: the two readers are told apart by the `state` token,
// which the queue's own filters only ever send empty. `done` is one of the
// chip's probes since Mf-hhg7 (its fifth read narrates the newest finish): the
// token is the chip's, not a queue filter, so a queue read can never be counted
// as one.
const operationsApi = vi.hoisted(() => ({
  queueReads: vi.fn(),
  activeWorkProbes: vi.fn(async () => [] as unknown[]),
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
  // Inlined rather than shared with the hook: a module-level const is still in
  // its temporal dead zone when this hoisted factory first runs.
  activeWorkStates: ["queued", "running", "cancelling", "failed", "done"],
}));
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  listOperations: (params?: { state?: string }) =>
    params?.state && operationsApi.activeWorkStates.includes(params.state)
      ? operationsApi.activeWorkProbes()
      : operationsApi.queueReads(params),
  planOperation: operationsApi.planOperation,
  submitOperation: operationsApi.submitOperation,
}));

// The placement and adoptions hooks read the projects domain module, never the
// barrel mocked above. The original is spread back so `listProjects` keeps its
// real shape while the two appended queues answer with comparable counts.
vi.mock("../lib/api/projects", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/projects")>()),
  getPlacementQueue: vi.fn(async () => ({
    rows: [],
    counts: {
      moves: 2,
      blocked: 0,
      decided: 2,
      in_place: 0,
      never_measured: 0,
      not_candidate: 0,
      unreadable: 0,
    },
    import_area: "import",
  })),
  getAdoptionQueue: vi.fn(async () => ({
    rows: [],
    counts: { projects: 0, files: 0, unreadable: 0 },
  })),
}));

// A viewer's Review entry resolves to the imports queue, so its run read has to
// answer without touching the network - and so does every other queue the
// addressability witnesses open (the missing queue reads the scan status, the
// trash queue its listing).
vi.mock("../lib/api/settings", () => ({
  getImportRuns: vi.fn(async () => ({ runs: [], total: 0, limit: 1, offset: 0 })),
  getImportRun: vi.fn(),
  getMountImportStatus: vi.fn(async () => ({
    status: "done",
    running: false,
    outcome: "registered",
    mode: "copy",
    root: "/models",
    reason: null,
    error: null,
    started_at: 1_700_000_000,
    finished_at: 1_700_000_042,
    registered: 0,
    known: 0,
    ignored: 0,
    failed: 0,
    rejected: 0,
    discovered: 0,
    skipped: 0,
    errors: [],
  })),
  getLibraryScanStatus: vi.fn(async () => ({
    running: false,
    started_at: null,
    finished_at: null,
    registered: 0,
    known: 0,
    ignored: 0,
    missing: 0,
    failed: 0,
    errors: [],
  })),
  startLibraryScan: vi.fn(),
}));

vi.mock("../lib/api/trash", () => ({
  getTrash: vi.fn(async () => ({ entries: [], total_size: 0 })),
  purgeTrash: vi.fn(),
}));

vi.mock("../lib/api/vocabulary", () => ({
  // The whole `VocabularyList` shape, because the queue reads the envelope and not
  // just the rows: the pager's totals, the per-kind counts the tab badges and the
  // header pill read, and the two sentences about the stored numbers.
  fetchVocabulary: vi.fn(async () => ({
    revision: "r1",
    makers: [],
    systems: [],
    counts: { suggested: 0, confirmed: 0, rejected: 0 },
    limit: 100,
    offset: 0,
    totals: { makers: 0, systems: 0 },
    kind_counts: {
      maker: { suggested: 0, confirmed: 0, rejected: 0 },
      system: { suggested: 0, confirmed: 0, rejected: 0 },
    },
    impact: { as_of: null, stale: false, stale_reasons: [], computed: 0, total: 0, pending: 0 },
    rank: { stamp: "rank-stamp", computed: 0 },
  })),
  decideVocabulary: vi.fn(),
  undoVocabulary: vi.fn(),
}));

// The bar's theme picker reads the real `THEME_OPTIONS`, so only the three
// storage/theme functions are replaced.
vi.mock("../lib/settings", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/settings")>()),
  loadSettings: () => ({
    slicer: { enabled: false, selected: "orca" },
    engraving: { enabled: false, selected: "lightburn" },
    theme: { selected: "light" },
    makerworld: { cookie: "" },
    thingiverse: { cookie: "" },
    imports: { rememberCookies: false },
    network: { publicUrl: "" },
    previews: { mode: "automatic" },
  }),
  saveSettings: () => {},
  resolveTheme: () => "light",
}));

// The rail's location picker (`/library*` only). It is a landmark of its own
// (`aria-label="Main"`) and nothing in this file asserts its contents, so a
// stub is enough; the `Destinations` nav beside it is the real one, because
// that is where every destination lives now.
vi.mock("./Sidebar", async () => {
  const react = await import("react");
  return { default: () => react.createElement("aside", { "aria-label": "Main" }) };
});

// The stateful shape App needs, for the reason the brief names: a stub that
// prints a constant cannot show a NEW row arriving, which is the whole assertion
// here. It keeps the `"Project view"` text every other test in this file leans
// on. The read-outs are `data-testid` paragraphs rather than roles because they
// are read whole (an id list, a joined field string), not matched by name.
vi.mock("./ProjectView", async () => {
  const react = await import("react");
  function ProjectViewStandIn({
    projects,
    selectedProjectId,
  }: {
    projects?: Array<{ id: string; name: string; asset_count: number; cover_thumb_url: string | null }> | null;
    selectedProjectId?: string | null;
  }) {
    const rows = projects ?? [];
    return react.createElement(
      "div",
      null,
      react.createElement("p", null, "Project view"),
      react.createElement(
        "p",
        { "data-testid": "project-ids" },
        rows.map(project => project.id).join(","),
      ),
      react.createElement(
        "p",
        { "data-testid": "project-names" },
        rows.map(project => project.name).join(","),
      ),
      react.createElement(
        "p",
        { "data-testid": "project-fields" },
        rows
          .map(
            project =>
              `${project.id}/${project.asset_count}/${project.cover_thumb_url ?? "no-cover"}`,
          )
          .join("|"),
      ),
      react.createElement("p", { "data-testid": "open-project" }, selectedProjectId ?? "none"),
    );
  }
  return { default: ProjectViewStandIn };
});

// The grid is a stub here, so the picker's append is exercised through a button
// that calls the callback App hands the grid. The real grid→picker
// threading is pinned in `AssetGrid.project.test.tsx` and the real picker in
// `ProjectPickerDialog.test.tsx`: three links, each tested through its own real
// implementation, none of them stubbed for a second test.
const pickerCreatedRow = vi.hoisted(() => ({
  id: "p-from-picker",
  name: "Picked by hand",
}));

vi.mock("./asset-grid/AssetGrid", async () => {
  const react = await import("react");
  return {
    default: ({ onProjectCreated }: { onProjectCreated?: (project: unknown) => void }) =>
      react.createElement(
        "div",
        null,
        "Asset grid",
        react.createElement(
          "button",
          {
            type: "button",
            "data-testid": "simulate-picker-append",
            onClick: () => onProjectCreated?.({ ...pickerCreatedRow }),
          },
          "Report a project the picker created",
        ),
      ),
  };
});
vi.mock("./settings/Settings", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", null, "Settings view") };
});
vi.mock("./AuditLog", () => ({ default: () => null }));
vi.mock("./UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./Login", () => ({ default: () => null }));

import App from "./App";
import { getAssetCounts, getMe } from "../lib/api";
import type { Project } from "../lib/api/projects";
import { getBundleReport, setBundleDismissed, type BundleDetectItem, type BundleReport } from "../lib/api/bundles";
import { getTrash } from "../lib/api/trash";
import {
  planOperation,
  submitOperation,
  type Operation,
  type OperationPlan,
} from "../lib/api/operations";
import { storeToken } from "../lib/auth";
import { queueLabel } from "./review/queues";

const getBundleReportMock = vi.mocked(getBundleReport);
const planOperationMock = vi.mocked(planOperation);
const submitOperationMock = vi.mocked(submitOperation);
const setBundleDismissedMock = vi.mocked(setBundleDismissed);
/** The shell's whole-library counts read: the one thing a `onProjectsChanged`
 *  notification still moves that the `/projects` destination does not move by
 *  itself. */
const getAssetCountsMock = vi.mocked(getAssetCounts);
/** The queue's own ledger reads. The shell's active-work probes go to their own
 *  spy (see the module mock), so this count is the queue's and nothing else's. */
const listOperationsMock = operationsApi.queueReads;

/** The queue's own page reads: everything with an `offset`. */
function pageReads(): unknown[][] {
  return listOperationsMock.mock.calls.filter(
    ([params]) => (params as { offset?: number } | undefined)?.offset !== undefined,
  );
}

/** The badge's unfiltered read: a bare page, no filters and no offset. */
function countReads(): unknown[][] {
  return listOperationsMock.mock.calls.filter(
    ([params]) => (params as { offset?: number } | undefined)?.offset === undefined,
  );
}

/** jsdom may resolve `window.localStorage` to undefined; install a real one. */
function installMemoryStorage(): void {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, value);
    },
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

function makeBundle(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return {
    key: "Moai",
    rel_path: "Moai",
    title: "Moai statue",
    name_suggestion: "Moai statue",
    creator: "sculpteo",
    licence: "CC BY",
    licence_url: null,
    source_url: null,
    detector: "thingiverse-readme",
    confidence: "high",
    metadata_shape: "one-project",
    description_excerpt: null,
    model_count: 1,
    image_count: 1,
    text_count: 0,
    other_count: 0,
    cover: {
      asset_id: null,
      rel_path: null,
      reason: "largest-image-unregistered",
      url: null,
      thumb_url: null,
    },
    assets_total: 2,
    status: "ready",
    blocked_reason: null,
    archive: null,
    existing_project_id: null,
    existing_project_name: null,
    dismissed: false,
    ...overrides,
  };
}

function makeReport(bundles: BundleDetectItem[]): BundleReport {
  const ready = bundles.filter(row => row.status === "ready").length;
  return {
    root: "",
    truncated: false,
    counts: {
      total: bundles.length,
      // Every row this fixture builds is on the wire: nothing is withheld.
      offered: bundles.length,
      withheld: 0,
      high: bundles.filter(row => row.confidence === "high").length,
      low: bundles.filter(row => row.confidence === "low").length,
      ready,
      blocked: bundles.length - ready,
      dismissed: bundles.filter(row => row.dismissed).length,
      already_created: bundles.filter(row => row.existing_project_id).length,
    },
    bundles,
    stale_dismissals: [],
  };
}

/** One bundle awaiting a decision, one dismissed: the badge must say 1. */
const FIRST_REPORT = makeReport([
  makeBundle(),
  makeBundle({ key: "Old", title: "Old bundle", dismissed: true }),
]);

/** The same walk after Moai became a project: nothing awaits a decision. */
const SECOND_REPORT = makeReport([
  // A name alone was the lie this ticket removes: the wire names the id and
  // derives the name, never a friendly string with no identity behind it.
  makeBundle({
    existing_project_id: "3f2a6c1e-8f4b-4c7d-9a1e-2b5c8d0f4a61",
    existing_project_name: "Moai statue",
  }),
  makeBundle({ key: "Old", title: "Old bundle", dismissed: true }),
]);

/** The same walk after Moai was dismissed: nothing awaits a decision either. */
const DISMISSED_REPORT = makeReport([
  makeBundle({ dismissed: true }),
  makeBundle({ key: "Old", title: "Old bundle", dismissed: true }),
]);

/** The rail's Review link exists only once `/me` answers, so this waits for the
 *  role. `App` takes no props any more: the address bar is the only starting
 *  state, and `startAt` is how a test puts it there.
 *
 *  Nothing is seeded into the project list either - it is read when the
 *  `/projects` destination is open - so a witness that cares about the read count
 *  watches a destination open rather than passing a boot seed.
 */
async function renderApp(): Promise<void> {
  render(<App />);
  await screen.findByRole("link", { name: "Review" });
}

function makeProject(id: string, name: string): Project {
  return {
    id,
    name,
    description: null,
    creator: null,
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "own",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 3,
    total_size: 4096,
    metadata_json: {},
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

/** What the Projects destination can actually see, read out of the stand-in. */
function projectViewReadout(): {
  ids: string[];
  names: string[];
  fields: string[];
  open: string;
} {
  const text = (testId: string): string =>
    document.querySelector(`[data-testid="${testId}"]`)?.textContent ?? "";
  const ids = text("project-ids");
  const names = text("project-names");
  const fields = text("project-fields");
  return {
    ids: ids ? ids.split(",") : [],
    names: names ? names.split(",") : [],
    fields: fields ? fields.split("|") : [],
    open: text("open-project"),
  };
}

/** The grid's stand-in button that calls the append callback App threads to the
 *  grid. Found by attribute, because it is not the only button on the Library
 *  screen and the append has to be reachable from the destination that holds
 *  the grid. */
function clickPickerAppend(): void {
  const node = document.querySelector('[data-testid="simulate-picker-append"]');
  if (!node) throw new Error("no simulated picker append");
  fireEvent.click(node);
}

/** One `POST /bundles/create` answer, shaped the way the wire answers: counters
 *  plus one result per key, with the `project_id` the server sends. */
/** The plan a `create-project` door is issued from. The plan names the one
 *  project the create will make: its name, root and member count. */
function createPlan(target: string): OperationPlan {
  return {
    plan_id: `plan-create:${target}`,
    workflow: "create-project",
    target,
    steps: [{ index: 0, op: "create-project", summary: "create 1 project" }],
    review: {
      workflow: "create-project",
      target,
      moves: 0,
      creates: 1,
      adopts: 0,
      deletes: 0,
      members: 3,
      groups: [],
      cover: null,
      excluded: [],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [{ name: "Moai statue", root: target, members: 3 }],
    },
  };
}

/** One finished `create-project` row: what the runner leaves behind, with the
 *  project it made in the create step's own result. */
function createOperation(target: string, projectId: string | null): Operation {
  return {
    id: `op-create:${target}`,
    workflow: "create-project",
    target,
    status: "done",
    submitted_by: "contributor",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:01Z",
    finished_at: "2026-01-01T00:00:02Z",
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [
      {
        index: 0,
        op: "create-project",
        status: "done",
        result: { status: "created", name: "Moai statue", project_id: projectId },
        error: null,
        started_at: null,
        finished_at: null,
      },
    ],
  };
}

/** The detail pane's create door: press the trigger, then approve the review. */
async function createActiveRow(): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name: "Create project" }));
  fireEvent.click(await screen.findByRole("button", { name: "Create 'Moai statue' from 3 files" }));
}

/** The bundle queue's table. It is a `role="grid"` of `role="row"`s now, and the
 *  data rows are the ones carrying `data-bundle-row` - the header row does not. */
function bundleGrid(): HTMLElement {
  return screen.getByRole("grid", { name: "Bundles to confirm" });
}

function bundleRows(): HTMLElement[] {
  return Array.from(bundleGrid().querySelectorAll<HTMLElement>("tr[data-bundle-row]"));
}

/** The segment bar's radio, named `"<label>: <count>"`. */
function segmentRadio(label: string): HTMLElement {
  return screen.getByRole("radio", { name: new RegExp(`^${label}: \\d+$`) });
}

function openQueueLink(): HTMLElement {
  return screen.getByRole("link", { name: "Review" });
}

/** One queue row in the Review tablist. The tab carries its own count testid, so
 *  it is also the row's handle here. */
function queueTab(key: string): HTMLElement {
  return screen.getByTestId(`review-count-${key}`);
}

function pathname(): string {
  return window.location.pathname;
}

/** Puts the address bar at `path` without a navigation, the way a deep link
 *  arrives. The URL is the only starting state App has now. */
function startAt(path: string): void {
  window.history.replaceState(null, "", path);
}

function badgeText(): string {
  // The tab's text also carries its label, so read only the count span.
  return screen.getByTestId("review-count-bundles").querySelector(".sidebar-count")?.textContent ?? "";
}

/** Resolves after real timers have had a chance to fire anything they hold. */
function settle(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

beforeEach(() => {
  installMemoryStorage();
  storeToken("access-token");
  // Every test starts at a real destination, because the address bar is the only
  // place the shell keeps "where am I".
  startAt("/library");
  vi.mocked(getMe).mockReset();
  vi.mocked(getMe).mockResolvedValue({
    id: "u1",
    username: "contributor",
    email: null,
    role: "contributor",
    disabled: false,
    kind: "local",
  });
  listProjectsSpy.mockReset();
  listProjectsSpy.mockResolvedValue([]);
  getBundleReportMock.mockReset();
  getBundleReportMock.mockResolvedValue(FIRST_REPORT);
  planOperationMock.mockReset();
  planOperationMock.mockImplementation(async input => createPlan(input.target));
  submitOperationMock.mockReset();
  submitOperationMock.mockImplementation(async () => createOperation("Moai", "project-moai"));
  setBundleDismissedMock.mockReset();
  setBundleDismissedMock.mockResolvedValue({ dismissed: ["Moai"], stale_dismissals: [] });
  // The queue's ledger reads are empty unless a witness says otherwise, so
  // opening the Operations queue costs no undefined-shaped state.
  listOperationsMock.mockReset();
  listOperationsMock.mockResolvedValue([]);
  operationsApi.activeWorkProbes.mockClear();
  // `mockClear`, not `mockReset`: the barrel mock's own answer has to survive.
  getAssetCountsMock.mockClear();
});

afterEach(() => {
  cleanup();
  startAt("/");
});

describe("App review destination", () => {
  it("does not walk the library before Review is entered", async () => {
    await renderApp();
    await settle(30);

    expect(getBundleReportMock).not.toHaveBeenCalled();
    // The count belongs to the queue tab inside Review, so the library has no
    // badge to paint until the destination is entered.
    expect(screen.queryAllByTestId("review-count-bundles")).toHaveLength(0);
  });

  it("arms one full-report walk when Review opens and paints the badge from it", async () => {
    // The walk belongs to the DESTINATION now: SCREENS §6 requires the Bundles
    // tab to show a spinner and then a number the moment Review opens, and
    // `useReviewCounts` reads this hook's one report - there is no second count
    // endpoint. What is unchanged is the price: one walk per Review entry, never
    // one per tab.
    await renderApp();

    fireEvent.click(openQueueLink());

    expect(await screen.findByRole("heading", { name: /^Bundles to confirm/ })).toBeTruthy();
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    await screen.findByRole("grid", { name: "Bundles to confirm" });
    expect(getBundleReportMock).toHaveBeenCalledTimes(1);
    expect(getBundleReportMock).toHaveBeenCalledWith({ includeDismissed: true, limit: 1000 });
    // Undismissed and not already a project: the dismissed row does not count.
    await waitFor(() => expect(badgeText()).toBe("1"));

    // Switching queues is a tab, not a re-entry: the walk is already armed and
    // its report is already the badge's, so the tab adds no second read.
    fireEvent.click(queueTab("imports"));
    await waitFor(() => expect(pathname()).toBe("/review/imports"));
    fireEvent.click(queueTab("bundles"));
    await waitFor(() => expect(pathname()).toBe("/review/bundles"));
    await screen.findByRole("grid", { name: "Bundles to confirm" });
    expect(getBundleReportMock).toHaveBeenCalledTimes(1);
    expect(badgeText()).toBe("1");
  });

  it("does not poll while the operator sits in the queue", async () => {
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });
    expect(getBundleReportMock).toHaveBeenCalledTimes(1);

    await settle(60);

    expect(getBundleReportMock).toHaveBeenCalledTimes(1);
  });

  it("refetches once after a create and updates the badge from the new report", async () => {
    getBundleReportMock
      .mockResolvedValueOnce(FIRST_REPORT)
      .mockResolvedValueOnce(SECOND_REPORT);
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });
    await waitFor(() => expect(badgeText()).toBe("1"));

    // A create whose own step names NO project (the server's name-collision skip
    // is answered that way), so the queue stays where it is: this witness is
    // about the refetch and the badge, not the landing.
    submitOperationMock.mockImplementation(async () => createOperation("Moai", null));
    await createActiveRow();

    // ONE write, through the shared operation surface: planner then runner.
    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
    expect(planOperationMock).toHaveBeenCalledWith({
      workflow: "create-project",
      target: "Moai",
      params: { name: "Moai statue", bundle: { auto: true } },
    });
    await waitFor(() => expect(getBundleReportMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(badgeText()).toBe("0"));
    // Both remaining rows are settled - one created, one dismissed - so the
    // default Awaiting segment holds nothing. It says so rather than claiming
    // either kind alone, and renders no table at all.
    expect(await screen.findByText("No bundles in this segment.")).toBeTruthy();
    expect(screen.queryByRole("grid", { name: "Bundles to confirm" })).toBeNull();

    // The created row is reached by the segment that counts it, not by a reveal
    // checkbox: the radio prints its own total, and the rows it reveals are that
    // many.
    const alreadyProjects = segmentRadio("Already projects");
    const printed = Number(alreadyProjects.getAttribute("aria-label")?.split(": ")[1]);
    fireEvent.click(alreadyProjects);

    expect(bundleRows()).toHaveLength(printed);
    expect(bundleRows()).toHaveLength(1);
    // The pane names the project the row already belongs to, in the slot where
    // an actionable row would carry its primary door: a row that cannot act gets
    // a sentence, never a disabled button.
    const primarySlot = screen
      .getByRole("complementary", { name: "Bundle details" })
      .querySelector(".review-primary-reason");
    expect(primarySlot?.textContent).toBe("Already created as project Moai statue");
  });

  it("refetches once after a dismiss and updates the badge from the new report", async () => {
    getBundleReportMock
      .mockResolvedValueOnce(FIRST_REPORT)
      .mockResolvedValueOnce(DISMISSED_REPORT);
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });
    await waitFor(() => expect(badgeText()).toBe("1"));

    // Space is the row glyph's keyboard equivalent: it selects for the bulk bar.
    fireEvent.keyDown(bundleRows()[0], { key: " " });
    fireEvent.click(screen.getByRole("button", { name: /^Dismiss selected/ }));

    await waitFor(() => expect(setBundleDismissedMock).toHaveBeenCalledTimes(1));
    expect(setBundleDismissedMock).toHaveBeenCalledWith(["Moai"], true);
    await waitFor(() => expect(getBundleReportMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(badgeText()).toBe("0"));
  });

  it("gives a viewer no bundle tab and never walks the library", async () => {
    vi.mocked(getMe).mockResolvedValueOnce({
      id: "u1",
      username: "viewer",
      email: null,
      role: "viewer",
      disabled: false,
      kind: "local",
    });
    await renderApp();

    // The rail's Review link names the queue RESOLVED for this role, and a viewer
    // may not open bundles, so it is `imports`. Landing there, and never on the
    // bundle queue, must not arm the bundle walk either.
    fireEvent.click(openQueueLink());
    await waitFor(() => expect(pathname()).toBe("/review/imports"));

    await waitFor(() => expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-imports"));
    expect(screen.queryByTestId("review-count-bundles")).toBeNull();
    // the imports tab controls the panel that actually rendered.
    expect(
      screen.getByRole("tab", { name: /^Imports running/ }).getAttribute("aria-controls"),
    ).toBe("review-tabpanel-imports");
    expect(screen.queryByRole("grid", { name: "Bundles to confirm" })).toBeNull();
    expect(getBundleReportMock).not.toHaveBeenCalled();
  });

  it("walks the library exactly once under StrictMode", async () => {
    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>,
    );
    await screen.findByRole("link", { name: "Review" });

    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });

    expect(getBundleReportMock).toHaveBeenCalledTimes(1);
  });

  it("refetches once on re-entry, not on every render", async () => {
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });
    expect(getBundleReportMock).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    await waitFor(() => expect(pathname()).toBe("/library"));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: /^Bundles to confirm/ })).toBeNull(),
    );

    fireEvent.click(openQueueLink());
    await screen.findByRole("heading", { name: /^Bundles to confirm/ });
    await waitFor(() => expect(getBundleReportMock).toHaveBeenCalledTimes(2));
  });

  it("the queue survives a destination round trip", async () => {
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });

    // Deliberately NOT the destination's default queue: only a queue the URL
    // names can come back, so a round trip through Trash says something.
    fireEvent.click(queueTab("trash"));
    await waitFor(() => expect(pathname()).toBe("/review/trash"));
    expect(await screen.findByRole("heading", { name: /^Trash/ })).toBeTruthy();

    // Leave the destination entirely...
    fireEvent.click(screen.getByRole("link", { name: "Projects" }));
    await waitFor(() => expect(pathname()).toBe("/projects"));
    expect(screen.queryAllByRole("tablist")).toHaveLength(0);

    // ...and come back the way the operator's own history does. The queue was
    // the URL, so the same queue is restored rather than the destination's
    // default one (which is what the rail's Review link would offer here).
    window.history.back();
    expect(await screen.findByRole("heading", { name: /^Trash/ })).toBeTruthy();
    expect(pathname()).toBe("/review/trash");
    expect(queueTab("trash").getAttribute("aria-selected")).toBe("true");
    expect(queueTab("bundles").getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-trash");
    expect(screen.getByRole("link", { name: "Review" }).getAttribute("aria-current")).toBe(
      "page",
    );
    // One row, never two, and the walk is armed by the DESTINATION, not by the
    // Bundles tab: the trash switch added none, and coming Back is a second
    // entry, so it costs exactly one more walk and no more.
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(getBundleReportMock).toHaveBeenCalledTimes(2);
  });

  it("the rail's Library link returns to /library", async () => {
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });

    fireEvent.click(screen.getByRole("link", { name: "Library" }));

    await waitFor(() => expect(pathname()).toBe("/library"));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: /^Bundles to confirm/ })).toBeNull(),
    );
    expect(screen.getByText("Asset grid")).toBeTruthy();
    expect(screen.queryAllByRole("tablist")).toHaveLength(0);
    // The rail says which destination is current, and it is the one the URL names.
    expect(screen.getByRole("link", { name: "Library" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.getByRole("link", { name: "Review" }).getAttribute("aria-current")).toBeNull();
  });

  it("leaving the Review destination lands on the rail's current link, not <body>", async () => {
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });

    // A queue tab holds focus inside the destination, the way a keyboard user
    // arrives here with the arrow keys.
    screen.getByRole("tab", { name: /^Bundles/ }).focus();

    // The tab unmounts with the destination, so without App's effect focus falls
    // to <body> and a keyboard user restarts at the top of the document. The
    // rail stays mounted, so its current destination is where focus belongs.
    fireEvent.click(screen.getByRole("link", { name: "Library" }));

    await waitFor(() => expect(pathname()).toBe("/library"));
    expect(document.activeElement).toBe(screen.getByRole("link", { name: "Library" }));
  });

  it("does not steal focus from a rail link that stays mounted", async () => {
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });

    // The rail is mounted at every destination, so Settings survives the move.
    const settings = screen.getByRole("link", { name: "Settings" });
    // jsdom's fireEvent.click does not move focus the way a browser does, so
    // the keyboard state is set up explicitly rather than implied by the click.
    settings.focus();
    fireEvent.click(settings);

    expect(await screen.findByText("Settings view")).toBeTruthy();
    await waitFor(() => expect(pathname()).toBe("/settings"));
    // The link is still mounted and still holds focus; a refocus that ran on
    // every departure from Review would yank focus out of the operator's hands.
    expect(document.activeElement).toBe(settings);
  });

  it("mounts one trail above the queue tabs, naming the resolved queue", async () => {
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });

    const trails = screen.getAllByRole("navigation", { name: "Breadcrumb" });
    expect(trails).toHaveLength(1);
    const trail = trails[0];

    // `Review` names a destination with no index route, so it is text; the queue
    // crumb is the page itself and says which queue the URL resolved to.
    expect(within(trail).getByText("Review").tagName).toBe("SPAN");
    expect(trail.querySelector('a[href="/review"]')).toBeNull();
    expect(within(trail).getByText(queueLabel("bundles")).getAttribute("aria-current")).toBe(
      "page",
    );

    // The trail precedes the tabs: a location that followed its own navigation
    // would be read after the control it describes.
    expect(
      trail.compareDocumentPosition(screen.getByRole("tablist")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

describe("App project list hand-off", () => {
  // The owner's report this block exists for: "when I import a project from the
  // Review screen, then go back ... the Projects list doesn't have the added
  // stuff. I have to refresh the whole thing."
  //
  // The shell changed under these witnesses and the claims changed with it. There
  // is no boot seed any more: `initialProjects` went with the mode, because the
  // URL decides the destination and nothing has to decide a mode before the first
  // paint. So the list is read WHEN `/projects` IS OPEN - once per opening - and
  // every count below is measured against that trigger instead of against a seed.
  //
  // `listProjects` is a spy whose answer is set per test, and one witness leaves
  // it UNRESOLVED: a fixture that already answered with the new row would make
  // the assertions green with the threading deleted, which is the hazard this
  // idiom exists to avoid.
  const seed = () => makeProject("p-seed", "Seed project");
  const created = () => makeProject("project-moai", "Moai statue");
  const made = (id: string, name: string) => makeProject(id, name);

  /** The bundle queue, reached from the Library. No destination but `/library` is
   *  open, so nothing has read the project list yet. */
  async function openQueue(): Promise<void> {
    await renderApp();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });
    expect(listProjectsSpy).not.toHaveBeenCalled();
  }

  it("a project created from the queue lands on its own URL and the list is read once", async () => {
    // T1 - the landing, and the bulk bundle door (`POST /bundles/create`, the
    // surface both the brief and the ticket missed: `useBundleDetect.create` used
    // to type itself `Promise<void>` and throw the response away, so nothing
    // could report from it).
    //
    // ONE row is created from ONE request, which is the shape that lands. The URL
    // is the landing now: `/projects/<id>` is the project's own address, which is
    // what makes the arrival survive a reload. Delete App's `handleProjectImported`
    // wiring and the URL stays on `/review/bundles`, so the read count below is 0
    // and the card never appears.
    listProjectsSpy.mockResolvedValue([seed(), created()]);
    await openQueue();
    // jsdom will not let a test redefine `location.reload`, so the instrument is
    // the document itself: a real reload replaces every node in it.
    const mainBefore = document.querySelector("main");
    const bodyBefore = document.body;
    expect(mainBefore).not.toBeNull();

    await createActiveRow();

    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
    // The landing is a DESTINATION opening, so it is also when the list is read:
    // exactly once, with no arguments - it is the plain `GET /projects` the
    // destination's effect issues.
    await waitFor(() => expect(pathname()).toBe("/projects/project-moai"));
    await waitFor(() => expect(listProjectsSpy).toHaveBeenCalledTimes(1));
    expect(listProjectsSpy.mock.calls[0]).toEqual([]);
    await waitFor(() => expect(projectViewReadout().ids).toContain("project-moai"));
    expect(projectViewReadout().names).toContain("Moai statue");
    // The row is the server's, with the fields only the server can compute.
    expect(projectViewReadout().fields).toContain("project-moai/3/no-cover");
    // "Without a reload", measured rather than assumed. The owner's workaround was
    // a full page reload, and a reload tears the document down: every node is
    // replaced and the boot sequence runs again. The same `<main>` element across
    // the click, the same document, and `location.reload` never touched is the
    // difference between being told and being claimed.
    expect(document.querySelector("main")).toBe(mainBefore);
    expect(document.body).toBe(bodyBefore);
    expect(screen.getByText("Project view")).toBeTruthy();
  });

  it("lands on the project the queue created, and leaves the queue", async () => {
    // T3 - the departure. The queue is replaced by the destination, so the queue's
    // own controls are gone; the URL says which project, and the rail says which
    // destination. The heading comes first because it is the assertion that says
    // WHY the read-outs below are readable at all.
    listProjectsSpy.mockResolvedValue([seed(), created()]);
    await openQueue();

    await createActiveRow();
    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(listProjectsSpy).toHaveBeenCalledTimes(1));

    expect(screen.queryByRole("heading", { name: /^Bundles to confirm/ })).toBeNull();
    expect(screen.queryByRole("grid", { name: "Bundles to confirm" })).toBeNull();

    // Then the facts that a queue-kept state would also satisfy, so this test says
    // the whole gesture and not just the departure. Exactly one destination is
    // current, and it is the one the project's address belongs to.
    expect(pathname()).toBe("/projects/project-moai");
    expect(projectViewReadout().open).toBe("project-moai");
    expect(screen.getByRole("link", { name: "Projects" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.getByRole("link", { name: "Review" }).getAttribute("aria-current")).toBeNull();
    expect(projectViewReadout().ids).toContain("project-moai");
    // One destination opened, one read.
    expect(listProjectsSpy).toHaveBeenCalledTimes(1);
  });

  it("a create the operation reports without a project id bumps the list, without landing", async () => {
    // The OTHER half of the queue's notification, and the half the landing test
    // cannot reach: a finished create whose step names NO project (the server's
    // name-collision skip is answered that way) bumps `assetsVersion` through
    // App's `onProjectsChanged` instead of landing - because there is no project
    // to land on.
    //
    // Named boundary: with the URL as the only state, the bump is no longer what
    // makes the row appear - opening `/projects` reads the list either way. What
    // this witness still measures is the whole gesture: the queue stays open and
    // the URL unchanged, the destination costs exactly one read, the created rows
    // are on screen with no project open and no reload - and the notification
    // itself still reaches the shell, as exactly one whole-library counts re-read.
    listProjectsSpy.mockResolvedValue([seed(), created(), made("project-cable", "Cable clip")]);
    submitOperationMock.mockImplementation(async () => createOperation("Moai", null));
    await openQueue();
    const countsReadsBefore = getAssetCountsMock.mock.calls.length;

    await createActiveRow();

    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
    // Bumped, not landed: the row names no project to land on.
    expect(pathname()).toBe("/review/bundles");
    expect(screen.getByRole("grid", { name: "Bundles to confirm" })).toBeTruthy();
    // The notification reached the shell: the queue's `onProjectsChanged` is
    // `handleAssetsChanged`, and one notification is one counts re-read. Delete
    // that prop from App's `<BundleReviewView>` and this is 0.
    await waitFor(() =>
      expect(getAssetCountsMock.mock.calls.length).toBe(countsReadsBefore + 1),
    );

    // The owner's next click: out of the queue and into the Projects destination.
    fireEvent.click(screen.getByRole("link", { name: "Projects" }));
    await waitFor(() => expect(pathname()).toBe("/projects"));
    await waitFor(() => expect(listProjectsSpy).toHaveBeenCalledTimes(1));
    expect(listProjectsSpy.mock.calls[0]).toEqual([]);
    await waitFor(() => expect(projectViewReadout().ids).toContain("project-cable"));
    expect(projectViewReadout().open).toBe("none");
    expect(screen.getByRole("link", { name: "Projects" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });

  it("appends the row the project picker reported, with no list answer to take it from", async () => {
    // T2 (the App link; the grid link is pinned in `AssetGrid.project.test.tsx`
    // and the picker link in `ProjectPickerDialog.test.tsx`). The picker already
    // notified App through `onChanged` -> `onProjectsChanged`, so what is new is
    // the append beside it - and the list read is left UNRESOLVED, so nothing the
    // Projects destination shows can have come from it.
    listProjectsSpy.mockReturnValue(new Promise<Project[]>(() => {}));
    await renderApp();

    // The grid is mounted on the Library destination, so the report has to happen
    // before leaving for `/projects`: the row is in App's state from then on.
    clickPickerAppend();
    // One card for one server row: App's handler ignores a row whose id it already
    // holds, because append-plus-append is the only way to list one project twice.
    clickPickerAppend();

    fireEvent.click(screen.getByRole("link", { name: "Projects" }));
    await waitFor(() => expect(pathname()).toBe("/projects"));

    // The destination read its list once and never got an answer, so the only row
    // on screen is the append's - and there is exactly one of it.
    await waitFor(() => expect(projectViewReadout().ids).toEqual(["p-from-picker"]));
    expect(listProjectsSpy).toHaveBeenCalledTimes(1);
  });
});

describe("the Review queue is part of the address (AC-1)", () => {
  /** An admin sees every queue, so the whole key set is addressable at once. */
  const KEYS = [
    "bundles",
    "imports",
    "missing",
    "trash",
    "operations",
    "vocabulary",
    "placement",
    "adoptions",
  ] as const;

  function renderAsAdmin(): Promise<void> {
    vi.mocked(getMe).mockResolvedValue({
      id: "u1",
      username: "admin",
      email: null,
      role: "admin",
      disabled: false,
      kind: "local",
    });
    return renderApp();
  }

  /** The count a queue's OWN header announces.
   *
   *  All eight queues reuse `ReviewQueueView`, whose `.review-queue-count` prints
   *  the same number the tab does - plus a word of its own where the queue names
   *  its unit (the bundle pill reads "1 awaiting", the operations pill "1 in
   *  flight"), so the compared part is the NUMBER, which is the one thing the
   *  two places must agree on. */
  function queueHeaderCount(key: (typeof KEYS)[number]): string {
    const title = {
      bundles: "Bundles to confirm",
      imports: "Imports running",
      missing: "Missing files",
      trash: "Trash",
      operations: "Operations",
      vocabulary: "Makers & Systems",
      placement: "Projects to move",
      adoptions: "Files not in their project",
    }[key];
    const region = screen.getByRole("region", { name: title });
    const pill = region.querySelector(".review-queue-count")?.textContent ?? "";
    return pill.match(/^(\d+|\u2013)/)?.[0] ?? pill;
  }

  it("gives each of the eight queues a tab whose count is the number that queue announces", async () => {
    // The ticket's item 1: ONE number used in two places, not five plausible
    // numbers. So every leg is given a DIFFERENT value, and the assertion is
    // equality between the tab's count and the queue header's own - five zeroes
    // agreeing by accident would prove nothing.
    //
    // The legs whose number is a fetch-on-entry read are set here: `missing`
    // rides the `/assets/counts` read App already makes, `trash` is known only
    // after the queue is opened, and `operations` counts what the unfiltered
    // ledger says is in flight. `bundles` needs no walk of its own: the report is
    // mocked, so opening the tab costs no library scan.
    getAssetCountsMock.mockResolvedValue({ total: 0, unfiled: 0, missing: 2 });
    vi.mocked(getTrash).mockResolvedValue({
      entries: [
        { path: "a", name: "a", size: 1, mtime: "2026-01-01T00:00:00Z" },
        { path: "b", name: "b", size: 1, mtime: "2026-01-01T00:00:00Z" },
        { path: "c", name: "c", size: 1, mtime: "2026-01-01T00:00:00Z" },
      ],
      total_size: 3,
    });
    listOperationsMock.mockResolvedValue([
      makeOperation({ id: "op-one" }),
      makeOperation({ id: "op-two" }),
    ]);

    await renderAsAdmin();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });

    for (const key of KEYS) {
      fireEvent.click(queueTab(key));
      await waitFor(() => expect(pathname()).toBe(`/review/${key}`));
      // Wait for the leg to KNOW its number: every queue here except `missing`
      // is a fetch-on-entry read, so the tab and the header both settle a moment
      // after the panel mounts. `waitFor` is on the header because it is the
      // queue's own answer, not the badge's.
      await waitFor(() => expect(queueHeaderCount(key)).not.toBe(""));

      // Where a leg genuinely cannot know yet, BOTH say `\u2013`: the dash is one
      // answer shared by tab and header, never a zero invented by one of them.
      // No leg reaches that state inside this test - each is opened before it is
      // read - and that is the point of the loop.
      // The pill's own unit ("1 in flight") sits after the number, so both
      // sides are compared on their leading digits: the one number the tab and
      // the header must agree on.
      expect(queueBadgeText(key).match(/^(\d+|\u2013)/)?.[0]).toBe(queueHeaderCount(key));
    }
  });

  it("pins the placement tab badge to the moves count its queue header announces", async () => {
    // The placement queue answers 2 moves from the mocked read: both the tab
    // badge and the header pill must print that one number, never a dash or a
    // fabricated zero.
    await renderAsAdmin();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });

    fireEvent.click(queueTab("placement"));
    await waitFor(() => expect(pathname()).toBe("/review/placement"));
    await waitFor(() => expect(queueHeaderCount("placement")).toBe("2"));
    expect(queueBadgeText("placement")).toBe(queueHeaderCount("placement"));
  });

  it("every queue is addressable at /review/:queue and the URL follows the tab", async () => {
    // What replaced `Back to files`/`Back to projects`: the control between
    // queues is a tab that NAVIGATES, and the panel that renders is the one the
    // address names. A queue that only lived in component state could not be
    // restored, so the URL is the assertion.
    await renderAsAdmin();
    fireEvent.click(openQueueLink());
    await screen.findByRole("grid", { name: "Bundles to confirm" });

    for (const key of KEYS) {
      fireEvent.click(queueTab(key));

      await waitFor(() => expect(pathname()).toBe(`/review/${key}`));
      // The tab the address names is the selected one, its panel is the one on
      // screen, and there is still exactly one tablist.
      expect(queueTab(key).getAttribute("aria-selected")).toBe("true");
      expect(queueTab(key).getAttribute("aria-controls")).toBe(`review-tabpanel-${key}`);
      expect(screen.getByRole("tabpanel").id).toBe(`review-tabpanel-${key}`);
      expect(screen.getAllByRole("tablist")).toHaveLength(1);
      // The tab that was selected a moment ago is not any more: selection is the
      // URL's, not a memory of where the operator has been.
      for (const other of KEYS) {
        if (other === key) continue;
        expect(queueTab(other).getAttribute("aria-selected")).toBe("false");
      }
      expect(screen.getByRole("link", { name: "Review" }).getAttribute("aria-current")).toBe(
        "page",
      );
    }
  });

  it("a deep link to /review/:queue opens that tab as the selected one", async () => {
    // The other half of addressability: a queue the operator never clicked, on a
    // cold start. `/review/trash` is not the admin's default queue (that is
    // `bundles`), so nothing but the URL can explain the selection - and the URL
    // is left alone rather than replaced with the default.
    startAt("/review/trash");
    await renderAsAdmin();

    expect(await screen.findByRole("heading", { name: /^Trash/ })).toBeTruthy();
    expect(pathname()).toBe("/review/trash");
    expect(queueTab("trash").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-trash");
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(screen.getByRole("link", { name: "Review" }).getAttribute("aria-current")).toBe("page");
  });
});

/**
 * One ledger row, shaped the way `GET /operations` answers it. The default is the
 * state the resume witness needs: one operation still RUNNING, submitted by the
 * signed-in viewer, with the step the row's detail narrates.
 */
function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-resume",
    workflow: "extract",
    target: "Archive.zip",
    status: "running",
    submitted_by: "viewer",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:01Z",
    finished_at: null,
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [
      {
        index: 0,
        op: "extract",
        status: "running",
        result: null,
        error: null,
        started_at: "2026-01-01T00:00:01Z",
        finished_at: null,
      },
    ],
    ...overrides,
  };
}

/** Makes the next `/me` answer a viewer's: the first queue such a role may read
 *  is imports, so the Review destination opens there without walking the library. */
function signInAsViewer(): void {
  vi.mocked(getMe).mockResolvedValue({
    id: "u1",
    username: "viewer",
    email: null,
    role: "viewer",
    disabled: false,
    kind: "local",
  });
}

async function renderAppAsViewer(): Promise<void> {
  signInAsViewer();
  await renderApp();
  fireEvent.click(openQueueLink());
  await waitFor(() => expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-imports"));
}

/** The count span inside one queue tab; the tab's text also carries its label. */
function queueBadgeText(queue: string): string {
  return (
    screen.getByTestId(`review-count-${queue}`).querySelector(".sidebar-count")?.textContent ?? ""
  );
}

/** The Operations tab, matched on the label PREFIX because its accessible name
 *  carries the count too ("Operations: Count unavailable"). */
function operationsTab(): HTMLElement {
  return screen.getByRole("tab", { name: /^Operations/ });
}

describe("App operations queue (B3)", () => {
  it("gives a viewer an Operations row inside the Review destination", async () => {
    // `GET /operations` is require_read: withholding the row from a viewer would
    // make the queue unreachable, and adding a second tablist would mean the
    // queue got a destination of its own instead of a fifth row.
    await renderAppAsViewer();

    expect(operationsTab()).toBeTruthy();
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
  });

  it("reads the ledger exactly once when the queue is opened, page 0, and never on load", async () => {
    listOperationsMock.mockResolvedValue([]);
    await renderAppAsViewer();
    // A read on app load - or one issued by opening the destination on imports -
    // would show up here before the tab is chosen.
    await settle(30);
    expect(listOperationsMock).not.toHaveBeenCalled();

    fireEvent.click(operationsTab());

    // Exactly two reads on entry: page 0 of the queue, and the badge's
    // UNFILTERED read. Nothing else - a second page read fails here.
    await waitFor(() => expect(pageReads()).toHaveLength(1));
    await waitFor(() => expect(countReads()).toHaveLength(1));
    // Page 0 of the full filter set: a page that started anywhere but the top
    // fails here.
    expect(pageReads()[0][0]).toMatchObject({
      state: "",
      workflow: "",
      submitted_by: "",
      limit: 50,
      offset: 0,
    });
    // The badge's read carries no filters and no offset at all.
    expect(countReads()[0][0]).toEqual({ limit: 50 });
    await settle(30);
    expect(pageReads()).toHaveLength(1);
    expect(countReads()).toHaveLength(1);
  });

  it("resumes the same running row on a fresh mount, because the queue is the server's", async () => {
    listOperationsMock.mockResolvedValue([makeOperation()]);
    // The row is submitted by the signed-in viewer, so the session is one - and
    // the role has to be stated here rather than inherited from a neighbour,
    // because Review's landing queue is resolved from it.
    signInAsViewer();

    const first = render(<App />);
    await screen.findByRole("link", { name: "Review" });
    fireEvent.click(screen.getByRole("link", { name: "Review" }));
    await waitFor(() => expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-imports"));
    fireEvent.click(operationsTab());

    await waitFor(() =>
      expect(document.querySelector('[data-operations-row="op-resume"]')).not.toBeNull(),
    );
    const firstRow = document.querySelector('[data-operations-row="op-resume"]') as HTMLElement;
    // The server's own fields: the workflow as a sentence, who queued it, and the
    // status - none of which this client may derive.
    expect(within(firstRow).getByText("Extract an archive")).toBeTruthy();
    expect(firstRow.querySelector("[data-operations-submitter]")?.textContent).toBe("viewer");
    expect(within(firstRow).getByText("Running")).toBeTruthy();

    // The row's disclosure opens a SIBLING detail row, not a dialog: the
    // narration is the server's own step vocabulary inside the table.
    fireEvent.click(
      within(firstRow).getByRole("button", { name: "Show details for Extract an archive" }),
    );
    const detailRow = document.querySelector('[data-operations-detail-row="op-resume"]');
    expect(detailRow).not.toBeNull();
    expect(within(detailRow as HTMLElement).getByText("op-resume")).toBeTruthy();
    expect(detailRow?.querySelector("[data-operations-step-op='extract']")).toBeTruthy();
    expect(within(firstRow).getByText("Step 1 of 1 \u00b7 extracting the archive\u2026")).toBeTruthy();

    first.unmount();

    // A reload: a brand-new tree with no state carried over - the address bar is
    // the only thing that survives it, and it still names the operations queue.
    // So the new tree opens that queue on the first paint and reads the ledger
    // from the server: a queue that kept its rows in component state would show
    // an empty one here, however the queue was opened.
    render(<App />);
    await screen.findByRole("link", { name: "Review" });
    await waitFor(() =>
      expect(screen.getByRole("tabpanel").id).toBe("review-tabpanel-operations"),
    );

    await waitFor(() =>
      expect(document.querySelector('[data-operations-row="op-resume"]')).not.toBeNull(),
    );
    const secondRow = document.querySelector('[data-operations-row="op-resume"]') as HTMLElement;
    expect(within(secondRow).getByText("Extract an archive")).toBeTruthy();
    expect(secondRow.querySelector("[data-operations-submitter]")?.textContent).toBe("viewer");

    fireEvent.click(
      within(secondRow).getByRole("button", { name: "Show details for Extract an archive" }),
    );
    const secondDetail = document.querySelector('[data-operations-detail-row="op-resume"]');
    expect(secondDetail).not.toBeNull();
    expect(within(secondDetail as HTMLElement).getByText("op-resume")).toBeTruthy();
    expect(within(secondRow).getByText("Step 1 of 1 \u00b7 extracting the archive\u2026")).toBeTruthy();
  });

  it("dashes the Operations badge until the queue is opened, then counts what is in flight", async () => {
    listOperationsMock.mockResolvedValue([makeOperation()]);
    await renderAppAsViewer();

    // Fetch-on-entry: before the queue is opened the app has paid no ledger read,
    // so the badge must be the `–`-until-known dash, never a fabricated zero.
    expect(queueBadgeText("operations")).toBe("\u2013");
    expect(listOperationsMock).not.toHaveBeenCalled();

    fireEvent.click(operationsTab());

    await waitFor(() => expect(queueBadgeText("operations")).toBe("1 in flight"));
    expect(screen.getByTestId("review-count-operations").getAttribute("title")).toBe(
      "1 operation in flight",
    );
  });
});
