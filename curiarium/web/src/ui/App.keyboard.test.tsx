// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
  getBundleReport: vi.fn(async () => ({
    root: "",
    truncated: false,
    counts: { total: 0, high: 0, low: 0, ready: 0, blocked: 0, dismissed: 0, already_created: 0 },
    bundles: [],
    stale_dismissals: [],
  })),
  createBundles: vi.fn(),
  setBundleDismissed: vi.fn(),
}));
vi.mock("../lib/api/trash", () => ({
  getTrash: vi.fn(async () => ({ items: [], total: 0 })),
  purgeTrash: vi.fn(),
}));
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  listOperations: vi.fn(async () => []),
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
// what this pass is about.
vi.mock("./asset-grid/AssetGrid", () => ({ default: () => <p>grid</p> }));
vi.mock("./ProjectView", () => ({ default: () => <p>projects</p> }));
vi.mock("./settings/Settings", () => ({ default: () => <p>settings</p> }));
vi.mock("./AuditLog", () => ({ default: () => <p>audit log</p> }));
vi.mock("./UploadBar", () => ({ default: () => <p>upload bar</p> }));
vi.mock("./UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./Login", () => ({ default: () => null }));

import App from "./App";
import { storeToken } from "../lib/auth";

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

  it("makes every bar control reachable, and the theme select operable", async () => {
    render(<App />);
    await screen.findByRole("link", { name: "Library" });

    const bar = statusBar();
    const stops = tabbableIn(bar, BAR_TABBABLE);
    // Brand, scan (contributor+), theme, Log out: four stops in the bar's own
    // order, and no dead control among them.
    expect(stops.map(element => element.tagName)).toEqual(["A", "BUTTON", "SELECT", "BUTTON"]);
    expect(stops[0].getAttribute("href")).toBe("/library");
    expect(stops[1].textContent).toBe("Scan library");
    expect(stops[2].getAttribute("aria-label")).toBe("Theme");
    expect(stops[3].textContent).toBe("Log out");

    fireEvent.change(stops[2], { target: { value: "dark" } });
    await waitFor(() =>
      expect(document.documentElement.classList.contains("dark")).toBe(true),
    );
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
