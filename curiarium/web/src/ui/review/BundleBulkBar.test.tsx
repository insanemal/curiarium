// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import BundleBulkBar from "./BundleBulkBar";

function makeRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return {
    key: "Moai",
    rel_path: "import/Moai",
    title: "Moai",
    name_suggestion: "Moai statue",
    creator: null,
    licence: null,
    licence_url: null,
    source_url: null,
    detector: "engine:one-project",
    confidence: "high",
    metadata_shape: "one-project",
    description_excerpt: null,
    model_count: 3,
    image_count: 1,
    text_count: 0,
    other_count: 0,
    archive_count: 0,
    cover: { asset_id: null, rel_path: null, reason: "none", url: null, thumb_url: null },
    images: [],
    status: "ready",
    blocked_reason: null,
    groups: [],
    archive: null,
    dismissed: false,
    existing_project_id: null,
    existing_project_name: null,
    assets_total: 4,
    matches: [],
    ...overrides,
  };
}

type Props = React.ComponentProps<typeof BundleBulkBar>;

function renderBar(overrides: Partial<Props> = {}) {
  const handlers = {
    onClearSelection: vi.fn(),
    onExtract: vi.fn(),
    onEnrich: vi.fn(),
    onDismiss: vi.fn(),
  };
  const props: Props = {
    canContribute: true,
    selected: [makeRow()],
    extractableCount: 0,
    enrichableCount: 0,
    enrichNoneLine: null,
    actionsLocked: false,
    selectionCount: "1 bundle selected",
    ...handlers,
    ...overrides,
  };
  const view = render(<BundleBulkBar {...props} />);
  return { ...view, ...handlers };
}

function actions(): HTMLElement {
  return screen.getByRole("group", { name: "Bundle actions" });
}

afterEach(() => {
  cleanup();
});

describe("BundleBulkBar presence", () => {
  it("renders nothing at all with no selection", () => {
    const { container } = renderBar({ selected: [], selectionCount: "No bundles selected" });

    expect(container.innerHTML).toBe("");
    expect(screen.queryByRole("group", { name: "Bundle actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: /\(0\)/ })).toBeNull();
  });

  it("renders nothing for a viewer, even with a selection", () => {
    const { container } = renderBar({ canContribute: false });

    expect(container.innerHTML).toBe("");
  });

  it("renders the selection bar once a row is selected", () => {
    renderBar();

    expect(actions()).toBeTruthy();
  });
});

describe("BundleBulkBar actions", () => {
  it("offers the four bulk doors and the live count, none of them a create", () => {
    renderBar({ selected: [makeRow()], extractableCount: 1, enrichableCount: 1 });

    const group = actions();
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map(button => button.textContent)).toEqual([
      "Extract selected archives (1)",
      "Enrich selected (1)",
      "Dismiss selected (1)",
      "Clear selection",
    ]);
    // No door here creates a project, and no name mentions creating one.
    for (const button of buttons) expect(button.textContent).not.toMatch(/create/i);
    expect(within(group).getByText("1 bundle selected").getAttribute("aria-live")).toBe(
      "polite",
    );
  });

  it("counts the selection it would send, in the rows' own words", () => {
    const bar = renderBar({
      selected: [makeRow()],
      extractableCount: 0,
      enrichableCount: 1,
      selectionCount: "1 bundle selected",
    });

    expect(screen.getByText("1 bundle selected")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Enrich selected (1)" }));
    expect(bar.onEnrich).toHaveBeenCalledTimes(1);
  });

  it("says why the extract door cannot act when nothing selected is an archive", () => {
    renderBar({ selected: [makeRow()], extractableCount: 0 });

    const extract = screen.getByRole("button", {
      name: "Extract selected archives (0)",
    }) as HTMLButtonElement;
    expect(extract.disabled).toBe(true);
    expect(extract.title).toBe("None of the selected rows is an archive");
  });

  it("shuts every door while a write owns the queue", () => {
    renderBar({
      selected: [makeRow()],
      extractableCount: 1,
      enrichableCount: 1,
      actionsLocked: true,
    });

    for (const button of within(actions()).getAllByRole("button")) {
      // Clearing the selection is a reading, not a write: it stays live.
      if (button.textContent === "Clear selection") continue;
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("makes Dismiss primary while it can act, secondary-with-reason while the run holds the queue", () => {
    // A disabled primary is not allowed: the loudest control on the bar must
    // never be the one that cannot be pressed, so the look follows the reason.
    const live = renderBar({ selected: [makeRow()] });

    const primary = screen.getByRole("button", { name: "Dismiss selected (1)" });
    expect((primary as HTMLButtonElement).disabled).toBe(false);
    expect(primary.className).toContain("btn-primary");
    expect(primary.className).not.toContain("btn-secondary");
    expect(primary.hasAttribute("title")).toBe(false);
    fireEvent.click(primary);
    expect(live.onDismiss).toHaveBeenCalledTimes(1);

    live.unmount();

    renderBar({ selected: [makeRow()], actionsLocked: true });
    const shut = screen.getByRole("button", { name: "Dismiss selected (1)" });
    expect((shut as HTMLButtonElement).disabled).toBe(true);
    expect(shut.className).toContain("btn-secondary");
    expect(shut.className).not.toContain("btn-primary");
    expect(shut.title).toBe("Another write is in progress");
  });

  it("clears the selection from its own ghost button", () => {
    const bar = renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));

    expect(bar.onClearSelection).toHaveBeenCalledTimes(1);
  });

  it("says why nothing in the selection can be enriched, in the same group", () => {
    renderBar({
      selected: [makeRow({ source_url: null })],
      extractableCount: 0,
      enrichableCount: 0,
      enrichNoneLine: "No selected bundle names a source page to read.",
    });

    expect(screen.getByText("No selected bundle names a source page to read.")).toBeTruthy();
    expect(
      document.querySelector("[data-bundle-enrich-none-reason]")?.getAttribute("aria-live"),
    ).toBeNull();
  });

  it("renders no sentence node at all when every selected row is silent", () => {
    renderBar({ selected: [makeRow()], enrichableCount: 0, enrichNoneLine: null });

    expect(document.querySelector("[data-bundle-enrich-none-reason]")).toBeNull();
  });
});
