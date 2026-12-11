// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { VocabularyList, VocabularyRow } from "../../lib/api/vocabulary";
import VocabularyReviewView from "./VocabularyReviewView";
import type { VocabularyState } from "./useVocabulary";

function makeRow(overrides: Partial<VocabularyRow> = {}): VocabularyRow {
  const name = overrides.name ?? "Grimhollow Forge";
  return {
    id: 1,
    kind: "maker",
    name,
    canonical_name: name,
    aliases: [],
    status: "suggested",
    evidence: [{ kind: "folder", where: "Models/Forge", detail: "" }],
    witness_rows: 2,
    maker: null,
    decided_by: null,
    decided_at: null,
    impact: { kind: "maker", name, rows: 2, moves: 3, bytes: 2048 },
    ...overrides,
  };
}

const MAKERS = [
  makeRow({ id: 1, name: "Grimhollow Forge" }),
  makeRow({ id: 2, name: "Quiet Name", impact: { kind: "maker", name: "Quiet Name", rows: 0, moves: 0, bytes: 0 } }),
];

const LIST: VocabularyList = {
  revision: "r1",
  makers: MAKERS,
  systems: [
    makeRow({
      id: 3,
      kind: "system",
      name: "Forge MK2",
      evidence: [{ kind: "document", where: "readme.txt", detail: "" }],
    }),
  ],
  counts: { suggested: 3, confirmed: 0, rejected: 0 },
};

function makeState(overrides: Partial<VocabularyState> = {}): VocabularyState {
  return {
    list: LIST,
    loading: false,
    refreshing: false,
    error: null,
    actionError: null,
    busy: false,
    lastBatch: null,
    undoResult: null,
    lastRefreshedAt: null,
    refresh: vi.fn(async () => {}),
    decide: vi.fn(async () => true),
    undo: vi.fn(async () => true),
    ...overrides,
  };
}

function renderView(state: VocabularyState = makeState(), canContribute = true) {
  return render(<VocabularyReviewView state={state} canContribute={canContribute} />);
}

function row(name: string): HTMLElement {
  const node = screen.getByText(name).closest("tr");
  if (!node) throw new Error(`no row for ${name}`);
  return node;
}

afterEach(() => {
  cleanup();
});

describe("VocabularyReviewView", () => {
  it("heads the queue with the suggested count", () => {
    const { container } = renderView();

    expect(screen.getByRole("region", { name: "Makers & Systems" })).toBeTruthy();
    expect(container.querySelector(".review-queue-count")?.textContent).toBe("3 awaiting");
  });

  it("orders rows by the impact a decision would have, not alphabetically", () => {
    renderView();

    const names = Array.from(document.querySelectorAll("[data-vocabulary-row] .n")).map(
      node => node.textContent,
    );
    expect(names).toEqual(["Grimhollow Forge", "Quiet Name"]);
  });

  it("shows the evidence and impact sentences on each row", () => {
    renderView();

    const forge = row("Grimhollow Forge");
    expect(within(forge).getByText("a folder name: Models/Forge")).toBeTruthy();
    expect(
      within(forge).getByText(
        "Confirming Grimhollow Forge would propose 2 rows and move 3 (2.0 KB).",
      ),
    ).toBeTruthy();
    expect(within(forge).getByText("suggested")).toBeTruthy();
  });

  it("confirms one row through the same decision door", () => {
    const state = makeState();
    renderView(state);

    fireEvent.click(within(row("Grimhollow Forge")).getByRole("button", { name: "Confirm" }));

    expect(state.decide).toHaveBeenCalledWith({
      action: "confirm",
      kind: "maker",
      ids: [1],
    });
  });

  it("renames through the inline form", () => {
    const state = makeState();
    renderView(state);

    fireEvent.click(within(row("Grimhollow Forge")).getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("Canonical name"), {
      target: { value: "Grimhollow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save rename" }));

    expect(state.decide).toHaveBeenCalledWith({
      action: "rename",
      kind: "maker",
      id: 1,
      canonical_name: "Grimhollow",
    });
  });

  it("splits a name into the comma-separated parts", () => {
    const state = makeState();
    renderView(state);

    fireEvent.click(within(row("Grimhollow Forge")).getByRole("button", { name: "Split" }));
    fireEvent.change(screen.getByLabelText("Names, comma separated"), {
      target: { value: "Grimhollow, Forge" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save split" }));

    expect(state.decide).toHaveBeenCalledWith({
      action: "split",
      kind: "maker",
      id: 1,
      names: ["Grimhollow", "Forge"],
    });
  });

  it("adds a name the engine never proposed", () => {
    const state = makeState();
    renderView(state);

    fireEvent.click(screen.getByRole("button", { name: "Add a name" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Grimhollow Forge MK3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add name" }));

    expect(state.decide).toHaveBeenCalledWith({
      action: "add",
      kind: "maker",
      canonical_name: "Grimhollow Forge MK3",
      aliases: [],
    });
  });

  it("switches to the systems kind", () => {
    renderView();

    fireEvent.click(screen.getByRole("radio", { name: "Systems" }));

    expect(screen.getByText("Forge MK2")).toBeTruthy();
    expect(screen.queryByText("Grimhollow Forge")).toBeNull();
  });

  it("gives a viewer no decision controls", () => {
    renderView(makeState(), false);

    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Vocabulary actions" })).toBeNull();
    // The names, their evidence and their impact are still read.
    expect(screen.getByText("Grimhollow Forge")).toBeTruthy();
  });

  it("says a failed decision out loud without blaming the rows", () => {
    renderView(makeState({ actionError: "The batch was refused." }));

    expect(screen.getByRole("alert").textContent).toContain("The batch was refused.");
    expect(screen.getByText("Grimhollow Forge")).toBeTruthy();
  });
});
