// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";

import type { Operation, OperationStep } from "../lib/api/operations";
import { THEME_OPTIONS } from "../lib/settings";
import type { ActiveWorkState } from "./operations/useActiveWork";
import StatusBar from "./StatusBar";

type StatusBarProps = ComponentProps<typeof StatusBar>;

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

function makeStep(overrides: Partial<OperationStep> = {}): OperationStep {
  return {
    index: 0,
    op: "extract",
    status: "running",
    result: null,
    error: null,
    started_at: null,
    finished_at: null,
    ...overrides,
  };
}

/** An extracting run with four steps, two done - the chip's `2 of 4` fixture. */
function extracting(): Operation {
  return makeOperation({
    workflow: "extract",
    status: "running",
    steps: [
      makeStep({ index: 0, status: "done" }),
      makeStep({ index: 1, status: "done" }),
      makeStep({ index: 2, status: "running" }),
      makeStep({ index: 3, status: "pending" }),
    ],
  });
}

function makeWorkState(overrides: Partial<ActiveWorkState> = {}): ActiveWorkState {
  return {
    active: [],
    failedCount: 0,
    busy: false,
    error: null,
    stale: false,
    answered: false,
    refresh: () => undefined,
    ...overrides,
  };
}

function renderBar(overrides: Partial<StatusBarProps> = {}) {
  const props: StatusBarProps = {
    role: "editor",
    username: "ada",
    kind: "password",
    themeId: "purple",
    onThemeChange: () => undefined,
    apiUp: "ready",
    activeWork: makeWorkState(),
    narrow: false,
    drawerOpen: false,
    onToggleDrawer: () => undefined,
    authOff: false,
    onLogout: () => undefined,
    ...overrides,
  };
  return render(<StatusBar {...props} />);
}

/** The one header landmark. */
function bar(): HTMLElement {
  return screen.getByRole("banner");
}

/** The account control's trigger, named after the account rather than an icon. */
function accountTrigger(): HTMLElement {
  return within(bar()).getByRole("button", { name: /^Account/ });
}

/** Opens the account panel, which is where identity, theme, density and Log out live. */
function openAccount(): void {
  fireEvent.click(accountTrigger());
}

/** jsdom may resolve `window.localStorage` to undefined; install a real one so
 *  the density control can be read without throwing. */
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
      store.set(key, value);
    },
  };
  Object.defineProperty(window, "localStorage", { value: storage, configurable: true });
}

/**
 * The bar's direct children, in DOM order, named by what each one is. An
 * unnameable child is an error on purpose: the bar has a fixed inventory, and a
 * new control must be a decision, not a silent extra.
 */
function barOrder(): string[] {
  return Array.from(bar().children).map(element => {
    if (element.classList.contains("workspace-drawer-toggle")) return "drawer";
    if (element.classList.contains("brand")) return "brand";
    if (element.classList.contains("status-bar-api")) return "api";
    if (element.classList.contains("topbar-spacer")) return "spacer";
    if (element.classList.contains("status-bar-work")) return "work";
    if (element.classList.contains("status-bar-account")) return "account";
    throw new Error(`unrecognised status bar child: ${element.className}`);
  });
}

beforeEach(installMemoryStorage);
afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.density;
});

describe("StatusBar", () => {
  it("is the one header landmark, and its class is topbar", () => {
    // Catches a second header creeping back in beside the bar, and a bar that
    // still wears the retired `status-bar` class.
    renderBar();

    expect(document.querySelectorAll("header")).toHaveLength(1);
    expect(bar().className).toBe("topbar");
  });

  it("orders its contents: brand, spacer, work, account", () => {
    // Catches the bar reassembling itself between renders: the order is the
    // spec, and a status that moves is a status nobody finds twice.
    renderBar();

    expect(barOrder()).toEqual(["brand", "spacer", "work", "account"]);
  });

  it("puts the API warning between the brand and the spacer", () => {
    // Catches the warning rendered before the brand (it is a status, not an
    // entry point) or after the account control (where it reads as a session
    // surface).
    renderBar({ apiUp: "unreachable" });

    expect(barOrder()).toEqual(["brand", "api", "spacer", "work", "account"]);
  });

  it("puts the drawer toggle first at narrow, and none at wide", () => {
    // Catches the toggle rendered after the brand (out of thumb reach on the
    // left edge) or rendered at wide, where the rail is always visible.
    renderBar({ narrow: true });
    expect(barOrder()).toEqual(["drawer", "brand", "spacer", "work", "account"]);

    cleanup();
    renderBar({ narrow: false });
    expect(barOrder()).not.toContain("drawer");
  });

  it("carries the wordmark as a link home named Curiarium", () => {
    // Catches a brand that navigates nowhere, is an unnamed image, or wears a
    // second link.
    renderBar();

    const brand = screen.getByRole("link", { name: "Curiarium" });
    expect(brand.getAttribute("href")).toBe("/library");
    expect(brand.className).toBe("brand");
    expect(within(brand).queryAllByRole("img")).toHaveLength(0);
  });

  it("says API unreachable only when nothing answered /health", () => {
    // Catches the warning shown before /health answers (`unknown`) or after it
    // recovers (`ready`).
    renderBar({ apiUp: "unreachable" });
    expect(screen.getByText("API unreachable")).toBeTruthy();
    expect(barOrder()).toContain("api");

    cleanup();
    renderBar({ apiUp: "ready" });
    expect(screen.queryByText("API unreachable")).toBeNull();
    expect(barOrder()).not.toContain("api");

    cleanup();
    renderBar({ apiUp: "unknown" });
    expect(screen.queryByText("API unreachable")).toBeNull();
    expect(barOrder()).not.toContain("api");
  });

  it("says API starting up for a 503 in the same slot, and never unreachable", () => {
    // Catches a booting API reported as dead: the readiness gate answered, so
    // the bar must not claim nothing is listening. The slot is the same one,
    // between the brand and the spacer, so the two states never stack.
    renderBar({ apiUp: "starting" });

    expect(screen.getByText("API starting up")).toBeTruthy();
    expect(screen.queryByText("API unreachable")).toBeNull();
    expect(barOrder()).toEqual(["brand", "api", "spacer", "work", "account"]);
  });

  it("carries one work control, idle and named `No work running`", () => {
    // Catches the cluster mounted only when the chip has something to report,
    // and a chip that is not the queue's door: the chip IS the link now, which
    // is the point - one click, no panel in between.
    renderBar();

    const cluster = bar().querySelector(".status-bar-work");
    expect(cluster).not.toBeNull();
    const controls = within(cluster as HTMLElement).getAllByRole("link");
    expect(controls).toHaveLength(1);
    expect(controls[0].textContent).toBe("No work running");
    expect(controls[0].className).toBe("work-chip");
    expect(controls[0].getAttribute("href")).toBe("/review/operations");
  });

  it("carries the chip's label when work is active", () => {
    // Catches a chip frozen on idle while the ledger has a running row.
    renderBar({ activeWork: makeWorkState({ active: [extracting()] }) });

    const cluster = bar().querySelector(".status-bar-work");
    const chip = within(cluster as HTMLElement).getByRole("link", { name: "Extracting · 2 of 4" });
    expect(chip.className).toBe("work-chip is-running");
  });

  it("mounts the cluster on a stale kept row", () => {
    // A 503 must not remove the one work control from the bar: the row is late,
    // not gone, and the chip says so in its own text.
    renderBar({ activeWork: makeWorkState({ active: [extracting()], stale: true, answered: true }) });

    const cluster = bar().querySelector(".status-bar-work");
    expect(cluster).not.toBeNull();
    const chip = within(cluster as HTMLElement).getByRole("link", {
      name: "Extracting · 2 of 4 (stale)",
    });
    expect(chip.className).toBe("work-chip is-running is-stale");
  });

  it("carries no separate Operations link anywhere in the bar", () => {
    // The chip IS the door, so the bar carries no second link and no "open"
    // affordance: reaching the queue costs one click, not two and a dismissal.
    renderBar();
    expect(within(bar()).queryByRole("link", { name: "Operations" })).toBeNull();
    expect(within(bar()).queryByRole("link", { name: "Operations queue" })).toBeNull();
    expect(within(bar()).queryByRole("link", { name: "Open Operations queue" })).toBeNull();
  });

  it("mounts no work cluster for an unknown role while idle", () => {
    // AC-8: a component that renders nothing must disturb no layout. The wrapper
    // itself must be absent, not an empty 12px gap in the bar.
    renderBar({ role: null, activeWork: makeWorkState() });

    expect(bar().querySelector(".status-bar-work")).toBeNull();
    expect(barOrder()).toEqual(["brand", "spacer", "account"]);
  });

  it("mounts the cluster for an unknown role when work is active", () => {
    // Fail-closed only hides the queue door: the chip is a read, and a session
    // that cannot open Operations still deserves to see work is moving.
    renderBar({ role: null, activeWork: makeWorkState({ active: [extracting()] }) });

    const cluster = bar().querySelector(".status-bar-work");
    expect(cluster).not.toBeNull();
    expect(within(cluster as HTMLElement).getByRole("link", { name: "Extracting · 2 of 4" })).toBeTruthy();
  });

  it("carries exactly one account control, named after the account", () => {
    // Catches a second identity affordance or an unnamed trigger.
    renderBar();

    expect(within(bar()).getAllByRole("button", { name: /^Account/ })).toHaveLength(1);
    expect(accountTrigger().getAttribute("aria-label")).toBe("Account: ada");
    expect(accountTrigger().className).toBe("account-btn");
  });

  it("carries no scan control, for a contributor or a viewer", () => {
    // AC-2: Scan library is a command with an object (the Library), so it is
    // not in the bar for any role.
    renderBar({ role: "editor" });
    expect(within(bar()).queryByRole("button", { name: /Scan library|Rescan/ })).toBeNull();
    expect(bar().querySelector("[data-scan-surface]")).toBeNull();

    cleanup();
    renderBar({ role: "viewer" });
    expect(within(bar()).queryByRole("button", { name: /Scan library|Rescan/ })).toBeNull();
    expect(bar().querySelector("[data-scan-surface]")).toBeNull();
  });

  it("names who is signed in and how, inside the panel", () => {
    // Catches the identity left in the bar, and the panel not being wired to the
    // component that owns it.
    renderBar({ role: "editor", username: "ada", kind: "break-glass" });
    openAccount();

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
    openAccount();

    expect(screen.getByTestId("signed-in-username").textContent).toBe("auth disabled");
    expect(screen.getByTestId("signed-in-role").textContent).toBe("viewer");
  });

  it("renders no identity block when neither username nor role is known", () => {
    // The old rule, kept: an empty identity block is chrome that says nothing.
    renderBar({ username: null, role: null });
    openAccount();

    expect(bar().querySelector(".status-bar-identity")).toBeNull();
    expect(screen.queryByTestId("signed-in-username")).toBeNull();
    expect(screen.queryByTestId("signed-in-role")).toBeNull();
  });

  it("logs out from the panel without a native dialog", () => {
    // Catches `window.confirm` creeping back in: dialogs are app-owned
    // (`ConfirmDialog`), and App owns the one Log out opens.
    const confirmSpy = vi.spyOn(window, "confirm");
    const alertSpy = vi.spyOn(window, "alert");
    const onLogout = vi.fn();
    renderBar({ onLogout });
    openAccount();

    fireEvent.click(screen.getByRole("button", { name: "Log out" }));

    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
    alertSpy.mockRestore();
  });

  it("hides Log out when sign-in is off", () => {
    // Catches a Log out offered where there is no sign-in to end.
    renderBar({ authOff: true });
    openAccount();

    expect(screen.queryByRole("button", { name: "Log out" })).toBeNull();
  });

  it("lists the six theme ids in order and reports the picked one, inside the panel", () => {
    // Catches a subset of the themes, a reordered list, a native select coming
    // back, or the id passed through as a bare string the settings layer rejects.
    const onThemeChange = vi.fn();
    renderBar({ onThemeChange });
    openAccount();

    const group = within(bar()).getByRole("radiogroup", { name: "Theme" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map(radio => radio.parentElement?.textContent)).toEqual(
      THEME_OPTIONS.map(option => option.label),
    );

    fireEvent.click(within(group).getByRole("radio", { name: "Neon Green" }));

    expect(onThemeChange).toHaveBeenCalledTimes(1);
    expect(onThemeChange).toHaveBeenCalledWith("neon");
  });

  it("carries no location at all", () => {
    // The bar is global chrome only now: a destination renders its own trail, so
    // the bar cannot disagree with the page about where the operator is. The
    // ACCOUNT panel is CLOSED here, so it legitimately holds no "Theme"/"Log out"
    // text. The WORK panel is gone (Mf-ciwr), so the id below is absent by
    // construction; the assertion stays as the local statement of that, and
    // `lib/noWorkPanelOverlay.test.ts` is what keeps a revived one from coming
    // back silently - this case renders the bar closed and could not tell.
    renderBar();

    expect(within(bar()).queryByRole("navigation")).toBeNull();
    expect(bar().querySelector(`#active-work-panel`)).toBeNull();

    const text = bar().textContent ?? "";
    for (const destination of ["Library", "Projects", "Review", "Settings", "Audit"]) {
      expect(text).not.toContain(destination);
    }
  });

  it("keeps an accessible name on every control at narrow", () => {
    // Catches a narrow bar that hides a label and leaves an unnamed control -
    // the drawer toggle, the account trigger, the theme radios and Log out all
    // stay named.
    renderBar({ narrow: true, drawerOpen: true });

    const toggle = screen.getByRole("button", { name: "Destinations" });
    expect(toggle.getAttribute("aria-controls")).toBe("app-rail");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("link", { name: "Curiarium" })).toBeTruthy();
    expect(accountTrigger().getAttribute("aria-label")).toBe("Account: ada");

    openAccount();
    expect(screen.getByRole("radiogroup", { name: "Theme" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Log out" })).toBeTruthy();
  });

  it("passes the drawer toggle's own click through", () => {
    // Catches a toggle wired to the wrong handler: the shell owns the state.
    const onToggleDrawer = vi.fn();
    renderBar({ narrow: true, onToggleDrawer });

    fireEvent.click(screen.getByRole("button", { name: "Destinations" }));

    expect(onToggleDrawer).toHaveBeenCalledTimes(1);
  });
});
