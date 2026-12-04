// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";

import ConfirmDialog from "./ConfirmDialog";

function renderDialog(overrides: Partial<ComponentProps<typeof ConfirmDialog>> = {}) {
  const props = {
    title: "Delete 3 assets?",
    onConfirm: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
  const utils = render(<ConfirmDialog {...props} />);
  return { ...utils, props };
}

describe("ConfirmDialog", () => {
  afterEach(cleanup);

  it("renders a modal dialog titled by its heading, plus the body", () => {
    renderDialog({ body: "This cannot be undone." });

    const dialog = screen.getByRole("dialog", { name: "Delete 3 assets?" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByText("This cannot be undone.")).toBeTruthy();
  });

  it("calls onConfirm from the confirm button and honours a custom label", () => {
    const { props } = renderDialog({ confirmLabel: "Delete" });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    expect(props.onConfirm).toHaveBeenCalledTimes(1);
  });

  it("calls onCancel from the cancel button", () => {
    const { props } = renderDialog();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it("calls onCancel when Escape is pressed", () => {
    const { props } = renderDialog();
    const dialog = screen.getByRole("dialog");

    const event = createEvent.keyDown(dialog, { key: "Escape" });
    fireEvent(dialog, event);

    // The consumption signal the document-bubble surfaces below read.
    expect(event.defaultPrevented).toBe(true);
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it("disables both buttons and ignores Escape and confirm clicks while busy", () => {
    const { props } = renderDialog({ busy: true });

    const buttons = screen.getAllByRole("button") as HTMLButtonElement[];
    expect(buttons).toHaveLength(2);
    for (const button of buttons) expect(button.disabled).toBe(true);

    fireEvent.click(buttons[1]);
    const dialog = screen.getByRole("dialog");
    const event = createEvent.keyDown(dialog, { key: "Escape" });
    fireEvent(dialog, event);

    // Consumed but not acted on: the dialog still owns Escape while busy.
    expect(event.defaultPrevented).toBe(true);
    expect(props.onConfirm).not.toHaveBeenCalled();
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it("styles the confirm button red only when danger is set", () => {
    const { unmount } = renderDialog({ danger: true });
    expect(screen.getByRole("button", { name: "Confirm" }).className).toContain("bg-danger-solid");
    unmount();

    renderDialog();
    expect(screen.getByRole("button", { name: "Confirm" }).className).not.toContain("bg-danger-solid");
  });

  // The trash queue's empty confirmation carries more than one paragraph, so a
  // node body must render as-is: wrapping it in a `<p>` would nest paragraphs.
  it("renders a node body unwrapped", () => {
    const { container } = renderDialog({
      body: (
        <>
          <p>Trash holds 12 deleted files.</p>
          <p>Emptying it cannot be undone.</p>
        </>
      ),
    });

    expect(screen.getByText("Trash holds 12 deleted files.")).toBeTruthy();
    expect(screen.getByText("Emptying it cannot be undone.")).toBeTruthy();
    expect(container.querySelectorAll("p p")).toHaveLength(0);
    expect(container.querySelectorAll("p")).toHaveLength(2);
  });

  it("disables only the confirm button when confirming is refused, and focuses Cancel", () => {
    renderDialog({ confirmDisabled: true });

    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    const confirmButton = screen.getByRole("button", { name: "Confirm" }) as HTMLButtonElement;

    expect(confirmButton.disabled).toBe(true);
    expect((cancelButton as HTMLButtonElement).disabled).toBe(false);
    // Focus stays inside the dialog: a disabled confirm button cannot hold it.
    expect(document.activeElement).toBe(cancelButton);
  });

  // 6.7: a destructive confirmation opens on the SAFE button. Before phase 2c it
  // opened on Confirm, so a single stray Enter could destroy something the
  // operator had not finished reading.
  it("opens a danger confirmation on Cancel, the safe button", () => {
    const { props } = renderDialog({ danger: true });

    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);

    fireEvent.keyDown(cancel, { key: "Enter" });
    expect(props.onConfirm).not.toHaveBeenCalled();

    // A non-destructive confirmation keeps the confirm button as its landing.
    cleanup();
    renderDialog();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Confirm" }));
  });

  it("renders a busy label while working and ignores a confirm click", () => {
    const { props } = renderDialog({ busy: true, busyLabel: "Emptying\u2026" });

    const working = screen.getByRole("button", { name: "Emptying\u2026" });
    expect(screen.queryByRole("button", { name: "Working..." })).toBeNull();

    fireEvent.click(working);
    expect(props.onConfirm).not.toHaveBeenCalled();
  });

  // AC-9a: the dialog is an `aria-modal` surface, so Tab cycles inside it
  // exactly as the drawer's does, and it has to work in both directions.
  it("wraps Tab from the last control to the first and Shift+Tab back", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const confirm = screen.getByRole("button", { name: "Confirm" });

    confirm.focus();
    const forward = createEvent.keyDown(dialog, { key: "Tab" });
    fireEvent(dialog, forward);

    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(cancel);

    const back = createEvent.keyDown(dialog, { key: "Tab", shiftKey: true });
    fireEvent(dialog, back);

    expect(back.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(confirm);
  });

  // A dialog opened on top of another surface owns Tab while it is up: it
  // preventDefaults first, and `wrapTab` returns on `defaultPrevented` so the
  // outer trap does not also wrap.
  it("does not wrap Tab when a nested surface already claimed it", () => {
    renderDialog();
    const dialog = screen.getByRole("dialog");
    const cancel = screen.getByRole("button", { name: "Cancel" });
    const confirm = screen.getByRole("button", { name: "Confirm" });

    confirm.focus();
    const event = createEvent.keyDown(dialog, { key: "Tab" });
    event.preventDefault();
    fireEvent(dialog, event);

    expect(event.defaultPrevented).toBe(true);
    // Focus stayed where the nested surface put it, not on the wrap target.
    expect(document.activeElement).toBe(confirm);
    expect(document.activeElement).not.toBe(cancel);
  });
});
