// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import LibraryToolbar from "./LibraryToolbar";
import { LIBRARY_SEARCH_ID } from "./LibraryToolbar";

function renderToolbar(overrides: Partial<React.ComponentProps<typeof LibraryToolbar>> = {}) {
  const props: React.ComponentProps<typeof LibraryToolbar> = {
    scopeLabel: "All files",
    loading: false,
    sortKey: "name",
    setSortKey: vi.fn(),
    sortDir: "asc",
    setSortDir: vi.fn(),
    allTags: ["pla", "strong"],
    activeTags: [],
    toggleTag: vi.fn(),
    creators: ["Ada"],
    activeCreator: null,
    setActiveCreator: vi.fn(),
    notInProject: false,
    onToggleNotInProject: vi.fn(),
    onReset: vi.fn(),
    onQueryChange: vi.fn(),
    onSearch: vi.fn(),
    rangeStart: 1,
    rangeEnd: 24,
    total: 4014,
    viewMode: "grid",
    onViewMode: vi.fn(),
    selectionBar: null,
    showTagFilter: false,
    showCreatorFilter: false,
    onShowTagFilter: vi.fn(),
    onShowCreatorFilter: vi.fn(),
    ...overrides,
  };
  const utils = render(<LibraryToolbar {...props} />);
  return { ...utils, props };
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(cleanup);

describe("LibraryToolbar filters", () => {
  it("is the one sticky slot, and names its scope in the search placeholder", () => {
    const { container } = renderToolbar();

    const bar = container.querySelector(".sticky-bar");
    expect(bar).not.toBeNull();
    const search = screen.getByRole("searchbox", { name: "Search" });
    expect(search.getAttribute("placeholder")).toBe(
      "Search All files — names, filenames, notes",
    );
    expect(screen.getByText("/")).toBeTruthy();
  });

  it("commits the search on Enter and reports every keystroke as a draft", () => {
    const { props } = renderToolbar();
    const search = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;

    fireEvent.change(search, { target: { value: "bracket" } });
    expect(props.onQueryChange).toHaveBeenLastCalledWith("bracket");
    expect(props.onSearch).not.toHaveBeenCalled();

    fireEvent.keyDown(search, { key: "Enter" });
    expect(props.onSearch).toHaveBeenCalledWith("bracket");
  });

  it("focuses the search from the `/` shortcut, but not while typing in a field", () => {
    renderToolbar();
    const search = screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement;

    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.keyDown(document, { key: "/" });
    expect(document.activeElement).toBe(search);

    // A slash typed INTO a control stays a slash: the shortcut must let the
    // event through rather than swallowing it to focus a field that already has
    // the focus. `fireEvent` returns false when the default was prevented.
    search.focus();
    expect(fireEvent.keyDown(search, { key: "/" })).toBe(true);
    expect(LIBRARY_SEARCH_ID).toBe(search.id);
  });

  it("offers one sort control and a direction toggle", () => {
    const { props } = renderToolbar();

    fireEvent.change(screen.getByRole("combobox", { name: "Sort" }), {
      target: { value: "size" },
    });
    expect(props.setSortKey).toHaveBeenCalledWith("size");

    fireEvent.click(screen.getByRole("button", { name: "Sort descending" }));
    expect(props.setSortDir).toHaveBeenCalledWith("desc");
  });

  it("labels the direction toggle with what it will DO", () => {
    renderToolbar({ sortDir: "desc" });
    expect(screen.getByRole("button", { name: "Sort ascending" })).toBeTruthy();
  });

  it("reveals the tag chips only when the Tag chip is on", () => {
    const closed = renderToolbar();
    expect(closed.container.querySelector("[data-tag-filter]")).toBeNull();
    closed.unmount();

    const open = renderToolbar({ showTagFilter: true });
    expect(open.container.querySelector("[data-tag-filter]")).not.toBeNull();
    expect(screen.getByRole("button", { name: "pla" })).toBeTruthy();
  });

  it("toggles a filter chip through aria-pressed, not a colour", () => {
    const { props } = renderToolbar({ notInProject: true });

    const chip = screen.getByRole("button", { name: "Not in any project" });
    expect(chip.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(chip);
    expect(props.onToggleNotInProject).toHaveBeenCalledWith(false);
  });

  it("offers Reset only while a filter is applied", () => {
    const clean = renderToolbar();
    expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
    clean.unmount();

    const { props } = renderToolbar({ activeTags: ["pla"] });
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(props.onReset).toHaveBeenCalledTimes(1);
  });
});

describe("LibraryToolbar range and view", () => {
  it("states the page it covers against the library total", () => {
    const { container } = renderToolbar({ rangeStart: 1, rangeEnd: 24, total: 4014 });
    expect(container.querySelector("[data-range-summary]")?.textContent).toBe("1–24 of 4014");
  });

  it("renders an en dash, never a zero, when the total is not known", () => {
    const { container } = renderToolbar({ total: null });
    expect(container.querySelector("[data-range-summary]")?.textContent).toBe("\u2013");
  });

  it("toggles the view through a radiogroup, so one tab stop covers both views", () => {
    const { props } = renderToolbar();

    const group = screen.getByRole("radiogroup", { name: "View" });
    const radios = screen.getAllByRole("radio");
    expect(radios.map(radio => radio.getAttribute("aria-label"))).toEqual(["Grid", "List"]);
    expect(radios.filter(radio => radio.tabIndex === 0)).toHaveLength(1);
    expect(group).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(props.onViewMode).toHaveBeenCalledWith("list");
  });

  it("marks the active view checked and the other one not", () => {
    renderToolbar({ viewMode: "list" });
    expect(screen.getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Grid" }).getAttribute("aria-checked")).toBe("false");
  });
});

describe("LibraryToolbar selection bar in place", () => {
  it("replaces the filters with the selection bar rather than stacking above them", () => {
    const { container } = renderToolbar({ selectionBar: <div data-selection-bar>3 selected</div> });

    expect(container.querySelector("[data-selection-bar]")).not.toBeNull();
    // THIS pair is the contract: the search input and the sort control are gone
    // while the bar is present, because they compete for the same sticky slot.
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "View" })).toBeNull();
    // And no revealed filter panel leaks out beside the bar.
    expect(container.querySelector("[data-tag-filter]")).toBeNull();
    expect(container.querySelector("[data-creator-filter]")).toBeNull();
  });

  it("comes back holding the query the listing is still filtered by", () => {
    // The selection bar takes the sticky slot, so the uncontrolled search field
    // unmounts. Without the initial value it would return EMPTY while the rows
    // underneath were still filtered by the query the operator cannot see.
    const bar = renderToolbar({ initialQuery: "cube" });
    expect((screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement).value).toBe(
      "cube",
    );
    bar.unmount();

    const plain = renderToolbar({ initialQuery: "cube" });
    expect((screen.getByRole("searchbox", { name: "Search" }) as HTMLInputElement).value).toBe(
      "cube",
    );
    expect(plain.props.initialQuery).toBe("cube");
  });

  it("has exactly one sticky row whichever of the two is showing", () => {
    const { container } = renderToolbar({ selectionBar: <div data-selection-bar /> });
    expect(container.querySelectorAll(".sticky-bar")).toHaveLength(1);
    expect(container.querySelectorAll(".selbar-host")).toHaveLength(0);

    cleanup();
    const plain = renderToolbar();
    expect(plain.container.querySelectorAll(".sticky-bar")).toHaveLength(1);
  });
});
