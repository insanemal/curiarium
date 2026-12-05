// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";

import { DENSITY_STORAGE_KEY } from "../lib/density";
import { THEME_OPTIONS } from "../lib/settings";
import AccountControl from "./AccountControl";

type AccountControlProps = ComponentProps<typeof AccountControl>;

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
 * The element that actually has a tab stop, modelled as a browser would: a
 * `tabindex="-1"` element is skipped, and a checked radio is its group's ONE
 * stop while every unchecked radio in the same group is not.
 */
function tabStops(root: HTMLElement): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
    ),
  )
    .filter(element => element.getAttribute("tabindex") !== "-1")
    .filter(
      element => !(element instanceof HTMLInputElement && element.type === "radio") || element.checked,
    );
}

function renderControl(overrides: Partial<AccountControlProps> = {}) {
  const props: AccountControlProps = {
    role: "editor",
    username: "ada",
    kind: "password",
    themeId: "purple",
    onThemeChange: () => undefined,
    authOff: false,
    onLogout: () => undefined,
    ...overrides,
  };
  return render(<AccountControl {...props} />);
}

beforeEach(() => {
  installMemoryStorage();
});

afterEach(() => {
  cleanup();
  delete document.documentElement.dataset.density;
});

describe("AccountControl", () => {
  it("is closed by default: one tab stop, no panel, aria-controls names an absent id", () => {
    // Catches a panel mounted while collapsed, and an `aria-controls` naming an
    // id no element carries.
    const { container } = renderControl();

    const trigger = screen.getByRole("button", { name: "Account: ada" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const controls = trigger.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls as string)).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
    // Only the trigger.
    expect(tabStops(container)).toHaveLength(1);
  });

  it("names the trigger after the account, never a bare avatar", () => {
    // Catches an icon-only control whose accessible name is empty.
    renderControl();
    expect(screen.getByRole("button", { name: "Account: ada" })).toBeTruthy();

    cleanup();
    renderControl({ username: null, role: "viewer" });
    expect(screen.getByRole("button", { name: "Account" })).toBeTruthy();
  });

  it("says sign-in is off on the trigger and hides Log out when auth is off", () => {
    // Catches a Log out offered where there is no sign-in to end, and the
    // removed "auth disabled admin" string coming back.
    renderControl({ authOff: true });

    const trigger = screen.getByRole("button", { name: "Account: ada" });
    expect(trigger.textContent).toContain("sign-in off");

    fireEvent.click(trigger);
    expect(screen.queryByRole("button", { name: "Log out" })).toBeNull();
  });

  it("opens a non-modal group, not a dialog", () => {
    // Catches `role="dialog"`/`aria-modal` creeping in, which would promise a
    // focus trap this disclosure does not have.
    renderControl();
    const trigger = screen.getByRole("button", { name: "Account: ada" });
    const controls = trigger.getAttribute("aria-controls") as string;

    fireEvent.click(trigger);

    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    const panel = document.getElementById(controls);
    expect(panel).toBeTruthy();
    expect(panel?.getAttribute("role")).toBe("group");
    expect(panel?.getAttribute("aria-label")).toBe("Account: ada");
    // The panel hangs below its trigger, so the entry animation slides down (§7
    // row 2). Saying "below" is the honest side, not a default nobody checked.
    expect(panel?.getAttribute("data-side")).toBe("below");
    expect(panel?.hasAttribute("aria-modal")).toBe(false);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
  });

  it("puts the identity line inside the panel, with how the session signed in", () => {
    // Catches the identity left in the bar instead of the panel, and a tooltip
    // invented for a `kind` nobody mapped.
    const { container } = renderControl({ kind: "break-glass" });
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));

    const identity = container.querySelector(".status-bar-identity");
    expect(identity).not.toBeNull();
    expect(within(identity as HTMLElement).getByTestId("signed-in-username").textContent).toBe(
      "ada",
    );
    expect(within(identity as HTMLElement).getByTestId("signed-in-role").textContent).toBe(
      "editor",
    );
    expect(identity?.getAttribute("title")).toBe("Signed in via break-glass admin");
  });

  it("says auth disabled when only the role is known, and renders no line when neither is", () => {
    // `/me` can answer a role without a username on a password-less deployment;
    // an empty identity block is chrome that says nothing.
    renderControl({ username: null, role: "viewer" });
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    expect(screen.getByTestId("signed-in-username").textContent).toBe("auth disabled");
    expect(screen.getByTestId("signed-in-role").textContent).toBe("viewer");

    cleanup();
    const { container } = renderControl({ username: null, role: null });
    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    expect(container.querySelector(".status-bar-identity")).toBeNull();
    expect(screen.queryByTestId("signed-in-username")).toBeNull();
    expect(screen.queryByTestId("signed-in-role")).toBeNull();
  });

  it("keeps the theme picker inside the panel as six radios in order, and reports the picked id", () => {
    // Catches a subset of the themes, a reordered list, a native select coming
    // back, or the id passed through as a bare string the settings layer rejects.
    const onThemeChange = vi.fn();
    renderControl({ onThemeChange });
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));

    const group = within(screen.getByRole("group")).getByRole("radiogroup", { name: "Theme" });
    const radios = within(group).getAllByRole("radio");
    expect(radios.map(radio => radio.parentElement?.textContent)).toEqual(
      THEME_OPTIONS.map(option => option.label),
    );

    fireEvent.click(within(group).getByRole("radio", { name: "Neon Green" }));

    expect(onThemeChange).toHaveBeenCalledTimes(1);
    expect(onThemeChange).toHaveBeenCalledWith("neon");
  });

  it("reflects the density preference and writes the picked one to storage and <html>", () => {
    // Catches a density control wired to nothing, or one that writes a value
    // the first-paint reader would ignore.
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));

    const density = within(screen.getByRole("group")).getByRole("radiogroup", { name: "Density" });
    expect(within(density).getByRole("radio", { name: "Comfortable" }).getAttribute("aria-checked")).toBe(
      "true",
    );

    fireEvent.click(within(density).getByRole("radio", { name: "Compact" }));

    expect(window.localStorage.getItem(DENSITY_STORAGE_KEY)).toBe("compact");
    expect(document.documentElement.dataset.density).toBe("compact");
  });

  it("keeps Log out inside the panel and opens no native dialog", () => {
    // Catches `window.confirm` creeping back in: the app owns the ConfirmDialog.
    const confirmSpy = vi.spyOn(window, "confirm");
    const alertSpy = vi.spyOn(window, "alert");
    const onLogout = vi.fn();
    renderControl({ onLogout });
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));

    fireEvent.click(within(screen.getByRole("group")).getByRole("button", { name: "Log out" }));

    expect(onLogout).toHaveBeenCalledTimes(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    expect(alertSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
    alertSpy.mockRestore();
  });

  it("offers no Settings shortcut", () => {
    // Catches a Settings link smuggled into the account panel.
    const { container } = renderControl();
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));

    expect(screen.queryByRole("link", { name: /settings/i })).toBeNull();
    expect(container.textContent).not.toContain("Settings");
  });

  it("moves no focus on open", () => {
    // Catches `autoFocus`/`.focus()` on open, which would steal the caret from
    // wherever the operator was.
    renderControl();
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));

    expect(document.activeElement).toBe(document.body);
  });

  it("closes on Escape and returns focus to the trigger", () => {
    // Catches Escape closing without giving focus back, which strands keyboard
    // focus on a removed element (back to <body>).
    renderControl();
    const trigger = screen.getByRole("button", { name: "Account: ada" });
    fireEvent.click(trigger);

    const radio = within(screen.getByRole("group")).getByRole("radio", { name: "Dark" });
    radio.focus();
    fireEvent.keyDown(radio, { key: "Escape" });

    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("consumes Escape while open so the shell's global keys do not also fire", () => {
    // Catches an Escape handler that lets the drawer/global keys act on the
    // same press.
    renderControl();
    const trigger = screen.getByRole("button", { name: "Account: ada" });
    fireEvent.click(trigger);

    const documentKeyDown = vi.fn();
    document.addEventListener("keydown", documentKeyDown);
    try {
      fireEvent.keyDown(trigger, { key: "Escape" });
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }

    expect(documentKeyDown).not.toHaveBeenCalled();
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("lets Escape through while closed", () => {
    // Catches a closed control eating Escape, which would break the drawer's own
    // Escape handling whenever focus happens to sit on the account trigger.
    renderControl();
    const trigger = screen.getByRole("button", { name: "Account: ada" });

    const documentKeyDown = vi.fn();
    document.addEventListener("keydown", documentKeyDown);
    try {
      fireEvent.keyDown(trigger, { key: "Escape" });
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }

    expect(documentKeyDown).toHaveBeenCalledTimes(1);
  });

  it("closes on an outside mousedown and stays open on an inside one", () => {
    // Catches the panel surviving a click elsewhere, and an outside-click
    // handler that also treats the panel's own clicks as outside.
    renderControl();
    const trigger = screen.getByRole("button", { name: "Account: ada" });
    fireEvent.click(trigger);
    const panel = screen.getByRole("group");

    fireEvent.mouseDown(within(panel).getByRole("radio", { name: "Dark" }));
    expect(screen.queryByRole("group")).not.toBeNull();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("group")).toBeNull();
  });

  it("does not steal focus when an outside mousedown closes it", () => {
    // Catches an outside-click path that focuses the trigger (or anything else)
    // while the operator is clicking somewhere else entirely.
    renderControl();
    const trigger = screen.getByRole("button", { name: "Account: ada" });
    fireEvent.click(trigger);
    trigger.focus();

    fireEvent.mouseDown(document.body);

    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes when the trigger is clicked again", () => {
    // Catches the outside-mousedown handler exempting only the panel: the
    // trigger's own mousedown would close it and the click would reopen it.
    renderControl();
    const trigger = screen.getByRole("button", { name: "Account: ada" });
    fireEvent.click(trigger);
    expect(screen.getByRole("group")).toBeTruthy();

    fireEvent.mouseDown(trigger);
    fireEvent.click(trigger);

    expect(screen.queryByRole("group")).toBeNull();
  });

  it("measures four tab stops while open, and three with auth off", () => {
    // Closed: the trigger. Open: trigger + the theme group's checked radio +
    // the density group's selected option + Log out. Auth off drops Log out.
    const closed = renderControl();
    expect(tabStops(closed.container)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));
    expect(tabStops(closed.container)).toHaveLength(4);
    cleanup();

    const noAuth = renderControl({ authOff: true });
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));
    expect(tabStops(noAuth.container)).toHaveLength(3);
  });
});
