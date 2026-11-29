// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";

import Settings from "./Settings";
import type { AppSettings } from "../../lib/settings";
import type { Section } from "./types";

/**
 * The draft guard.
 *
 * `Settings` is controlled by the URL, so the honest way to simulate a move the
 * SCREEN did not initiate (the rail, Back/Forward) is to rerender with a
 * different `section` prop. The screen's own moves go through `onSectionChange`,
 * which this spy records and this harness does not honour on its own: a test
 * that expects a move must make it, and a test that expects no move sees none.
 */
const settings: AppSettings = {
  slicer: { enabled: false, selected: "orca" },
  engraving: { enabled: false, selected: "lightburn" },
  theme: { selected: "system" },
  makerworld: { cookie: "" },
  thingiverse: { cookie: "" },
  imports: { rememberCookies: false },
  network: { publicUrl: "" },
  previews: { mode: "automatic" },
};

function view(
  section: string | null,
  onSectionChange: (next: Section | null) => void,
  role: "editor" | "viewer" = "editor",
) {
  return (
    <Settings
      settings={settings}
      onChange={() => {}}
      role={role}
      section={section}
      onSectionChange={onSectionChange}
    />
  );
}

/** The reverse-proxy field, as the caret would find it. The label above it is
 *  not associated with the input (`NetworkSection` is outside this slice's touch
 *  set), so the placeholder is the stable handle. */
function urlInput(): HTMLInputElement {
  return screen.getByPlaceholderText("https://curiarium.local") as HTMLInputElement;
}

/** Render at the network section with a typed, unsaved URL. */
function renderTypedUrl(onSectionChange: (next: Section | null) => void) {
  const utils = render(view("network", onSectionChange));
  fireEvent.change(urlInput(), { target: { value: "https://example.test" } });
  return utils;
}

afterEach(() => {
  cleanup();
});

describe("Settings draft guard", () => {
  // AC-8: leaving a section with a draft asks first, and Escape means "stay".
  it("asks before Back discards a typed URL; Escape keeps the section and refocuses the input", () => {
    const onSectionChange = vi.fn();
    renderTypedUrl(onSectionChange);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    const dialog = screen.getByRole("dialog", { name: "Discard unsaved changes?" });
    expect(onSectionChange).not.toHaveBeenCalled();

    const event = createEvent.keyDown(dialog, { key: "Escape" });
    fireEvent(dialog, event);

    // The dialog claims Escape itself, so no document-level handler acts twice.
    expect(event.defaultPrevented).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onSectionChange).not.toHaveBeenCalled();
    expect(urlInput()).toBeTruthy();
    // Staying puts the caret back on the draft, not on the Back button.
    expect(document.activeElement).toBe(urlInput());
  });

  // AC-9b: Discard throws the typing away, moves, and a return shows the saved
  // value rather than the abandoned draft.
  it("confirming Discard moves to the index and reseeds the draft", () => {
    const onSectionChange = vi.fn();
    const { rerender } = renderTypedUrl(onSectionChange);

    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));

    expect(onSectionChange).toHaveBeenCalledTimes(1);
    expect(onSectionChange).toHaveBeenCalledWith(null);

    rerender(view(null, onSectionChange));
    expect(screen.getByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();

    rerender(view("network", onSectionChange));
    expect(urlInput().value).toBe("");
  });

  // AC-10: a move the screen did not initiate keeps the draft and reports it.
  it("a draft survives a section change the screen did not initiate and the index reports it", () => {
    const onSectionChange = vi.fn();
    const { rerender } = renderTypedUrl(onSectionChange);

    // The rail moved us. Nothing was asked, so nothing may be discarded.
    rerender(view(null, onSectionChange));

    const notice = screen.getByRole("status");
    expect(notice.textContent).toContain("Unsaved changes are kept.");

    fireEvent.click(within(notice).getByRole("button", { name: "Resume" }));
    expect(onSectionChange).toHaveBeenCalledWith("network");

    rerender(view("network", onSectionChange));
    expect(urlInput().value).toBe("https://example.test");
  });

  it("clears a kept draft from the index", () => {
    const onSectionChange = vi.fn();
    const { rerender } = renderTypedUrl(onSectionChange);

    rerender(view(null, onSectionChange));
    fireEvent.click(
      within(screen.getByRole("status")).getByRole("button", { name: "Discard" }),
    );

    // Discarding from the index does not move: the index is where you already are.
    expect(onSectionChange).not.toHaveBeenCalled();

    rerender(view("network", onSectionChange));
    expect(urlInput().value).toBe("");
  });

  it("leaves a clean section without a dialog", () => {
    const onSectionChange = vi.fn();
    render(view("network", onSectionChange));

    fireEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onSectionChange).toHaveBeenCalledTimes(1);
    expect(onSectionChange).toHaveBeenCalledWith(null);
  });
});
