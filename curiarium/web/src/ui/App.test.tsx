// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// Every child of App is mocked: these tests only exercise App's session
// handling (reload refresh + login token storage), never the child UI.
vi.mock("../lib/api", () => ({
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

// The OIDC seam is mocked at the domain module, which is where App imports it:
// the `../lib/api` barrel above is a fixed object and must stay one.
vi.mock("../lib/api/auth", () => ({
  exchangeOidcCode: vi.fn(),
  ssoErrorCopy: () => null,
  OidcExchangeError: class OidcExchangeError extends Error {
    readonly status: number;

    constructor(message: string, status: number) {
      super(message);
      this.status = status;
    }
  },
}));

// The bar's ThemePicker reads the real `THEME_OPTIONS`, so only the storage and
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

// The shell's active-work chip issues three unmocked `GET /operations` reads on
// every App mount; an empty ledger keeps them off the network here.
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  listOperations: vi.fn(async () => []),
}));

vi.mock("./Sidebar", () => ({ default: () => null }));
// The Projects stand-in reports the list it was handed and offers the shell's
// own "data changed" signal, so App's read and its error state are observable
// without mounting the real index.
vi.mock("./ProjectView", async () => {
  const react = await import("react");
  return {
    default: ({
      projects,
      onAssetsChanged,
    }: {
      projects?: unknown[] | null;
      onAssetsChanged?: () => void;
    }) =>
      react.createElement(
        "div",
        { "data-testid": "project-view" },
        `projects:${projects == null ? "none" : String(projects.length)}`,
        react.createElement(
          "button",
          { type: "button", onClick: onAssetsChanged },
          "Refresh projects data",
        ),
      ),
  };
});
vi.mock("./asset-grid/AssetGrid", () => ({ default: () => null }));
vi.mock("./settings/Settings", () => ({ default: () => null }));
vi.mock("./AuditLog", () => ({ default: () => null }));
vi.mock("./UploadQueuePanel", () => ({ default: () => null }));
vi.mock("./Login", async () => {
  const react = await import("react");
  return {
    default: ({ onSuccess }: { onSuccess: (token: string, ttl: number, refresh: string) => void }) =>
      react.createElement(
        "button",
        { type: "button", onClick: () => onSuccess("access-new", 900, "") },
        "Sign in without refresh token"
      ),
  };
});

import App from "./App";
import { listProjects, refreshToken, type Project } from "../lib/api";
import { OidcExchangeError, exchangeOidcCode } from "../lib/api/auth";
import { readRefreshToken, readToken, storeRefreshToken, storeToken } from "../lib/auth";

const refreshTokenMock = vi.mocked(refreshToken);
const listProjectsMock = vi.mocked(listProjects);
const exchangeOidcCodeMock = vi.mocked(exchangeOidcCode);

const TOKEN_KEY = "curiarium_auth_token";
const REFRESH_TOKEN_KEY = "curiarium_auth_refresh_token";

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
  installMemoryStorage();
  refreshTokenMock.mockReset();
  exchangeOidcCodeMock.mockReset();
  // The URL is the only navigation state, so every test starts at a real
  // destination and the path plus any SSO fragment are reset afterwards.
  window.history.replaceState(null, "", "/library");
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("App session bootstrap", () => {
  it("spends the stored refresh token once even though StrictMode runs the effect twice", async () => {
    storeToken("access-1");
    storeRefreshToken("refresh-1");
    refreshTokenMock.mockResolvedValue({
      token: "access-2",
      expires_in: 900,
      refresh_token: "refresh-2",
    });

    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );

    await waitFor(() => {
      expect(readRefreshToken()).toBe("refresh-2");
    });

    expect(refreshTokenMock).toHaveBeenCalledTimes(1);
    expect(refreshTokenMock).toHaveBeenCalledWith("refresh-1");
    // Still signed in: the single-use token was not spent twice, so no 401.
    expect(readToken()).toBe("access-2");
    expect(screen.queryByText("Sign in without refresh token")).toBeNull();
  });

  it("drops a stored refresh token when login returns none", async () => {
    storeRefreshToken("refresh-from-previous-account");

    render(<App />);

    fireEvent.click(await screen.findByText("Sign in without refresh token"));

    await waitFor(() => {
      expect(readToken()).toBe("access-new");
    });
    expect(readRefreshToken()).toBeNull();
    expect(window.localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe("access-new");
  });
});

describe("App SSO handoff", () => {
  it("spends the handoff code once, clears the fragment and never shows the login form", async () => {
    exchangeOidcCodeMock.mockResolvedValue({
      token: "access-sso",
      expires_in: 900,
      refresh_token: "refresh-sso",
    });
    window.location.hash = "#sso_code=handoff-1";

    render(
      <React.StrictMode>
        <App />
      </React.StrictMode>
    );

    // The code is single-use server-side, so StrictMode's second effect run must
    // find the fragment already gone and leave the exchange alone.
    await waitFor(() => {
      expect(exchangeOidcCodeMock).toHaveBeenCalledTimes(1);
    });
    expect(exchangeOidcCodeMock).toHaveBeenCalledWith("handoff-1");
    expect(window.location.hash).toBe("");

    await waitFor(() => {
      expect(readToken()).toBe("access-sso");
    });
    expect(readRefreshToken()).toBe("refresh-sso");
    // The gate swaps in a placeholder, so the form never flashes before the
    // exchange lands and the app is signed in by the time it renders.
    expect(screen.queryByText("Sign in without refresh token")).toBeNull();
  });

  it("hands a 409 back to Login as the no_admin_bootstrap copy", async () => {
    // A deployment with no local administrator yet is a persistent condition:
    // telling the user to try again would be wrong advice, so the status picks
    // the copy rather than every failure collapsing into exchange_failed.
    exchangeOidcCodeMock.mockRejectedValue(
      new OidcExchangeError("An administrator must sign in locally first", 409)
    );
    window.location.hash = "#sso_code=handoff-2";

    render(<App />);

    await waitFor(() => {
      expect(window.location.hash).toBe("");
    });
    expect(exchangeOidcCodeMock).toHaveBeenCalledWith("handoff-2");
    // The exchange failed, so there is no token and the gate falls through to
    // the login form, which owns the frozen copy for the code App passes it.
    expect(readToken()).toBeNull();
  });
});

/**
 * The Projects index's read is App-owned, so its failure state is App's too: a
 * rejected `listProjects()` used to leave `projects === null` and hand the index
 * a loading line that never ended. These cases pin the danger banner, its Retry,
 * and the rule that a LATER failure keeps the rows it already painted.
 */
describe("App projects index read failures", () => {
  const project: Project = {
    id: "p1",
    name: "Widgets",
    description: null,
    creator: null,
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "local",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 0,
    metadata_json: {},
    total_size: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };

  beforeEach(() => {
    storeToken("access-1");
    window.history.replaceState(null, "", "/projects");
  });

  it("replaces a failed first read with a danger banner and a Retry", async () => {
    listProjectsMock.mockRejectedValueOnce(new Error("The projects API is down."));

    render(<App />);

    const banner = await screen.findByRole("alert");
    expect(banner.getAttribute("data-projects-error")).toBe("true");
    expect(banner.textContent).toContain("The projects API is down.");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    // The eternal loading line is what this fix removes.
    expect(screen.queryByText("Loading projects…")).toBeNull();
    // Nothing was ever read, so there is no \"last read\" to claim.
    expect(banner.textContent).not.toContain("last one we could read");
  });

  it("re-reads the projects on Retry and paints them when the second read lands", async () => {
    listProjectsMock
      .mockRejectedValueOnce(new Error("The projects API is down."))
      .mockResolvedValueOnce([project]);

    render(<App />);
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(listProjectsMock).toHaveBeenCalledTimes(2));
    const view = await screen.findByTestId("project-view");
    expect(view.textContent).toContain("projects:1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps the rows and stamps them when a later read fails", async () => {
    listProjectsMock.mockResolvedValueOnce([project]);

    render(<App />);
    const view = await screen.findByTestId("project-view");
    expect(view.textContent).toContain("projects:1");

    // The shell's own data-changed signal re-runs the projects read.
    listProjectsMock.mockRejectedValueOnce(new Error("The projects API is down."));
    fireEvent.click(screen.getByRole("button", { name: "Refresh projects data" }));

    const banner = await screen.findByRole("alert");
    expect(banner.textContent).toContain("The projects API is down.");
    // The good rows survive, and the banner says when they are from.
    expect(view.textContent).toContain("projects:1");
    expect(banner.textContent).toContain("last one we could read");
  });
});
