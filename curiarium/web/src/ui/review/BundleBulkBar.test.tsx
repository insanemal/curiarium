// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { BundleDetectItem } from "../../lib/api/bundles";
import type { BundleFilter } from "./bundleRows";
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
    onFilter: vi.fn(),
    onShowDismissed: vi.fn(),
    onShowCreated: vi.fn(),
    onSelectAll: vi.fn(),
    onClearSelection: vi.fn(),
    onExtract: vi.fn(),
    onEnrich: vi.fn(),
    onDismiss: vi.fn(),
  };
  const props: Props = {
    filter: "all" as BundleFilter,
    showDismissed: false,
    showCreated: false,
    shown: 3,
    visible: 4,
    canContribute: true,
    selected: [],
    extractableCount: 0,
    enrichableCount: 0,
    enrichNoneLine: null,
    actionsLocked: false,
    selectionCount: "No bundles selected",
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

describe("BundleBulkBar chrome", () => {
  it("offers the filter chips, both reveal toggles and the showing line", () => {
    renderBar({ filter: "ready" });

    const pressed = screen.getAllByRole("button", { pressed: true });
    expect(pressed.map(button => button.textContent)).toEqual(["Ready"]);
    expect(screen.getByRole("checkbox", { name: "Show dismissed" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Show created" })).toBeTruthy();
    expect(screen.getByText("Showing 3 of 4")).toBeTruthy();
  });

  it("hands the filter chip and toggle changes to the host", () => {
    const bar = renderBar();

    fireEvent.click(screen.getByRole("button", { name: "Blocked" }));
    expect(bar.onFilter).toHaveBeenCalledWith("blocked");

    fireEvent.click(screen.getByRole("checkbox", { name: "Show created" }));
    expect(bar.onShowCreated).toHaveBeenCalledWith(true);

    fireEvent.click(screen.getByRole("checkbox", { name: "Show dismissed" }));
    expect(bar.onShowDismissed).toHaveBeenCalledWith(true);
  });

  it("selects everything shown and clears the selection", () => {
    const bar = renderBar({ selected: [makeRow()] });

    fireEvent.click(screen.getByRole("button", { name: "Select all shown" }));
    expect(bar.onSelectAll).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(bar.onClearSelection).toHaveBeenCalledTimes(1);
  });

  it("disables Clear selection when nothing is selected", () => {
    renderBar({ selected: [] });

    expect(
      (screen.getByRole("button", { name: "Clear selection" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("BundleBulkBar actions", () => {
  it("offers exactly four bulk doors, none of them a create", () => {
    // Three buttons and the live count, in one group: a project is made one row
    // at a time through the operation surface, never in bulk.
    renderBar({ selected: [makeRow()], extractableCount: 1, enrichableCount: 1 });

    const group = actions();
    expect(group.children).toHaveLength(4);
    const buttons = within(group).getAllByRole("button");
    expect(buttons).toHaveLength(3);
    expect(buttons.map(button => button.textContent)).toEqual([
      "Extract selected archives (1)",
      "Enrich selected (1)",
      "Dismiss selected (1)",
    ]);
    // The fourth child is the count, spoken once.
    expect(within(group).getByText("No bundles selected").getAttribute("aria-live")).toBe(
      "polite",
    );
    // No door here creates a project, and no name mentions creating one.
    for (const button of buttons) expect(button.textContent).not.toMatch(/create/i);
    expect(within(group).queryByRole("button", { name: /create/i })).toBeNull();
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

  it("shuts every door while a write owns the queue", () => {
    renderBar({
      selected: [makeRow()],
      extractableCount: 1,
      enrichableCount: 1,
      actionsLocked: true,
    });

    for (const button of within(actions()).getAllByRole("button")) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("makes Dismiss secondary while it cannot act, and primary while it can", () => {
    // A disabled primary is not allowed: the loudest control on the bar must
    // never be the one that cannot be pressed, so the look follows the reason.
    const empty = renderBar({ selected: [] });

    const shut = screen.getByRole("button", { name: "Dismiss selected (0)" });
    expect((shut as HTMLButtonElement).disabled).toBe(true);
    expect(shut.className).toContain("btn-secondary");
    expect(shut.className).not.toContain("btn-primary");
    expect(shut.title).toBe("Select at least one row to dismiss");
    fireEvent.click(shut);
    expect(empty.onDismiss).not.toHaveBeenCalled();

    empty.unmount();

    const chosen = renderBar({ selected: [makeRow()] });

    const live = screen.getByRole("button", { name: "Dismiss selected (1)" });
    expect((live as HTMLButtonElement).disabled).toBe(false);
    expect(live.className).toContain("btn-primary");
    expect(live.className).not.toContain("btn-secondary");
    expect(live.hasAttribute("title")).toBe(false);
    fireEvent.click(live);
    expect(chosen.onDismiss).toHaveBeenCalledTimes(1);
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

  it("gives a viewer neither the actions nor the selection controls", () => {
    renderBar({ canContribute: false, selected: [] });

    // A read-only view keeps the chips and the toggles it can use...
    expect(screen.getByRole("checkbox", { name: "Show created" })).toBeTruthy();
    expect(screen.getByText("Showing 3 of 4")).toBeTruthy();
    // ...and gets no bulk write and nothing that promises one.
    expect(screen.queryByRole("group", { name: "Bundle actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: /Select all shown|Clear selection/ })).toBeNull();
  });
});
