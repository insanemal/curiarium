// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ComponentProps } from "react";

import { THEME_OPTIONS } from "../lib/settings";
import AccountControl from "./AccountControl";

type AccountControlProps = ComponentProps<typeof AccountControl>;

function renderControl(overrides: Partial<AccountControlProps> = {}) {
  const props: AccountControlProps = {
    role: "editor",
    username: "ada",
    kind: "password",
    themeId: "purple",
    onThemeChange: () => undefined,
    onLogout: () => undefined,
    ...overrides,
  };
  return render(<AccountControl {...props} />);
}

afterEach(cleanup);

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
    expect(container.querySelectorAll("button, select")).toHaveLength(1);
  });

  it("names the trigger after the account, never a bare chevron", () => {
    // Catches an icon-only control whose accessible name is empty.
    renderControl();
    expect(screen.getByRole("button", { name: "Account: ada" })).toBeTruthy();

    cleanup();
    renderControl({ username: null, role: "viewer" });
    expect(screen.getByRole("button", { name: "Account" })).toBeTruthy();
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

  it("keeps the theme picker inside the panel and reports the picked id", () => {
    // Catches the theme left in the bar, a subset of the themes, or the id
    // passed through as a bare string the settings layer would reject.
    const onThemeChange = vi.fn();
    renderControl({ onThemeChange });
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));

    const panel = screen.getByRole("group");
    const select = within(panel).getByLabelText("Theme") as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.value)).toEqual(
      THEME_OPTIONS.map(option => option.id),
    );

    fireEvent.change(select, { target: { value: "neon" } });

    expect(onThemeChange).toHaveBeenCalledTimes(1);
    expect(onThemeChange).toHaveBeenCalledWith("neon");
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

    const select = within(screen.getByRole("group")).getByLabelText("Theme");
    (select as HTMLElement).focus();
    fireEvent.keyDown(select, { key: "Escape" });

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

    fireEvent.mouseDown(within(panel).getByLabelText("Theme"));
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

  it("adds more tab stops only while open", () => {
    // Catches the panel's controls being reachable while it is collapsed.
    const { container } = renderControl();
    expect(container.querySelectorAll("button, select")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));

    // Trigger, the theme select and Log out.
    expect(container.querySelectorAll("button, select")).toHaveLength(3);
  });
});
