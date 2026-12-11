// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import CuratorTunablesSection from "./CuratorTunablesSection";
import type { CuratorTunablesState } from "./useCuratorTunables";

const DEFAULTS = {
  placement_min_siblings: 3,
  placement_creator_corroboration: 2,
  proposal_dominance_threshold: 0.6,
  placement_maker_pdf_pages: 4,
};

const EVIDENCE: CuratorTunablesState["evidence"] = {
  placement_min_siblings: "How many distinct drops share a name before it is suggested.",
  placement_creator_corroboration: "How many rows must share a creator to count as a maker.",
  proposal_dominance_threshold: "The share of a folder's models one child must hold.",
  placement_maker_pdf_pages: "How many PDF pages are read looking for a maker line.",
};

function makeState(overrides: Partial<CuratorTunablesState> = {}): CuratorTunablesState {
  return {
    draft: { ...DEFAULTS },
    initial: { ...DEFAULTS },
    defaults: { ...DEFAULTS },
    evidence: { ...EVIDENCE },
    status: null,
    loading: false,
    saving: false,
    dirty: false,
    setField: vi.fn(),
    save: vi.fn(async () => {}),
    reset: vi.fn(),
    ...overrides,
  };
}

function renderSection(state: CuratorTunablesState = makeState()) {
  return render(<CuratorTunablesSection state={state} />);
}

afterEach(() => {
  cleanup();
});

describe("CuratorTunablesSection", () => {
  it("renders the four named thresholds", () => {
    renderSection();

    for (const label of [
      "Sibling floor",
      "Creator corroboration",
      "Dominance threshold",
      "Maker document pages",
    ]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
  });

  it("prints each field's default and evidence sentence beside it", () => {
    const { container } = renderSection();

    // The hint is the control's aria-describedby, so it is read with the input.
    expect(screen.getByLabelText("Sibling floor").getAttribute("aria-describedby")).toBeTruthy();
    const text = container.textContent ?? "";
    expect(text).toContain("Default: 3. How many distinct drops share a name before it is suggested.");
    expect(text).toContain("Default: 2. How many rows must share a creator to count as a maker.");
    expect(text).toContain("Default: 0.6. The share of a folder's models one child must hold.");
    expect(text).toContain("Default: 4. How many PDF pages are read looking for a maker line.");
  });

  it("reports a typed value to the hook, as a number", () => {
    const state = makeState();
    renderSection(state);

    fireEvent.change(screen.getByLabelText("Sibling floor"), { target: { value: "5" } });

    expect(state.setField).toHaveBeenCalledWith("placement_min_siblings", 5);
  });

  it("refuses to save while nothing has changed", () => {
    renderSection(makeState({ dirty: false }));

    const save = screen.getByRole("button", { name: "Save tunables" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(save.title).toBe("No changes to save");
  });

  it("saves a dirty draft", () => {
    const state = makeState({ dirty: true });
    renderSection(state);

    const save = screen.getByRole("button", { name: "Save tunables" }) as HTMLButtonElement;
    expect(save.disabled).toBe(false);
    fireEvent.click(save);

    expect(state.save).toHaveBeenCalledTimes(1);
  });

  it("resets a dirty draft", () => {
    const state = makeState({ dirty: true });
    renderSection(state);

    fireEvent.click(screen.getByRole("button", { name: "Reset" }));

    expect(state.reset).toHaveBeenCalledTimes(1);
  });

  it("locks the fields and the save control while loading or saving", () => {
    renderSection(makeState({ loading: true }));

    expect((screen.getByLabelText("Sibling floor") as HTMLInputElement).disabled).toBe(true);
    const save = screen.getByRole("button", { name: "Save tunables" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });

  it("states the save's answer", () => {
    renderSection(makeState({ status: "Curator tunables saved." }));

    expect(screen.getByText("Curator tunables saved.")).toBeTruthy();
  });
});
