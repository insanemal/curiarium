// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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

// The shell's active-work chip is three `GET /operations` reads at every App
// mount; the test that gives the chip something to say overrides this, and
// everywhere else an empty ledger keeps the reads off the network.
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

// The rail is real (it carries the destinations this file gates); the folder
// tree inside it is not what is under test here.
vi.mock("./Sidebar", () => ({ default: () => null }));

// Both write-bearing panes render the two capabilities they received, so the
// role gating is asserted from the DOM instead of from a prop spy. Only one is
// mounted at a time - the URL decides which - so the helper collects each as it
// visits it.
vi.mock("./ProjectView", async () => {
  const react = await import("react");
  return {
    default: ({ canContribute, canDelete }: { canContribute: boolean; canDelete: boolean }) =>
      react.createElement("div", {
        "data-testid": "project-view",
        "data-can-contribute": String(canContribute),
        "data-can-delete": String(canDelete),
      }),
  };
});
vi.mock("./asset-grid/AssetGrid", async () => {
  const react = await import("react");
  return {
    default: ({ canContribute, canDelete }: { canContribute: boolean; canDelete: boolean }) =>
      react.createElement("div", {
        "data-testid": "asset-grid",
        "data-can-contribute": String(canContribute),
        "data-can-delete": String(canDelete),
      }),
  };
});
vi.mock("./settings/Settings", () => ({ default: () => null }));
vi.mock("./AuditLog", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", null, "Audit view") };
});
vi.mock("./UploadQueuePanel", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", null, "Upload queue") };
});
vi.mock("./Login", () => ({ default: () => null }));

import App from "./App";
import { apiHealth, getMe, type Me } from "../lib/api";
import { listOperations, type Operation } from "../lib/api/operations";
import { storeToken } from "../lib/auth";

const apiHealthMock = vi.mocked(apiHealth);
const getMeMock = vi.mocked(getMe);
const listOperationsMock = vi.mocked(listOperations);

function me(role: string): Me {
  return {
    id: "u1",
    username: role,
    email: null,
    role,
    disabled: false,
    kind: "local",
  };
}

/** One in-flight row, so the bar's chip has something to say. Its shape is the
 *  ledger's own; only the fields the chip reads are meaningful. */
const RUNNING_OPERATION: Operation = {
  id: "op-1",
  workflow: "library-scan",
  target: "",
  status: "running",
  submitted_by: "someone",
  created_at: "2024-01-01T00:00:00Z",
  started_at: "2024-01-01T00:00:00Z",
  finished_at: null,
  error: null,
  undo_state: "none",
  superseded_by: null,
  steps: [],
};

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
 *  arrives. */
function startAt(path: string): void {
  window.history.replaceState(null, "", path);
}

/** The rail's destination list: the one place a destination can be offered. */
function destinations(): HTMLElement {
  return screen.getByRole("navigation", { name: "Destinations" });
}

/** Opens the account panel by the account's own name, so a test can assert the
 *  session surfaces (identity, theme, Log out) where they live now. */
async function openAccount(username: string): Promise<HTMLElement> {
  const trigger = await screen.findByRole("button", { name: `Account: ${username}` });
  fireEvent.click(trigger);
  return trigger;
}

/** Waits for `/me` to land through the account trigger's name, reads the role
 *  chip inside the open panel, then closes it again so the rest of the test sees
 *  the bar it expects. */
async function readIdentity(role: string): Promise<void> {
  const trigger = await openAccount(role);
  await waitFor(() => expect(screen.getByTestId("signed-in-role").textContent).toBe(role));
  fireEvent.click(trigger);
}

beforeEach(() => {
  installMemoryStorage();
  storeToken("access-token");
  startAt("/library");
  apiHealthMock.mockReset();
  apiHealthMock.mockResolvedValue({ ok: true, state: "ready", reason: null, auth_required: true });
  getMeMock.mockReset();
  listOperationsMock.mockReset();
  listOperationsMock.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  startAt("/");
});

describe("App role-gated destinations (AC-3)", () => {
  it("hides the Audit destination from a viewer", async () => {
    getMeMock.mockResolvedValue(me("viewer"));

    render(<App />);

    // The account trigger naming the account is the positive signal that `/me`
    // landed; the role chip inside the panel then confirms which role answered.
    await readIdentity("viewer");
    const rail = destinations();
    expect(within(rail).getByRole("link", { name: "Library" })).toBeTruthy();
    expect(within(rail).getByRole("link", { name: "Settings" })).toBeTruthy();
    expect(within(rail).queryByRole("link", { name: "Audit" })).toBeNull();
    expect(screen.queryByText("Audit view")).toBeNull();
    expect(window.location.pathname).toBe("/library");
  });

  it("gives an admin the Audit link in the rail and opens the audit page from it", async () => {
    getMeMock.mockResolvedValue(me("admin"));

    render(<App />);

    await readIdentity("admin");
    const auditLink = within(destinations()).getByRole("link", { name: "Audit" });
    expect(auditLink.getAttribute("href")).toBe("/audit");

    fireEvent.click(auditLink);

    expect(await screen.findByText("Audit view")).toBeTruthy();
    await waitFor(() => expect(window.location.pathname).toBe("/audit"));
    expect(screen.queryByText("Administrator access required.")).toBeNull();
  });
});

describe("App /audit deep link by role (AC-3)", () => {
  it.each(["viewer", "contributor"] as const)(
    "renders the 403-equivalent screen inside the shell for a %s",
    async role => {
      getMeMock.mockResolvedValue(me(role));
      startAt("/audit");

      render(<App />);

      await readIdentity(role);

      // Both lines of the screen the API's own 403 would reach, not a blank page.
      expect(await screen.findByText("Not permitted")).toBeTruthy();
      expect(screen.getByText("Administrator access required.")).toBeTruthy();
      // Inside the shell: the status bar and the rail are still there, so the
      // screen says where you cannot go without stranding you.
      expect(screen.getByRole("banner")).toBeTruthy();
      expect(within(destinations()).getByRole("link", { name: "Library" })).toBeTruthy();
      const account = await openAccount(role);
      expect(within(screen.getByRole("group")).getByRole("button", { name: "Log out" })).toBeTruthy();
      fireEvent.click(account);
      // ...and it is neither the audit page nor a redirect: the address stays
      // where the operator put it.
      expect(screen.queryByText("Audit view")).toBeNull();
      expect(window.location.pathname).toBe("/audit");
    },
  );

  it("renders the audit log for an admin", async () => {
    getMeMock.mockResolvedValue(me("admin"));
    startAt("/audit");

    render(<App />);

    expect(await screen.findByText("Audit view")).toBeTruthy();
    expect(screen.queryByText("Administrator access required.")).toBeNull();
    expect(window.location.pathname).toBe("/audit");
  });

  it("reaches the audit log for an auth-disabled session without calling /me", async () => {
    // With auth off every route is open and `/me` answers 503, so the shell
    // reports admin without asking: no token, no identity call.
    window.localStorage.clear();
    apiHealthMock.mockResolvedValue({ ok: true, state: "ready", reason: null, auth_required: false });
    startAt("/audit");

    render(<App />);

    expect(await screen.findByText("Audit view")).toBeTruthy();
    expect(getMeMock).not.toHaveBeenCalled();
    expect(screen.queryByText("Administrator access required.")).toBeNull();
  });
});

describe("App write gating by role", () => {
  /**
   * Visits the Library and then the Projects destination, collecting each pane's
   * capabilities as it goes (the URL mounts one destination at a time), plus the
   * library's own upload surfaces, which only exist on `/library`.
   */
  async function capabilitySnapshot(role: string) {
    render(<App />);
    await readIdentity(role);

    const grid = await screen.findByTestId("asset-grid");
    const snapshot = {
      uploadQueue: screen.queryByText("Upload queue") !== null,
      gridContribute: grid.dataset.canContribute,
      gridDelete: grid.dataset.canDelete,
    };

    fireEvent.click(screen.getByRole("link", { name: "Projects" }));
    const project = await screen.findByTestId("project-view");
    return {
      ...snapshot,
      projectContribute: project.dataset.canContribute,
      projectDelete: project.dataset.canDelete,
    };
  }

  it("gives a viewer no upload surface and no write capability", async () => {
    getMeMock.mockResolvedValue(me("viewer"));

    const snapshot = await capabilitySnapshot("viewer");

    expect(snapshot.uploadQueue).toBe(false);
    expect(snapshot.gridContribute).toBe("false");
    expect(snapshot.gridDelete).toBe("false");
    expect(snapshot.projectContribute).toBe("false");
    expect(snapshot.projectDelete).toBe("false");
  });

  // The persona this ticket exists for. An editor and a viewer both pass with
  // a single flag, so neither proves the split: a contributor is the only role
  // whose two capabilities differ. It must keep the upload surface and lose
  // the destructive one.
  it("gives a contributor the upload surface but not the destructive capability", async () => {
    getMeMock.mockResolvedValue(me("contributor"));

    const snapshot = await capabilitySnapshot("contributor");

    expect(snapshot.uploadQueue).toBe(true);
    expect(snapshot.gridContribute).toBe("true");
    expect(snapshot.gridDelete).toBe("false");
    expect(snapshot.projectContribute).toBe("true");
    expect(snapshot.projectDelete).toBe("false");
  });

  it("gives an editor the upload queue panel and write capability", async () => {
    getMeMock.mockResolvedValue(me("editor"));

    const snapshot = await capabilitySnapshot("editor");

    expect(snapshot.uploadQueue).toBe(true);
    expect(snapshot.gridContribute).toBe("true");
    expect(snapshot.gridDelete).toBe("true");
    expect(snapshot.projectContribute).toBe("true");
    expect(snapshot.projectDelete).toBe("true");
  });
});

describe("App permission honesty in the shell (AC-3)", () => {
  it("gives a viewer no write control anywhere in the shell", async () => {
    getMeMock.mockResolvedValue(me("viewer"));
    // The chip is what makes "no Cancel/Undo" a claim instead of a tautology:
    // there is active work, and the bar's chip still offers no way to act.
    listOperationsMock.mockResolvedValue([RUNNING_OPERATION]);

    render(<App />);

    await readIdentity("viewer");

    // A viewer still sees the account control: identity, theme and Log out are
    // session surfaces, not writes.
    expect(screen.getByRole("button", { name: "Account: viewer" })).toBeTruthy();
    // Scan is a command with an object, in the Library toolbar and contribute
    // gated, so no scan control exists in the shell for a viewer.
    expect(screen.queryByRole("button", { name: /Scan library|Rescan/ })).toBeNull();
    // The Library's route region: its upload control is contribute-gated, so
    // nothing is there to upload with.
    expect(screen.queryByRole("button", { name: /^Upload/ })).toBeNull();
    // The active-work chip exists (there is work), and it is read-only: one
    // link that says what is running and lands on the queue, never a Cancel or
    // an Undo.
    const chip = await screen.findByRole("link", { name: "Scanning" });
    expect(chip.className).toBe("work-chip is-running");
    expect(chip.getAttribute("href")).toBe("/review/operations");
    expect(within(screen.getByRole("banner")).queryByRole("button", { name: /Cancel|Undo/ })).toBeNull();
    // The rail: Audit is admin-and-above.
    expect(within(destinations()).queryByRole("link", { name: "Audit" })).toBeNull();
  });
});
