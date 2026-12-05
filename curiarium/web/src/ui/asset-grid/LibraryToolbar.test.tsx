// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import css from "../../index.css?raw";
import LibraryToolbar from "./LibraryToolbar";
import { LIBRARY_SEARCH_ID } from "./LibraryToolbar";

/** The one focusable-control selector every accessibility assertion here uses. */
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * What a browser would let a keyboard reach inside `root`: everything focusable
 * whose nearest `[inert]` ancestor is not in the way. jsdom does not implement
 * `inert`, so the rule is modelled here - an `[inert]` node and its whole subtree
 * are out - which is exactly the property the markup is being held to.
 */
function reachableWithin(root: Element): Element[] {
  return Array.from(root.querySelectorAll(FOCUSABLE)).filter(element => !element.closest("[inert]"));
}

/** The `min-height` a selector's own rule declares in `index.css`. */
function minHeightOf(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const block = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  expect(block, `${selector} has no rule of its own in index.css`).not.toBeNull();
  const declared = /min-height:\s*([^;]+);/.exec(block?.[1] ?? "");
  expect(declared, `${selector} declares no min-height`).not.toBeNull();
  return (declared?.[1] ?? "").trim();
}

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
    // THIS pair is the contract: the search field, the sort control and the view
    // switch are unreachable while the bar is present, because they compete for
    // the same sticky slot. They stay MOUNTED (the swap is a cross-fade of two
    // surfaces, `§7` row 5), so "unreachable" means `aria-hidden` + `inert`, not
    // unmounted - `queryByRole` ignores exactly that.
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "View" })).toBeNull();
    // And no revealed filter panel leaks out beside the bar.
    expect(container.querySelector("[data-tag-filter]")).toBeNull();
    expect(container.querySelector("[data-creator-filter]")).toBeNull();
  });

  it("starts holding the query the listing is still filtered by", () => {
    // The field used to unmount while the bar was up, so this prop existed to
    // refill it on the way back. It now stays mounted and the draft survives by
    // itself; the prop still seeds the first render, and callers still pass it.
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

/**
 * `§7` row 5: the selection bar replaces the toolbar as a 160ms cross-fade, which
 * only works if BOTH surfaces are mounted in one cell - so the accessibility half
 * is "only one of the two may be a tab stop", not "the other is gone".
 *
 * The focusables are counted with the `[inert]` rule modelled by hand
 * (`reachableWithin`): jsdom implements no `inert`, and a test that trusted it
 * would prove nothing about the browser.
 */
describe("LibraryToolbar surface cross-fade", () => {
  /** A minimal bar with one real control, so "the live surface is reachable" is
   *  something a test can see rather than assert by absence. */
  const BAR = (
    <div data-selection-bar>
      <span>3 selected</span>
      <button type="button">Clear</button>
    </div>
  );

  function surfaces(container: HTMLElement): { toolbar: HTMLElement; selection: HTMLElement } {
    const toolbar = container.querySelector('[data-surface="toolbar"]');
    const selection = container.querySelector('[data-surface="selection"]');
    expect(toolbar).not.toBeNull();
    expect(selection).not.toBeNull();
    return { toolbar: toolbar as HTMLElement, selection: selection as HTMLElement };
  }

  it("hands the tab stops to the bar, and takes them off the muted toolbar", () => {
    const { container } = renderToolbar({ selectionBar: BAR });
    const { toolbar, selection } = surfaces(container);

    expect(toolbar.getAttribute("data-active")).toBe("false");
    expect(toolbar.getAttribute("aria-hidden")).toBe("true");
    expect(toolbar.hasAttribute("inert")).toBe(true);
    // The distinction that matters: mounted, focusable controls that no keyboard
    // can reach, because the whole subtree is inert.
    const focusables = Array.from(toolbar.querySelectorAll(FOCUSABLE));
    expect(focusables.length).toBeGreaterThan(0);
    for (const element of focusables) expect(element.closest("[inert]")).toBe(toolbar);
    expect(reachableWithin(toolbar)).toHaveLength(0);

    expect(selection.getAttribute("data-active")).toBe("true");
    expect(selection.getAttribute("aria-hidden")).toBeNull();
    expect(selection.hasAttribute("inert")).toBe(false);
    expect(reachableWithin(selection).length).toBeGreaterThan(0);
  });

  it("and hands them back to the toolbar when the bar is gone", () => {
    const { container } = renderToolbar();
    const { toolbar, selection } = surfaces(container);

    expect(toolbar.getAttribute("data-active")).toBe("true");
    expect(toolbar.getAttribute("aria-hidden")).toBeNull();
    expect(toolbar.hasAttribute("inert")).toBe(false);
    expect(reachableWithin(toolbar).length).toBeGreaterThan(0);

    // The selection surface is still mounted and still cannot be reached: it is
    // empty here, but it must not become a stop the moment it holds anything.
    expect(selection.getAttribute("data-active")).toBe("false");
    expect(selection.getAttribute("aria-hidden")).toBe("true");
    expect(selection.hasAttribute("inert")).toBe(true);
    expect(reachableWithin(selection)).toHaveLength(0);
  });

  it("leaves the search box, the sort select and the view switch unreachable behind the bar", () => {
    renderToolbar({ selectionBar: BAR });

    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("combobox", { name: "Sort" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "View" })).toBeNull();
    // Not because they were unmounted: the same nodes are in the document, and the
    // search field keeps its id (the `/` shortcut's target).
    expect(document.getElementById(LIBRARY_SEARCH_ID)).not.toBeNull();
    expect(screen.queryAllByRole("radio")).toHaveLength(0);
  });

  it("gives both rows the SAME height, so the cross-fade cannot move the grid", () => {
    // Read out of the sheet: a swap between two different heights is a jump, no
    // matter how smooth the fade is. `.toolbar` and `.selbar` are the two rows;
    // `.toolbar-stack` is the cell that holds them.
    const toolbar = minHeightOf(".toolbar");
    expect(minHeightOf(".selbar")).toBe(toolbar);
    expect(minHeightOf(".toolbar-stack")).toBe(toolbar);
  });

  it("stacks the two surfaces in one grid cell and resets the bar's own margins", () => {
    // The other half of "same height": a margin inside a grid cell grows the cell,
    // so the bar's 4px margins are removed where it is stacked. Without this the
    // bar's row would be 8px taller than the toolbar's and the fade would jump.
    expect(css).toContain(".toolbar-stack { display: grid; min-height: 40px; }");
    expect(css).toContain(".toolbar-stack > * { grid-area: 1 / 1; min-width: 0; }");
    expect(css).toContain(".toolbar-stack .selbar,");
    expect(css).toContain(".toolbar-stack .selbar-host { margin: 0; }");
    expect(css).toContain(".toolbar-surface { transition: opacity var(--mv-dur-med) var(--mv-ease); }");
  });
});
