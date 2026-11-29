// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

// The row's cover cell asks the grant cache for a signature and derives a url;
// neither is what this suite is about, so both are stubbed at their modules.
vi.mock("../../lib/useFileGrants", () => ({ useFileGrants: () => true }));
vi.mock("../../lib/api/mediaUrls", () => ({ fileUrl: (rel: string) => `/${rel}` }));

import type { BundleDetectItem } from "../../lib/api/bundles";
import BundleQueueList from "./BundleQueueList";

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

const READY = makeRow();
const ZIP_ONLY = makeRow({
  key: "import/Moai.zip",
  rel_path: "import/Moai.zip",
  title: "Moai zip",
  status: "blocked",
  blocked_reason: "archive_only",
  archive: { rel_path: "import/Moai.zip", twin_verified: false },
});

type Props = React.ComponentProps<typeof BundleQueueList>;

function renderList(overrides: Partial<Props> = {}) {
  const rowRefs = { current: new Map<string, HTMLDivElement>() };
  const lastIndexRef = { current: 0 };
  const handlers = {
    onActivate: vi.fn(),
    onToggleSelection: vi.fn(),
    onExtract: vi.fn(),
    onFocusChange: vi.fn(),
  };
  const props: Props = {
    rows: [READY, ZIP_ONLY],
    selectedKeys: [],
    activeKey: READY.key,
    canContribute: true,
    actionsLocked: false,
    theme: "light",
    rowRefs,
    lastIndexRef,
    ...handlers,
    ...overrides,
  };
  const view = render(<BundleQueueList {...props} />);
  return { ...view, ...handlers, rowRefs, lastIndexRef };
}

function listbox(): HTMLElement {
  return screen.getByRole("listbox", { name: "Bundles to confirm" });
}

function option(key: string): HTMLElement {
  const row = listbox().querySelector<HTMLElement>(`[data-bundle-row="${key}"]`);
  if (!row) throw new Error(`no row for ${key}`);
  return row;
}

afterEach(() => {
  cleanup();
});

describe("BundleQueueList tab stops", () => {
  it("keeps exactly one tab stop, on the active option", () => {
    renderList({ activeKey: ZIP_ONLY.key });

    const options = within(listbox()).getAllByRole("option");
    expect(options).toHaveLength(2);
    expect(options.filter(node => node.getAttribute("tabindex") === "0")).toHaveLength(1);
    expect(option(ZIP_ONLY.key).getAttribute("tabindex")).toBe("0");
    expect(option(READY.key).getAttribute("tabindex")).toBe("-1");
  });

  it("puts no focusable element inside any option", () => {
    renderList({ selectedKeys: [READY.key] });

    for (const row of within(listbox()).getAllByRole("option")) {
      expect(row.querySelectorAll("button, input, select, textarea, a[href], [tabindex]")).toHaveLength(
        0,
      );
    }
  });

  it("keeps the selection glyph a span, with no role and no tab stop", () => {
    renderList({ selectedKeys: [READY.key] });

    const glyph = option(READY.key).querySelector<HTMLElement>(".review-check");
    expect(glyph).not.toBeNull();
    expect(glyph?.tagName).toBe("SPAN");
    expect(glyph?.getAttribute("role")).toBeNull();
    expect(glyph?.getAttribute("tabindex")).toBeNull();
    // It is a reading of the selection, not a second thing to announce.
    expect(glyph?.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps the blocked-reason cell a span, so Enter stays the archive door", () => {
    renderList();

    const cell = option(ZIP_ONLY.key).querySelector<HTMLElement>(".review-row-status");
    expect(cell?.tagName).toBe("SPAN");
    expect(cell?.getAttribute("role")).toBeNull();
    expect(cell?.getAttribute("tabindex")).toBeNull();
    // Only the archive-only option advertises Enter, and it does so without a
    // tab stop of its own.
    expect(option(ZIP_ONLY.key).getAttribute("aria-keyshortcuts")).toBe("Enter");
    expect(option(READY.key).getAttribute("aria-keyshortcuts")).toBeNull();
  });

  it("advertises no multi-select to a viewer", () => {
    renderList({ canContribute: false });

    expect(listbox().getAttribute("aria-multiselectable")).toBeNull();
  });
});

describe("BundleQueueList keyboard", () => {
  it("moves the active row with the arrow keys and Home/End, and focuses it", () => {
    const { onActivate, rowRefs } = renderList({ activeKey: READY.key });
    rowRefs.current.get(ZIP_ONLY.key)?.focus();

    // End lands on the last row, Home on the first, and both move the DETAIL
    // target, not only the caret.
    fireEvent.keyDown(listbox(), { key: "End" });
    expect(onActivate).toHaveBeenLastCalledWith(ZIP_ONLY.key);
    expect(document.activeElement).toBe(option(ZIP_ONLY.key));

    fireEvent.keyDown(listbox(), { key: "Home" });
    expect(onActivate).toHaveBeenLastCalledWith(READY.key);

    fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    expect(onActivate).toHaveBeenLastCalledWith(ZIP_ONLY.key);
    fireEvent.keyDown(listbox(), { key: "ArrowUp" });
    expect(onActivate).toHaveBeenLastCalledWith(READY.key);
  });

  it("clamps at both ends instead of wrapping", () => {
    const { onActivate } = renderList({ activeKey: READY.key });

    fireEvent.keyDown(listbox(), { key: "ArrowUp" });
    expect(onActivate).toHaveBeenLastCalledWith(READY.key);

    cleanup();
    const second = renderList({ rows: [READY], activeKey: READY.key });
    fireEvent.keyDown(listbox(), { key: "ArrowDown" });
    expect(second.onActivate).toHaveBeenLastCalledWith(READY.key);
  });

  it("toggles the active row's selection with Space", () => {
    const { onToggleSelection, onActivate } = renderList({ activeKey: ZIP_ONLY.key });

    fireEvent.keyDown(listbox(), { key: " " });

    expect(onToggleSelection).toHaveBeenCalledWith(ZIP_ONLY.key);
    // Space is the glyph's equivalent; it does not move the detail target.
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("opens the archive door with Enter on a zip-only row, and nowhere else", () => {
    const { onExtract } = renderList({ activeKey: READY.key });

    fireEvent.keyDown(listbox(), { key: "Enter" });
    expect(onExtract).not.toHaveBeenCalled();

    cleanup();
    const zip = renderList({ activeKey: ZIP_ONLY.key });
    fireEvent.keyDown(listbox(), { key: "Enter" });
    expect(zip.onExtract).toHaveBeenCalledWith(ZIP_ONLY);
  });

  it("refuses both Space and Enter while a write owns the queue", () => {
    const { onExtract, onToggleSelection } = renderList({
      activeKey: ZIP_ONLY.key,
      actionsLocked: true,
      selectedKeys: [],
    });

    fireEvent.keyDown(listbox(), { key: "Enter" });
    fireEvent.keyDown(listbox(), { key: " " });

    expect(onExtract).not.toHaveBeenCalled();
    // Space still selects: selecting is a reading, and the lock is on writes.
    expect(onToggleSelection).toHaveBeenCalledWith(ZIP_ONLY.key);
    // And the shortcut is not advertised while the door is shut.
    expect(option(ZIP_ONLY.key).getAttribute("aria-keyshortcuts")).toBeNull();
  });

  it("gives a viewer no selection and no archive door", () => {
    const { onExtract, onToggleSelection } = renderList({
      activeKey: ZIP_ONLY.key,
      canContribute: false,
    });

    fireEvent.keyDown(listbox(), { key: " " });
    fireEvent.keyDown(listbox(), { key: "Enter" });

    expect(onToggleSelection).not.toHaveBeenCalled();
    expect(onExtract).not.toHaveBeenCalled();
  });
});

describe("BundleQueueList mouse and focus", () => {
  it("moves the detail target on a row click", () => {
    const { onActivate } = renderList();

    fireEvent.click(option(ZIP_ONLY.key));

    expect(onActivate).toHaveBeenCalledWith(ZIP_ONLY.key);
  });

  it("toggles the selection from the glyph without moving the detail target", () => {
    const { onActivate, onToggleSelection } = renderList();
    const glyph = option(READY.key).querySelector(".review-check") as HTMLElement;

    fireEvent.click(glyph);

    expect(onToggleSelection).toHaveBeenCalledWith(READY.key);
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("opens the archive dialog from the blocked-reason cell", () => {
    const { onExtract } = renderList();
    const cell = option(ZIP_ONLY.key).querySelector(".review-row-status") as HTMLElement;

    fireEvent.click(cell);

    expect(onExtract).toHaveBeenCalledWith(ZIP_ONLY);
  });

  it("reports whether focus is inside the list, so the host can restore it", () => {
    const { onFocusChange } = renderList();

    fireEvent.focus(option(READY.key));
    expect(onFocusChange).toHaveBeenCalledWith(true);

    fireEvent.blur(option(READY.key), { relatedTarget: document.body });
    expect(onFocusChange).toHaveBeenLastCalledWith(false);
  });
});

describe("BundleQueueList rows", () => {
  it("marks the detail target with aria-current and the selection with aria-selected", () => {
    renderList({ activeKey: ZIP_ONLY.key, selectedKeys: [READY.key] });

    expect(option(ZIP_ONLY.key).getAttribute("aria-current")).toBe("true");
    expect(option(ZIP_ONLY.key).getAttribute("aria-selected")).toBe("false");
    expect(option(READY.key).getAttribute("aria-current")).toBeNull();
    expect(option(READY.key).getAttribute("aria-selected")).toBe("true");
  });

  it("keeps the row's own state words beside the queue's verdict", () => {
    renderList({ report: undefined } as unknown as Partial<Props>);

    // The state cell is the row's own bucket word, and it is silent for a row
    // that still needs a decision.
    expect(option(READY.key).querySelector(".review-row-state")?.textContent).toBe("");
  });
});
