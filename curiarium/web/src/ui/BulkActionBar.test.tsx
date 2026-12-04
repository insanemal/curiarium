// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { BatchFailure } from "../lib/api";
import BulkActionBar, { type BulkActionBarProps } from "./BulkActionBar";

function renderBar(overrides: Partial<BulkActionBarProps> = {}) {
  const props: BulkActionBarProps = {
    canContribute: true,
    canDelete: true,
    count: 3,
    selectableCount: 249,
    busy: null,
    failures: null,
    failureLabels: [],
    onMove: vi.fn(),
    onEditMeta: vi.fn(),
    onAddToProject: vi.fn(),
    onDownload: vi.fn(),
    onDelete: vi.fn(),
    onClear: vi.fn(),
    onSelectAll: vi.fn(),
    onDismissFailures: vi.fn(),
    ...overrides,
  };
  const utils = render(<BulkActionBar {...props} />);
  return { ...utils, props };
}

describe("BulkActionBar", () => {
  afterEach(cleanup);

  it("renders nothing without a selection", () => {
    const { container } = renderBar({ count: 0 });
    expect(container.querySelector('[data-testid="bulk-action-bar"]')).toBeNull();
  });

  it("is one toolbar named after the selection, and states the count", () => {
    renderBar({ count: 3 });

    const toolbar = screen.getByRole("toolbar", { name: "3 files selected" });
    expect(toolbar.getAttribute("aria-orientation")).toBe("horizontal");
    expect(within(toolbar).getByText("3 selected")).toBeTruthy();
    expect(screen.getByTestId("bulk-action-bar")).toBeTruthy();
  });

  it("says one file when one is selected", () => {
    renderBar({ count: 1 });
    expect(screen.getByRole("toolbar", { name: "1 file selected" })).toBeTruthy();
  });

  it("offers Select all with the number it would select", () => {
    const { props } = renderBar({ count: 3, selectableCount: 249 });

    fireEvent.click(screen.getByRole("button", { name: "Select all 249" }));

    expect(props.onSelectAll).toHaveBeenCalledTimes(1);
  });

  it("opens the Move dialog instead of holding a folder picker of its own", () => {
    const { props } = renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Move…" }));

    expect(props.onMove).toHaveBeenCalledTimes(1);
    // The picker and the tag field moved into their own dialogs: a bar with a
    // form in it is a form, not a bar.
    expect(screen.queryByRole("button", { name: /^Target folder:/ })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("opens the tags-and-details editor from one verb", () => {
    const { props } = renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Edit tags & details…" }));

    expect(props.onEditMeta).toHaveBeenCalledTimes(1);
    // The two tag verbs the dialog replaced are gone outright.
    expect(screen.queryByRole("button", { name: "Add tags" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove tags" })).toBeNull();
  });

  it("opens the project picker for the selection", () => {
    const { props } = renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Add to project…" }));

    expect(props.onAddToProject).toHaveBeenCalledTimes(1);
  });

  it("downloads the selection as one archive", () => {
    const { props } = renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Download" }));

    expect(props.onDownload).toHaveBeenCalledTimes(1);
  });

  it("opens the confirm dialog with one click instead of confirming inline", () => {
    const { props } = renderBar();
    const bar = within(screen.getByTestId("bulk-action-bar"));

    fireEvent.click(bar.getByRole("button", { name: "Delete…" }));

    // The bar has no second step of its own: the dialog it opens is the step.
    expect(props.onDelete).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("button", { name: "Delete permanently" })).toBeNull();
    expect(screen.queryByText(/Permanently delete/)).toBeNull();
  });

  it("clears the selection through the explicit control", () => {
    const { props } = renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    expect(props.onClear).toHaveBeenCalledTimes(1);
  });

  it("shows the busy label and disables every action while busy", () => {
    renderBar({ busy: { label: "Deleting", count: 2 } });

    expect(screen.getByText(/Deleting 2 items/)).toBeTruthy();
    for (const name of [
      "Move…",
      "Edit tags & details…",
      "Add to project…",
      "Download",
      "Delete…",
      "Select all 249",
      "Clear",
    ]) {
      expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("keeps mockup 02's grammar: a tri-state box, the count, and Delete at the end", () => {
    const { props } = renderBar({ count: 3, selectableCount: 249 });
    const toolbar = screen.getByRole("toolbar");

    // The select-all box is the tri-state control the mockup opens with: a
    // partial selection is `indeterminate`, not `checked`.
    const box = within(toolbar).getByRole("checkbox", { name: "Select all" }) as HTMLInputElement;
    expect(box.indeterminate).toBe(true);
    expect(box.checked).toBe(false);
    expect(within(toolbar).getByText("3 selected")).toBeTruthy();
    expect(within(toolbar).getByRole("button", { name: "Select all 249" })).toBeTruthy();

    // The one run separator sits after `Clear`, before the first verb - never
    // before `Delete…` as 3b shipped it.
    const children = Array.from(toolbar.children) as HTMLElement[];
    const clearIndex = children.findIndex(child => child.textContent === "Clear");
    expect(children[clearIndex + 1].className).toBe("divider");
    expect(children[clearIndex + 2].textContent).toBe("Move…");
    // The spacer pushes the destructive verb to the far end.
    const downloadIndex = children.findIndex(child => child.textContent === "Download");
    expect(children[downloadIndex + 1].className).toBe("grow");
    expect(children[downloadIndex + 2].textContent).toBe("Delete…");

    // Pressing the box toggles the loaded selection: some -> all, all -> none.
    fireEvent.click(box);
    expect(props.onSelectAll).toHaveBeenCalledTimes(1);
  });

  it("renders the select-all box checked, and clears when it is pressed again", () => {
    const { props } = renderBar({ count: 4, selectableCount: 4 });

    const box = screen.getByRole("checkbox", { name: "Select all" }) as HTMLInputElement;
    expect(box.checked).toBe(true);
    expect(box.indeterminate).toBe(false);

    fireEvent.click(box);
    expect(props.onClear).toHaveBeenCalledTimes(1);
  });

  it("keeps ONE tab stop and moves it with the arrow keys", () => {
    renderBar();
    const toolbar = screen.getByRole("toolbar");

    /** The labels of the controls currently holding the roving tab stop. */
    const stops = (): (string | null)[] =>
      Array.from(toolbar.querySelectorAll<HTMLElement>("[data-bar-action]"))
        .filter(control => control.tabIndex === 0)
        .map(control => control.getAttribute("aria-label") ?? control.textContent);

    // The tri-state box is the first stop; the verbs follow in grammar order.
    expect(stops()).toEqual(["Select all"]);

    fireEvent.keyDown(toolbar, { key: "ArrowRight" });
    expect(stops()).toEqual(["Select all 249"]);

    fireEvent.keyDown(toolbar, { key: "ArrowRight" });
    expect(stops()).toEqual(["Clear"]);

    fireEvent.keyDown(toolbar, { key: "End" });
    expect(stops()).toEqual(["Delete…"]);

    // End then one more step wraps back to the first stop, not off the end.
    fireEvent.keyDown(toolbar, { key: "ArrowRight" });
    expect(stops()).toEqual(["Select all"]);

    fireEvent.keyDown(toolbar, { key: "Home" });
    expect(screen.getByRole("checkbox", { name: "Select all" }).tabIndex).toBe(0);
  });

  it("lists one failure line per asset without offering a retry", () => {
    const failures: BatchFailure[] = [
      { id: "b2", code: "conflict", status: 409, error: "Storage path already exists: X" },
      { id: "c3", code: "error", status: 500, error: "Disk full" },
    ];
    const { props } = renderBar({
      count: 2,
      failures,
      failureLabels: [
        { id: "b2", label: "spool-holder.stl", message: "Storage path already exists: X" },
        { id: "c3", label: "engraved-sign.png", message: "Disk full" },
      ],
    });

    const list = screen.getByTestId("bulk-failures");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0].getAttribute("data-failed-id")).toBe("b2");
    expect(items[0].textContent).toBe("spool-holder.stl — Storage path already exists: X");
    expect(items[1].getAttribute("data-failed-id")).toBe("c3");
    expect(items[1].textContent).toBe("engraved-sign.png — Disk full");

    expect(
      screen.getByText("The successful items were applied; nothing was retried."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(props.onDismissFailures).toHaveBeenCalledTimes(1);
  });

  it("surfaces a whole-request error", () => {
    renderBar({ requestError: "Bulk delete failed." });
    expect(screen.getByRole("alert").textContent).toBe("Bulk delete failed.");
  });

  it("hides Delete from a role without the destroy capability", () => {
    renderBar({ canDelete: false });

    expect(screen.queryByRole("button", { name: "Delete…" })).toBeNull();
  });

  it("offers Remove from project only when the project-mode prop is passed", () => {
    const without = renderBar();
    expect(screen.queryByRole("button", { name: "Remove from project" })).toBeNull();
    without.unmount();

    const { props } = renderBar({ onRemoveFromProject: vi.fn() });
    const button = screen.getByRole("button", { name: "Remove from project" });
    // Unlinking a membership must never read as a delete.
    expect(screen.queryByRole("button", { name: "Delete…" })).toBeTruthy();
    expect(button.textContent).not.toMatch(/delete/i);

    fireEvent.click(button);
    expect(props.onRemoveFromProject).toHaveBeenCalledTimes(1);
  });

  it("styles Remove from project as a neutral action, never as danger", () => {
    renderBar({ onRemoveFromProject: vi.fn() });

    const button = screen.getByRole("button", { name: "Remove from project" });
    expect(button.className).not.toContain("btn-danger");
    // The destroy control keeps its own danger styling.
    expect(screen.getByRole("button", { name: "Delete…" }).className).toContain("btn-danger-ghost");
  });
});

describe("BulkActionBar role capability", () => {
  afterEach(cleanup);

  /** Tag/metadata and project actions are CONTRIBUTE routes. */
  const CONTRIBUTE_CONTROLS = ["Edit tags & details…", "Add to project…"];
  /** Moving and deleting are WRITE routes, so they need the narrower capability. */
  const DELETE_CONTROLS = ["Move…", "Delete…"];
  const READ_CONTROLS = ["Download", "Select all 249", "Clear"];

  it("offers every bulk write action to an editor", () => {
    renderBar({ canContribute: true, canDelete: true });

    for (const name of [...CONTRIBUTE_CONTROLS, ...DELETE_CONTROLS, ...READ_CONTROLS]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });

  // An editor (both capabilities) and a viewer (neither) pass with shared
  // controls, so neither proves the split; a contributor is the only role
  // where the two capabilities differ.
  it("keeps every contribute action and drops the move and delete actions for a contributor", () => {
    renderBar({ canContribute: true, canDelete: false });

    expect(screen.getByText("3 selected")).toBeTruthy();
    for (const name of CONTRIBUTE_CONTROLS) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    for (const name of DELETE_CONTROLS) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
    // Reads are never capability-gated.
    for (const name of READ_CONTROLS) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });

  it("keeps only the download, selection and clearing controls for a viewer", () => {
    renderBar({ canContribute: false, canDelete: false });

    expect(screen.getByText("3 selected")).toBeTruthy();
    for (const name of READ_CONTROLS) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    for (const name of [...CONTRIBUTE_CONTROLS, ...DELETE_CONTROLS]) {
      expect(screen.queryByRole("button", { name })).toBeNull();
    }
  });

  it("still reports what already happened, dismissible, to a viewer", () => {
    const { props } = renderBar({
      canContribute: false,
      canDelete: false,
      requestError: "Bulk delete failed.",
      failures: [{ id: "b2", code: "conflict", status: 409, error: "Storage path exists" }],
      failureLabels: [{ id: "b2", label: "spool-holder.stl", message: "Storage path exists" }],
    });

    expect(screen.getByRole("alert").textContent).toBe("Bulk delete failed.");
    expect(screen.getByTestId("bulk-failures").textContent).toContain("spool-holder.stl");

    // Both reporting blocks share the one dismiss callback.
    for (const button of screen.getAllByRole("button", { name: "Dismiss" })) {
      fireEvent.click(button);
    }
    expect(props.onDismissFailures).toHaveBeenCalledTimes(2);
  });
});
