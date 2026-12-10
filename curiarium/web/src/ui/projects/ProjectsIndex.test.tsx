// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { Project } from "../../lib/api";
import { VIEW_MODE_STORAGE_KEY } from "../asset-grid/useViewMode";

// The grant minter is installed by importing the real `lib/api` barrel; the
// index test has no transport, so the one function the covers read is stubbed.
vi.mock("../../lib/api", () => ({
  fileUrl: (rel: string) => rel,
}));

import ProjectsIndex, { useProjectsIndexState } from "./ProjectsIndex";

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: null,
    creator: null,
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "local",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 3,
    metadata_json: {},
    total_size: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

const projects: Project[] = [
  makeProject({ id: "p1", name: "Hydra", licence: "CC BY" }),
  makeProject({ id: "p2", name: "Solo", licence: "CC BY" }),
  makeProject({ id: "p3", name: "Lamp", licence: "cc-sa" }),
];

type IndexProps = {
  rows?: readonly Project[];
  canContribute?: boolean;
  onCreateProject?: (name: string) => Promise<boolean>;
  onOpenProject?: (id: string) => void;
};

/**
 * The index is presentation only - its state lives with the owner that outlives
 * it (see `useProjectsIndexState`) - so the test mounts a tiny owner of its own.
 * `rerender` on this component is the same owner, so its state survives, exactly
 * as it does in `ProjectView`.
 */
function IndexHarness({
  rows = projects,
  canContribute = true,
  onCreateProject = async () => true,
  onOpenProject = () => undefined,
}: IndexProps) {
  const index = useProjectsIndexState({ onCreateProject });
  return (
    <ProjectsIndex
      index={index}
      projects={rows}
      canContribute={canContribute}
      onOpenProject={onOpenProject}
    />
  );
}

function renderIndex({
  rows = projects,
  canContribute = true,
  onCreateProject = vi.fn(async () => true),
  onOpenProject = vi.fn(),
} = {}) {
  const view = render(
    <IndexHarness
      rows={rows}
      canContribute={canContribute}
      onOpenProject={onOpenProject}
      onCreateProject={onCreateProject}
    />,
  );
  return { ...view, onCreateProject, onOpenProject };
}

/** The heading states the count once; the toolbar must not repeat it. */
function headingCount(): string {
  return screen.getByRole("heading", { level: 1 }).textContent ?? "";
}

/** The rendered rows' ids, in the order the table paints them. */
function renderedRowIds(): string[] {
  return Array.from(document.querySelectorAll("[data-project-row]")).map(
    row => row.getAttribute("data-project-row") ?? "",
  );
}

/** The list view is one click away: the index opens on the grid. */
function selectListView(): void {
  fireEvent.click(screen.getByRole("radio", { name: "List" }));
}

beforeEach(() => {
  sessionStorage.removeItem(VIEW_MODE_STORAGE_KEY);
});

afterEach(() => {
  cleanup();
  sessionStorage.removeItem(VIEW_MODE_STORAGE_KEY);
});

describe("ProjectsIndex", () => {
  it("opens on the grid, with the view control saying so", () => {
    renderIndex();

    expect(screen.queryByRole("table")).toBeNull();
    expect(document.querySelector("[data-projects-table]")).toBeNull();
    expect(screen.getByRole("radio", { name: "Grid" }).getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "List" }).getAttribute("aria-checked")).toBe("false");
    expect(document.querySelectorAll("[data-project-card]")).toHaveLength(3);
  });

  it("swaps to rows on List and back to cards on Grid", () => {
    renderIndex();

    // The grid is first: no table, a card.
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open project Hydra" }).closest("[data-project-card]"),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(screen.getByRole("table")).toBeTruthy();
    expect(document.querySelector("[data-projects-table]")).not.toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "Grid" }));
    expect(screen.queryByRole("table")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Open project Hydra" }).closest("[data-project-card]"),
    ).not.toBeNull();

    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(screen.getByRole("table")).toBeTruthy();
  });

  it("names the destination and states the count in its one heading", () => {
    renderIndex();

    expect(headingCount()).toBe("Projects3 projects");
    // Stated once: the toolbar is controls, not a second place to read the count.
    expect(document.querySelector("[data-projects-toolbar] .summary")).toBeNull();
  });

  it("reports how much of the list a query is showing", () => {
    renderIndex();
    selectListView();

    fireEvent.change(screen.getByRole("searchbox", { name: "Search projects" }), {
      target: { value: "l" },
    });

    // "l" keeps Solo and Lamp.
    expect(headingCount()).toBe("Projects2 of 3 projects");
    expect(renderedRowIds()).toEqual(["p3", "p2"]);
  });

  it("reorders the rendered rows from a column header", () => {
    renderIndex();
    selectListView();
    expect(renderedRowIds()).toEqual(["p1", "p3", "p2"]);

    fireEvent.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(renderedRowIds()).toEqual(["p2", "p3", "p1"]);

    // And the toolbar's select agrees, because both read the one sort object.
    expect((screen.getByRole("combobox", { name: "Sort" }) as HTMLSelectElement).value).toBe(
      "name",
    );
    expect(screen.getByRole("button", { name: "Sort ascending" })).toBeTruthy();
  });

  it("says which licence matched nothing, and offers the way back", () => {
    const { rerender } = renderIndex();
    selectListView();

    fireEvent.click(screen.getByRole("button", { name: "Licence" }));
    const panel = screen.getByRole("group", { name: "Licence" });
    fireEvent.click(within(panel).getByRole("button", { name: "CC BY-SA" }));
    expect(renderedRowIds()).toEqual(["p3"]);

    // The live filter now hides every row: the list changed under it.
    rerender(<IndexHarness rows={[projects[0], projects[1]]} />);

    expect(screen.getByText("No projects have the licence “CC BY-SA”.")).toBeTruthy();
    expect(screen.getByText("All 2 projects are hidden by the current filter.")).toBeTruthy();
    // The toolbar offers the reset and so does the empty state; the page is not
    // claimed to be empty.
    const clearButtons = screen.getAllByRole("button", { name: "Clear filters" });
    expect(clearButtons).toHaveLength(2);
    expect(screen.queryByText("No projects yet.")).toBeNull();
    expect(headingCount()).toBe("Projects0 of 2 projects");

    fireEvent.click(clearButtons[1]);
    expect(renderedRowIds()).toEqual(["p1", "p2"]);
  });

  it("says the vault is empty only when it really holds no projects", () => {
    renderIndex({ rows: [] });

    expect(screen.getByText("No projects yet.")).toBeTruthy();
    expect(
      screen.getByText("Projects are collections of files from any folder."),
    ).toBeTruthy();
    expect(headingCount()).toBe("Projects0 projects");
  });

  it("withholds the create control from a role that cannot contribute", () => {
    renderIndex({ canContribute: false });

    expect(screen.queryByRole("button", { name: "New project" })).toBeNull();
    expect(screen.queryByRole("form", { name: "New project" })).toBeNull();
  });

  it("opens the create form on the name field and hands the name up on submit", async () => {
    const onCreateProject = vi.fn(async () => true);
    renderIndex({ onCreateProject });

    fireEvent.click(screen.getByRole("button", { name: "New project" }));
    const name = screen.getByRole("textbox", { name: "Project name" });
    expect(document.activeElement).toBe(name);

    fireEvent.change(name, { target: { value: " Fresh " } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));

    await vi.waitFor(() => expect(onCreateProject).toHaveBeenCalledWith("Fresh"));
    await vi.waitFor(() =>
      expect(screen.queryByRole("form", { name: "New project" })).toBeNull(),
    );
  });

  it("opens a project from its row's name button", () => {
    const { onOpenProject } = renderIndex();
    selectListView();

    fireEvent.click(screen.getByRole("button", { name: "Open project Lamp" }));
    expect(onOpenProject).toHaveBeenCalledWith("p3");
  });
});
