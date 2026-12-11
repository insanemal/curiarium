// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import CuratorTunablesSection from "./CuratorTunablesSection";
import type { CuratorSignposts } from "../../lib/api/settings";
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

const SIGNPOSTS: CuratorSignposts = { words: ["Grimhollow"], anti_words: ["terrain"] };

const SIGNPOST_DEFAULTS: CuratorSignposts = {
  words: ["works", "forge", "studio"],
  anti_words: ["terrain", "part"],
};

function makeState(overrides: Partial<CuratorTunablesState> = {}): CuratorTunablesState {
  return {
    draft: { ...DEFAULTS },
    initial: { ...DEFAULTS },
    defaults: { ...DEFAULTS },
    evidence: { ...EVIDENCE },
    signposts: { words: [...SIGNPOSTS.words], anti_words: [...SIGNPOSTS.anti_words] },
    signpostDefaults: {
      words: [...SIGNPOST_DEFAULTS.words],
      anti_words: [...SIGNPOST_DEFAULTS.anti_words],
    },
    status: null,
    loading: false,
    saving: false,
    dirty: false,
    setField: vi.fn(),
    setSignposts: vi.fn(),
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

  it("renders the operator's own signpost words in their textareas", () => {
    renderSection();

    expect((screen.getByLabelText("Your signpost words") as HTMLTextAreaElement).value).toBe(
      "Grimhollow",
    );
    expect((screen.getByLabelText("Your anti-signpost words") as HTMLTextAreaElement).value).toBe(
      "terrain",
    );
  });

  it("reports typed signpost words as a trimmed line-per-word list", () => {
    const state = makeState({ signposts: { words: [], anti_words: [] } });
    renderSection(state);

    fireEvent.change(screen.getByLabelText("Your signpost words"), {
      target: { value: "Werkstatt\nStudio\n" },
    });

    expect(state.setSignposts).toHaveBeenCalledWith({
      words: ["Werkstatt", "Studio"],
      anti_words: [],
    });
  });

  it("lists the words the build ships as built in", () => {
    renderSection();

    const text = document.body.textContent ?? "";
    expect(text).toContain("Built in: 3 signpost words and 2 anti-signpost words.");
    expect(text).toContain("Signpost words: works, forge, studio");
    expect(text).toContain("Anti-signpost words: terrain, part");
  });

  it("locks the signpost textareas with the same gate as the numbers", () => {
    renderSection(makeState({ loading: true }));

    expect((screen.getByLabelText("Your signpost words") as HTMLTextAreaElement).disabled).toBe(
      true,
    );
    expect(
      (screen.getByLabelText("Your anti-signpost words") as HTMLTextAreaElement).disabled,
    ).toBe(true);
  });
});
