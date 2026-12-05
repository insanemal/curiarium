// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import SettingsSectionNav from "./SettingsSectionNav";

afterEach(() => {
  cleanup();
});

function nav(): HTMLElement {
  return screen.getByRole("navigation", { name: "Settings sections" });
}

function renderNav(current: "appearance" | "network" | "sessions" = "network", role: string | null = "admin") {
  const onNavigate = vi.fn();
  render(
    <SettingsSectionNav
      role={role as never}
      current={current}
      onNavigate={onNavigate}
    />
  );
  return onNavigate;
}

/**
 * The list beside a form: the way between sections that does not pass back
 * through the index. It must never be a way OUT of a draft - every link hands the
 * move to `onNavigate`, which `Settings` routes through `requestExit` - and the
 * section you are already in must not be a link to itself.
 */
describe("SettingsSectionNav", () => {
  it("groups the sections the same way the index does", () => {
    renderNav("network");

    const headings = within(nav())
      .getAllByRole("heading", { level: 2 })
      .map(heading => heading.textContent);
    expect(headings).toEqual(["This browser", "Library & imports", "Account", "Administration"]);
  });

  it("marks the current section and does not link to it", () => {
    renderNav("network");

    const current = within(nav()).getByText("Reverse proxy");
    expect(current.tagName).toBe("SPAN");
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(current.closest("a")).toBeNull();
    // Nothing else in the list points at the section already open.
    expect(within(nav()).queryByRole("link", { name: "Reverse proxy" })).toBeNull();
    expect(nav().querySelector('a[href="/settings/network"]')).toBeNull();
  });

  it("links every other section this role may open, one tab stop each", () => {
    renderNav("network");

    const link = within(nav()).getByRole("link", { name: "Appearance" });
    expect(link.getAttribute("href")).toBe("/settings/appearance");
    // A plain `<a>`: no tabindex of its own, so it is one tab stop and the
    // browser keeps Ctrl/middle-click for itself.
    for (const anchor of within(nav()).getAllByRole("link")) {
      expect(anchor.getAttribute("tabindex")).toBeNull();
    }
  });

  it("hands a plain click to the caller, which is what raises the discard dialog", () => {
    const onNavigate = renderNav("network");

    const link = within(nav()).getByRole("link", { name: "Appearance" });
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 });
    fireEvent(link, event);

    // `preventDefault` is what tells `Link` to stand down: the move is the
    // caller's, so a draft can be caught on the way out.
    expect(event.defaultPrevented).toBe(true);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate.mock.calls[0][1]).toBe("appearance");
  });

  it("leaves a modified click to the browser", () => {
    const onNavigate = renderNav("network");

    const link = within(nav()).getByRole("link", { name: "Appearance" });
    const event = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ctrlKey: true,
    });
    fireEvent(link, event);

    expect(event.defaultPrevented).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it("shows a viewer no Administration group and no admin section", () => {
    renderNav("appearance", "viewer");

    expect(within(nav()).queryByRole("heading", { name: "Administration" })).toBeNull();
    expect(within(nav()).queryByRole("link", { name: "Users" })).toBeNull();
    expect(within(nav()).queryByRole("link", { name: "Storage structure" })).toBeNull();
    expect(within(nav()).queryByRole("link", { name: "Import sources" })).toBeNull();
  });

  it("keeps a section the role may not open out of the marked item too", () => {
    // A refused admin section renders `NotPermitted`; the list still offers the
    // sections this role CAN open, and marks none of them.
    renderNav("sessions", "viewer");

    const current = within(nav()).getByText("Sessions");
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(within(nav()).getAllByRole("link").length).toBe(5);
  });
});
