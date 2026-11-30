// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import StorageSection from "./StorageSection";
import type { StorageSettingsState } from "./useStorageSettings";

// The cards are separate subjects with their own suites; this file proves the
// section composes them and that the storage card itself is configuration only.
vi.mock("./useStorageCapabilities", () => ({
  useStorageCapabilities: () => ({ capabilities: null, loading: false, error: null, refresh: vi.fn(async () => {}) }),
}));
vi.mock("./StorageCapabilitiesCard", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", { "data-testid": "capabilities-card" }) };
});
vi.mock("./SnapshotCard", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", { "data-testid": "snapshot-card" }) };
});
// The thumbnail fill's door has its own suite; this file proves the section
// composes it behind the section's own role threshold.
vi.mock("../review/RegenerateThumbsAction", async () => {
  const react = await import("react");
  return { default: () => react.createElement("div", { "data-testid": "thumbs-action" }) };
});

function makeStorage(overrides: Partial<StorageSettingsState> = {}): StorageSettingsState {
  return {
    template: "{folder}/{model}/{filename}",
    initial: "{folder}/{model}/{filename}",
    tokens: ["folder", "model", "filename"],
    sample: "Props/Clip/Clip.stl",
    status: null,
    loading: false,
    saving: false,
    canManage: false,
    setTemplate: vi.fn(),
    setStatus: vi.fn(),
    save: vi.fn(async () => {}),
    ...overrides,
  };
}

function renderSection(storage: StorageSettingsState = makeStorage()) {
  return render(<StorageSection storage={storage} onBack={() => {}} />);
}

afterEach(() => {
  cleanup();
});

describe("StorageSection", () => {
  it("renders the path template and the example path", () => {
    renderSection();

    const input = screen.getByDisplayValue("{folder}/{model}/{filename}") as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(screen.getByRole("button", { name: "Save storage structure" })).toBeTruthy();
    // The example is the draft template with the preview tokens filled in, never
    // the server's sample: the operator must see what the typed template does.
    expect(screen.getByText("Props/Workshop/Cable clip/Cable clip.3mf")).toBeTruthy();
  });

  // The trash card left Settings for REVIEW -> Trash (ADR 0011 decisions 9/15/16):
  // emptying the trash is work on the library, not configuration. The section
  // must prove both halves - the configuration cards still compose, and no
  // trash surface survives here, not even a disabled one.
  it("renders the capabilities and snapshot cards and no trash surface", () => {
    const { container } = renderSection();
    const text = container.textContent ?? "";

    expect(screen.getByTestId("capabilities-card")).toBeTruthy();
    expect(screen.getByTestId("snapshot-card")).toBeTruthy();

    expect(screen.queryByTestId("trash-card")).toBeNull();
    expect(screen.queryByRole("button", { name: /Empty trash/ })).toBeNull();
    expect(text).not.toContain("The trash is empty");
    expect(text).not.toContain("Empty trash");
  });

  // The storage scan is work on the library, not configuration: it lives in
  // REVIEW -> Missing files now (ADR 0011 decision 15). Nothing of it may
  // survive here, not even as a disabled control.
  it("renders no rescan surface at all", () => {
    const { container } = renderSection();
    const text = container.textContent ?? "";

    expect(screen.queryByRole("button", { name: /Rescan storage folder/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Scanning\.\.\./ })).toBeNull();
    expect(text).not.toContain("Rescan storage folder");
    expect(text).not.toContain("Scanning...");
    expect(text).not.toContain("Last scan:");
    expect(text).not.toContain("files failed");
    expect(text).not.toContain("Files added from outside Curiarium");
  });

  it("offers no control to reorganize existing files", () => {
    const { container } = renderSection();

    expect(screen.queryByText(/reorganize existing|apply to existing/i)).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/reorganize existing|apply to existing/i);
    expect(container.querySelector('input[type="checkbox"]')).toBeNull();
  });

  // The thumbnail fill is derived-data maintenance rather than library work, so
  // it lives here (ADR 0011 decisions 9/15/16 keep the scan and the trash in
  // REVIEW). The card is the section's own composition: the door plus its words.
  it("composes the thumbnail card for an admin, with the door inside it", () => {
    const { container } = renderSection(makeStorage({ canManage: true }));
    const text = container.textContent ?? "";

    expect(screen.getByTestId("thumbs-action")).toBeTruthy();
    expect(text).toContain("Thumbnails");
    expect(text).toContain("A thumbnail that already exists is never touched.");
    expect(container.querySelector('[data-thumbs-card="true"]')).not.toBeNull();
  });

  it("renders no thumbnail card for a non-admin, not even its words", () => {
    // Catches a card gated on the wrong role: a viewer must get no door AND no
    // wrapper, so the section never shifts its layout for a role that cannot use
    // it.
    const { container } = renderSection(makeStorage({ canManage: false }));
    const text = container.textContent ?? "";

    expect(screen.queryByTestId("thumbs-action")).toBeNull();
    expect(container.querySelector('[data-thumbs-card="true"]')).toBeNull();
    expect(text).not.toContain("Thumbnails");
  });
});
