// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The cover cell asks the grant cache for a signature and derives a url;
// neither is what this suite is about, so both are stubbed at their modules.
vi.mock("../../lib/useFileGrants", () => ({ useFileGrants: () => true }));
vi.mock("../../lib/api/mediaUrls", () => ({ fileUrl: (rel: string) => `/${rel}` }));
vi.mock("../ModelViewer", () => ({
  ModelSnapshot: () => React.createElement("span", { "data-model-snapshot": "" }),
  generateModelSnapshot: vi.fn(),
}));

// The door's two calls are the only writes this pane may make, so they are
// mocked at their domain module.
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

import type { BundleDetectItem } from "../../lib/api/bundles";
import type { Operation, OperationPlan } from "../../lib/api/operations";
import BundleDetailPanel from "./BundleDetailPanel";
import type { LibraryScanState } from "./useLibraryScan";

const planOperationMock = vi.mocked(operationsApi.planOperation);
const submitOperationMock = vi.mocked(operationsApi.submitOperation);

const CREATE_DOOR = "Create project";

function makeRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return {
    key: "import/Moai",
    rel_path: "import/Moai",
    title: "Moai",
    name_suggestion: "Moai statue",
    creator: "sculpteo",
    licence: "CC BY",
    licence_url: "https://creativecommons.org/licenses/by/4.0/",
    source_url: "https://www.thingiverse.com/thing:2493386",
    detector: "engine:one-project",
    confidence: "high",
    metadata_shape: "one-project",
    description_excerpt: "A carved head.",
    model_count: 3,
    image_count: 1,
    text_count: 2,
    other_count: 0,
    archive_count: 0,
    cover: { asset_id: null, rel_path: "moai.stl", reason: "first-model", url: null, thumb_url: null },
    images: [],
    status: "ready",
    blocked_reason: null,
    groups: [],
    archive: null,
    dismissed: false,
    existing_project_id: null,
    existing_project_name: null,
    assets_total: 6,
    matches: [
      {
        shape: "one-project",
        rule: "engine:one-project",
        confidence: "high",
        model_count: 3,
        image_count: 1,
        text_count: 2,
        other_count: 0,
        note: null,
        creatable: true,
      },
      {
        shape: "manual",
        rule: "manual",
        confidence: "low",
        model_count: 3,
        image_count: 1,
        text_count: 2,
        other_count: 0,
        note: null,
        creatable: true,
      },
    ],
    ...overrides,
  };
}

type Props = React.ComponentProps<typeof BundleDetailPanel>;

function makeScanState(): LibraryScanState {
  return {
    scan: {
      running: false,
      started_at: 1_700_000_000,
      finished_at: 1_700_000_010,
      scope: "",
      registered: 3,
      known: 1,
      ignored: 0,
      missing: 0,
      failed: 0,
      errors: [],
    },
    running: false,
    error: null,
    loaded: true,
    refresh: vi.fn(),
    adopt: vi.fn(),
  };
}

/** The plan a `create-project` door is issued from. The create-project planners
 *  never populate `projects` (that field belongs to split-and-create and
 *  extract-and-create), so the wire shape is `creates: 1, projects: []`. */
function createPlan(target: string): OperationPlan {
  return {
    plan_id: `plan-create:${target}`,
    workflow: "create-project",
    target,
    steps: [{ index: 0, op: "create-project", summary: "create 1 project" }],
    review: {
      workflow: "create-project",
      target,
      moves: 0,
      creates: 1,
      adopts: 0,
      deletes: 0,
      members: 6,
      groups: [],
      cover: null,
      excluded: [],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [],
    },
  };
}

function createdOperation(target: string): Operation {
  return {
    id: `op-create:${target}`,
    workflow: "create-project",
    target,
    status: "done",
    submitted_by: "ada",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:01Z",
    finished_at: "2026-01-01T00:00:02Z",
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [
      {
        index: 0,
        op: "create-project",
        status: "done",
        result: { status: "created", name: "Moai statue", project_id: "project-moai" },
        error: null,
        started_at: null,
        finished_at: null,
      },
    ],
  };
}

function renderPanel(overrides: Partial<Props> = {}) {
  const handlers = {
    onNameChange: vi.fn(),
    onChooseShape: vi.fn(),
    onToggleGroupExclusion: vi.fn(),
    onOpenGuided: vi.fn(),
    onDismiss: vi.fn(),
    onEnrich: vi.fn(),
    onArranged: vi.fn(),
    onArchiveCreated: vi.fn(),
    onCreated: vi.fn(),
    onScanChanged: vi.fn(),
    onUnauthorized: vi.fn(),
  };
  const props: Props = {
    row: makeRow(),
    position: 1,
    total: 4,
    canContribute: true,
    canScan: false,
    scan: makeScanState(),
    nameValue: "Moai statue",
    name: "Moai statue",
    shape: undefined,
    excluded: [],
    guidedOpen: false,
    actionsLocked: false,
    theme: "light",
    ...handlers,
    ...overrides,
  };
  const view = render(<BundleDetailPanel {...props} />);
  return { ...view, ...handlers };
}

/** Every `create-project` plan this pane asked for. */
function createPlans(): unknown[] {
  return planOperationMock.mock.calls.filter(
    ([input]) => (input as { workflow: string }).workflow === "create-project",
  );
}

function createDoor(): HTMLButtonElement {
  return screen.getByRole("button", { name: CREATE_DOOR }) as HTMLButtonElement;
}

beforeEach(() => {
  planOperationMock.mockReset();
  planOperationMock.mockImplementation(async input => createPlan(input.target));
  submitOperationMock.mockReset();
  submitOperationMock.mockImplementation(async () => createdOperation("import/Moai"));
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe("BundleDetailPanel facts", () => {
  it("renders the whole row: counts, cover, metadata, licence and excerpt", () => {
    renderPanel();

    expect(screen.getByRole("heading", { name: "Moai" })).toBeTruthy();
    expect(screen.getByText("import/Moai")).toBeTruthy();
    // The inspector is sections, not one flat fact list: the position line, the
    // state badge and the confidence badge come first, then the labelled facts.
    expect(screen.getByText("1 of 4 \u00b7 j/k to move")).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(screen.getByTitle("Matched by the one-project rule").textContent).toBe(
      "High confidence",
    );

    // The counts line and the chosen shape's census both state the files.
    expect(screen.getAllByText(/3 models/).length).toBeGreaterThan(0);
    expect(screen.getByText("In the archive")).toBeTruthy();
    expect(screen.getByText("sculpteo")).toBeTruthy();
    expect(screen.getByText("CC BY")).toBeTruthy();
    expect(screen.getByText("A carved head.")).toBeTruthy();
    // Every labelled fact is a real term/definition pair.
    const terms = Array.from(document.querySelectorAll(".kv dt")).map(node => node.textContent);
    expect(terms).toEqual(["Source", "In the archive", "Cover", "Creator", "Licence", "Excerpt"]);
  });

  it("asks for a selection when there is no active row", () => {
    renderPanel({ row: null });

    expect(screen.getByText("Select a bundle to see its details.")).toBeTruthy();
    // No row, no controls at all.
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("names the row a project holds, and offers it no create", () => {
    renderPanel({
      row: makeRow({ existing_project_id: "p-1", existing_project_name: "Moai statue" }),
    });

    // The line is spoken twice on purpose: as a fact row and as the primary
    // slot's sentence, where a door would have stood.
    expect(screen.getAllByText("Already created as project Moai statue").length).toBe(2);
    expect(screen.queryByRole("button", { name: CREATE_DOOR })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("keeps the name field and the shape chooser beside the facts", () => {
    const panel = renderPanel();

    const name = screen.getByRole("textbox", { name: "Name for Moai" }) as HTMLInputElement;
    expect(name.value).toBe("Moai statue");
    fireEvent.change(name, { target: { value: "Renamed" } });
    expect(panel.onNameChange).toHaveBeenCalledWith("Renamed");

    const chooser = screen.getByRole("radiogroup", { name: "Import as" });
    expect(within(chooser).getAllByRole("radio")).toHaveLength(2);
    fireEvent.click(within(chooser).getAllByRole("radio")[1]);
    expect(panel.onChooseShape).toHaveBeenCalledWith("manual");
  });

  it("offers no checkbox for a group the server would refuse to exclude", () => {
    renderPanel({
      row: makeRow({
        metadata_shape: "compound",
        groups: [
          { name: "Gearbox", model_count: 1, foreign: true, separable: true },
          { name: "Body", model_count: 2, foreign: false, separable: true },
        ],
        matches: [
          {
            shape: "compound",
            rule: "engine:compound",
            confidence: "high",
            model_count: 3,
            image_count: 1,
            text_count: 2,
            other_count: 0,
            note: null,
            creatable: true,
          },
        ],
      }),
    });

    const block = screen.getByRole("group", { name: "Groups in this bundle" });
    // Only the foreign, separable group can be left out.
    expect(within(block).getAllByRole("checkbox")).toHaveLength(1);
    expect(within(block).getByRole("checkbox", { name: "Include Gearbox" })).toBeTruthy();
  });
});

describe("BundleDetailPanel create door", () => {
  it("asks for a create-project plan on press, shows the review, and submits only the plan id", async () => {
    const panel = renderPanel();

    // Nothing is planned on mount: moving the active row must never post a plan
    // the operator did not ask for.
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(submitOperationMock).not.toHaveBeenCalled();

    fireEvent.click(createDoor());

    await waitFor(() => expect(planOperationMock).toHaveBeenCalledTimes(1));
    expect(planOperationMock).toHaveBeenCalledWith({
      workflow: "create-project",
      target: "import/Moai",
      params: { name: "Moai statue", bundle: { auto: true } },
    });

    // The review the server computed, with one action named for the outcome.
    const review = await screen.findByRole("group", { name: "Create a project review" });
    expect(within(review).getByText("create 1 project")).toBeTruthy();
    expect(submitOperationMock).not.toHaveBeenCalled();

    fireEvent.click(
      within(review).getByRole("button", { name: "Create 'Moai statue' from 6 files" }),
    );

    // ONE submit, and the plan id is the whole approval.
    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
    const [submitted] = submitOperationMock.mock.calls[0];
    expect(Object.keys(submitted).sort()).toEqual(["idempotencyKey", "planId"]);
    expect(submitted.planId).toBe("plan-create:import/Moai");

    // The host hears the project the create step named, once.
    await waitFor(() => expect(panel.onCreated).toHaveBeenCalledWith("project-moai"));
    expect(panel.onCreated).toHaveBeenCalledTimes(1);
  });

  it("offers no create at all from a row that is not creatable", async () => {
    renderPanel({
      row: makeRow({
        status: "blocked",
        blocked_reason: "archive_only",
        archive: { rel_path: "import/Moai.zip", twin_verified: false },
      }),
    });

    // The row's ONE door is the extract-and-create panel, so the create trigger
    // is absent rather than dead. The panel plans on mount, and its plan is the
    // extraction, never a create this row cannot have.
    expect(screen.queryByRole("button", { name: CREATE_DOOR })).toBeNull();
    expect(createPlans()).toHaveLength(0);
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith(
        expect.objectContaining({ workflow: "extract-and-create" }),
      ),
    );
    expect(screen.getByRole("button", { name: /^Extract and create / })).toBeTruthy();
  });

  it("puts the archive row's one action above the plan it approves", async () => {
    // Catches the mutation this order exists for: the action is rendered after the
    // whole narration again, so the row's ONE outcome falls under the fold (the
    // archive primary measured y=1419 in a 900px viewport).
    renderPanel({
      row: makeRow({
        status: "blocked",
        blocked_reason: "archive_only",
        archive: { rel_path: "import/Moai.zip", twin_verified: false },
      }),
    });

    // The archive door plans on mount, so the review arrives asynchronously.
    const heading = await screen.findByRole("heading", { name: "What will happen" });
    // Scoped to the primary slot: this pane ALSO renders its own
    // `.review-detail-actions` for its secondary controls, so an unscoped count
    // would be the wrong assertion.
    const primary = document.querySelector("[data-bundle-primary]") as HTMLElement;
    expect(primary.contains(heading)).toBe(true);

    const actions = Array.from(primary.querySelectorAll(".review-detail-actions"));
    expect(actions).toHaveLength(1);
    const primaries = within(actions[0] as HTMLElement).getAllByRole("button");
    expect(primaries).toHaveLength(1);
    expect(primaries[0].textContent).toMatch(/^Extract and create /);

    expect(
      primaries[0].compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("shuts the door while a write owns the queue, and plans nothing", () => {
    renderPanel({ actionsLocked: true });

    expect(createDoor().disabled).toBe(true);
    // A busy queue outranks every precondition: the door says what it is waiting
    // for rather than blaming the row.
    expect(createDoor().title).toBe("Another write is in progress");
    fireEvent.click(createDoor());
    expect(planOperationMock).not.toHaveBeenCalled();
  });

  it("gives each of the three blocking predicates its own sentence", async () => {
    // A shut door is three different situations, and one sentence for all three
    // would leave the operator guessing which. Built from the fixtures above:
    // a locked queue, a chosen shape the server cannot enact (`creatable: false`
    // on the `manual` match), and a row the server cannot create at all.
    // The busy queue keeps the door, refused with its reason.
    const lockedView = renderPanel({ actionsLocked: true });
    expect(createDoor().disabled).toBe(true);
    expect(createDoor().title).toBe("Another write is in progress");
    lockedView.unmount();

    // A chosen shape the server cannot enact gets a SENTENCE and no door at all.
    const arrangingView = renderPanel({
      shape: "manual",
      row: makeRow({
        matches: [
          {
            shape: "one-project",
            rule: "engine:one-project",
            confidence: "high",
            model_count: 3,
            image_count: 1,
            text_count: 2,
            other_count: 0,
            note: "the folder holds one project already",
            creatable: true,
          },
          {
            shape: "manual",
            rule: "manual",
            confidence: "low",
            model_count: 3,
            image_count: 1,
            text_count: 2,
            other_count: 0,
            note: "more than one project could be made from this folder",
            creatable: false,
          },
        ],
      }),
    });
    expect(screen.queryByRole("button", { name: CREATE_DOOR })).toBeNull();
    expect(document.querySelector(".review-primary-reason")?.textContent).toBe(
      "more than one project could be made from this folder",
    );
    arrangingView.unmount();

    // A row the server cannot create is offered its own door instead.
    renderPanel({
      row: makeRow({
        status: "blocked",
        blocked_reason: "archive_only",
        archive: { rel_path: "import/Moai.zip", twin_verified: false },
      }),
    });
    expect(screen.queryByRole("button", { name: CREATE_DOOR })).toBeNull();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Extract and create / })).toBeTruthy(),
    );
  });

  it("gives a viewer the facts and no door", () => {
    renderPanel({ canContribute: false });

    expect(screen.getByRole("heading", { name: "Moai" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: CREATE_DOOR })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Import as" })).toBeTruthy();
  });
});

describe("BundleDetailPanel other doors", () => {
  it("hands Dismiss and Enrich to the host", () => {
    // A source page and a gap: the enrichment door is offered only when both hold.
    const panel = renderPanel({ row: makeRow({ licence: null, licence_url: null }) });

    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(panel.onDismiss).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Enrich from source page" }));
    expect(panel.onEnrich).toHaveBeenCalledTimes(1);
  });

  it("opens the guided panel from the review button", () => {
    // A medium row is a guided import rather than a one-step AUTO, which is the
    // door that reads "Review and import".
    const panel = renderPanel({ row: makeRow({ confidence: "medium" }) });

    fireEvent.click(screen.getByRole("button", { name: "Review and import" }));

    expect(panel.onOpenGuided).toHaveBeenCalledTimes(1);
  });

  it("offers Review first beside the one-step door on a high row", () => {
    const panel = renderPanel();

    fireEvent.click(screen.getByRole("button", { name: "Review first" }));

    expect(panel.onOpenGuided).toHaveBeenCalledTimes(1);
  });

  it("says why a row offers no enrichment, instead of a dead button", () => {
    // No source page AND a gap to fill: the sentence is the row's own refusal.
    renderPanel({
      row: makeRow({ source_url: null, licence: null, licence_url: null }),
    });

    expect(screen.queryByRole("button", { name: /Enrich|Re-check/ })).toBeNull();
    expect(document.querySelector("[data-bundle-enrich-reason]")).toBeTruthy();
  });
});
