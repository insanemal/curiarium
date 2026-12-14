// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { VocabularyRow } from "../../lib/api/vocabulary";
import VocabularyBulkBar from "./VocabularyBulkBar";

function makeRow(overrides: Partial<VocabularyRow> = {}): VocabularyRow {
  const name = overrides.name ?? "Grimhollow Forge";
  return {
    id: 1,
    kind: "maker",
    name,
    canonical_name: name,
    aliases: [],
    status: "suggested",
    evidence: [],
    witness_rows: 1,
    rank_points: 0,
    maker: null,
    decided_by: null,
    decided_at: null,
    impact: { kind: "maker", name, rows: 1, moves: 2, bytes: 1024, computed_at: null, stale: false },
    // This suite never reads the signpost, but the wire shape requires one.
    signpost: {
      points: 0,
      ends_with: null,
      starts_with: null,
      part_words: [],
      operator_words: [],
      category: false,
    },
    ...overrides,
  };
}

type Props = React.ComponentProps<typeof VocabularyBulkBar>;

function renderBar(overrides: Partial<Props> = {}) {
  const handlers = {
    onConfirm: vi.fn(),
    onReject: vi.fn(),
    onUndo: vi.fn(),
    onClearSelection: vi.fn(),
  };
  const props: Props = {
    canContribute: true,
    selected: [makeRow()],
    actionsLocked: false,
    lastBatch: "batch-1",
    selectionCount: "1 name selected",
    ...handlers,
    ...overrides,
  };
  const view = render(<VocabularyBulkBar {...props} />);
  return { ...view, ...handlers };
}

afterEach(() => {
  cleanup();
});

describe("VocabularyBulkBar", () => {
  it("renders nothing with no selection and nothing to undo", () => {
    const { container } = renderBar({
      selected: [],
      lastBatch: null,
      selectionCount: "0 names selected",
    });

    expect(container.innerHTML).toBe("");
  });

  it("keeps the undo door reachable after the decided rows left the filter", () => {
    renderBar({ selected: [], selectionCount: "0 names selected" });

    const confirm = screen.getByRole("button", { name: "Confirm selected (0)" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(confirm.title).toBe("Select at least one name");
    expect(
      (screen.getByRole("button", { name: "Undo last batch" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("renders nothing for a viewer, even with a selection", () => {
    const { container } = renderBar({ canContribute: false });

    expect(container.innerHTML).toBe("");
  });

  it("offers confirm, reject, undo and clear", () => {
    renderBar();

    const group = screen.getByRole("group", { name: "Vocabulary actions" });
    const labels = within(group)
      .getAllByRole("button")
      .map(button => button.textContent);
    expect(labels).toEqual([
      "Confirm selected (1)",
      "Reject selected (1)",
      "Undo last batch",
      "Clear selection",
    ]);
  });

  it("hands each door to its handler", () => {
    const bar = renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Confirm selected (1)" }));
    expect(bar.onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Reject selected (1)" }));
    expect(bar.onReject).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Undo last batch" }));
    expect(bar.onUndo).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(bar.onClearSelection).toHaveBeenCalledTimes(1);
  });

  it("locks every decision while one is in flight", () => {
    renderBar({ actionsLocked: true });

    expect(
      (screen.getByRole("button", { name: "Confirm selected (1)" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Undo last batch" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    // Clearing is a reading, not a decision, so it stays live.
    expect(
      (screen.getByRole("button", { name: "Clear selection" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("says why undo cannot act before a decision exists", () => {
    renderBar({ lastBatch: null });

    const undo = screen.getByRole("button", { name: "Undo last batch" }) as HTMLButtonElement;
    expect(undo.disabled).toBe(true);
    expect(undo.title).toBe("No decision to undo yet");
  });

  it("speaks the selection and its totals", () => {
    renderBar({
      selected: [
        makeRow({ id: 1, impact: { kind: "maker", name: "a", rows: 1, moves: 2, bytes: 1024, computed_at: null, stale: false } }),
        makeRow({ id: 2, impact: { kind: "maker", name: "b", rows: 2, moves: 3, bytes: 2048, computed_at: null, stale: false } }),
      ],
      selectionCount: "2 names selected",
    });

    const live = document.querySelector(".review-selection");
    expect(live?.getAttribute("aria-live")).toBe("polite");
    expect(live?.textContent).toContain("2 names selected");
    expect(live?.textContent).toContain("5 moves");
    expect(live?.textContent).toContain("3.0 KB");
  });
});
