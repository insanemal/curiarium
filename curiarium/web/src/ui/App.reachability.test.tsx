// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// App's own imports from the barrel, as a fixed object. Every queue hook
// reaches the API through a domain module (mocked separately below), so a new
// barrel export would break this file rather than silently read a second mock.
vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  FORBIDDEN_MESSAGE: "Your role does not allow this action.",
  apiHealth: vi.fn(async () => ({ ok: true, auth_required: true })),
  fileUrl: vi.fn((rel: string) => rel),
  getApiBase: vi.fn(() => "http://localhost:8000"),
  getAssetCounts: vi.fn(async () => ({ total: 0, unfiled: 0, missing: 0 })),
  getMe: vi.fn(),
  listProjects: vi.fn(async () => []),
  logout: vi.fn(async () => {}),
  refreshToken: vi.fn(),
}));

// The six queue hooks read their own endpoints from these domain modules; the
// shapes are the real ones so a hook may render its count without throwing.
vi.mock("../lib/api/bundles", () => ({
  getBundleReport: vi.fn(),
  createBundles: vi.fn(),
  setBundleDismissed: vi.fn(),
}));

vi.mock("../lib/api/settings", () => ({
  getMountImportStatus: vi.fn(),
  getLibraryScanStatus: vi.fn(),
  startLibraryScan: vi.fn(),
}));

vi.mock("../lib/api/trash", () => ({
  getTrash: vi.fn(),
  purgeTrash: vi.fn(),
}));

vi.mock("../lib/api/vocabulary", () => ({
  fetchVocabulary: vi.fn(async () => ({
    revision: "r1",
    makers: [],
    systems: [],
    counts: { suggested: 0, confirmed: 0, rejected: 0 },
  })),
  decideVocabulary: vi.fn(),
  undoVocabulary: vi.fn(),
}));

// The shell's active-work chip is three `GET /operations` reads at every App
// mount; an empty ledger keeps them off the network and the chip hidden.
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  listOperations: vi.fn(async () => []),
}));

// The bar's theme picker reads the real `THEME_OPTIONS`, so only the storage and
// theme functions are replaced; a bare object would leave the picker reading a
// missing export.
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

// The rail's folder tree is a LOCATION picker, not a destination carrier: it is
// mounted only on `/library*`, and none of the destinations this file counts may
// be reached from it. The stand-in says so structurally - it renders no links -
// while still letting the smoke guard name it by its real landmark.
vi.mock("./Sidebar", async () => {
  const react = await import("react");
  return {
    default: () => react.createElement("aside", { "aria-label": "Main" }),
  };
});

// One distinct marker per destination, so a cell can name what rendered without
// driving the real surface.
vi.mock("./ProjectView", async () => {
  const react = await import("react");
  return {
    default: () => react.createElement("div", { "data-testid": "project-view" }, "Project view"),
  };
});
vi.mock("./asset-grid/AssetGrid", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", { "data-testid": "asset-grid" }, "Asset grid") };
});
vi.mock("./settings/Settings", async () => {
  const react = await import("react");
  return {
    default: () => react.createElement("div", { "data-testid": "settings-view" }, "Settings view"),
  };
});
vi.mock("./AuditLog", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", { "data-testid": "audit-view" }, "Audit view") };
});
vi.mock("./UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./Login", () => ({ default: () => null }));

// The six queue views are markers only: a cell proves which queue the App
// mounted, and the hooks that fetch stay App-owned and real.
vi.mock("./review/BundleReviewView", async () => {
  const react = await import("react");
  return {
    default: () =>
      react.createElement("div", { "data-testid": "bundle-review-view" }, "Bundle queue"),
  };
});
vi.mock("./review/ImportsReviewView", async () => {
  const react = await import("react");
  return {
    default: () =>
      react.createElement("div", { "data-testid": "imports-review-view" }, "Imports queue"),
  };
});
vi.mock("./review/MissingFilesReviewView", async () => {
  const react = await import("react");
  return {
    default: () =>
      react.createElement("div", { "data-testid": "missing-review-view" }, "Missing queue"),
  };
});
vi.mock("./review/TrashQueue", async () => {
  const react = await import("react");
  return {
    default: () => react.createElement("div", { "data-testid": "trash-review-view" }, "Trash queue"),
  };
});
vi.mock("./review/VocabularyReviewView", async () => {
  const react = await import("react");
  return {
    default: () =>
      react.createElement("div", { "data-testid": "vocabulary-review-view" }, "Vocabulary queue"),
  };
});
vi.mock("./operations/OperationsQueue", async () => {
  const react = await import("react");
  return {
    default: () =>
      react.createElement("div", { "data-testid": "operations-review-view" }, "Operations queue"),
  };
});

import App from "./App";
import { getMe, type Me } from "../lib/api";
import { getBundleReport, type BundleReport } from "../lib/api/bundles";
import {
  getLibraryScanStatus,
  getMountImportStatus,
  type LibraryScanStatus,
  type MountImportStatus,
} from "../lib/api/settings";
import { getTrash, type TrashList } from "../lib/api/trash";
import indexCss from "../index.css?raw";
import { storeToken, type Role } from "../lib/auth";
import type { ReviewQueueKey } from "../lib/route";
import { THEME_OPTIONS } from "../lib/settings";

const getMeMock = vi.mocked(getMe);
const getBundleReportMock = vi.mocked(getBundleReport);
const getMountImportStatusMock = vi.mocked(getMountImportStatus);
const getLibraryScanStatusMock = vi.mocked(getLibraryScanStatus);
const getTrashMock = vi.mocked(getTrash);

const ROLES: readonly Role[] = ["viewer", "contributor", "editor", "admin"];

const QUEUE_ORDER: readonly ReviewQueueKey[] = [
  "bundles",
  "imports",
  "missing",
  "trash",
  "operations",
  "vocabulary",
];

const QUEUE_LABELS: Record<ReviewQueueKey, string> = {
  bundles: "Bundles to confirm",
  imports: "Imports running",
  missing: "Missing files",
  trash: "Trash",
  operations: "Operations",
  vocabulary: "Makers & Systems",
};

const QUEUE_MARKERS: Record<ReviewQueueKey, string> = {
  bundles: "bundle-review-view",
  imports: "imports-review-view",
  missing: "missing-review-view",
  trash: "trash-review-view",
  operations: "operations-review-view",
  vocabulary: "vocabulary-review-view",
};

// Written out literally rather than derived from `visibleQueues`, so the test
// states the threshold table instead of echoing the implementation of it.
const VISIBLE_QUEUES: Record<Role, readonly ReviewQueueKey[]> = {
  viewer: ["imports", "missing", "trash", "operations", "vocabulary"],
  contributor: ["bundles", "imports", "missing", "trash", "operations", "vocabulary"],
  editor: ["bundles", "imports", "missing", "trash", "operations", "vocabulary"],
  admin: ["bundles", "imports", "missing", "trash", "operations", "vocabulary"],
};

// The queue a bare `/review` resolves to: a viewer lands on `imports`, everyone
// above it on `bundles`.
const RESOLVED_QUEUE: Record<Role, ReviewQueueKey> = {
  viewer: "imports",
  contributor: "bundles",
  editor: "bundles",
  admin: "bundles",
};

/** One destination, named by its address. `link` is the ONE rail entry that
 *  carries it; two destinations may share an entry only because one is a
 *  sub-view of the other (`/library/unfiled`, `/settings/theme`). */
type Destination = {
  name: string;
  path: string;
  link: string;
  queue?: ReviewQueueKey;
  marker?: string;
};

const DESTINATIONS: readonly Destination[] = [
  { name: "Library", path: "/library", link: "Library", marker: "asset-grid" },
  { name: "Library: unfiled", path: "/library/unfiled", link: "Library", marker: "asset-grid" },
  {
    name: "Library: folder",
    path: "/library/folders/12",
    link: "Library",
    marker: "asset-grid",
  },
  { name: "Projects", path: "/projects", link: "Projects", marker: "project-view" },
  {
    name: "Review: bundles",
    path: "/review/bundles",
    link: "Review",
    queue: "bundles",
    marker: "bundle-review-view",
  },
  {
    name: "Review: imports",
    path: "/review/imports",
    link: "Review",
    queue: "imports",
    marker: "imports-review-view",
  },
  {
    name: "Review: missing",
    path: "/review/missing",
    link: "Review",
    queue: "missing",
    marker: "missing-review-view",
  },
  {
    name: "Review: trash",
    path: "/review/trash",
    link: "Review",
    queue: "trash",
    marker: "trash-review-view",
  },
  {
    name: "Review: operations",
    path: "/review/operations",
    link: "Review",
    queue: "operations",
    marker: "operations-review-view",
  },
  {
    name: "Review: vocabulary",
    path: "/review/vocabulary",
    link: "Review",
    queue: "vocabulary",
    marker: "vocabulary-review-view",
  },
  { name: "Settings", path: "/settings", link: "Settings", marker: "settings-view" },
  { name: "Settings: theme", path: "/settings/theme", link: "Settings", marker: "settings-view" },
  { name: "Audit", path: "/audit", link: "Audit", marker: "audit-view" },
];

const EMPTY_REPORT: BundleReport = {
  root: "",
  truncated: false,
  counts: {
    total: 0,
    offered: 0,
    withheld: 0,
    high: 0,
    low: 0,
    ready: 0,
    blocked: 0,
    dismissed: 0,
    already_created: 0,
  },
  bundles: [],
  stale_dismissals: [],
};

/** The ledger's answer when it holds no `mount-import` row: a status, not a
 *  list - "no walk has happened" is a fact the panel states. */
const EMPTY_MOUNT_IMPORT: MountImportStatus = {
  status: null,
  running: false,
  outcome: null,
  mode: null,
  root: null,
  reason: null,
  error: null,
  started_at: null,
  finished_at: null,
  registered: 0,
  known: 0,
  ignored: 0,
  failed: 0,
  rejected: 0,
  discovered: 0,
  skipped: 0,
  errors: [],
};

const FINISHED_SCAN: LibraryScanStatus = {
  running: false,
  started_at: 1_700_000_000,
  finished_at: 1_700_000_010,
  scope: "",
  registered: 0,
  known: 0,
  ignored: 0,
  missing: 0,
  failed: 0,
  errors: [],
};

const EMPTY_TRASH: TrashList = { entries: [], total_size: 0 };

function me(role: Role): Me {
  return { id: "u1", username: role, email: null, role, disabled: false, kind: "local" };
}

// A `/me` that answers with a role the web app does not know: the session is
// valid but holds no rank, which is the honest way to reach `role = null` with
// a positive landing signal. A 403 leaves no observable change to await.
const UNKNOWN_ROLE_ME: Me = { ...me("viewer"), username: "guest", role: "guest" };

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
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
}

/** Puts the address bar at `path` without a navigation, the way a deep link
 *  arrives. The URL is the only navigation state. */
function startAt(path: string): void {
  window.history.replaceState(null, "", path);
}

/** Deep-links `path`, renders, and waits for `/me` to land. */
async function renderApp(path: string, role: Role): Promise<HTMLElement> {
  startAt(path);
  getMeMock.mockResolvedValue(me(role));
  const { container } = render(<App />);
  // The rail's Review entry is both the positive signal that `/me` landed and
  // the entry this matrix is about: waiting on it fails loudly when no such
  // entry is rendered at all, which is the regression this file exists to
  // catch. The account trigger's name then confirms which role answered - the
  // identity testids live inside the closed panel - so open it, read the role
  // chip and close it again, leaving the bar as the rest of the cell expects.
  await screen.findByRole("link", { name: "Review" });
  const account = await screen.findByRole("button", { name: `Account: ${role}` });
  fireEvent.click(account);
  await waitFor(() => expect(screen.getByTestId("signed-in-role").textContent).toBe(role));
  fireEvent.click(account);
  return container;
}

/** Deep-links `path`, then renders with a session that holds no role. */
async function renderAppWithUnknownRole(path: string): Promise<HTMLElement> {
  startAt(path);
  getMeMock.mockResolvedValue(UNKNOWN_ROLE_ME);
  const { container } = render(<App />);
  // `/me` answered with a username but no known rank, so the account trigger is
  // present and named; the role chip is what is absent, and that is asserted in
  // the cell (inside the open panel, where the identity lives).
  await screen.findByRole("button", { name: "Account: guest" });
  return container;
}

/** Changes the theme through the account panel's radio list, where it lives now,
 *  then closes the panel again so the caller's destination assertions see a
 *  closed bar. */
function changeTheme(id: string): void {
  const account = screen.getByRole("button", { name: /^Account/ });
  fireEvent.click(account);
  const label = THEME_OPTIONS.find(option => option.id === id)?.label;
  if (!label) throw new Error(`no theme label for ${id}`);
  fireEvent.click(screen.getByRole("radio", { name: label }));
  fireEvent.click(account);
}

/** Resolves after real timers have had a chance to fire anything they hold. */
function settle(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** The ONE destination list: the assertion every cell shares is that nothing
 *  else in the shell carries an entry point. */
function railNavigation(): HTMLElement {
  const rail = screen.getAllByRole("navigation", { name: "Destinations" });
  expect(rail, "exactly one destination list").toHaveLength(1);
  return rail[0];
}

/** The rail's entries this role may see, in the order the rail states them.
 *  Written out literally, so the threshold table is stated rather than derived.
 *  `activeQueue` is the queue the URL currently names: on `/review/:queue` the
 *  Review entry points at THAT queue, so the entry and the open panel agree. */
function expectedRail(
  role: Role | null,
  activeQueue?: ReviewQueueKey,
): { name: string; href: string }[] {
  const rows = [{ name: "Library", href: "/library" }];
  if (role !== null) rows.push({ name: "Projects", href: "/projects" });
  if (role !== null) {
    rows.push({ name: "Review", href: `/review/${activeQueue ?? RESOLVED_QUEUE[role]}` });
  }
  if (role !== null) rows.push({ name: "Settings", href: "/settings" });
  if (role === "admin") rows.push({ name: "Audit", href: "/audit" });
  return rows;
}

/** AC-2: exactly one entry point per destination, in the rail, and the bar
 *  carries none - the moved half of the old "the header is the only carrier". */
function expectRail(role: Role | null, context: string, activeQueue?: ReviewQueueKey): void {
  const expected = expectedRail(role, activeQueue);
  const entries = within(railNavigation()).getAllByRole("link");
  expect(
    entries.map(link => link.textContent),
    `${context}: exactly one entry per destination, in rail order`,
  ).toEqual(expected.map(row => row.name));
  expect(
    entries.map(link => link.getAttribute("href")),
    `${context}: each entry names its own address`,
  ).toEqual(expected.map(row => row.href));
  // No top-level destination is entered from the bar; the bar's one work
  // control is a link straight to the queue, and there is no panel - so no
  // second door either.
  const banner = screen.getByRole("banner");
  expect(
    within(banner).queryByRole("link", {
      name: /^(Library|Projects|Review|Settings|Audit)$/,
    }),
    `${context}: no top-level destination is entered from the status bar`,
  ).toBeNull();
  const chips = within(banner).queryAllByRole("link", { name: "No work running" });
  if (role === null) {
    // Fail-closed: no resolved queue means no work cluster while idle.
    expect(chips, `${context}: an unknown role gets no idle work chip`).toHaveLength(0);
  } else {
    expect(chips, `${context}: exactly one idle work chip`).toHaveLength(1);
    // The chip IS the Operations door: one click from any destination, and
    // nothing is disclosed on the way there.
    expect(
      chips[0].getAttribute("href"),
      `${context}: the work chip is the Operations door and reaches a Review tab`,
    ).toBe("/review/operations");
    expect(
      document.querySelector("#active-work-panel, .active-work-panel"),
      `${context}: the chip opens no panel`,
    ).toBeNull();
  }
}

/** Exactly one link is the current page, and it is the destination's own entry
 *  (null: the role cannot see the destination, so nothing is marked). */
function expectCurrentEntry(link: string | null, context: string): void {
  const current = within(railNavigation())
    .getAllByRole("link")
    .filter(entry => entry.getAttribute("aria-current") === "page");
  if (link === null) {
    expect(current, `${context}: no visible destination is the current page`).toHaveLength(0);
    return;
  }
  expect(current, `${context}: exactly one current entry`).toHaveLength(1);
  expect(current[0].textContent, `${context}: the current entry is ${link}`).toBe(link);
}

/** The queue views the App actually mounted, in table order. */
function renderedQueueMarkers(): ReviewQueueKey[] {
  return QUEUE_ORDER.filter(queue => screen.queryByTestId(QUEUE_MARKERS[queue]) !== null);
}

function expectQueueTabs(role: Role, context: string): void {
  const tabs = screen.getAllByRole("tab");
  expect(
    tabs.map(tab => tab.dataset.queue),
    `${context}: the tab set is exactly the role's threshold set`,
  ).toEqual(VISIBLE_QUEUES[role]);
  for (const queue of QUEUE_ORDER) {
    const expected = VISIBLE_QUEUES[role].includes(queue) ? 1 : 0;
    expect(
      screen.queryAllByRole("tab", { name: new RegExp(`^${QUEUE_LABELS[queue]}`) }),
      `${context}: queue ${queue} is present iff the role meets its threshold`,
    ).toHaveLength(expected);
  }
}

function expectSelectedQueue(queue: ReviewQueueKey, context: string): void {
  const selected = screen
    .getAllByRole("tab")
    .filter(tab => tab.getAttribute("aria-selected") === "true");
  expect(selected, `${context}: exactly one tab is selected`).toHaveLength(1);
  expect(selected[0].dataset.queue, `${context}: the selected tab is ${queue}`).toBe(queue);
  expect(screen.getAllByRole("tabpanel"), `${context}: exactly one tabpanel`).toHaveLength(1);
  const panel = screen.getByRole("tabpanel");
  expect(panel.id, `${context}: the panel names the selected queue`).toBe(
    `review-tabpanel-${queue}`,
  );
  expect(panel.getAttribute("aria-labelledby"), `${context}: the panel is labelled by its tab`).toBe(
    `review-tab-${queue}`,
  );
}

function expectQueueMarker(queue: ReviewQueueKey, context: string): void {
  expect(renderedQueueMarkers(), `${context}: exactly the ${queue} queue view rendered`).toEqual([
    queue,
  ]);
}

/** The queue a deep link to `requested` really opens for `role`: an invisible
 *  key is replaced by the role's resolved queue, never rendered. */
function resolvedFor(role: Role, requested: ReviewQueueKey | undefined): ReviewQueueKey {
  if (requested !== undefined && VISIBLE_QUEUES[role].includes(requested)) return requested;
  return RESOLVED_QUEUE[role];
}

/** Clicks the rail's one Review entry. */
async function openReview(context: string): Promise<void> {
  const entries = within(railNavigation()).getAllByRole("link", { name: "Review" });
  expect(entries, `${context}: exactly one Review entry`).toHaveLength(1);
  fireEvent.click(entries[0]);
  await screen.findByRole("tablist", { name: "Review" });
  expect(
    screen.getAllByRole("tablist"),
    `${context}: exactly one tablist while Review is open`,
  ).toHaveLength(1);
  expectCurrentEntry("Review", `${context} with Review open`);
}

beforeEach(() => {
  installMemoryStorage();
  storeToken("access-token");
  getMeMock.mockReset();
  getBundleReportMock.mockReset();
  getBundleReportMock.mockResolvedValue(EMPTY_REPORT);
  getMountImportStatusMock.mockReset();
  getMountImportStatusMock.mockResolvedValue(EMPTY_MOUNT_IMPORT);
  getLibraryScanStatusMock.mockReset();
  getLibraryScanStatusMock.mockResolvedValue(FINISHED_SCAN);
  getTrashMock.mockReset();
  getTrashMock.mockResolvedValue(EMPTY_TRASH);
});

afterEach(() => {
  cleanup();
  startAt("/");
});

async function assertCell(role: Role, destination: Destination): Promise<void> {
  const context = `${destination.name} as ${role}`;
  await renderApp(destination.path, role);

  if (destination.queue !== undefined) {
    const queue = resolvedFor(role, destination.queue);
    // Entry resolves the URL: an invisible key is REPLACED by the role's own
    // queue, so the address, the selected tab and the panel always agree. This
    // is the latent-bug guard a stored `bundles` gave a viewer before the URL
    // owned the queue.
    await waitFor(() =>
      expect(window.location.pathname, `${context}: the URL names the resolved queue`).toBe(
        `/review/${queue}`,
      ),
    );
    expectQueueTabs(role, context);
    expectSelectedQueue(queue, context);
    expectQueueMarker(queue, context);
    if (queue !== destination.queue) {
      expect(
        screen.queryByTestId(QUEUE_MARKERS[destination.queue]),
        `${context}: the queue below the threshold never renders`,
      ).toBeNull();
    }
  } else if (destination.link === "Audit" && role !== "admin") {
    // The 403-equivalent screen, inside the shell: both lines, and not a blank
    // page - the rail and the bar are still there.
    expect(await screen.findByText("Not permitted"), `${context}: the refusal`).toBeTruthy();
    expect(screen.getByText("Administrator access required.")).toBeTruthy();
    expect(screen.queryByTestId("audit-view"), `${context}: no audit page`).toBeNull();
    expect(screen.getByRole("banner")).toBeTruthy();
    expect(window.location.pathname, `${context}: the address stays put`).toBe(destination.path);
  } else {
    expect(
      await screen.findByTestId(destination.marker as string),
      `${context}: the destination rendered`,
    ).toBeTruthy();
    expect(renderedQueueMarkers(), `${context}: no queue view outside Review`).toEqual([]);
    expect(window.location.pathname, `${context}: the address kept the destination`).toBe(
      destination.path,
    );
  }

  expectRail(role, context, destination.queue === undefined ? undefined : resolvedFor(role, destination.queue));
  // A destination the role cannot see is not marked; every other cell names its
  // own entry as the current page, sub-views included.
  const visible = expectedRail(role).some(row => row.name === destination.link);
  expectCurrentEntry(visible ? destination.link : null, context);
}

describe("App destination reachability matrix (AC-2)", () => {
  describe.each(ROLES)("role %s", role => {
    it.each(DESTINATIONS)(
      "$name: one uniquely named entry, and the URL opens it",
      async destination => {
        await assertCell(role, destination);
      },
    );

    it("reaches every destination the role may see by clicking its one rail entry", async () => {
      const context = `clicking every entry as ${role}`;
      await renderApp("/library", role);

      for (const entry of expectedRail(role)) {
        if (entry.name === "Library") continue;
        fireEvent.click(within(railNavigation()).getByRole("link", { name: entry.name }));
        expectCurrentEntry(entry.name, `${context}: after clicking ${entry.name}`);
        await waitFor(() =>
          expect(
            window.location.pathname,
            `${context}: ${entry.name} moved the address`,
          ).toBe(entry.href),
        );
        if (entry.name === "Audit") {
          expect(await screen.findByTestId("audit-view")).toBeTruthy();
        }
        // Return to the library so the next entry is reached from one place.
        fireEvent.click(within(railNavigation()).getByRole("link", { name: "Library" }));
        await waitFor(() => expect(window.location.pathname).toBe("/library"));
        expectCurrentEntry("Library", `${context}: back on the library`);
      }
    });
  });

  it("opens Operations from a destination that is not Review, as a viewer", async () => {
    // Catches the queue reachable only through Review: the chip is one click
    // from any destination, and a viewer - who reads `GET /operations` - is the
    // strongest case. ONE click, no disclosure in between.
    await renderApp("/projects", "viewer");

    const banner = screen.getByRole("banner");
    fireEvent.click(within(banner).getByRole("link", { name: "No work running" }));

    await waitFor(() => expect(window.location.pathname).toBe("/review/operations"));
    expect(await screen.findByTestId("operations-review-view")).toBeTruthy();
    expect(
      document.querySelector("#active-work-panel, .active-work-panel"),
      "the chip lands on the queue and opens no panel",
    ).toBeNull();
  });
});

describe("App destination reachability with no role", () => {
  it.each(DESTINATIONS)(
    "$name: only Library is offered, and no queue surface is armed",
    async destination => {
      const context = `${destination.name} with no role`;
      await renderAppWithUnknownRole(destination.path);

      const account = screen.getByRole("button", { name: "Account: guest" });
      fireEvent.click(account);
      expect(
        screen.queryAllByTestId("signed-in-role"),
        `${context}: no role chip for an unknown role`,
      ).toHaveLength(0);
      fireEvent.click(account);
      expectRail(null, context);
      expect(
        screen.queryAllByRole("tablist"),
        `${context}: no tablist without a role`,
      ).toHaveLength(0);
      expect(screen.queryAllByRole("tab"), `${context}: no queue tab without a role`).toHaveLength(0);
      expect(renderedQueueMarkers(), `${context}: no queue view without a role`).toEqual([]);

      if (destination.queue !== undefined || destination.link === "Audit") {
        // Neither destination exists without a proven session; the shell still
        // explains the one it will not open.
        expect(await screen.findByText("Not permitted"), `${context}: the refusal`).toBeTruthy();
      } else {
        expect(
          await screen.findByTestId(destination.marker as string),
          `${context}: browsing still works`,
        ).toBeTruthy();
      }
      // The Library entry is current only where the URL names the Library.
      expectCurrentEntry(
        destination.path.startsWith("/library") ? "Library" : null,
        context,
      );
    },
  );
});

describe("App review destination lifecycle (AC-3, AC-6)", () => {
  it("keeps the same queue selected and fetches nothing when the bar's theme changes with Review open", async () => {
    const context = "theme change with Review open";
    await renderApp("/review/bundles", "editor");
    await screen.findByRole("tablist", { name: "Review" });
    expectSelectedQueue("bundles", context);
    const panelId = screen.getByRole("tabpanel").id;
    await waitFor(() => expect(getBundleReportMock).toHaveBeenCalledTimes(1));

    // A control in the status bar - outside the destination, behind the account
    // disclosure - must not disturb the open queue: same tab set, same panel,
    // no refetch.
    changeTheme("dark");

    expect(
      screen.getAllByRole("tablist"),
      `${context}: the change neither duplicates nor drops the tab row`,
    ).toHaveLength(1);
    expectSelectedQueue("bundles", context);
    expect(screen.getByRole("tabpanel").id, `${context}: the same panel stays open`).toBe(panelId);
    await settle(30);
    expect(
      getBundleReportMock,
      `${context}: the change issues no bundle request`,
    ).toHaveBeenCalledTimes(1);
    expect(
      getMountImportStatusMock,
      `${context}: the change issues no imports request`,
    ).toHaveBeenCalledTimes(0);
    expect(
      getLibraryScanStatusMock,
      `${context}: the change issues no scan request`,
    ).toHaveBeenCalledTimes(0);
    expect(getTrashMock, `${context}: the change issues no trash request`).toHaveBeenCalledTimes(0);
  });

  it("arms exactly the resolved queue on entry, nothing on keys, and refetches on re-entry", async () => {
    const context = "fetch on entry";
    await renderApp("/library", "editor");
    await settle(30);

    // app load arms none of the four queues.
    expect(getBundleReportMock, `${context}: no walk on app load`).toHaveBeenCalledTimes(0);
    expect(getMountImportStatusMock, `${context}: no walk read on app load`).toHaveBeenCalledTimes(0);
    expect(getLibraryScanStatusMock, `${context}: no scan read on app load`).toHaveBeenCalledTimes(0);
    expect(getTrashMock, `${context}: no trash read on app load`).toHaveBeenCalledTimes(0);

    // entering Review arms only the resolved queue (bundles for an editor).
    await openReview(context);
    expectSelectedQueue("bundles", context);
    await waitFor(() => expect(getBundleReportMock).toHaveBeenCalledTimes(1));
    expect(
      getMountImportStatusMock,
      `${context}: imports is not armed on entry`,
    ).toHaveBeenCalledTimes(0);
    expect(
      getLibraryScanStatusMock,
      `${context}: missing is not armed on entry`,
    ).toHaveBeenCalledTimes(0);
    expect(getTrashMock, `${context}: trash is not armed on entry`).toHaveBeenCalledTimes(0);

    // manual activation: arrows and Home/End move focus only.
    const bundlesTab = screen.getByRole("tab", { name: /^Bundles to confirm/ });
    fireEvent.keyDown(bundlesTab, { key: "ArrowRight" });
    expect(document.activeElement, `${context}: ArrowRight moves focus`).toBe(
      screen.getByRole("tab", { name: /^Imports running/ }),
    );
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" });
    expect(document.activeElement, `${context}: End moves focus to the last tab`).toBe(
      screen.getByRole("tab", { name: /^Makers & Systems/ }),
    );
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Home" });
    expect(document.activeElement, `${context}: Home moves focus to the first tab`).toBe(bundlesTab);
    await settle(30);
    expect(
      getBundleReportMock,
      `${context}: focus movement never fetches bundles`,
    ).toHaveBeenCalledTimes(1);
    expect(
      getMountImportStatusMock,
      `${context}: focus movement never fetches imports`,
    ).toHaveBeenCalledTimes(0);
    expect(
      getLibraryScanStatusMock,
      `${context}: focus movement never fetches the scan status`,
    ).toHaveBeenCalledTimes(0);
    expect(getTrashMock, `${context}: focus movement never fetches trash`).toHaveBeenCalledTimes(0);

    // Enter is the activation, and it fetches exactly the focused queue.
    fireEvent.keyDown(bundlesTab, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Enter" });
    await waitFor(() => expect(getMountImportStatusMock).toHaveBeenCalledTimes(1));
    expectSelectedQueue("imports", context);
    expect(
      getBundleReportMock,
      `${context}: activating imports leaves bundles alone`,
    ).toHaveBeenCalledTimes(1);
    expect(
      getLibraryScanStatusMock,
      `${context}: activating imports reads no scan`,
    ).toHaveBeenCalledTimes(0);
    expect(getTrashMock, `${context}: activating imports reads no trash`).toHaveBeenCalledTimes(0);

    // a shell control that is not a navigation issues nothing either.
    changeTheme("dark");
    await settle(30);
    expect(
      getMountImportStatusMock,
      `${context}: a theme change reads no imports`,
    ).toHaveBeenCalledTimes(1);
    expect(
      getBundleReportMock,
      `${context}: a theme change walks no bundles`,
    ).toHaveBeenCalledTimes(1);

    // Leaving the destination drops the tab row. The rail's Review entry names
    // the queue the role resolves to when the URL names none, so re-entry lands
    // on that queue and refetches it - once - while the one left behind stays
    // closed.
    fireEvent.click(within(railNavigation()).getByRole("link", { name: "Library" }));
    await waitFor(() => expect(window.location.pathname).toBe("/library"));
    expect(
      screen.queryAllByRole("tablist"),
      `${context}: leaving Review drops the tab row`,
    ).toHaveLength(0);
    fireEvent.click(within(railNavigation()).getByRole("link", { name: "Review" }));
    await waitFor(() => expect(window.location.pathname).toBe("/review/bundles"));
    await screen.findByRole("tablist", { name: "Review" });
    expectSelectedQueue("bundles", `${context} on re-entry`);
    await waitFor(() => expect(getBundleReportMock).toHaveBeenCalledTimes(2));
    expect(
      getMountImportStatusMock,
      `${context}: the imports queue stays closed on re-entry`,
    ).toHaveBeenCalledTimes(1);
  });

  it("is the cheap smoke guard standing in for a browser check: the root is h-screen flex-col and every ancestor of <main> is bounded", async () => {
    const container = await renderApp("/library", "editor");
    const root = container.firstElementChild as HTMLElement;
    expect(root.tagName, "the app root is the first element").toBe("DIV");
    expect(
      root.classList.contains("h-screen"),
      "the root keeps h-screen so a pane cannot grow past the viewport",
    ).toBe(true);
    expect(root.classList.contains("flex-col"), "the status bar sits above the working row").toBe(
      true,
    );
    expect(
      root.classList.contains("min-h-screen"),
      "min-h-screen would let the root grow with content and unbind the virtualiser",
    ).toBe(false);

    const header = root.firstElementChild as HTMLElement;
    expect(
      header.tagName,
      "the status bar is the one header landmark, a direct child of the root",
    ).toBe("HEADER");
    expect(header.classList.contains("topbar"), "and it is the top bar").toBe(true);
    expect(container.querySelectorAll("header"), "exactly one header on screen").toHaveLength(1);

    const row = header.nextElementSibling as HTMLElement;
    expect(row.classList.contains("flex"), "the working row is a flex box").toBe(true);
    expect(row.classList.contains("min-h-0"), "the working row may shrink").toBe(true);
    expect(row.classList.contains("flex-1"), "the working row fills the viewport under the bar").toBe(
      true,
    );

    const rail = row.querySelector<HTMLElement>(".library-rail");
    expect(rail, ".library-rail is inside the bounded working row").toBeTruthy();
    expect(
      within(rail as HTMLElement).getByRole("navigation", { name: "Destinations" }),
      "the rail carries the destination list",
    ).toBeTruthy();
    expect(
      within(rail as HTMLElement).getByRole("complementary", { name: "Main" }),
      "and, on the Library destination, the folder tree",
    ).toBeTruthy();

    const main = container.querySelector<HTMLElement>("main");
    if (!main) throw new Error("App rendered no <main>");
    expect(main.parentElement, "<main> is a direct child of the bounded working row").toBe(row);
    expect(main.classList.contains("min-h-0"), "<main> may shrink").toBe(true);
    expect(main.classList.contains("flex-1"), "<main> takes the row's remaining width").toBe(true);
    expect(main.classList.contains("overflow-auto"), "<main> stays the virtualiser's scroller").toBe(
      true,
    );
  });

  it("ships the rule that makes the hidden rail stop painting", () => {
    // `.library-rail` sets display:flex in @layer components, which beats
    // preflight's base-layer [hidden] rule. The rule is the narrow sheet's: a
    // closed sheet is `hidden` on the same element that is a flex column at
    // wide, so without it the sheet keeps painting while jsdom still reports
    // it hidden. It is not about the removed Projects mode.
    expect(indexCss).toMatch(/\.library-rail\[hidden\]\s*\{\s*display:\s*none;\s*\}/);
  });

  it("keeps the rail in the working row and mounts the folder tree only on the Library destination", async () => {
    const container = await renderApp("/audit", "admin");
    // Derive the working row from the root and the bar, never from <main>:
    // `main.parentElement` compared against a row read off `main` is a value
    // compared with itself and would pass even if <main> moved out of the row.
    const root = container.firstElementChild as HTMLElement;
    const header = root.firstElementChild as HTMLElement;
    const row = header.nextElementSibling as HTMLElement;
    const rail = container.querySelector<HTMLElement>(".library-rail");
    const main = container.querySelector<HTMLElement>("main");
    if (!rail || !main) throw new Error("App rendered no rail or <main>");
    // No destination hides the rail any more: it is the same column everywhere,
    // and only the narrow sheet is ever hidden.
    expect(rail.hasAttribute("hidden"), "the wide rail is never hidden").toBe(false);
    expect(rail.parentElement, "the rail still lives in the working row").toBe(row);
    expect(
      within(rail).getByRole("navigation", { name: "Destinations" }),
      "with the destination list",
    ).toBeTruthy();
    // The folder tree is a location picker: `/audit` issues no `/folders` read.
    expect(
      within(rail).queryByRole("complementary", { name: "Main" }),
      "and no folder tree away from the Library destination",
    ).toBeNull();
    expect(main.parentElement, "<main> still spans the bounded working row").toBe(row);
    expect(main.classList.contains("min-h-0")).toBe(true);
    expect(main.classList.contains("flex-1")).toBe(true);
    expect(main.classList.contains("overflow-auto")).toBe(true);
  });
});
