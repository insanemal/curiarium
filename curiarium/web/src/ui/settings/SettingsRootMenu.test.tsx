// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";

import SettingsRootMenu from "./SettingsRootMenu";
import type { Section } from "./types";
import type { AppSettings } from "../../lib/settings";

// The index reads the Curator engine triple from its own route (Mf-nogz). These
// tests are about the settings rows, so the read is mocked; an unmocked fetch
// would (rightly) trip the suite's no-network guard.
vi.mock("../../lib/api/curator", () => ({
  getCuratorStatus: vi.fn().mockResolvedValue(null),
  engineTriple: () => null,
}));

/**
 * `DEFAULT_SETTINGS` is not exported (see `useBundleDetect.test.tsx`), so the
 * fresh-install settings are spelled out here. Each value assertion copies this
 * and overrides only the fields it is about.
 */
const DEFAULT_SETTINGS: AppSettings = {
  slicer: { enabled: false, selected: "orca" },
  engraving: { enabled: false, selected: "lightburn" },
  theme: { selected: "purple" },
  makerworld: { cookie: "" },
  thingiverse: { cookie: "" },
  imports: { rememberCookies: false },
  network: { publicUrl: "" },
  previews: { mode: "automatic" },
};

/**
 * jsdom reports a `window.localStorage` getter but, under Node's experimental
 * global localStorage, it may resolve to `undefined`; the density read needs a
 * real in-memory Storage, exactly as `AppearanceSection.test.tsx` installs one.
 */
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
      return store.has(key) ? (store.get(key) as string) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
}

/** The six rows every known role may open, in table order (SCREENS §8). */
const VIEWER_ROWS = [
  "/settings/appearance",
  "/settings/network",
  "/settings/apps",
  "/settings/enrichment",
  "/settings/sessions",
  "/settings/mfa",
];

/** The admin-only rows, in their own table positions: imports, storage and the
 *  Curator tunables sit in "Library & imports", not after the account rows. */
const ADMIN_ROWS = [
  "/settings/appearance",
  "/settings/network",
  "/settings/apps",
  "/settings/enrichment",
  "/settings/imports",
  "/settings/storage",
  "/settings/curator",
  "/settings/sessions",
  "/settings/mfa",
  "/settings/users",
];

/** The four group headings, in the order the index renders them (SCREENS §8). */
const GROUP_TITLES = ["This browser", "Library & imports", "Account", "Administration"];

function renderMenu(
  role: "admin" | "editor" | "contributor" | "viewer" | null = "admin",
  overrides: Partial<Parameters<typeof SettingsRootMenu>[0]> = {},
) {
  const onRowClick = vi.fn<(event: unknown, section: Section) => void>();
  const onResume = vi.fn<(section: Section) => void>();
  const onDiscard = vi.fn();
  render(
    <SettingsRootMenu
      role={role}
      settings={DEFAULT_SETTINGS}
      onRowClick={onRowClick}
      onResume={onResume}
      onDiscard={onDiscard}
      {...overrides}
    />,
  );
  return { onRowClick, onResume, onDiscard };
}

function rowHrefs(): (string | null)[] {
  return screen.getAllByRole("link").map(link => link.getAttribute("href"));
}

/** The current-value cell inside one row link. */
function rowValue(name: RegExp): HTMLElement {
  const cell = screen
    .getByRole("link", { name })
    .querySelector<HTMLElement>(".settings-row-value");
  if (!cell) throw new Error(`missing the value cell for ${String(name)}`);
  return cell;
}

/** The footer now states the build, the API and the sign-in mode in one line. */
function footerText(): string {
  const footer = document.querySelector(".settings-footer");
  if (!footer) throw new Error("missing the settings footer");
  return footer.textContent ?? "";
}

beforeEach(() => {
  installMemoryStorage();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("SettingsRootMenu", () => {
  it("shows the build version in the footer", () => {
    renderMenu("admin");

    // __APP_VERSION__ is the vite define fed from package.json, so the expected
    // text comes from the same literal the build uses, not a second copy.
    expect(screen.getByTestId("app-version").textContent).toBe(`Curiarium ${__APP_VERSION__}`);
  });

  // The footer is new in the redesign: one line that says the version, what
  // `/health` answered, and whether this deployment asks anyone to sign in.
  it("states the version, an unanswered API and sign-in required by default", () => {
    renderMenu("admin");

    // `apiUp` defaults to `null` ("not answered yet"), not to a cheerful "up".
    expect(footerText()).toBe(
      `Curiarium ${__APP_VERSION__} · API status unknown · sign-in required on this deployment`,
    );
  });

  it("says the API is reachable and sign-in is disabled when /health answered so", () => {
    renderMenu("admin", { apiUp: true, authRequired: false });

    expect(footerText()).toBe(
      `Curiarium ${__APP_VERSION__} · API reachable · sign-in disabled on this deployment`,
    );
  });

  it("says the API is unreachable when /health failed", () => {
    renderMenu("admin", { apiUp: false });

    expect(footerText()).toBe(
      `Curiarium ${__APP_VERSION__} · API unreachable · sign-in required on this deployment`,
    );
  });

  it("names its own section list, and leaves the page heading to the screen", () => {
    renderMenu("viewer");

    // Phase 2c moved the page's `h1` and its description out of this component
    // and into `Settings`' `PageHeader` - one header per screen, owned by the
    // screen. `Settings.test.tsx` and `Settings.dirty.test.tsx` pin the heading.
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
  });

  // SCREENS §8: the groups are "This browser", "Library & imports", "Account"
  // and "Administration", in that order, and a group with no visible row is not
  // rendered at all (no empty heading).
  it("renders the four SCREENS §8 groups in order for an admin", () => {
    renderMenu("admin");

    const headings = screen
      .getAllByRole("heading", { level: 2 })
      .map(heading => heading.textContent);
    expect(headings).toEqual(GROUP_TITLES);
  });

  it("renders no Administration group for a viewer", () => {
    renderMenu("viewer");

    const headings = screen
      .getAllByRole("heading", { level: 2 })
      .map(heading => heading.textContent);
    expect(headings).toEqual(GROUP_TITLES.slice(0, 3));
  });

  // AC-1: the index is exactly the rows this role may open, in table order, and
  // a group with no visible row does not render at all (no empty heading).
  it.each(["viewer", "contributor", "editor"] as const)(
    "offers exactly the rows a %s may open",
    role => {
      renderMenu(role);

      expect(rowHrefs()).toEqual(VIEWER_ROWS);
      expect(screen.queryByRole("heading", { name: "Administration" })).toBeNull();
      // The group that DOES have visible rows still renders its heading.
      expect(screen.getByRole("heading", { name: "Account" })).toBeTruthy();
    },
  );

  it("offers the admin-only rows to an admin, in their table positions", () => {
    renderMenu("admin");

    expect(rowHrefs()).toEqual(ADMIN_ROWS);
    expect(screen.getByRole("heading", { name: "Administration" })).toBeTruthy();
  });

  // AC-2: every row is one real link with its own address, and nothing in the
  // index is a focus-stealing button or a tabindex override.
  it("every row is one link with its own address and no tabindex", () => {
    renderMenu("admin");

    const rows = screen.getAllByRole("link");
    expect(rows).toHaveLength(ADMIN_ROWS.length);
    for (const row of rows) {
      expect(row.tagName).toBe("A");
      expect(row.getAttribute("href")?.startsWith("/settings/")).toBe(true);
      expect(row.getAttribute("tabindex")).toBeNull();
    }
    // The only buttons on a clean index are the notice's; there is no notice.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  // AC-5: the identity panel moved out of Settings entirely; the shell's sidebar
  // owns it, and a second copy here read as a different answer to the same
  // question after a role refresh.
  it("does not repeat the signed-in identity", () => {
    renderMenu("admin");

    expect(screen.queryByTestId("settings-username")).toBeNull();
    expect(screen.queryByTestId("settings-role")).toBeNull();
    expect(screen.queryByText(/Signed in as/)).toBeNull();
  });

  // The redesign gave every row a current value; the index answers "what is set
  // now?" without opening anything, so no row may be blank.
  it("prints a current value on every row", () => {
    renderMenu("admin");

    for (const row of screen.getAllByRole("link")) {
      const cell = row.querySelector<HTMLElement>(".settings-row-value");
      expect(cell).not.toBeNull();
      expect(cell?.textContent?.trim()).not.toBe("");
    }
  });

  // AC-1's other half: icon · title · one-line description. The icon and the
  // chevron are decorative, so both are `aria-hidden` and neither adds a tab
  // stop or a word to the row's accessible name.
  it("gives every row an icon, a title and a one-line description", () => {
    renderMenu("admin");

    for (const row of screen.getAllByRole("link")) {
      const icons = Array.from(row.querySelectorAll("svg"));
      expect(icons.length).toBeGreaterThanOrEqual(2);
      expect(icons.every(icon => icon.getAttribute("aria-hidden") === "true")).toBe(true);
      expect(row.querySelector(".settings-row-title")?.textContent?.trim()).not.toBe("");
      expect(row.querySelector(".settings-row-desc")?.textContent?.trim()).not.toBe("");
    }
  });

  // A value the client has not read prints an en dash with the reason in its
  // `title`, never a plausible-looking default.
  it.each([
    ["Import sources", /The mount path is a server setting/],
    ["Storage structure", /The storage template is a server setting/],
    ["Curator tunables", /The Curator's thresholds are server settings/],
  ] as const)("prints an en dash and an explaining title on the %s row", (name, title) => {
    renderMenu("admin");

    const cell = rowValue(new RegExp(name));
    expect(cell.textContent).toBe("\u2013");
    expect(cell.getAttribute("title")).toMatch(title);
  });

  it("prints the theme and density labels on the Appearance row", () => {
    window.localStorage.setItem("curiarium_density", "compact");

    renderMenu("admin", { settings: { ...DEFAULT_SETTINGS, theme: { selected: "light" } } });

    expect(rowValue(/Appearance/).textContent).toBe("Light · Compact");
  });

  it("prints the saved public URL on the Reverse proxy row", () => {
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      network: { publicUrl: "https://vault.example.com" },
    };
    renderMenu("admin", { settings });

    expect(rowValue(/Reverse proxy/).textContent).toBe("https://vault.example.com");
  });

  it("prints Not set on the Reverse proxy row when no URL is saved", () => {
    renderMenu("admin");

    expect(rowValue(/Reverse proxy/).textContent).toBe("Not set");
  });

  it("names each saved app, or off, on the Connected apps row", () => {
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      slicer: { enabled: true, selected: "orca" },
      engraving: { enabled: false, selected: "lightburn" },
    };
    renderMenu("admin", { settings });

    expect(rowValue(/Connected apps/).textContent).toBe("OrcaSlicer · Laser off");
  });

  it("counts the saved cookies, never their values, on the Enrichment sources row", () => {
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      makerworld: { cookie: "session=secret" },
    };
    renderMenu("admin", { settings });

    const value = rowValue(/Enrichment sources/).textContent;
    expect(value).toBe("MakerWorld saved · Thingiverse not set");
    expect(value).not.toContain("session=secret");
  });

  it("says None saved on the Enrichment sources row when no cookie is saved", () => {
    renderMenu("admin");

    expect(rowValue(/Enrichment sources/).textContent).toBe("None saved");
  });

  // Sign-in off means the account rows have nothing to manage; with it on they
  // say what opening them does, because the state behind them was not read here.
  it("says sign-in is off on the account rows when the deployment does not sign anyone in", () => {
    renderMenu("admin", { authRequired: false });

    expect(rowValue(/Sessions/).textContent).toBe("Not used — sign-in is off");
    expect(rowValue(/Two-factor authentication/).textContent).toBe("Not used — sign-in is off");
    expect(rowValue(/Users/).textContent).toBe("Sign-in is off: everyone is admin");
  });

  it("says Manage on the account rows when sign-in is required", () => {
    renderMenu("admin", { authRequired: true });

    expect(rowValue(/Sessions/).textContent).toBe("Manage");
    expect(rowValue(/Two-factor authentication/).textContent).toBe("Manage");
    expect(rowValue(/Users/).textContent).toBe("Manage");
  });

  it("asks the host to open storage from the Storage structure row", () => {
    const { onRowClick } = renderMenu("admin");

    // The label lost its second capital in the redesign ("Storage structure").
    const row = screen.getByRole("link", { name: /Storage structure/ });
    const event = createEvent.click(row, { button: 0 });
    fireEvent(row, event);

    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick.mock.calls[0][1]).toBe("storage");
    // The screen owns the move: the plain click is refused so `Link` does not
    // also push its own navigation.
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves a modified click to the browser", () => {
    const { onRowClick } = renderMenu("admin");

    const row = screen.getByRole("link", { name: /Sessions/ });
    const event = createEvent.click(row, { button: 0, ctrlKey: true });
    fireEvent(row, event);

    expect(onRowClick).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("fails closed while the role is unknown", () => {
    renderMenu(null);

    expect(rowHrefs()).toEqual(VIEWER_ROWS);
    expect(screen.queryByRole("heading", { name: "Administration" })).toBeNull();
  });

  it.each(["viewer", "editor", "admin"] as const)(
    "offers the sessions and two-factor rows to a %s",
    role => {
      renderMenu(role);

      expect(screen.getByRole("link", { name: /Sessions/ })).toBeTruthy();
      expect(screen.getByRole("link", { name: /Two-factor authentication/ })).toBeTruthy();
    },
  );

  it.each([
    ["Storage structure", "storage"],
    ["Curator tunables", "curator"],
    ["Users", "users"],
    ["Import sources", "imports"],
    ["Connected apps", "apps"],
  ] as const)("asks the host to open %s", (name, token) => {
    const { onRowClick } = renderMenu("admin");

    fireEvent.click(screen.getByRole("link", { name: new RegExp(name) }));

    expect(onRowClick).toHaveBeenCalledTimes(1);
    expect(onRowClick.mock.calls[0][1]).toBe(token);
  });

  // IMPORT_MOUNT_PATH is read at startup, so the row must not promise a control
  // that can set it: its summary names what the section does have (mounted
  // folders the server can import from), never a settable path.
  it("describes the imports row as the server's mounted folders, not a settable path", () => {
    renderMenu("admin");

    expect(screen.getByText("Mounted folders the server can import from")).toBeTruthy();
    expect(screen.queryByText(/mounted import path/)).toBeNull();
  });

  // AC-10: a draft the screen did not choose to abandon is kept, and the index
  // is where the operator hears about it.
  it("reports a kept draft with one Resume and one Discard", () => {
    const { onResume, onDiscard } = renderMenu("viewer", {
      drafts: [{ section: "network", label: "Reverse-proxy URL" }],
    });

    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Unsaved changes are kept.");
    expect(notice.textContent).toContain("Reverse-proxy URL");

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(onResume).toHaveBeenCalledWith("network");

    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDiscard).toHaveBeenCalledTimes(1);
  });

  it("renders no notice when nothing is pending", () => {
    renderMenu("viewer");

    expect(screen.queryByRole("status")).toBeNull();
  });
});
