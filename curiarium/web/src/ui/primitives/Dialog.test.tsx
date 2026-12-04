// @vitest-environment jsdom
/**
 * The dialog primitive: the scrim, the card, Escape and Tab.
 *
 * These are component-level claims about the surface every modal in the app now
 * sits in. Each caller keeps its own contract test for its own subject (the
 * heading, the consequences, the buttons); this file is only the shell.
 */
import type { MutableRefObject } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import Dialog from "./Dialog";

afterEach(cleanup);

function Harness(props: Partial<Parameters<typeof Dialog>[0]> = {}) {
  return (
    <Dialog
      labelledBy="t"
      head={<h2 id="t">Delete 3 files?</h2>}
      foot={
        <>
          <button type="button">Keep files</button>
          <button type="button">Delete</button>
        </>
      }
      onClose={() => {}}
      {...props}
    >
      <p>Consequence</p>
    </Dialog>
  );
}

describe("Dialog markup", () => {
  it("is a scrim and one card, named by the caller's heading", () => {
    const { container } = render(<Harness />);

    const scrim = container.querySelector(".scrim") as HTMLElement;
    expect(scrim).not.toBeNull();
    // A click on the backdrop lands on the nearest focusable ancestor, which
    // has to be a node the key handler can hear.
    expect(scrim.getAttribute("tabindex")).toBe("-1");

    const card = screen.getByRole("dialog", { name: "Delete 3 files?" });
    expect(card.className).toBe("dialog dialog-m");
    expect(card.getAttribute("aria-modal")).toBe("true");
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    // Every modal in this app is a dialog, never an alert dialog.
    expect(document.querySelectorAll('[role="alertdialog"]')).toHaveLength(0);
    expect(card.parentElement).toBe(scrim);
  });

  it("renders the head, the body and the foot in that order", () => {
    const { container } = render(<Harness />);

    const head = container.querySelector(".dialog-head") as HTMLElement;
    const body = container.querySelector(".dialog-body") as HTMLElement;
    const foot = container.querySelector(".dialog-foot") as HTMLElement;
    expect(head.textContent).toBe("Delete 3 files?");
    expect(body.textContent).toBe("Consequence");
    expect(Array.from(foot.querySelectorAll("button")).map(b => b.textContent)).toEqual([
      "Keep files",
      "Delete",
    ]);
    expect(head.compareDocumentPosition(body)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(body.compareDocumentPosition(foot)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("takes one of three widths and omits a slot the caller does not pass", () => {
    const { container, rerender } = render(<Harness size="l" />);
    expect(screen.getByRole("dialog").className).toBe("dialog dialog-l");

    rerender(
      <Dialog labelledBy="t" size="s" onClose={() => {}} bodyClassName="p-0">
        <p>Body only</p>
      </Dialog>,
    );
    expect(screen.getByRole("dialog").className).toBe("dialog dialog-s");
    expect(container.querySelector(".dialog-head")).toBeNull();
    expect(container.querySelector(".dialog-foot")).toBeNull();
    expect(container.querySelector(".dialog-body")?.className).toBe("dialog-body p-0");
  });

  it("hands its root to a caller that needs a focus home", () => {
    // A plain ref object, so the assertion does not depend on when React
    // attaches refs relative to the sibling it would have to re-render.
    const ref: MutableRefObject<HTMLDivElement | null> = { current: null };
    render(
      <Dialog labelledBy="t" onClose={() => {}} rootRef={ref}>
        <p>Body</p>
      </Dialog>,
    );

    expect(ref.current).toBe(screen.getByRole("dialog"));
    expect(ref.current?.className).toBe("dialog dialog-m");
  });
});

describe("Dialog keyboard", () => {
  it("closes on Escape and keeps the key from the surfaces behind it", () => {
    const onClose = vi.fn();
    const documentKeyDown = vi.fn();
    render(<Harness onClose={onClose} />);

    document.addEventListener("keydown", documentKeyDown);
    try {
      expect(fireEvent.keyDown(screen.getByRole("button", { name: "Delete" }), { key: "Escape" })).toBe(
        false,
      );
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }

    expect(onClose).toHaveBeenCalledTimes(1);
    // preventDefault + stopPropagation: the drawer, the landing and the shell
    // all listen for Escape further out, and one press may close ONE surface.
    expect(documentKeyDown).not.toHaveBeenCalled();
  });

  it("consumes Escape while busy and closes nothing", () => {
    const onClose = vi.fn();
    const documentKeyDown = vi.fn();
    render(<Harness onClose={onClose} busy />);

    document.addEventListener("keydown", documentKeyDown);
    try {
      expect(fireEvent.keyDown(screen.getByRole("button", { name: "Delete" }), { key: "Escape" })).toBe(
        false,
      );
    } finally {
      document.removeEventListener("keydown", documentKeyDown);
    }

    // An in-flight request must not be abandoned from under itself, and the key
    // must not fall through to the page behind the dialog either.
    expect(onClose).not.toHaveBeenCalled();
    expect(documentKeyDown).not.toHaveBeenCalled();
  });

  it("wraps Tab from the last member to the first, and back from the first", () => {
    render(<Harness />);

    const first = screen.getByRole("button", { name: "Keep files" });
    const last = screen.getByRole("button", { name: "Delete" });

    last.focus();
    expect(fireEvent.keyDown(last, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(first);

    expect(fireEvent.keyDown(first, { key: "Tab", shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(last);
  });

  it("cycles whatever selector the caller gives it", () => {
    // A dialog whose Ring is narrower than the drawer's: the second button is
    // not in it, so Tab from the first wraps straight back to the first.
    render(
      <Dialog
        labelledBy="t"
        tabbableSelector='button:not([tabindex="-1"])'
        onClose={() => {}}
      >
        <button type="button">Only</button>
        <span role="option" tabIndex={-1}>
          row
        </span>
      </Dialog>,
    );

    const only = screen.getByRole("button", { name: "Only" });
    only.focus();
    expect(fireEvent.keyDown(only, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(only);
  });

  it("re-homes Tab from unlisted focus only when the caller opts in", () => {
    function Fixture({ wrapFromUnlistedFocus }: { wrapFromUnlistedFocus: boolean }) {
      return (
        <Dialog
          labelledBy="t"
          tabbableSelector='button:not([tabindex="-1"])'
          wrapFromUnlistedFocus={wrapFromUnlistedFocus}
          rootRef={undefined}
          onClose={() => {}}
        >
          <p tabIndex={-1} data-testid="home">
            progress
          </p>
          <button type="button">Continue</button>
        </Dialog>
      );
    }

    const { rerender } = render(<Fixture wrapFromUnlistedFocus={false} />);
    const home = screen.getByTestId("home");
    home.focus();
    // The historic behaviour: a focused element that is not in the ring anchors
    // nothing, so a browser is left to move the focus itself.
    expect(fireEvent.keyDown(home, { key: "Tab" })).toBe(true);

    rerender(<Fixture wrapFromUnlistedFocus />);
    expect(fireEvent.keyDown(home, { key: "Tab" })).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Continue" }));
  });
});

describe("Dialog scrim", () => {
  it("does not close on a scrim click unless the caller asks it to", () => {
    const onClose = vi.fn();
    const { container } = render(<Harness onClose={onClose} />);

    fireEvent.click(container.querySelector(".scrim") as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("closes on the scrim itself and never on a click inside the card", () => {
    const onClose = vi.fn();
    const { container } = render(<Harness closeOnScrim onClose={onClose} />);

    fireEvent.click(screen.getByRole("dialog"));
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(container.querySelector(".scrim") as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
