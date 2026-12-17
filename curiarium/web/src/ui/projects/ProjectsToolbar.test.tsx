// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import ProjectsToolbar from "./ProjectsToolbar";
import {
  DEFAULT_PROJECT_SORT,
  NO_PROJECT_FILTERS,
  type ProjectFilters,
  type ProjectSort,
} from "./projectsIndex";

type Props = Parameters<typeof ProjectsToolbar>[0];

function toolbarProps(overrides: Partial<Props> = {}): Props {
  return {
    onQueryChange: vi.fn(),
    sort: DEFAULT_PROJECT_SORT,
    onSortKey: vi.fn(),
    onToggleSortDir: vi.fn(),
    filters: NO_PROJECT_FILTERS,
    onLicenceChange: vi.fn(),
    onSourceChange: vi.fn(),
    onSystemsChange: vi.fn(),
    licenceOptions: ["CC BY", "CC BY-SA", "Unknown"],
    sourceOptions: ["Printables", "Thingiverse"],
    systemsOptions: ["DragonLock", "OpenForge"],
    onReset: vi.fn(),
    viewMode: "list",
    onViewModeChange: vi.fn(),
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("ProjectsToolbar", () => {
  it("names the search box and reports every keystroke", () => {
    const onQueryChange = vi.fn();
    render(<ProjectsToolbar {...toolbarProps({ onQueryChange })} />);

    const search = screen.getByRole("searchbox", { name: "Search projects" });
    fireEvent.change(search, { target: { value: "hyd" } });
    expect(onQueryChange).toHaveBeenCalledWith("hyd");
  });

  it("offers the clear button only while there is a query, and clears it", () => {
    const onQueryChange = vi.fn();
    const { rerender } = render(<ProjectsToolbar {...toolbarProps({ onQueryChange })} />);

    expect(screen.queryByRole("button", { name: "Clear project search" })).toBeNull();

    rerender(
      <ProjectsToolbar
        {...toolbarProps({
          onQueryChange,
          filters: { ...NO_PROJECT_FILTERS, query: "hydra" },
        })}
      />,
    );
    const clear = screen.getByRole("button", { name: "Clear project search" });
    fireEvent.click(clear);
    expect(onQueryChange).toHaveBeenCalledWith("");
  });

  it("puts the four sort keys in the Sort select and reports a change", () => {
    const onSortKey = vi.fn();
    render(<ProjectsToolbar {...toolbarProps({ onSortKey })} />);

    const select = screen.getByRole("combobox", { name: "Sort" }) as HTMLSelectElement;
    expect(Array.from(select.options).map(option => option.textContent)).toEqual([
      "Name",
      "Updated",
      "Files",
      "Size",
    ]);
    expect(select.value).toBe("name");

    fireEvent.change(select, { target: { value: "size" } });
    expect(onSortKey).toHaveBeenCalledWith("size");
  });

  it("flips the direction button's name with the sort, and never re-derives it", () => {
    const onToggleSortDir = vi.fn();
    const { rerender } = render(
      <ProjectsToolbar
        {...toolbarProps({ onToggleSortDir, sort: { key: "name", dir: "asc" } })}
      />,
    );

    const ascending = screen.getByRole("button", { name: "Sort descending" });
    fireEvent.click(ascending);
    expect(onToggleSortDir).toHaveBeenCalledTimes(1);

    rerender(
      <ProjectsToolbar
        {...toolbarProps({ onToggleSortDir, sort: { key: "name", dir: "desc" } })}
      />,
    );
    expect(screen.getByRole("button", { name: "Sort ascending" })).toBeTruthy();
  });

  it("folds the licence filter into a disclosure that names its active value", () => {
    const onLicenceChange = vi.fn();
    const { rerender } = render(<ProjectsToolbar {...toolbarProps({ onLicenceChange })} />);

    const trigger = screen.getByRole("button", { name: "Licence" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(trigger);
    expect(screen.getByRole("button", { name: "Licence" }).getAttribute("aria-expanded")).toBe(
      "true",
    );

    const panel = screen.getByRole("group", { name: "Licence" });
    fireEvent.click(within(panel).getByRole("button", { name: "CC BY-SA" }));
    expect(onLicenceChange).toHaveBeenCalledWith("CC BY-SA");
    fireEvent.click(within(panel).getByRole("button", { name: "All" }));
    expect(onLicenceChange).toHaveBeenCalledWith(null);

    // Active: the name says what is being filtered, not just which control it is.
    rerender(
      <ProjectsToolbar
        {...toolbarProps({
          onLicenceChange,
          filters: { ...NO_PROJECT_FILTERS, licence: "CC BY-SA" },
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "Licence: CC BY-SA" })).toBeTruthy();
  });

  it("offers the same disclosure for the source filter", () => {
    const onSourceChange = vi.fn();
    render(
      <ProjectsToolbar
        {...toolbarProps({
          onSourceChange,
          filters: { ...NO_PROJECT_FILTERS, source: "Printables" },
        })}
      />,
    );

    const trigger = screen.getByRole("button", { name: "Source: Printables" });
    fireEvent.click(trigger);
    const panel = screen.getByRole("group", { name: "Source: Printables" });
    fireEvent.click(within(panel).getByRole("button", { name: "Thingiverse" }));
    expect(onSourceChange).toHaveBeenCalledWith("Thingiverse");
  });

  it("offers the same disclosure for the systems filter, and one per system", () => {
    const onSystemsChange = vi.fn();
    const { rerender } = render(<ProjectsToolbar {...toolbarProps({ onSystemsChange })} />);

    const trigger = screen.getByRole("button", { name: "Systems" });
    fireEvent.click(trigger);
    const panel = screen.getByRole("group", { name: "Systems" });
    fireEvent.click(within(panel).getByRole("button", { name: "DragonLock" }));
    expect(onSystemsChange).toHaveBeenCalledWith("DragonLock");
    fireEvent.click(within(panel).getByRole("button", { name: "All" }));
    expect(onSystemsChange).toHaveBeenCalledWith(null);

    // Active: the same "control: value" name the other two disclosures use.
    rerender(
      <ProjectsToolbar
        {...toolbarProps({
          onSystemsChange,
          filters: { ...NO_PROJECT_FILTERS, systems: "OpenForge" },
        })}
      />,
    );
    expect(screen.getByRole("button", { name: "Systems: OpenForge" })).toBeTruthy();
  });

  it("renders no filter disclosure when the list holds no such value", () => {
    render(
      <ProjectsToolbar
        {...toolbarProps({ licenceOptions: [], sourceOptions: [], systemsOptions: [] })}
      />,
    );

    expect(screen.queryByRole("button", { name: "Licence" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Source" })).toBeNull();
    // A library where no project holds (or lacks) a system offers no Systems
    // menu at all: the option list never invents one.
    expect(screen.queryByRole("button", { name: "Systems" })).toBeNull();
  });

  it("switches views through the View segmented control", () => {
    const onViewModeChange = vi.fn();
    render(<ProjectsToolbar {...toolbarProps({ onViewModeChange })} />);

    expect(screen.getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Grid" }));
    expect(onViewModeChange).toHaveBeenCalledWith("grid");
  });

  it("offers a reset only while a filter is active", () => {
    const onReset = vi.fn();
    const { rerender } = render(<ProjectsToolbar {...toolbarProps({ onReset })} />);

    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();

    const filtered: ProjectFilters = { ...NO_PROJECT_FILTERS, query: "hydra" };
    rerender(<ProjectsToolbar {...toolbarProps({ onReset, filters: filtered })} />);

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("keeps the sort key and the direction in one object the select reflects", () => {
    const sort: ProjectSort = { key: "files", dir: "desc" };
    render(<ProjectsToolbar {...toolbarProps({ sort })} />);

    expect((screen.getByRole("combobox", { name: "Sort" }) as HTMLSelectElement).value).toBe(
      "files",
    );
    expect(screen.getByRole("button", { name: "Sort ascending" })).toBeTruthy();
  });

  it("names the whole library while nothing is ticked", () => {
    // Absent and 0 are the same intent: the door moves the whole library.
    render(<ProjectsToolbar {...toolbarProps({ onPlace: vi.fn() })} />);
    expect(screen.getByRole("button", { name: "Move projects under their makers…" })).toBeTruthy();

    cleanup();
    render(<ProjectsToolbar {...toolbarProps({ onPlace: vi.fn(), selectedCount: 0 })} />);
    expect(screen.getByRole("button", { name: "Move projects under their makers…" })).toBeTruthy();
  });

  it("counts the ticked projects in the move chip", () => {
    render(<ProjectsToolbar {...toolbarProps({ onPlace: vi.fn(), selectedCount: 1 })} />);
    expect(screen.getByRole("button", { name: "Move 1 project…" })).toBeTruthy();

    cleanup();
    render(<ProjectsToolbar {...toolbarProps({ onPlace: vi.fn(), selectedCount: 3 })} />);
    expect(screen.getByRole("button", { name: "Move 3 projects…" })).toBeTruthy();
  });
});
