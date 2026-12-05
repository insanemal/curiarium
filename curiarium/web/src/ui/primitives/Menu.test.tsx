// @vitest-environment jsdom
/**
 * The menu primitive: the box (`MenuSurface`), the keyboard engine
 * (`useMenuKeyboard`), the outside-click rule (`useDismissOnOutside`) and the
 * disclosure that puts a trigger in front of them (`Menu`).
 *
 * `asset-grid/CardMenu.test.tsx` covers the same engine through the card kebab,
 * which is the other half of the primitive: the two sites share the surface, the
 * item model, the engine and the disclosure rules, and differ only in where the
 * panel is anchored.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import { Menu, MenuSurface, enabledIndices, firstEnabledIndex, stepIndex } from "./Menu";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const noop = () => {};

/** A flat menu whose items are all real controls, for the surface cases. */
function Surface({
  activeIndex = 0,
  onSelect = noop,
  side,
}: {
  activeIndex?: number;
  onSelect?: (item: { label: string }, index: number) => void;
  side?: "above" | "below";
}) {
  return (
    <MenuSurface
      label="Row actions"
      activeIndex={activeIndex}
      onSelect={onSelect}
      side={side}
      sections={[
        { items: [{ label: "Open", onSelect: noop }, { label: "Download", onSelect: noop }] },
        { label: "Danger", items: [{ label: "Delete", onSelect: noop, danger: true }] },
      ]}
    />
  );
}

describe("MenuSurface", () => {
  it("is one named menu box with a roving tab stop", () => {
    render(<Surface activeIndex={1} />);

    const menu = screen.getByRole("menu", { name: "Row actions" });
    expect(menu.className).toBe("menu");
    expect(menu.getAttribute("tabindex")).toBe("-1");
    // The entry animation slides in from the side the box opened on, so the box
    // has to say which one that is; an in-flow panel hangs below by default.
    expect(menu.getAttribute("data-side")).toBe("below");

    const items = screen.getAllByRole("menuitem");
    expect(items.map(item => item.textContent)).toEqual(["Open", "Download", "Delete"]);
    // One tab stop: exactly the active item is reachable by Tab.
    expect(items.map(item => item.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(items[1].className).toBe("menu-item is-active");
    expect(items[2].className).toBe("menu-item danger");
  });

  it("says which side it opened on, so the entry animation can slide from there", () => {
    const { unmount } = render(<Surface side="above" />);
    expect(screen.getByRole("menu", { name: "Row actions" }).getAttribute("data-side")).toBe("above");
    unmount();

    // `data-side` is markup, never a measurement: the stylesheet cannot know
    // which way a `position: fixed` box was placed, so the caller tells it.
    render(<Surface side="below" />);
    expect(screen.getByRole("menu", { name: "Row actions" }).getAttribute("data-side")).toBe("below");
  });

  it("groups a labelled section, and announces its name once", () => {
    render(<Surface />);

    const groups = screen.getAllByRole("group");
    expect(groups).toHaveLength(1);
    expect(groups[0].getAttribute("aria-label")).toBe("Danger");
    // The visible label is the same name the group carries; announcing it twice
    // would make a screen reader say "Danger, Danger".
    const label = groups[0].querySelector(".menu-label") as HTMLElement;
    expect(label.textContent).toBe("Danger");
    expect(label.getAttribute("aria-hidden")).toBe("true");
  });

  it("runs the item's own action, and never a disabled item's", () => {
    const onSelect = vi.fn();
    render(
      <MenuSurface
        label="Row actions"
        activeIndex={0}
        onSelect={onSelect}
        sections={[{ items: [{ label: "Open", onSelect: noop }, { label: "Gone", onSelect: noop, disabled: true }] }]}
      />,
    );

    fireEvent.click(screen.getByRole("menuitem", { name: "Gone" }));
    expect(onSelect).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][1]).toBe(0);
  });
});

describe("menu item arithmetic", () => {
  const items = [
    { label: "One", onSelect: noop },
    { label: "Two", onSelect: noop, disabled: true },
    { label: "Three", onSelect: noop },
  ];

  it("skips disabled items in both directions and wraps", () => {
    expect(enabledIndices(items)).toEqual([0, 2]);
    expect(stepIndex(items, 0, 1)).toBe(2);
    expect(stepIndex(items, 2, 1)).toBe(0);
    expect(stepIndex(items, 2, -1)).toBe(0);
    expect(stepIndex(items, 0, -1)).toBe(2);
  });

  it("falls back to the first item when nothing is enabled", () => {
    const dead = items.map(item => ({ ...item, disabled: true }));
    expect(firstEnabledIndex(dead)).toBe(0);
    expect(stepIndex(dead, 0, 1)).toBe(0);
  });
});

describe("Menu disclosure", () => {
  function Harness({
    onLogout = noop,
    side,
  }: {
    onLogout?: () => void;
    side?: "above" | "below";
  }) {
    return (
      <Menu
        label="Account: ada"
        className="wrapper"
        triggerClassName="trigger"
        panelClassName="panel"
        side={side}
        triggerContent={<span aria-hidden="true">ada</span>}
      >
        <button type="button">Theme</button>
        <button type="button" onClick={onLogout}>
          Log out
        </button>
      </Menu>
    );
  }

  it("is closed by default: one tab stop, no panel, and an id nothing carries", () => {
    render(<Harness />);

    const trigger = screen.getByRole("button", { name: "Account: ada" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    const controls = trigger.getAttribute("aria-controls") as string;
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls)).toBeNull();
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it("opens a non-modal group on the shared surface, and moves no focus", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Account: ada" });

    fireEvent.click(trigger);

    const panel = screen.getByRole("group", { name: "Account: ada" });
    expect(panel.id).toBe(trigger.getAttribute("aria-controls"));
    expect(panel.className).toBe("menu panel");
    expect(panel.getAttribute("data-side")).toBe("below");
    expect(panel.hasAttribute("aria-modal")).toBe(false);
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(0);
    // Opening is a disclosure, not a modal: the caret does not move.
    expect(document.activeElement).toBe(document.body);
    // Not a roving menu: both controls are ordinary tab stops.
    expect(within(panel).getAllByRole("button")).toHaveLength(2);
  });

  it("passes the side it opened on straight through to the box", () => {
    // A disclosure that hung its panel upward and claimed "below" would slide its
    // entry animation the wrong way, so the prop is not decoration: it lands on
    // the box's `data-side`, which is what the stylesheet signs the 4px with.
    render(<Harness side="above" />);
    fireEvent.click(screen.getByRole("button", { name: "Account: ada" }));
    expect(screen.getByRole("group", { name: "Account: ada" }).getAttribute("data-side")).toBe(
      "above",
    );
  });

  it("closes on Escape and returns focus to the trigger, and lets it through when closed", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Account: ada" });

    const bubbling = vi.fn();
    document.addEventListener("keydown", bubbling);
    try {
      fireEvent.keyDown(trigger, { key: "Escape" });
      expect(bubbling).toHaveBeenCalledTimes(1);
    } finally {
      document.removeEventListener("keydown", bubbling);
    }

    fireEvent.click(trigger);
    const documentKeyDown = vi.fn();
    document.addEventListener("keydown", documentKeyDown);
    try {
      fireEvent.keyDown(screen.getByRole("group"), { key: "Escape" });
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }

    // Open: consumed, so the shell's own Escape does not also fire, and focus
    // goes back to the control that opened it.
    expect(documentKeyDown).not.toHaveBeenCalled();
    expect(screen.queryByRole("group")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("closes on an outside mousedown without stealing focus, and not on one inside", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Account: ada" });
    fireEvent.click(trigger);
    trigger.focus();
    const panel = screen.getByRole("group");

    fireEvent.mouseDown(within(panel).getByRole("button", { name: "Theme" }));
    expect(screen.queryByRole("group")).not.toBeNull();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("group")).toBeNull();
    // The operator has just pointed somewhere else; focus stays where it was.
    expect(document.activeElement).toBe(trigger);
  });

  it("closes when the trigger is clicked again", () => {
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "Account: ada" });

    fireEvent.click(trigger);
    expect(screen.getByRole("group")).toBeTruthy();

    // The trigger's own mousedown is exempt, or the click would close and then
    // reopen on one press.
    fireEvent.mouseDown(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByRole("group")).toBeNull();
  });
});
