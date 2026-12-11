// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { DRAWER_TABBABLE_SELECTOR, tabbableIn } from "../lib/focusTrap";

/**
 * One keyboard pass over the shell: the rail's destination list is one tab stop
 * per destination in reading order, the folder tree keeps its single roving
 * row, the bar's controls are all reachable, the current destination is
 * announced with `aria-current`, and the narrow sheet opens, closes on Escape
 * and hands focus back to the toggle that owns it.
 *
 * `fireEvent` and `lib/focusTrap` on purpose: `@testing-library/user-event` is
 * not a dependency of this project, and `tabbableIn` is the same list the
 * drawer's own Tab trap walks - so a stop this file calls reachable is a stop
 * the trap will not skip.
 */

// The width is the one thing these tests switch; everything else is the real
// shell.
const { layout } = vi.hoisted(() => ({ layout: { narrow: false } }));

/** The bundle report every mount reads. Two rows, so the queue renders a table
 *  to walk; a test that needs a different queue says so. */
const bundleState = vi.hoisted(() => ({ rows: [] as unknown[] }));

function bundleReport() {
  return {
    root: "",
    truncated: false,
    counts: {
      total: bundleState.rows.length,
      high: bundleState.rows.length,
      low: 0,
      ready: bundleState.rows.length,
      blocked: 0,
      dismissed: 0,
      already_created: 0,
    },
    bundles: bundleState.rows,
    stale_dismissals: [],
  };
}

/** One detected bundle: a high-confidence, ready row the queue offers a create
 *  for, so the detail pane has controls of its own to walk to. */
function bundleRow() {
  return {
    key: "import/Moai",
    rel_path: "import/Moai",
    title: "Moai",
    name_suggestion: "Moai statue",
    creator: null,
    licence: null,
    licence_url: null,
    source_url: null,
    detector: "engine:one-project",
    confidence: "high",
    metadata_shape: "one-project",
    description_excerpt: null,
    model_count: 3,
    image_count: 1,
    text_count: 0,
    other_count: 0,
    archive_count: 0,
    cover: { asset_id: null, rel_path: null, reason: "none", url: null, thumb_url: null },
    images: [],
    status: "ready",
    blocked_reason: null,
    groups: [],
    archive: null,
    dismissed: false,
    existing_project_id: null,
    existing_project_name: null,
    assets_total: 4,
    assets_registered: 4,
    name_only_available: false,
    matches: [
      {
        shape: "one-project",
        rule: "engine:one-project",
        confidence: "high",
        model_count: 3,
        image_count: 1,
        text_count: 0,
        other_count: 0,
        note: null,
        creatable: true,
      },
    ],
  };
}

/** One archive-only bundle: a zip with no folder beside it, so the row's own
 *  door is extracting it in place and Enter is that door's keyboard
 *  equivalent. */
function archiveRow() {
  return {
    ...bundleRow(),
    key: "import/Zip",
    rel_path: "import/Zip",
    title: "Zip only",
    name_suggestion: "Zip only",
    status: "blocked",
    blocked_reason: "archive_only",
    archive: { rel_path: "import/Zip.zip", twin_verified: false },
    assets_total: 0,
    assets_registered: 0,
    matches: [],
  };
}

vi.mock("./useNarrowLayout", () => ({ useNarrowLayout: () => layout.narrow }));

// The barrel has to carry every name App's and Sidebar's import graph reaches.
vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  FORBIDDEN_MESSAGE: "Your role does not allow this action.",
  apiHealth: vi.fn(async () => ({ ok: true, auth_required: true })),
  createFolder: vi.fn(),
  deleteFolder: vi.fn(async () => ({ ok: true })),
  downloadFolderZip: vi.fn(),
  fileUrl: vi.fn((rel: string) => rel),
  getApiBase: vi.fn(() => "http://localhost:8000"),
  getAssetCounts: vi.fn(async () => ({ total: 3, unfiled: 1, missing: 0 })),
  getFolderDeletePreview: vi.fn(),
  getMe: vi.fn(async () => ({
    id: "u1",
    username: "admin",
    email: null,
    role: "admin",
    disabled: false,
    kind: "local",
  })),
  listFolders: vi.fn(async () => [
    { id: "f1", name: "Alpha", tags: [] },
    { id: "f2", name: "Beta", tags: [] },
  ]),
  listProjects: vi.fn(async () => []),
  logout: vi.fn(async () => {}),
  refreshToken: vi.fn(),
  updateFolder: vi.fn(),
}));

// Every domain module App's hooks read answers empty: this file's subject is the
// keyboard path, not a queue.
vi.mock("../lib/api/settings", () => ({
  getImportRuns: vi.fn(async () => ({ runs: [], total: 0, limit: 1, offset: 0 })),
  getImportRun: vi.fn(),
  getLibraryScanStatus: vi.fn(async () => ({
    running: false,
    started_at: 1_700_000_000,
    finished_at: 1_700_000_010,
    registered: 3,
    known: 1,
    ignored: 0,
    missing: 0,
    failed: 0,
    errors: [],
  })),
  startLibraryScan: vi.fn(),
  getMountImportStatus: vi.fn(),
}));
vi.mock("../lib/api/bundles", () => ({
  // A value, not a type: `BundleReviewView` reads the cap to slice the bulk
  // request, so the mock has to answer it or the queue throws on render.
  ENRICH_MAX_KEYS: 25,
  getBundleReport: vi.fn(async () => bundleReport()),
  setBundleDismissed: vi.fn(),
}));
vi.mock("../lib/api/trash", () => ({
  getTrash: vi.fn(async () => ({ items: [], total: 0 })),
  purgeTrash: vi.fn(),
}));
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  listOperations: vi.fn(async () => []),
  // The keyboard pass below walks TWO doors that plan the moment they mount (the
  // archive row's extract-and-create panel and the extract dialog's entry
  // picker). A plan is not this file's subject and this suite reaches no network,
  // so the plan is answered here, shaped the way the wire shapes one.
  planOperation: vi.fn(async () => ({
    plan_id: "plan-keyboard",
    workflow: "extract",
    target: "import/Zip.zip",
    steps: [{ index: 0, op: "extract", summary: "extract 1 archive" }],
    review: {
      workflow: "extract",
      target: "import/Zip.zip",
      moves: 0,
      creates: 0,
      adopts: 0,
      deletes: 0,
      members: 1,
      groups: [],
      entries: [],
      cover: null,
      excluded: [],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [],
    },
  })),
}));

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
  // The real resolver maps "system" to the device preference and every other id
  // to itself; a constant would hide a theme change from the DOM assertion below.
  resolveTheme: (id: string) => (id === "system" ? "light" : id),
}));

// The screens are stand-ins; the rail and the bar are real, because they are
// what this pass is about. Each stand-in renders the REAL `PageHeader`, so a
// mocked destination keeps the heading-and-focus contract the real screens have
// - a bare `<p>` here would exempt four of the five destinations from the last
// case in this file without failing anything.
vi.mock("./asset-grid/AssetGrid", async () => {
  const { default: PageHeader } = await import("./primitives/PageHeader");
  return { default: () => <PageHeader title="All files" /> };
});
vi.mock("./ProjectView", async () => {
  const { default: PageHeader } = await import("./primitives/PageHeader");
  return { default: () => <PageHeader title="Projects" /> };
});
vi.mock("./settings/Settings", async () => {
  const { default: PageHeader } = await import("./primitives/PageHeader");
  return { default: () => <PageHeader title="Settings" /> };
});
vi.mock("./AuditLog", async () => {
  const { default: PageHeader } = await import("./primitives/PageHeader");
  return { default: () => <PageHeader title="Audit log" /> };
});
vi.mock("./UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./Login", () => ({ default: () => null }));

import App from "./App";
import { storeToken } from "../lib/auth";
import { navigate } from "../lib/navigation";

/** The bar's tab stops. A `select` is natively tabbable and is not in
 *  `DRAWER_TABBABLE_SELECTOR`, which exists for the drawer's own trap. */
const BAR_TABBABLE =
  'a[href]:not([tabindex="-1"]), button:not([tabindex="-1"]), select:not([tabindex="-1"]), input:not([tabindex="-1"])';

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

function pathname(): string {
  return window.location.pathname;
}

/** The one destination list, and the one header landmark. */
function destinations(): HTMLElement {
  return screen.getByRole("navigation", { name: "Destinations" });
}

function statusBar(): HTMLElement {
  return screen.getByRole("banner");
}

/**
 * The one heading rule, at one destination: exactly one `h1`, it names the
 * destination, and it is what holds focus - the marker `PageHeader` puts on it
 * and the element the browser would send the next keystroke to are the same.
 *
 * `context` names the destination in every failure, because the loop below runs
 * this six times and "expected 1, received 2" alone would not say where.
 */
async function expectHeadingOwnsFocus(context: string, name: string): Promise<void> {
  const headings = await screen.findAllByRole("heading", { level: 1 });
  expect(headings, `${context}: exactly one level-1 heading`).toHaveLength(1);
  expect(headings[0].textContent, `${context}: the heading names the destination`).toContain(name);

  const marked = document.querySelector("[data-page-heading]");
  expect(marked, `${context}: the heading carries the focus marker`).toBe(headings[0]);
  expect(document.activeElement, `${context}: focus landed on the heading, not <body>`).toBe(marked);
}

beforeEach(() => {
  installMemoryStorage();
  layout.narrow = false;
  window.history.replaceState(null, "", "/library");
  storeToken("access-token");
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("the shell's keyboard pass (AC-4)", () => {
  it("gives every rail destination exactly one tab stop, in reading order", async () => {
    render(<App />);
    await screen.findByRole("link", { name: "Library" });

    const stops = tabbableIn(destinations(), DRAWER_TABBABLE_SELECTOR).filter(
      element => element.tagName === "A",
    );

    expect(stops.map(link => link.getAttribute("href"))).toEqual([
      "/library",
      "/projects",
      "/review/bundles",
      "/settings",
      "/audit",
    ]);
    // One stop each: a destination is never removed from the Tab cycle.
    expect(stops.every(link => link.getAttribute("tabindex") === null)).toBe(true);
  });

  it("keeps exactly one roving row in the folder tree", async () => {
    render(<App />);
    await screen.findByRole("link", { name: "Library" });
    await waitFor(() => expect(screen.getAllByRole("treeitem").length).toBeGreaterThan(0));
    const rail = document.getElementById("app-rail");
    if (!rail) throw new Error("the rail is not mounted");

    // APG one-tab-stop: the tree is one stop, and it is the roving row.
    const roving = rail.querySelectorAll('[role="treeitem"][tabindex="0"]');
    expect(roving).toHaveLength(1);
    const rows = tabbableIn(rail, DRAWER_TABBABLE_SELECTOR).filter(
      element => element.getAttribute("role") === "treeitem",
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toBe(roving[0]);
  });

  it("opens a folder from the tree with Enter and keeps aria-current on the destination", async () => {
    render(<App />);
    await screen.findByRole("link", { name: "Library" });
    const rail = document.getElementById("app-rail");
    if (!rail) throw new Error("the rail is not mounted");
    const row = await waitFor(() => rail.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]'));
    if (!row) throw new Error("no roving tree row");

    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });

    await waitFor(() => expect(pathname()).toBe("/library/folders/f1"));
    // The destination is still the Library: a folder is a location inside it,
    // not a destination of its own.
    expect(screen.getByRole("link", { name: "Library" }).getAttribute("aria-current")).toBe("page");
  });

  it("moves aria-current with the activated destination and never has two", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("link", { name: "Projects" }));

    await waitFor(() => expect(pathname()).toBe("/projects"));
    const current = destinations().querySelectorAll('[aria-current="page"]');
    expect(current).toHaveLength(1);
    expect(current[0].getAttribute("href")).toBe("/projects");
  });

  it("makes every bar control reachable, and the theme radios operable", async () => {
    render(<App />);
    await screen.findByRole("link", { name: "Library" });

    const bar = statusBar();
    const stops = tabbableIn(bar, BAR_TABBABLE);
    // Brand, the work chip, and the account trigger: three stops in the bar's
    // own order, and no dead control among them. The account panel is closed,
    // so its theme/density/Log out controls add no stops here.
    //
    // The chip is an anchor now, so its tab stop AND its Enter activation come
    // from the router: `@testing-library/user-event` is NOT a dependency here
    // and jsdom does not synthesise a click from Enter on an anchor, so
    // `fireEvent.keyDown(anchor, { key: "Enter" })` would pass while asserting
    // nothing. The honest assertion is that this stop IS
    // `<a href="/review/operations">`; activation is covered by
    // `Router.test.tsx`'s existing "renders a real href" / "navigates on a
    // plain left click" cases.
    expect(stops.map(element => element.tagName)).toEqual(["A", "A", "BUTTON"]);
    expect(stops[0].getAttribute("href")).toBe("/library");
    expect(stops[1].className).toBe("work-chip");
    expect(stops[1].getAttribute("href")).toBe("/review/operations");
    expect(stops[1].textContent).toBe("No work running");
    // No button wears the chip's name any more: the disclosure is gone.
    expect(within(statusBar()).queryAllByRole("button", { name: "No work running" })).toHaveLength(
      0,
    );
    expect(stops[2].getAttribute("aria-label")).toBe("Account: admin");
    expect(stops[2].className).toBe("account-btn");

    // Opening the account panel moves no focus, so click it explicitly before
    // reaching for the theme radio that lives inside it.
    fireEvent.click(stops[2]);
    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );
  });

  it("walks tabs -> segments -> grid -> panel with one tab stop at each stage", async () => {
    // The whole point of one queue: the operator Tab reaches the tab strip, then
    // the segmented control, then the table's single roving row, then the pane's
    // controls - and NOTHING inside a `tr[data-bundle-row]` is a stop of its own,
    // so a queue of a hundred rows never costs a hundred Tabs. The header's
    // select-all box IS a real stop; the data rows contribute exactly one
    // between them.
    bundleState.rows = [bundleRow(), archiveRow()];
    try {
      render(<App />);
      fireEvent.click(await screen.findByRole("link", { name: "Review" }));

      const grid = await screen.findByRole("grid", { name: "Bundles to confirm" });
      const tablist = screen.getByRole("tablist", { name: "Review" });
      const segments = screen.getByRole("radiogroup", { name: "Show" });
      const panel = screen.getByRole("complementary", { name: "Bundle details" });

      // Stage 1 - the tab strip: one roving tab, in the strip.
      const tabStops = tabbableIn(tablist, DRAWER_TABBABLE_SELECTOR);
      expect(tabStops).toHaveLength(1);
      expect(tabStops[0].getAttribute("role")).toBe("tab");

      // Stage 2 - the segmented control: the same one-tab-stop rule, one roving
      // radio, and it is the selected one.
      const segmentStops = tabbableIn(segments, DRAWER_TABBABLE_SELECTOR);
      expect(segmentStops).toHaveLength(1);
      expect(segmentStops[0].getAttribute("role")).toBe("radio");
      expect(segmentStops[0].getAttribute("aria-checked")).toBe("true");

      // Stage 3 - the table. Two data rows, ONE stop between them; the header's
      // select-all box is a stop of its own, which is why the assertion is about
      // the rows and not about the whole grid.
      const selectAllBox = within(grid).getByRole("checkbox", { name: "Select all rows shown" });
      const rowStops = Array.from(
        grid.querySelectorAll<HTMLElement>('tr[data-bundle-row][tabindex="0"]'),
      );
      expect(rowStops).toHaveLength(1);
      const dataRows = Array.from(grid.querySelectorAll<HTMLElement>("tr[data-bundle-row]"));
      expect(dataRows).toHaveLength(2);
      expect(rowStops[0]).toBe(dataRows[0]);
      // The box and only the box: no data row appears in the tabbable list.
      expect(tabbableIn(grid, DRAWER_TABBABLE_SELECTOR)).toEqual([selectAllBox]);

      // Nothing focusable inside ANY data row, at any depth.
      for (const row of dataRows) {
        expect(
          row.querySelectorAll(
            'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])',
          ),
        ).toHaveLength(0);
      }

      // Stage 4 - the aside owns the controls: the name field and the row's one
      // primary door, named for the outcome rather than the subsystem.
      const panelStops = tabbableIn(panel, DRAWER_TABBABLE_SELECTOR);
      expect(panelStops).toContain(screen.getByRole("textbox", { name: "Name for Moai" }));
      expect(within(panel).getByRole("button", { name: "Create project" })).toBeTruthy();

      // --- The keyboard pass itself (AC-6), on the real table ---
      const activeRow = (): HTMLElement => {
        const row = grid.querySelector<HTMLElement>('tr[data-bundle-row][aria-current="true"]');
        if (!row) throw new Error("no active row");
        return row;
      };
      const activeKey = (): string | null => activeRow().getAttribute("data-bundle-row");

      expect(activeKey()).toBe("import/Moai");
      expect(activeRow().getAttribute("tabindex")).toBe("0");

      // ArrowDown and `j` are the same gesture: they move the active row, and
      // the one tab stop moves with it.
      fireEvent.keyDown(activeRow(), { key: "ArrowDown" });
      expect(activeKey()).toBe("import/Zip");
      fireEvent.keyDown(activeRow(), { key: "k" });
      expect(activeKey()).toBe("import/Moai");
      fireEvent.keyDown(activeRow(), { key: "j" });
      expect(activeKey()).toBe("import/Zip");
      const stopsAfterMove = grid.querySelectorAll<HTMLElement>(
        'tr[data-bundle-row][tabindex="0"]',
      );
      expect(stopsAfterMove).toHaveLength(1);
      expect(stopsAfterMove[0]).toBe(activeRow());

      // Space is bulk selection: the row is selected and the bar that feeds the
      // write appears. It is absent before that, so the appearance is the
      // assertion.
      expect(screen.queryByRole("group", { name: "Bundle actions" })).toBeNull();
      fireEvent.keyDown(activeRow(), { key: " " });
      expect(activeRow().getAttribute("aria-selected")).toBe("true");
      expect(await screen.findByRole("group", { name: "Bundle actions" })).toBeTruthy();

      // Enter on an archive-only row is the status badge's keyboard equivalent.
      fireEvent.keyDown(activeRow(), { key: "Enter" });
      expect(await screen.findByRole("dialog", { name: "Extract Zip only" })).toBeTruthy();

      // Escape closes it and hands the caret back to the row that opened it.
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      expect(document.activeElement).toBe(activeRow());
    } finally {
      bundleState.rows = [];
    }
  });

  it("gives every destination exactly one h1, and lands focus on it", async () => {
    // The contract `PageHeader` owns, pinned end to end rather than per screen:
    // every destination renders ONE level-1 heading and starts with focus on it.
    // Catches a destination that renders no heading at all (a keyboard user is
    // left on `<body>` with no title and no announcement), a screen that renders
    // TWO (its own plus the header's), and a destination whose focus was taken
    // back by the rail, the sheet or the scroll reset after navigation.
    render(<App />);
    await screen.findByRole("link", { name: "Library" });

    // The five destinations an admin can open, in rail order, each with the
    // title its real screen shows. `/library` is where the mount already is, and
    // clicking its own link is the no-op navigation of a current destination.
    const destinationsToWalk = [
      { link: "Library", path: "/library", title: "All files" },
      { link: "Projects", path: "/projects", title: "Projects" },
      { link: "Review", path: "/review/bundles", title: "Bundles to confirm" },
      { link: "Settings", path: "/settings", title: "Settings" },
      { link: "Audit", path: "/audit", title: "Audit log" },
    ] as const;

    for (const destination of destinationsToWalk) {
      fireEvent.click(screen.getByRole("link", { name: destination.link }));
      await waitFor(() => expect(pathname()).toBe(destination.path));
      await expectHeadingOwnsFocus(destination.path, destination.title);

      // The Operations queue is inside the Review destination, not its own rail
      // link, and it used to render no `h1` at all. Activating its tab must put
      // focus on its `PageHeader` heading like every other queue.
      if (destination.link === "Review") {
        fireEvent.click(screen.getByRole("tab", { name: /^Operations:/ }));
        await waitFor(() => expect(pathname()).toBe("/review/operations"));
        await expectHeadingOwnsFocus("/review/operations", "Operations");
      }
    }

    // The sixth has no rail link to click: an address this app cannot parse is
    // an OPEN, and the screen it lands on is a destination too.
    navigate("/nope/thing");
    await waitFor(() => expect(pathname()).toBe("/nope/thing"));
    await expectHeadingOwnsFocus("/nope/thing", "Not found");
  });

  it("opens the narrow sheet from the toggle and closes it with Escape, returning focus", async () => {
    layout.narrow = true;
    render(<App />);

    const toggle = await screen.findByRole("button", { name: "Destinations" });
    expect(toggle.getAttribute("aria-controls")).toBe("app-rail");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
    // The sheet is the dialog, and focus landed inside it rather than on <body>.
    const sheet = await screen.findByRole("dialog", { name: "Library folders" });
    expect(sheet.contains(document.activeElement)).toBe(true);

    // Escape reaches the document, as it does in a browser for a key pressed
    // while focus is on a row that does not handle it.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("false"));
    expect(document.activeElement).toBe(toggle);
  });
});
