// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";

import SettingsRootMenu from "./SettingsRootMenu";
import type { Section } from "./types";

/** The six rows every known role may open, in table order. */
const VIEWER_ROWS = [
  "/settings/appearance",
  "/settings/network",
  "/settings/apps",
  "/settings/enrichment",
  "/settings/sessions",
  "/settings/mfa",
];

/** The admin-only rows, in their own table positions. */
const ADMIN_ROWS = [
  "/settings/appearance",
  "/settings/network",
  "/settings/apps",
  "/settings/enrichment",
  "/settings/imports",
  "/settings/sessions",
  "/settings/mfa",
  "/settings/storage",
  "/settings/users",
];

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

  it("names its own section list, and leaves the page heading to the screen", () => {
    renderMenu("viewer");

    // Phase 2c moved the page's `h1` and its description out of this component
    // and into `Settings`' `PageHeader` - one header per screen, owned by the
    // screen. `Settings.test.tsx` and `Settings.dirty.test.tsx` pin the heading.
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
    expect(screen.getByRole("navigation", { name: "Settings sections" })).toBeTruthy();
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

  it("asks the host to open storage from the Storage Structure row", () => {
    const { onRowClick } = renderMenu("admin");

    const row = screen.getByRole("link", { name: /Storage Structure/ });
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
    ["Storage Structure", "storage"],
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
  // that can set it: the summary points at the options the section really has.
  it("describes the imports row as mount-import options, not a settable path", () => {
    renderMenu("admin");

    expect(screen.getByText(/Set the mount-import options/)).toBeTruthy();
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
