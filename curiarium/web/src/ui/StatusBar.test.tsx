// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";

import type { Operation } from "../lib/api/operations";
import type { LibraryScanStatus } from "../lib/api/settings";
import { THEME_OPTIONS } from "../lib/settings";
import type { ActiveWorkState } from "./operations/useActiveWork";
import type { LibraryScanState } from "./review/useLibraryScan";
import StatusBar from "./StatusBar";

type StatusBarProps = ComponentProps<typeof StatusBar>;

function makeScanStatus(overrides: Partial<LibraryScanStatus> = {}): LibraryScanStatus {
  return {
    running: false,
    started_at: 1,
    finished_at: 2,
    scope: "",
    registered: 3,
    known: 10,
    ignored: 4,
    missing: 1,
    failed: 0,
    errors: [],
    ...overrides,
  };
}

function makeScanState(overrides: Partial<LibraryScanState> = {}): LibraryScanState {
  return {
    scan: makeScanStatus(),
    running: false,
    error: null,
    loaded: true,
    refresh: vi.fn(),
    adopt: () => undefined,
    ...overrides,
  };
}

function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-1",
    workflow: "library-scan",
    target: "",
    status: "running",
    submitted_by: "u1",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:01Z",
    finished_at: null,
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [],
    ...overrides,
  };
}

function makeWorkState(overrides: Partial<ActiveWorkState> = {}): ActiveWorkState {
  return { active: [], busy: false, error: null, refresh: () => undefined, ...overrides };
}

function renderBar(overrides: Partial<StatusBarProps> = {}) {
  const props: StatusBarProps = {
    role: "editor",
    username: "ada",
    kind: "password",
    themeId: "purple",
    resolvedTheme: "purple",
    onThemeChange: () => undefined,
    apiUp: true,
    libraryScan: makeScanState(),
    canContribute: true,
    onScanChanged: () => undefined,
    activeWork: makeWorkState(),
    workOpen: false,
    onToggleWork: () => undefined,
    narrow: false,
    drawerOpen: false,
    onToggleDrawer: () => undefined,
    onLogout: () => undefined,
    ...overrides,
  };
  return render(<StatusBar {...props} />);
}

/** The one header landmark. */
function bar(): HTMLElement {
  const header = document.querySelector("header");
  if (!header) throw new Error("status bar not rendered");
  return header;
}

/**
 * The bar's direct children, in DOM order, named by what each one is. The chip
 * is recognised by the link it carries, because its wrapper is the component's
 * own markup, not the bar's.
 */
function barOrder(): string[] {
  return Array.from(bar().children).map(element => {
    if (element.classList.contains("workspace-drawer-toggle")) return "drawer";
    if (element.classList.contains("status-bar-brand")) return "brand";
    if (element.classList.contains("status-bar-api")) return "api";
    if (element.hasAttribute("data-scan-surface")) return "scan";
    if (element.classList.contains("theme-picker")) return "theme";
    if (element.classList.contains("status-bar-identity")) return "identity";
    if (element.classList.contains("status-bar-operations")) return "operations";
    if (element.querySelector('a[href^="/review/operations"]')) return "work";
    if (element.classList.contains("status-bar-logout")) return "logout";
    throw new Error(`unrecognised status bar child: ${element.className}`);
  });
}

afterEach(cleanup);

describe("StatusBar", () => {
  it("is the one header landmark, and its class is status-bar", () => {
    // Catches a second header creeping back in beside the bar, and a bar that
    // wears the deleted `workspace-header` class instead of its own.
    renderBar();

    expect(document.querySelectorAll("header")).toHaveLength(1);
    expect(bar().className).toBe("status-bar");
  });

  it("orders its contents: brand, scan, theme, identity, operations, work, log out", () => {
    // Catches the bar reassembling itself between renders: the order is the
    // spec, and a status that moves is a status nobody finds twice.
    const onLogout = vi.fn();
    renderBar({
      activeWork: makeWorkState({ active: [makeOperation()] }),
      onLogout,
    });

    expect(barOrder()).toEqual([
      "brand",
      "scan",
      "theme",
      "identity",
      "operations",
      "work",
      "logout",
    ]);
  });

  it("puts the drawer toggle first at narrow, and none at wide", () => {
    // Catches the toggle rendered after the brand (out of thumb reach on the
    // left edge) or rendered at wide, where the rail is always visible.
    renderBar({ narrow: true });
    expect(barOrder()[0]).toBe("drawer");

    cleanup();
    renderBar({ narrow: false });
    expect(barOrder()).not.toContain("drawer");
  });

  it("names who is signed in and how", () => {
    renderBar({ role: "editor", username: "ada", kind: "break-glass" });

    expect(screen.getByTestId("signed-in-username").textContent).toBe("ada");
    expect(screen.getByTestId("signed-in-role").textContent).toBe("editor");
    expect(bar().querySelector(".status-bar-identity")?.getAttribute("title")).toBe(
      "Signed in via break-glass admin",
    );
  });

  it("falls back to auth disabled when only the role is known", () => {
    // `/me` can answer a role without a username on a password-less
    // deployment, and the block still renders because the role is there.
    renderBar({ username: null, role: "viewer" });

    expect(screen.getByTestId("signed-in-username").textContent).toBe("auth disabled");
    expect(screen.getByTestId("signed-in-role").textContent).toBe("viewer");
  });

  it("renders no identity block when neither username nor role is known", () => {
    // The old rule, kept: an empty identity block is chrome that says nothing.
    renderBar({ username: null, role: null });

    expect(bar().querySelector(".status-bar-identity")).toBeNull();
    expect(screen.queryByTestId("signed-in-username")).toBeNull();
    expect(screen.queryByTestId("signed-in-role")).toBeNull();
  });

  it("logs out without a native dialog", () => {
    // Catches `window.confirm` creeping back in: dialogs are app-owned
    // (`ConfirmDialog`), and App owns the one Log out opens.
    const confirmSpy = vi.spyOn(window, "confirm");
    const alertSpy = vi.spyOn(window, "alert");
    const onLogout = vi.fn();
    renderBar({ onLogout });

    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
    alertSpy.mockRestore();
  });

  it("lists the six theme ids in order and reports the picked one", () => {
    // Catches a subset of the themes, a reordered list, or the id passed through
    // as a bare string the settings layer would then reject.
    const onThemeChange = vi.fn();
    renderBar({ onThemeChange });

    const select = screen.getByLabelText("Theme") as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.value)).toEqual(
      THEME_OPTIONS.map(option => option.id),
    );

    fireEvent.change(select, { target: { value: "neon" } });

    expect(onThemeChange).toHaveBeenCalledTimes(1);
    expect(onThemeChange).toHaveBeenCalledWith("neon");
  });

  it("says API unreachable only when /health failed", () => {
    // Catches the warning shown before /health answers (`null`) or after it
    // recovers (`true`).
    renderBar({ apiUp: false });
    expect(screen.getByText("API unreachable")).toBeTruthy();

    cleanup();
    renderBar({ apiUp: true });
    expect(screen.queryByText("API unreachable")).toBeNull();

    cleanup();
    renderBar({ apiUp: null });
    expect(screen.queryByText("API unreachable")).toBeNull();
  });

  it("offers Scan library to a contributor and the last scan line to everybody", () => {
    renderBar({ canContribute: true });
    expect(screen.getByRole("button", { name: "Scan library" })).toBeTruthy();

    cleanup();
    renderBar({ canContribute: false });

    expect(screen.queryByRole("button", { name: "Scan library" })).toBeNull();
    expect(
      screen.getByText("Last scan: 3 new, 10 known, 1 missing, 0 failed"),
    ).toBeTruthy();
  });

  it("shows the work chip only while work is active, and links to the queue", () => {
    // Scoped to the chip's own link: the bar also carries the Operations queue
    // entry on the same path, so a bare href lookup would always find a link.
    renderBar({ activeWork: makeWorkState() });
    expect(bar().querySelector('a[aria-label^="Work:"]')).toBeNull();

    cleanup();
    renderBar({ activeWork: makeWorkState({ active: [makeOperation()] }) });

    const chip = bar().querySelector<HTMLAnchorElement>('a[aria-label^="Work:"]');
    expect(chip).not.toBeNull();
    expect(chip?.getAttribute("aria-label")).toMatch(/1 active operation/);
    expect(chip?.getAttribute("href")).toBe("/review/operations");
  });

  it("offers the Operations queue while work is idle", () => {
    // Catches the entry hidden behind the chip: the queue must be reachable
    // from any destination whether or not the chip has anything to report.
    renderBar({ activeWork: makeWorkState() });

    const entry = screen.getByRole("link", { name: "Operations queue" });
    expect(entry.getAttribute("href")).toBe("/review/operations");
  });

  it("offers the Operations queue while work is running", () => {
    // Catches the entry rendered only when work is idle, or one that changes
    // identity while the chip appears beside it.
    renderBar({ activeWork: makeWorkState({ active: [makeOperation()] }) });

    const entry = screen.getByRole("link", { name: "Operations queue" });
    expect(entry.getAttribute("href")).toBe("/review/operations");
  });

  it("renders the queue entry as a link, not a second queue", () => {
    // Catches a count, a row list or a `<nav>` creeping into the bar: the entry
    // is a door, and `ReviewQueueTabs` stays the only count vocabulary.
    renderBar();

    const entry = screen.getByRole("link", { name: "Operations queue" });
    expect(entry.textContent).toBe("Operations");
    expect(entry.children.length).toBe(0);
  });

  it("offers the Operations queue to a viewer", () => {
    // `GET /operations` is READ, so a viewer reads the queue: the entry follows
    // the queue's own threshold rather than a contributor gate.
    renderBar({ role: "viewer" });

    expect(screen.getByRole("link", { name: "Operations queue" })).toBeTruthy();
  });

  it("offers no Operations queue entry to an unknown role", () => {
    // Fail-closed, like the routes: no role means no visible queue, so the bar
    // renders no link rather than one to a `NotPermitted` page.
    renderBar({ role: null });

    expect(screen.queryByRole("link", { name: "Operations queue" })).toBeNull();
  });

  it("carries no location at all", () => {
    // The bar is global chrome only now: a destination renders its own trail, so
    // the bar cannot disagree with the page about where the operator is. A
    // location line creeping back in fails three ways - the class, the
    // navigation landmark, and the destination's name appearing in the header -
    // and `barOrder()` throws on any child it cannot name, which is why every
    // other test in this file would fail on it too.
    // The boundary: the bar names no destination and no location. Its one entry
    // is the Operations queue, a Review tab, so "Operations" must NOT join the
    // forbidden list - that would assert the opposite of what the bar offers.
    renderBar();

    expect(bar().querySelector('[class~="status-bar-destination"]')).toBeNull();
    expect(within(bar()).queryByRole("navigation")).toBeNull();

    const text = bar().textContent ?? "";
    for (const destination of ["Library", "Projects", "Review", "Settings", "Audit"]) {
      expect(text).not.toContain(destination);
    }
  });

  it("keeps an accessible name on every control at narrow", () => {
    // Catches a narrow bar that hides a label and leaves an unnamed control -
    // the drawer toggle, the theme select and Log out all stay named.
    renderBar({ narrow: true, drawerOpen: true });

    const toggle = screen.getByRole("button", { name: "Destinations" });
    expect(toggle.getAttribute("aria-controls")).toBe("app-rail");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByLabelText("Theme")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Curiarium" })).toBeTruthy();
  });

  it("passes the drawer toggle's own click through", () => {
    // Catches a toggle wired to the wrong handler: the shell owns the state.
    const onToggleDrawer = vi.fn();
    renderBar({ narrow: true, onToggleDrawer });

    fireEvent.click(screen.getByRole("button", { name: "Destinations" }));

    expect(onToggleDrawer).toHaveBeenCalledTimes(1);
  });
});
