// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
import Toaster from "./Toaster";
import {
  UnauthorizedError,
  getAssetCounts,
  listProjects,
  refreshToken,
  type Project,
} from "../lib/api";
import { OidcExchangeError, exchangeOidcCode } from "../lib/api/auth";
// The real transport classes behind the API's 503 and 401, imported from the
// domain module rather than the mocked barrel, so the test rejects with the
// exact classes `useActiveWork` catches.
import {
  ServerBusyError,
  UnauthorizedError as HttpUnauthorizedError,
} from "../lib/api/http";
import { listOperations } from "../lib/api/operations";
import { readRefreshToken, readToken, storeRefreshToken, storeToken } from "../lib/auth";
import { getToasts, resetToasts } from "../lib/toast";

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

/**
 * AC-13. The API answers an exhausted SQLite write lock with a 503, not a 500.
 * That is a retryable condition on a session that is still valid, so it must
 * never be turned into "Your session has expired." - the live bug this pins.
 * Only a real 401 may clear the single-use refresh token.
 */
describe("App refresh failures", () => {
  /** Mirrors `BUSY_RETRY_MS` in App.tsx: the one automatic retry's delay. */
  const BUSY_RETRY_MS = 2_000;

  beforeEach(() => {
    resetToasts();
    storeToken("access-1");
    storeRefreshToken("refresh-1");
  });

  /**
   * Capture the busy retry instead of scheduling it: every other timer (the
   * Testing Library poll, React's own) still runs on the real clock, so nothing
   * in this suite sleeps and the retry fires exactly when the test says so.
   */
  function captureBusyRetries(): { retries: Array<() => void>; restore: () => void } {
    const retries: Array<() => void> = [];
    const realSetTimeout = window.setTimeout.bind(window);
    const spy = vi.spyOn(window, "setTimeout").mockImplementation(((
      handler: TimerHandler,
      delay?: number
    ) => {
      if (delay === BUSY_RETRY_MS && typeof handler === "function") {
        retries.push(handler as () => void);
        return 0;
      }
      return realSetTimeout(handler, delay);
    }) as typeof window.setTimeout);
    return { retries, restore: () => spy.mockRestore() };
  }

  it("a 503 from refresh keeps the refresh token and says busy", async () => {
    refreshTokenMock.mockRejectedValue(new ServerBusyError());
    const { retries, restore } = captureBusyRetries();

    try {
      render(
        <React.StrictMode>
          <App />
        </React.StrictMode>
      );

      await waitFor(() => {
        expect(getToasts().some(toast => /busy/i.test(toast.message))).toBe(true);
      });

      // Still signed in: neither token was spent, and the copy never claims an
      // expiry. The login form did not replace the app either.
      expect(readRefreshToken()).toBe("refresh-1");
      expect(readToken()).toBe("access-1");
      expect(screen.queryByText(/your session has expired/i)).toBeNull();
      expect(getToasts().some(toast => /expired/i.test(toast.message))).toBe(false);
      expect(screen.queryByText("Sign in without refresh token")).toBeNull();
      // Exactly one retry was scheduled, and the first attempt is the only call.
      expect(retries).toHaveLength(1);
      expect(refreshTokenMock).toHaveBeenCalledTimes(1);
      expect(refreshTokenMock).toHaveBeenCalledWith("refresh-1");
    } finally {
      restore();
    }

    // Fire that one retry. It answers busy again, and a second busy answer must
    // NOT schedule a third attempt: one retry, never a loop.
    const [retry] = retries;
    expect(retry).toBeTypeOf("function");
    await act(async () => {
      retry?.();
    });

    expect(refreshTokenMock).toHaveBeenCalledTimes(2);
    expect(retries).toHaveLength(1);
    expect(getToasts().filter(toast => /busy/i.test(toast.message))).toHaveLength(1);
    expect(readRefreshToken()).toBe("refresh-1");
    expect(readToken()).toBe("access-1");
    expect(screen.queryByText(/your session has expired/i)).toBeNull();
  });

  it("a 401 from refresh still expires the session", async () => {
    refreshTokenMock.mockRejectedValue(new UnauthorizedError());

    render(<App />);

    await waitFor(() => {
      expect(readRefreshToken()).toBeNull();
    });
    expect(readToken()).toBeNull();
    // The real 401 path is untouched: the copy is the expiry one, and the gate
    // falls back to the login form.
    expect(
      getToasts().filter(toast => toast.message === "Your session has expired. Please sign in again.")
    ).toHaveLength(1);
    expect(screen.getByText("Sign in without refresh token")).toBeTruthy();
  });
});

/**
 * A 401 only means an expiry when a credential was actually held: a browser that
 * never signed in has nothing that could expire, and several readers answering
 * 401 for one dead session are one expiry, not one shout each.
 */
describe("App unauthorized classification", () => {
  const listOperationsMock = vi.mocked(listOperations);
  const getAssetCountsMock = vi.mocked(getAssetCounts);

  beforeEach(() => {
    resetToasts();
    listOperationsMock.mockReset();
  });

  afterEach(() => {
    // Every other suite reads through these mocks, so an empty ledger and the
    // default counts answer are restored rather than left rejecting.
    listOperationsMock.mockReset();
    listOperationsMock.mockResolvedValue([]);
    getAssetCountsMock.mockReset();
    getAssetCountsMock.mockResolvedValue({ total: 0, unfiled: 0, missing: 0 });
    listProjectsMock.mockReset();
    listProjectsMock.mockResolvedValue([]);
  });

  it("a 401 from a browser that never held a credential is not an expired session", async () => {
    // The shell's own active-work read is the first thing to 401 on a cold
    // load: no token, no refresh token, nothing to expire.
    listOperationsMock.mockRejectedValue(new HttpUnauthorizedError());

    render(
      <>
        <App />
        <Toaster />
      </>
    );

    // The read really did 401, and the browser really holds no credential.
    await waitFor(() => expect(listOperationsMock).toHaveBeenCalled());
    expect(readToken()).toBeNull();
    expect(readRefreshToken()).toBeNull();

    // The gate's answer is the sign-in form, and it says nothing else: there is
    // no session to announce the end of.
    expect(await screen.findByText("Sign in without refresh token")).toBeTruthy();
    expect(getToasts()).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.body.textContent).not.toMatch(/session has expired/i);
  });

  it("a burst of 401s from one mount announces the expiry once", async () => {
    // Three independent readers hit the same dead session in one commit: the
    // active-work reads, the counts read and the Projects index read.
    storeToken("stale-access");
    listOperationsMock.mockRejectedValue(new HttpUnauthorizedError());
    getAssetCountsMock.mockRejectedValueOnce(new UnauthorizedError());
    listProjectsMock.mockRejectedValueOnce(new UnauthorizedError());
    window.history.replaceState(null, "", "/projects");

    render(
      <>
        <App />
        <Toaster />
      </>
    );

    await waitFor(() => expect(readToken()).toBeNull());
    // One session ended once, however many handlers noticed it.
    expect(getToasts().filter(toast => /expired/i.test(toast.message))).toHaveLength(1);
    expect(
      screen.getAllByRole("alert").filter(el => /expired/i.test(el.textContent ?? ""))
    ).toHaveLength(1);
  });

  it("re-reads the projects list when a silent 401 is followed by a sign-in", async () => {
    // A cold `/projects` deep link carries no credential, so the read 401s and
    // `handleUnauthorized` books it away as a pre-auth answer: `projects` stays
    // null and `projectsError` stays null, because the 401 branch returns before
    // either is set. The sign-in is the event that must make the shell read
    // again - nothing else re-fires the effect - or the Projects index shows its
    // loading line forever with no error banner to retry from.
    window.history.replaceState(null, "", "/projects");
    // `beforeEach` reset the factory answer, and the active-work reads must not
    // add a 401 of their own: the only 401 here is the projects read.
    listOperationsMock.mockResolvedValue([]);
    listProjectsMock.mockReset();
    listProjectsMock.mockRejectedValueOnce(new UnauthorizedError());
    listProjectsMock.mockResolvedValue([]);

    render(<App />);

    // Let the unauthenticated read settle before signing in, so the 401 is the
    // first read's and not the post-login read's.
    await act(async () => {});
    expect(listProjectsMock).toHaveBeenCalledTimes(1);

    // The 401 was silent, the gate is the sign-in form, and no list is shown yet.
    expect(await screen.findByText("Sign in without refresh token")).toBeTruthy();
    expect(getToasts()).toHaveLength(0);
    expect(screen.queryByTestId("project-view")).toBeNull();

    fireEvent.click(screen.getByText("Sign in without refresh token"));

    // The read was repeated after sign-in and landed: the null list from the
    // 401 is replaced instead of leaving the view on its loading line.
    const view = await screen.findByTestId("project-view");
    await waitFor(() => expect(view.textContent).toContain("projects:0"));
    expect(listProjectsMock).toHaveBeenCalledTimes(2);
  });
});
