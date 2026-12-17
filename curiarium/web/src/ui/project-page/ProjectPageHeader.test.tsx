// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";

// The header mounts a real `PlaceDialog`/`OperationPanel` once the operator
// opens it, so the operations and vocabulary modules are mocked at the domain
// seam - the same idiom `ui/projects/PlaceDialog.test.tsx` installs. The
// originals are spread back so every other export keeps working.
const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
  getOperation: vi.fn(),
  undoOperation: vi.fn(),
  listOperations: vi.fn(),
}));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  planOperation: operationsApi.planOperation,
  submitOperation: operationsApi.submitOperation,
  getOperation: operationsApi.getOperation,
  undoOperation: operationsApi.undoOperation,
  listOperations: operationsApi.listOperations,
}));

const vocabularyApi = vi.hoisted(() => ({
  fetchVocabulary: vi.fn(),
  decideVocabulary: vi.fn(),
  undoVocabulary: vi.fn(),
}));
vi.mock("../../lib/api/vocabulary", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/vocabulary")>()),
  fetchVocabulary: vocabularyApi.fetchVocabulary,
  decideVocabulary: vocabularyApi.decideVocabulary,
  undoVocabulary: vocabularyApi.undoVocabulary,
}));

import type { Project } from "../../lib/api/projects";
import type { PlacementRow } from "../../lib/api/projects";
import ProjectPageHeader from "./ProjectPageHeader";

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: "A multi-part print",
    creator: "Ada",
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "local",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 3,
    metadata_json: {},
    total_size: 5120,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

const MOVABLE_ROW: PlacementRow = {
  path: "Unsorted/dragon.stl",
  name: "dragon.stl",
  project_id: "p1",
  proposed: "Arcane Guild/dragon.stl",
  maker: "Arcane Guild",
  rule: "maker-folder",
  import_area: false,
  blocked: null,
};

const BLOCKED_ROW: PlacementRow = {
  path: "Unsorted/goblin.stl",
  name: "goblin.stl",
  project_id: "p1",
  proposed: "Archvillain Games/goblin.stl",
  maker: "Archvillain Games",
  rule: "maker-folder",
  import_area: false,
  blocked: { maker: "Archvillain Games", href: "/review/vocabulary" },
};

function headerProps(
  overrides: Partial<ComponentProps<typeof ProjectPageHeader>> = {},
): ComponentProps<typeof ProjectPageHeader> {
  return {
    project: makeProject(),
    coverRel: null,
    canContribute: true,
    canDelete: true,
    downloadingZip: false,
    onDownloadZip: vi.fn(),
    onAddFiles: vi.fn(),
    onEdit: vi.fn(),
    onDelete: vi.fn(),
    showEnrich: false,
    onEnrich: vi.fn(),
    slicerLabel: null,
    onOpenInSlicer: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  // The panel's plan never settles: these cases assert the plan REQUEST and
  // that the maker preflight was skipped, not the plan's rendering.
  operationsApi.planOperation.mockReset();
  operationsApi.planOperation.mockImplementation(() => new Promise(() => {}));
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
  vocabularyApi.fetchVocabulary.mockReset();
  vocabularyApi.fetchVocabulary.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
});

describe("ProjectPageHeader placement door", () => {
  it("AC-1: renders no move door and no confirm link when there is no placement row", () => {
    const { rerender } = render(<ProjectPageHeader {...headerProps()} />);

    expect(document.querySelector("[data-project-place]")).toBeNull();
    expect(document.querySelector("[data-project-confirm-maker]")).toBeNull();

    rerender(<ProjectPageHeader {...headerProps({ placementRow: null })} />);
    expect(document.querySelector("[data-project-place]")).toBeNull();
    expect(document.querySelector("[data-project-confirm-maker]")).toBeNull();
  });

  it("AC-5: an in-place project is not a row at all, so the door stays absent", () => {
    render(<ProjectPageHeader {...headerProps({ placementRow: null, placementImportArea: "import" })} />);

    expect(document.querySelector("[data-project-place]")).toBeNull();
    expect(document.querySelector("[data-project-confirm-maker]")).toBeNull();
  });

  it("AC-6: a movable row offers the outcome-labelled move button and opens the path-scoped dialog", async () => {
    render(
      <ProjectPageHeader
        {...headerProps({ placementRow: MOVABLE_ROW, placementImportArea: "import" })}
      />,
    );

    const button = document.querySelector("[data-project-place]") as HTMLElement;
    expect(button).not.toBeNull();
    expect(button.textContent).toBe("Move 'dragon.stl' under 'Arcane Guild'");

    fireEvent.click(button);

    await waitFor(() =>
      expect(operationsApi.planOperation).toHaveBeenCalledWith({
        workflow: "relocate",
        target: "",
        params: { paths: [MOVABLE_ROW.path] },
      }),
    );
    expect(vocabularyApi.fetchVocabulary).not.toHaveBeenCalled();
  });

  it("AC-6: a blocked row offers the confirm-maker link and no move button", () => {
    render(
      <ProjectPageHeader
        {...headerProps({ placementRow: BLOCKED_ROW, placementImportArea: "import" })}
      />,
    );

    expect(document.querySelector("[data-project-place]")).toBeNull();
    const link = document.querySelector("[data-project-confirm-maker]") as HTMLElement;
    expect(link).not.toBeNull();
    expect(link.textContent).toBe("Confirm 'Archvillain Games' first");
    expect(link.getAttribute("href")).toBe("/review/vocabulary");
  });

  it("AC-6: a viewer gets neither the move button nor the confirm link", () => {
    const { rerender } = render(
      <ProjectPageHeader
        {...headerProps({
          canContribute: false,
          placementRow: MOVABLE_ROW,
          placementImportArea: "import",
        })}
      />,
    );

    expect(document.querySelector("[data-project-place]")).toBeNull();
    expect(document.querySelector("[data-project-confirm-maker]")).toBeNull();

    rerender(
      <ProjectPageHeader
        {...headerProps({
          canContribute: false,
          placementRow: BLOCKED_ROW,
          placementImportArea: "import",
        })}
      />,
    );
    expect(document.querySelector("[data-project-place]")).toBeNull();
    expect(document.querySelector("[data-project-confirm-maker]")).toBeNull();
  });
});
