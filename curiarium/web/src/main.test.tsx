// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, screen } from "@testing-library/react";

// The shell's own rendering has its own suites: this file covers `main.tsx`'s
// entry - render the app with no boot gate, mount the Toaster beside it, throw
// without #root. The screens are stand-ins, but the shell (`App` itself) is real
// so the assertion is about the app's banner and destination rail, not a marker.

vi.mock("./lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  FORBIDDEN_MESSAGE: "Your role does not allow this action.",
  apiHealth: vi.fn(async () => ({ ok: true, auth_required: true })),
  fileUrl: vi.fn((rel: string) => rel),
  getApiBase: vi.fn(() => "http://localhost:8000"),
  getAssetCounts: vi.fn(async () => ({ total: 0, unfiled: 0, missing: 0 })),
  getMe: vi.fn(async () => ({
    id: "u1",
    username: "admin",
    email: null,
    role: "admin",
    disabled: false,
    kind: "local",
  })),
  listProjects: vi.fn(async () => []),
  logout: vi.fn(async () => {}),
  refreshToken: vi.fn(),
}));

// The active-work chip's three `GET /operations` reads stay off the network.
vi.mock("./lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("./lib/api/operations")>()),
  listOperations: vi.fn(async () => []),
}));

// The bar's ThemePicker reads the real `THEME_OPTIONS`, so only storage and
// theme resolution are replaced.
vi.mock("./lib/settings", async importOriginal => ({
  ...(await importOriginal<typeof import("./lib/settings")>()),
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

// The routed screens are stand-ins: what is mounted where is the routes suite's
// subject, not the entry's.
vi.mock("./ui/Sidebar", () => ({ default: () => null }));
vi.mock("./ui/asset-grid/AssetGrid", () => ({ default: () => null }));
vi.mock("./ui/ProjectView", () => ({ default: () => null }));
vi.mock("./ui/settings/Settings", () => ({ default: () => null }));
vi.mock("./ui/AuditLog", () => ({ default: () => null }));
vi.mock("./ui/UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./ui/Login", () => ({ default: () => null }));
vi.mock("./ui/review/BundleReviewView", () => ({ default: () => null }));
vi.mock("./ui/review/ImportsReviewView", () => ({ default: () => null }));
vi.mock("./ui/review/MissingFilesReviewView", () => ({ default: () => null }));
vi.mock("./ui/review/TrashQueue", () => ({ default: () => null }));
vi.mock("./ui/operations/OperationsQueue", () => ({ default: () => null }));

// A marker, so "the Toaster mounts alongside App" is observable.
vi.mock("./ui/Toaster", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", { "data-testid": "toaster-marker" }) };
});

import { storeToken } from "./lib/auth";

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

beforeEach(() => {
  // `main.tsx` looks up #root at module scope, so it must exist before the
  // import below, and the module graph is rebuilt per test to re-run that scope.
  vi.resetModules();
  installMemoryStorage();
  document.body.innerHTML = '<div id="root"></div>';
  window.history.replaceState(null, "", "/library");
  storeToken("access-token");
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
});

describe("entry", () => {
  // The budget is explicit because the default 5 s is a machine-speed assertion
  // here, not a behaviour assertion: this test imports the real `./main`, so it
  // mounts the entire app graph, and it runs under one isolate worker per file
  // across ~285 files, so it is measured at ~0.5 s on the host and over 5 s in
  // the container once that load saturates the CPU.
  it("renders the app shell and the Toaster without waiting for a boot decision", { timeout: 20000 }, async () => {
    // Nothing is settled by hand: the entry schedules the first paint straight
    // away, instead of awaiting a mode decision before it may render anything.
    await act(async () => {
      await import("./main");
    });

    expect(screen.getByRole("banner")).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Destinations" })).toBeTruthy();
    expect(screen.getByTestId("toaster-marker")).toBeTruthy();
    expect(document.getElementById("root")?.childElementCount).toBeGreaterThan(0);
  });

  it("throws when #root is missing", async () => {
    document.body.innerHTML = "";

    await expect(import("./main")).rejects.toThrow("#root not found");
  });
});
