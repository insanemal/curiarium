// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type { BundleReport } from "../lib/api/bundles";
import type { TrashList } from "../lib/api/trash";

/**
 * The shell's URL contract: every destination is addressable, a deep link loads
 * it on the first paint, Back/Forward walk the destinations the operator
 * actually visited, `/` is a spelling of `/library` and an unknown address is a
 * page inside the shell rather than a blank one.
 *
 * The screens are stand-ins: this file is about which one is mounted and what
 * URL says so, not about what they render. `App.test.tsx` keeps the session and
 * SSO boot, and each screen's own suite keeps its internals.
 */

// ONE spy serves both the barrel and the domain module: App imports
// `listProjects` from the barrel while the destination effect is the only
// caller, and two spies would let one of the calls hide from an assertion.
const { listProjectsSpy, exchangeSpy, gridRenders } = vi.hoisted(() => ({
  listProjectsSpy: vi.fn(),
  exchangeSpy: vi.fn(),
  /** What the grid stand-in was handed, in order, plus how often it mounted. */
  gridRenders: { props: [] as { folderId: string; unfiled: boolean }[], mounts: 0 },
}));

vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  FORBIDDEN_MESSAGE: "Your role does not allow this action.",
  apiHealth: vi.fn(async () => ({ ok: true, auth_required: true })),
  fileUrl: vi.fn((rel: string) => rel),
  getApiBase: vi.fn(() => "http://localhost:8000"),
  // `missing` is part of AssetCounts: an un-updated literal renders the nav
  // badge as the string "undefined".
  getAssetCounts: vi.fn(async () => ({ total: 0, unfiled: 0, missing: 0 })),
  getMe: vi.fn(async () => ({
    id: "u1",
    username: "admin",
    email: null,
    role: "admin",
    disabled: false,
    kind: "local",
  })),
  listProjects: listProjectsSpy,
  logout: vi.fn(async () => {}),
  refreshToken: vi.fn(),
}));

vi.mock("../lib/api/projects", () => ({
  listProjects: listProjectsSpy,
  getPlacementQueue: vi.fn(async () => ({
    rows: [],
    counts: {
      moves: 0,
      blocked: 0,
      decided: 0,
      in_place: 0,
      never_measured: 0,
      not_candidate: 0,
      unreadable: 0,
    },
    import_area: "",
  })),
  getAdoptionQueue: vi.fn(async () => ({
    rows: [],
    counts: { projects: 0, files: 0, unreadable: 0 },
  })),
}));

// The SSO handoff arrives as a fragment on whatever path the API sends the
// browser back to, so the exchange is a stub that answers instantly.
vi.mock("../lib/api/auth", () => ({
  OidcExchangeError: class OidcExchangeError extends Error {
    status: number;
    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
  exchangeOidcCode: exchangeSpy,
}));

// Every domain module App's hooks read is stubbed with an empty answer: no
// assertion in this file may shift because a queue fetched.
vi.mock("../lib/api/settings", () => ({
  getImportRuns: vi.fn(async () => ({ runs: [], total: 0, limit: 1, offset: 0 })),
  getImportRun: vi.fn(),
  getLibraryScanStatus: vi.fn(),
  startLibraryScan: vi.fn(),
  getMountImportStatus: vi.fn(),
}));
vi.mock("../lib/api/bundles", () => ({
  getBundleReport: vi.fn(
    async () =>
      ({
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
      }) satisfies BundleReport,
  ),
  createBundles: vi.fn(),
  setBundleDismissed: vi.fn(),
}));
// The fixture is checked against `TrashList`, not merely shaped like it: the
// badge reads `trash.entries.length`, so a fixture left on an old wire shape
// would throw inside the render (an unhandled error that intermittently reds
// the suite) instead of failing here at `tsc`.
vi.mock("../lib/api/trash", () => ({
  getTrash: vi.fn(async () => ({ entries: [], total_size: 0 }) satisfies TrashList),
  purgeTrash: vi.fn(),
}));
// The shell's active-work read is three `GET /operations` calls; an empty ledger
// keeps the chip hidden and the network out of this file.
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  listOperations: vi.fn(async () => []),
}));

vi.mock("../lib/settings", async importOriginal => ({
  // The bar's theme picker reads the real `THEME_OPTIONS`, so only the three
  // storage/theme functions are replaced.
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

// The rail's location picker. It carries state, so "the tree is only mounted on
// the Library destination" is observable.
vi.mock("./Sidebar", async () => {
  const react = await import("react");
  // A REAL link, so a click is the shell's own navigation and not a stub.
  const { default: Link } = await import("./Link");
  function SidebarStandIn({ unfiled }: { unfiled?: boolean }) {
    const [query, setQuery] = react.useState("");
    return react.createElement(
      "aside",
      { "aria-label": "Main", "data-unfiled": String(Boolean(unfiled)) },
      react.createElement(Link, { to: "/library/unfiled" }, "Unfiled"),
      react.createElement("input", {
        "aria-label": "Folder search stand-in",
        value: query,
        onChange: (event: { target: { value: string } }) => setQuery(event.target.value),
      }),
    );
  }
  return { default: SidebarStandIn };
});

vi.mock("./asset-grid/AssetGrid", async () => {
  const react = await import("react");
  const { assetHref } = await import("../lib/route");
  // A REAL link, so "a card is a link to the page" is the shell's own
  // navigation rather than a stand-in that fakes it. The id is fixed: this file
  // is about which screen the URL mounts, not about which rows exist.
  const { default: Link } = await import("./Link");
  function GridStandIn({ folderId, unfiled }: { folderId?: string | null; unfiled?: boolean }) {
    // The grid carries state on purpose: the "a round trip resets the grid"
    // decision is only observable if the stand-in keeps something.
    const [query, setQuery] = react.useState("");
    // Every distinct props combination, with consecutive repeats collapsed: a
    // scope change is proven to re-render without remounting.
    const rendered = { folderId: folderId ?? "", unfiled: Boolean(unfiled) };
    const previous = gridRenders.props[gridRenders.props.length - 1];
    if (!previous || previous.folderId !== rendered.folderId || previous.unfiled !== rendered.unfiled) {
      gridRenders.props.push(rendered);
    }
    react.useEffect(() => {
      gridRenders.mounts += 1;
    }, []);
    return react.createElement(
      "div",
      {
        "data-testid": "asset-grid",
        "data-folder-id": folderId ?? "",
        "data-unfiled": String(Boolean(unfiled)),
      },
      react.createElement(Link, { to: assetHref("a1") }, "Model a1"),
      react.createElement("input", {
        "aria-label": "Grid search stand-in",
        value: query,
        onChange: (event: { target: { value: string } }) => setQuery(event.target.value),
      }),
    );
  }
  return { default: GridStandIn };
});

vi.mock("./asset-page/AssetPage", async () => {
  const react = await import("react");
  return {
    default: ({ assetId }: { assetId: string }) =>
      react.createElement("div", { "data-testid": "asset-page", "data-asset-id": assetId }),
  };
});

vi.mock("./ProjectView", async () => {
  const react = await import("react");
  return {
    default: ({ selectedProjectId, projects }: { selectedProjectId?: string | null; projects?: unknown[] | null }) =>
      react.createElement(
        "div",
        { "data-testid": "project-view", "data-project-id": selectedProjectId ?? "" },
        `projects:${projects == null ? "none" : String(projects.length)}`,
      ),
  };
});

vi.mock("./settings/Settings", async () => {
  const react = await import("react");
  return {
    default: ({ section }: { section?: string | null }) =>
      react.createElement("div", { "data-testid": "settings-view" }, `section:${section ?? "root"}`),
  };
});

vi.mock("./AuditLog", () => ({ default: () => <p>audit log</p> }));
vi.mock("./UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./Login", () => ({ default: () => null }));
vi.mock("./review/BundleReviewView", () => ({ default: () => <p>bundle queue</p> }));
vi.mock("./review/ImportsReviewView", () => ({ default: () => <p>imports queue</p> }));
vi.mock("./review/MissingFilesReviewView", () => ({ default: () => <p>missing queue</p> }));
vi.mock("./review/TrashQueue", () => ({ default: () => <p>trash queue</p> }));
vi.mock("./operations/OperationsQueue", () => ({ default: () => <p>operations queue</p> }));

import App from "./App";
import { storeToken } from "../lib/auth";
import { queueLabel } from "./review/queues";

/** `/me` answers an admin here, so `/review` resolves to the first row an admin
 *  may open: the bundle queue. */
const REVIEW_PATH = "/review/bundles";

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

/** Puts the address bar at `path` without a navigation, the way a deep link
 *  arrives. */
function startAt(path: string): void {
  window.history.replaceState(null, "", path);
}

function pathname(): string {
  return window.location.pathname;
}

/** Waits for the screen the path mounts, so every assertion about the bar is
 *  made about a settled destination rather than a blank one. Each screen is a
 *  stand-in in this file (see the module mocks above). */
async function awaitDestination(path: string): Promise<void> {
  if (path.startsWith("/library")) {
    await screen.findByTestId("asset-grid");
    return;
  }
  if (path.startsWith("/projects")) {
    await screen.findByTestId("project-view");
    return;
  }
  if (path.startsWith("/review")) {
    await screen.findByText("bundle queue");
    return;
  }
  if (path.startsWith("/settings")) {
    await screen.findByTestId("settings-view");
    return;
  }
  if (path === "/audit") {
    await screen.findByText("audit log");
    return;
  }
  await screen.findByTestId("asset-page");
}

beforeEach(() => {
  installMemoryStorage();
  gridRenders.props = [];
  gridRenders.mounts = 0;
  listProjectsSpy.mockReset();
  listProjectsSpy.mockResolvedValue([]);
  exchangeSpy.mockReset();
  exchangeSpy.mockResolvedValue({ token: "fresh", expires_in: 600, refresh_token: "refresh" });
  storeToken("access-token");
});

afterEach(() => {
  cleanup();
  startAt("/");
});

describe("App destinations are URLs (AC-1)", () => {
  it("renders the Library scope the deep link names", async () => {
    startAt("/library/folders/12");
    render(<App />);

    const grid = await screen.findByTestId("asset-grid");
    expect(grid.getAttribute("data-folder-id")).toBe("12");
    expect(grid.getAttribute("data-unfiled")).toBe("false");
    expect(pathname()).toBe("/library/folders/12");
  });

  it("moves the Library scope through the URL without remounting the screen", async () => {
    startAt("/library/folders/12");
    render(<App />);
    const grid = await screen.findByTestId("asset-grid");
    expect(grid.getAttribute("data-folder-id")).toBe("12");

    // A real rail link, so the click is the shell's own navigation.
    fireEvent.click(screen.getByRole("link", { name: "Unfiled" }));
    await waitFor(() => expect(pathname()).toBe("/library/unfiled"));

    // jsdom dispatches `popstate` asynchronously, so Back is awaited like any
    // other history move.
    window.history.back();
    await waitFor(() => expect(pathname()).toBe("/library/folders/12"));

    expect(gridRenders.props).toEqual([
      { folderId: "12", unfiled: false },
      { folderId: "", unfiled: true },
      { folderId: "12", unfiled: false },
    ]);
    // One screen, three scopes: the route key is per destination, not per URL.
    expect(gridRenders.mounts).toBe(1);
  });

  it("renders the Unfiled scope, which never carries a folder id", async () => {
    startAt("/library/unfiled");
    render(<App />);

    const grid = await screen.findByTestId("asset-grid");
    expect(grid.getAttribute("data-unfiled")).toBe("true");
    expect(grid.getAttribute("data-folder-id")).toBe("");
  });

  it("renders a project deep link with the project's own id", async () => {
    startAt("/projects/abc");
    render(<App />);

    const view = await screen.findByTestId("project-view");
    expect(view.getAttribute("data-project-id")).toBe("abc");
    await waitFor(() => expect(listProjectsSpy).toHaveBeenCalled());
  });

  it("renders the Projects destination with no project open", async () => {
    startAt("/projects");
    render(<App />);

    const view = await screen.findByTestId("project-view");
    expect(view.getAttribute("data-project-id")).toBe("");
  });

  it("renders the review queue the deep link names", async () => {
    startAt("/review/trash");
    render(<App />);

    expect(await screen.findByText("trash queue")).toBeTruthy();
    expect(pathname()).toBe("/review/trash");
  });

  it("resolves bare /review to the role's first visible queue and rewrites the URL", async () => {
    startAt("/review");
    render(<App />);

    expect(await screen.findByText("bundle queue")).toBeTruthy();
    await waitFor(() => expect(pathname()).toBe("/review/bundles"));
  });

  it("renders the Settings section the deep link names", async () => {
    startAt("/settings/theme");
    render(<App />);

    expect(await screen.findByText("section:theme")).toBeTruthy();
  });

  it("renders the Audit destination for an admin", async () => {
    startAt("/audit");
    render(<App />);

    expect(await screen.findByText("audit log")).toBeTruthy();
  });

  it("mounts only the current destination's screen", async () => {
    startAt("/audit");
    const { unmount } = render(<App />);
    expect(await screen.findByText("audit log")).toBeTruthy();
    expect(screen.queryByTestId("asset-grid")).toBeNull();
    expect(screen.queryByTestId("project-view")).toBeNull();
    expect(screen.queryByTestId("settings-view")).toBeNull();
    // The folder tree is a location picker: it exists where a location is
    // chosen, so `/audit` issues no `/folders` read.
    expect(screen.queryByRole("complementary", { name: "Main" })).toBeNull();
    unmount();

    startAt("/library");
    render(<App />);
    expect(await screen.findByTestId("asset-grid")).toBeTruthy();
    expect(screen.queryByText("audit log")).toBeNull();
  });

  it("takes Back and Forward through the destinations visited", async () => {
    startAt("/library");
    render(<App />);
    expect(await screen.findByTestId("asset-grid")).toBeTruthy();

    // Real rail links, so the history is the operator's own.
    fireEvent.click(screen.getByRole("link", { name: "Audit" }));
    expect(await screen.findByText("audit log")).toBeTruthy();
    expect(pathname()).toBe("/audit");

    // jsdom dispatches `popstate` asynchronously, so every assertion after a
    // history move waits for the render it causes.
    window.history.back();
    await waitFor(() => expect(screen.getByTestId("asset-grid")).toBeTruthy());
    expect(pathname()).toBe("/library");

    window.history.forward();
    await waitFor(() => expect(screen.getByText("audit log")).toBeTruthy());
    expect(pathname()).toBe("/audit");
  });

  it("lands / on /library without costing a history entry", async () => {
    startAt("/");
    const before = window.history.length;
    render(<App />);

    expect(await screen.findByTestId("asset-grid")).toBeTruthy();
    await waitFor(() => expect(pathname()).toBe("/library"));
    // A replace, not a push: Back must not walk through a spelling of where the
    // operator already was.
    expect(window.history.length).toBe(before);
  });

  it("renders an unknown address as a page inside the shell", async () => {
    startAt("/nope");
    render(<App />);

    const heading = await screen.findByRole("heading", { name: "Not found" });
    expect(heading).toBeTruthy();
    expect(screen.getByText("/nope")).toBeTruthy();
    // The shell survives: the bar, the rail and its destinations are all there.
    expect(screen.getByRole("banner")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Destinations" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Go to the library" }).getAttribute("href")).toBe(
      "/library",
    );
    expect(pathname()).toBe("/nope");
  });

  it("lands a route change on a destination that renders no header: the rail's link", async () => {
    // The route-change focus contract belongs to `PageHeader`; the destinations
    // in this file are stand-ins with no header at all, which is exactly the
    // case the shell's own fallback still owns (`focusRailDestination`). A
    // control that unmounted with the previous destination drops focus to
    // <body>, and a keyboard user would restart at the top of the document.
    startAt("/nope");
    render(<App />);
    await screen.findByRole("heading", { name: "Not found" });

    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(screen.getByRole("link", { name: "Go to the library" }));

    await screen.findByTestId("asset-grid");
    expect(pathname()).toBe("/library");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(
      screen.getByRole("navigation", { name: "Destinations" }).querySelector('a[aria-current="page"]'),
    );
  });

  it("exchanges an SSO handoff on / and only then lands on /library", async () => {
    // A signed-out browser with the handoff in the fragment, exactly as the API
    // sends it back: the redirect to `/library` must not spend the code first.
    window.localStorage.clear();
    startAt("/#sso_code=handoff");
    render(<App />);

    await waitFor(() => expect(exchangeSpy).toHaveBeenCalledWith("handoff"));
    // The single-use code is gone from the address, and the destination the
    // redirect names is where the operator ends up.
    await waitFor(() => expect(window.location.hash).toBe(""));
    await waitFor(() => expect(pathname()).toBe("/library"));
  });

  it("resets the destination's state on a round trip, by design", async () => {
    startAt("/library");
    render(<App />);
    fireEvent.change(await screen.findByLabelText("Grid search stand-in"), {
      target: { value: "cube" },
    });
    expect((screen.getByLabelText("Grid search stand-in") as HTMLInputElement).value).toBe("cube");

    // Leaving unmounts the screen and coming back mounts a fresh one. The
    // hidden-but-mounted panes went with the mode; per-destination state in the
    // URL is a later slice, and this is the decision rather than a surprise.
    fireEvent.click(screen.getByRole("link", { name: "Projects" }));
    expect(await screen.findByTestId("project-view")).toBeTruthy();
    fireEvent.click(screen.getByRole("link", { name: "Library" }));
    expect(await screen.findByTestId("asset-grid")).toBeTruthy();
    expect((screen.getByLabelText("Grid search stand-in") as HTMLInputElement).value).toBe("");
  });

  it("a card opens the asset page and Back returns to the folder it was opened from", async () => {
    startAt("/library/folders/7");
    render(<App />);
    const grid = await screen.findByTestId("asset-grid");
    expect(grid.getAttribute("data-folder-id")).toBe("7");

    // Spied after the shell settled, so the assertions below describe the click
    // and the Back, not the boot. Only a push is allowed: a card is a step the
    // operator can walk back through.
    const pushState = vi.spyOn(window.history, "pushState");
    const replaceState = vi.spyOn(window.history, "replaceState");
    fireEvent.click(screen.getByRole("link", { name: "Model a1" }));

    const page = await screen.findByTestId("asset-page");
    expect(page.getAttribute("data-asset-id")).toBe("a1");
    expect(pathname()).toBe("/asset/a1");
    expect(pushState).toHaveBeenCalled();
    expect(replaceState).not.toHaveBeenCalled();

    // HONEST LIMITATION, and the reason the two destinations are separate
    // screens: the Library screen is UNMOUNTED while the asset page is up (this
    // file pins "resets the destination's state on a round trip, by design"),
    // so the SCOPE survives only because the URL carries it. A search typed
    // before opening a card does not - it lives in the grid's own state.
    window.history.back();
    await waitFor(() => expect(screen.getByTestId("asset-grid")).toBeTruthy());
    expect(screen.getByTestId("asset-grid").getAttribute("data-folder-id")).toBe("7");
    expect(pathname()).toBe("/library/folders/7");
  });

  it.each(["/library", "/projects", REVIEW_PATH, "/settings", "/audit", "/asset/a1"])(
    "no destination renders a location in the status bar (%s)",
    async path => {
      startAt(path);
      render(<App />);
      await awaitDestination(path);

      // The bar is global chrome: where the operator is belongs to the page's own
      // trail, so a location line here would be a second answer that can agree
      // with the URL only by accident.
      const banner = screen.getByRole("banner");
      expect(within(banner).queryByRole("navigation")).toBeNull();
      expect(banner.querySelector('[class~="status-bar-destination"]')).toBeNull();
      expect(document.querySelector(".status-bar-destination")).toBeNull();
    },
  );

  it("Review is the only trail the shell renders", async () => {
    startAt(REVIEW_PATH);
    render(<App />);
    await screen.findByText("bundle queue");

    // The shell mounts Review's trail itself, because Review has no screen of its
    // own: the tabs and the panel are the queue's.
    const trails = screen.getAllByRole("navigation", { name: "Breadcrumb" });
    expect(trails).toHaveLength(1);
    const trail = trails[0];
    // A page carries its own trail, so the shell's trail belongs beside the tabs
    // and not inside the one header landmark.
    expect(screen.getByRole("banner").contains(trail)).toBe(false);

    // `Review` has no index route, so it is text: a link to `/review` would be a
    // tab stop that lands nowhere until the shell resolves a queue.
    expect(within(trail).getByText("Review").tagName).toBe("SPAN");
    expect(trail.querySelector('a[href="/review"]')).toBeNull();
    // The queue crumb is the page, named by its label rather than its URL token.
    expect(within(trail).getByText(queueLabel("bundles")).getAttribute("aria-current")).toBe(
      "page",
    );

    // The other destinations' screens are stand-ins here, so nothing renders a
    // trail for them - and the shell must not invent one, because the trail is
    // the destination's own markup.
    for (const path of ["/library", "/projects", "/settings", "/audit", "/asset/a1"]) {
      cleanup();
      startAt(path);
      render(<App />);
      await awaitDestination(path);
      expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    }
  });
});
