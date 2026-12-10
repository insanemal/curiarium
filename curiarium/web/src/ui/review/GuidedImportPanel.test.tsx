// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// The panel imports the domain module directly, so the mock lives there. The
// original is spread back so every other export keeps working - `enrichBundles`
// included: enrichment is one `enrich` OPERATION now, and the adapter that plans,
// submits and polls it is the code under test here, so its own reads are the
// operations mock below rather than a stubbed function.
// The split door the panel mounts reads its own domain module, so its calls are
// mocked there. The original is spread back so every other export keeps working.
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

import type { BundleDetectItem, BundleMatch } from "../../lib/api/bundles";
import {
  getOperation,
  listOperations,
  planOperation,
  submitOperation,
  type Operation,
  type OperationPlan,
} from "../../lib/api/operations";
import { UnauthorizedError } from "../../lib/api/http";
import { resetToasts } from "../../lib/toast";
import Toaster from "../Toaster";
import GuidedImportPanel from "./GuidedImportPanel";

const planOperationMock = vi.mocked(planOperation);
const submitOperationMock = vi.mocked(submitOperation);
const getOperationMock = vi.mocked(getOperation);
const listOperationsMock = vi.mocked(listOperations);

const LARGE_IMAGE = {
  asset_id: "img-large",
  rel_path: "images/b.jpg",
  url: "/file/img-large/b.jpg",
  thumb_url: null,
};
const SMALL_IMAGE = {
  asset_id: "img-small",
  rel_path: "images/a.jpg",
  url: "/file/img-small/a.jpg",
  thumb_url: null,
};

const ONE_PROJECT: BundleMatch = {
  shape: "one-project",
  rule: "engine:one-project",
  confidence: "high",
  model_count: 3,
  image_count: 2,
  text_count: 1,
  other_count: 0,
  note: null,
  creatable: true,
};

const SPLIT_TOP_FOLDERS: BundleMatch = {
  shape: "split-top-folders",
  rule: "engine:split-top-folders",
  confidence: "low",
  model_count: 3,
  image_count: 2,
  text_count: 1,
  other_count: 0,
  note: "needs arranging first: 2 parts become separate projects",
  creatable: false,
};

function makeRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  const row: BundleDetectItem = {
    key: "import/Renamed Moai",
    rel_path: "import/Renamed Moai",
    title: "Renamed Moai",
    name_suggestion: "Renamed Moai",
    creator: null,
    licence: null,
    licence_url: null,
    source_url: null,
    detector: "engine:one-project",
    confidence: "high",
    metadata_shape: "one-project",
    description_excerpt: null,
    model_count: 3,
    image_count: 2,
    text_count: 1,
    other_count: 0,
    archive_count: 1,
    cover: {
      asset_id: "img-large",
      rel_path: "images/b.jpg",
      reason: "largest-image",
      url: "/file/img-large/b.jpg",
      thumb_url: null,
    },
    assets_total: 6,
    status: "ready",
    blocked_reason: null,
    archive: null,
    existing_project_id: null,
    existing_project_name: null,
    dismissed: false,
    metadata_suggestions: [
      { field: "licence", value: "CC BY-NC", where: "README.txt", confidence: "high" },
      {
        field: "source_url",
        value: "https://www.thingiverse.com/thing:2493386",
        where: "manual.pdf p2",
        confidence: "medium",
      },
    ],
    provenance: {
      candidates: [
        {
          url: "https://www.thingiverse.com/thing:2493386",
          provider: "thingiverse",
          subject_id: "2493386",
          where: "manual.pdf p2",
          confidence: "medium",
          also_in: [{ where: "README.txt", confidence: "low" }],
        },
      ],
      unresolved: [],
      confidence: "medium",
    },
    cover_candidates: [
      {
        rel_path: "images/b.jpg",
        reason: "largest-image",
        bytes: 900,
        asset_id: "img-large",
        url: "/file/img-large/b.jpg",
        thumb_url: null,
      },
      {
        rel_path: "images/a.jpg",
        reason: "largest-image",
        bytes: 400,
        asset_id: "img-small",
        url: "/file/img-small/a.jpg",
        thumb_url: null,
      },
    ],
    images: [LARGE_IMAGE, SMALL_IMAGE],
    matches: [ONE_PROJECT, SPLIT_TOP_FOLDERS],
  };
  return { ...row, ...overrides };
}

/** The SAME row under another key: a fixture that hardcoded one key would pass
 *  the single-key tests and fail this one. */
function makeRenamedTwin(): BundleDetectItem {
  return makeRow({
    key: "import/Renamed Moai (copy)",
    rel_path: "import/Renamed Moai (copy)",
    title: "Renamed Moai (copy)",
    name_suggestion: "Renamed Moai (copy)",
  });
}

/** A split the server planned: two hoists and the two projects they make, so
 *  the panel has a list to read and one action to offer. */
function makePlan(overrides: Partial<OperationPlan> = {}): OperationPlan {
  return {
    plan_id: "plan-1",
    workflow: "split-and-create",
    target: "import/Renamed Moai",
    steps: [],
    review: {
      workflow: "split-and-create",
      target: "import/Renamed Moai",
      moves: 2,
      creates: 2,
      adopts: 0,
      deletes: 0,
      members: 4,
      groups: [],
      cover: null,
      excluded: [],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [
        { source: "Container/Alpha", target: "Alpha", kind: "dir", action: "hoist" },
        { source: "Container/Beta", target: "Beta", kind: "dir", action: "hoist" },
      ],
      projects: [
        { name: "Alpha", root: "Alpha", members: 2 },
        { name: "Beta", root: "Beta", members: 2 },
      ],
    },
    ...overrides,
  };
}

/** The plan the server issues for one bundle's enrichment: one `enrich` step, no
 *  moves and no creates, because enrichment writes no files. */
function makeEnrichPlan(): OperationPlan {
  const base = makePlan();
  return {
    ...base,
    plan_id: "plan-enrich",
    workflow: "enrich",
    target: "",
    steps: [{ index: 0, op: "enrich", summary: "Read the source page for 1 bundle" }],
    review: {
      ...base.review,
      workflow: "enrich",
      target: "",
      moves: 0,
      creates: 0,
      members: 0,
      move_list: [],
      projects: [],
    },
  };
}

/** One `enrich` operation row on the ledger, for the status under test. */
function makeEnrichOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-enrich",
    workflow: "enrich",
    target: "",
    status: "done",
    submitted_by: "operator",
    created_at: "2026-11-26T00:00:00Z",
    started_at: "2026-11-26T00:00:00Z",
    finished_at: "2026-11-26T00:00:01Z",
    error: null,
    undo_state: "none",
    superseded_by: null,
    steps: [
      {
        index: 0,
        op: "enrich",
        status: "done",
        result: null,
        error: null,
        started_at: "2026-11-26T00:00:00Z",
        finished_at: "2026-11-26T00:00:01Z",
      },
    ],
    ...overrides,
  };
}

/** The plan the server issues for one create. The plan names the one project the
 *  create will make: its name (the door's submitted name), root and member
 *  count. The panel's door is the shared operation surface, so this is the only
 *  body a create can come from. */
function makeCreatePlan(target: string, name: string): OperationPlan {
  const base = makePlan();
  return {
    ...base,
    plan_id: `plan-create:${target}`,
    workflow: "create-project",
    target,
    steps: [{ index: 0, op: "create-project", summary: "create 1 project" }],
    review: {
      ...base.review,
      workflow: "create-project",
      target,
      moves: 0,
      creates: 1,
      members: 3,
      move_list: [],
      projects: [{ name, root: target, members: 3 }],
    },
  };
}

/** The name a create door submits, or the target's last path segment when it
 *  submits none - the same one project the server would plan. */
function createPlanName(target: string, params?: Record<string, unknown>): string {
  const submitted = params?.name;
  if (typeof submitted === "string" && submitted.trim() !== "") return submitted.trim();
  return target.split("/").pop() ?? target;
}

/** One `create-project` operation row. */
function makeCreateOperation(target: string): Operation {
  return {
    ...makeEnrichOperation(),
    id: "op-create",
    workflow: "create-project",
    target,
    steps: [
      {
        index: 0,
        op: "create-project",
        status: "done",
        result: { status: "created", name: "Renamed Moai", project_id: "project-1" },
        error: null,
        started_at: null,
        finished_at: null,
      },
    ],
  };
}

/** A row whose TITLE suggestion differs from both the engine's name suggestion
 *  and any text a test types: three distinct strings, so an assertion can never
 *  pass by printing the wrong one. */
const TITLE_SUGGESTION = "Desk lamp, in the page's own words";
const TYPED_NAME = "Desk lamp MK2 (operator typed)";
const DETAIL_PANE_NAME = "Typed in the detail pane";

function makeTitleRow(): BundleDetectItem {
  return makeRow({
    name_suggestion: "Desk lamp, the engine's guess",
    metadata_suggestions: [
      { field: "title", value: TITLE_SUGGESTION, where: "README.txt", confidence: "high" },
      { field: "licence", value: "CC BY-NC", where: "README.txt", confidence: "high" },
    ],
  });
}

function titleBoxValue(): string | null | undefined {
  return suggestionBox("title").querySelector("[data-suggestion-value]")?.textContent;
}

function nameReadout(): string | null {
  return document.querySelector("[data-name-readout]")?.textContent ?? null;
}

/** Edit Title -> type -> Save, exactly as an operator does it. */
function typeTitle(value: string): void {
  fireEvent.click(suggestionBox("title").querySelector("[data-suggestion-edit]") as HTMLElement);
  fireEvent.change(document.querySelector("[data-suggestion-edit-input]") as HTMLElement, {
    target: { value },
  });
  fireEvent.click(document.querySelector("[data-suggestion-save]") as HTMLElement);
}

/** The host's name, made observable. "The panel is controlled" is only a
 *  claim a test can check if the string the box prints is the host's and the
 *  host's own value can be read back. Absent for a viewer, so the viewer test
 *  still proves the whole door renders nothing. */
type HarnessProps = {
  row: BundleDetectItem;
  /** The host's name at mount: the detail pane's draft, as the view hands it. */
  initialName?: string;
  canContribute?: boolean;
  onChanged?: () => void;
  onUnauthorized?: () => void;
};

function Harness({
  row,
  initialName,
  canContribute = true,
  onChanged,
  onUnauthorized,
}: HarnessProps): React.ReactElement {
  const [name, setName] = React.useState(initialName ?? row.name_suggestion);
  return (
    <>
      <GuidedImportPanel
        row={row}
        canContribute={canContribute}
        name={name}
        onNameChange={setName}
        onChanged={onChanged}
        onUnauthorized={onUnauthorized}
      />
      {canContribute && <span data-name-readout="true">{name}</span>}
      <Toaster />
    </>
  );
}

function renderPanel(
  row: BundleDetectItem = makeRow(),
  props: Omit<HarnessProps, "row"> = {},
): ReturnType<typeof render> {
  return render(<Harness row={row} {...props} />);
}

function applyButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: "Import project" }) as HTMLButtonElement;
}

async function waitForApply(): Promise<void> {
  await waitFor(() => expect(applyButton().disabled).toBe(false));
}

/** Every `create-project` plan this panel asked for. */
function createPlans(): Array<{ workflow: string; target: string; params?: Record<string, unknown> }> {
  return planOperationMock.mock.calls
    .map(([input]) => input as { workflow: string; target: string; params?: Record<string, unknown> })
    .filter(input => input.workflow === "create-project");
}

/** Press the panel's create door and hand back the params it planned. */
async function pressImport(): Promise<{ name: string; bundle: Record<string, unknown> }> {
  fireEvent.click(applyButton());
  await waitFor(() => expect(createPlans().length).toBeGreaterThan(0));
  const plans = createPlans();
  return plans[plans.length - 1].params as { name: string; bundle: Record<string, unknown> };
}

/** One systems suggestion row, found by the VALUE it proposes: several rows
 *  share `field === "systems"`, so the field alone cannot name one. */
function systemRow(value: string): HTMLElement {
  const rows = Array.from(
    document.querySelectorAll('[data-suggestion][data-suggestion-field="systems"]'),
  );
  const row = rows.find(
    element => element.querySelector("[data-suggestion-value]")?.textContent === value,
  );
  if (!row) throw new Error(`no systems suggestion for ${value}`);
  return row as HTMLElement;
}

/** A row whose evidence supports catalogue systems - the panel's one
 *  MULTI-VALUED suggestion list. */
function makeSystemsRow(values: string[]): BundleDetectItem {
  return makeRow({
    systems_suggestions: values.map(value => ({
      field: "systems",
      value,
      where: "README.txt",
      confidence: "high",
    })),
  });
}

function suggestionBox(field: string): HTMLElement {
  const box = document.querySelector(`[data-suggestion][data-suggestion-field="${field}"]`);
  expect(box).not.toBeNull();
  return box as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetToasts();
  // The split door plans on mount when it is offered, so every test's read must
  // resolve; the shared panels' in-flight lookup is a read too, and nothing is
  // running for a fresh target.
  planOperationMock.mockImplementation(async input =>
    input.workflow === "create-project"
      ? makeCreatePlan(input.target, createPlanName(input.target, input.params))
      : makePlan(),
  );
  listOperationsMock.mockReset();
  listOperationsMock.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe("GuidedImportPanel", () => {
  it("renders nothing and asks for nothing for a viewer", () => {
    const { container } = renderPanel(makeRow(), { canContribute: false });

    expect(container.firstChild).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();
  });

  it("shows a PDF-sourced suggestion with its source and keeps it visually distinct from a fact", async () => {
    renderPanel();

    const suggestion = suggestionBox("source_url");
    expect(suggestion.querySelector("[data-suggestion-source]")?.textContent).toBe(
      "Suggested from manual.pdf p2",
    );
    expect(suggestion.querySelector("[data-suggestion-source]")?.textContent).toContain(
      "manual.pdf p2",
    );
    expect(suggestion.querySelector("[data-suggestion-tag]")?.textContent).toBe("Suggested");
    expect(suggestion.querySelector("[data-suggestion-value]")?.textContent).toBe(
      "https://www.thingiverse.com/thing:2493386",
    );

    const facts = document.querySelector("[data-guided-facts]") as HTMLElement;
    expect(facts).not.toBeNull();
    expect(facts.textContent).toContain("The app measured:");

    // The distinction is visual: a suggestion is dashed, a measured fact is not.
    expect(suggestion.className).toContain("border-dashed");
    expect(facts.className).not.toContain("border-dashed");
  });

  it("uses an accepted source as the project's source_url", async () => {
    renderPanel();
    await waitForApply();

    fireEvent.change(document.querySelector("[data-guided-source-url]") as HTMLElement, {
      target: { value: "https://example.test/thing/1" },
    });
    fireEvent.click(document.querySelector("[data-guided-accept-source]") as HTMLElement);
    const params = await pressImport();

    expect(params.bundle.metadata).toEqual({ source_url: "https://example.test/thing/1" });
  });

  it("shows a suggestion as accepted after the accept click", async () => {
    renderPanel();

    fireEvent.click(
      suggestionBox("licence").querySelector("[data-suggestion-accept]") as HTMLElement,
    );

    const accepted = suggestionBox("licence");
    expect(accepted.getAttribute("data-suggestion-accepted")).toBe("true");
    expect(accepted.textContent).toContain("Accepted");
    expect(accepted.querySelector("[data-suggestion-accept]")).toBeNull();
  });

  it("writes only the suggestions the operator accepted", async () => {
    renderPanel();
    await waitForApply();

    // Nothing pre-accepted: an empty metadata map means nothing outside it is written.
    const first = await pressImport();
    // The chosen shape IS the recommendation, so it is omitted: the body stays
    // byte-identical to the one that never mentioned `shape`.
    expect(first).toEqual({ name: "Renamed Moai", bundle: { metadata: {} } });

    cleanup();
    planOperationMock.mockClear();
    renderPanel();
    await waitForApply();

    fireEvent.click(suggestionBox("licence").querySelector("[data-suggestion-accept]") as HTMLElement);
    const second = await pressImport();

    expect(second).toEqual({
      name: "Renamed Moai",
      bundle: { metadata: { licence: "CC BY-NC" } },
    });
  });

  it("applies the operator's cover and shape, not the recommendation", async () => {
    const row = makeRow({
      detector: "engine:git-project",
      metadata_shape: "git-project",
      matches: [
        { ...ONE_PROJECT, shape: "git-project", rule: "engine:git-project" },
        ONE_PROJECT,
      ],
    });
    renderPanel(row);
    await waitForApply();

    fireEvent.click(document.querySelector('[data-guided-shape="one-project"]') as HTMLElement);
    expect(
      (document.querySelector('[data-guided-shape="one-project"]') as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.click(document.querySelector('[data-guided-cover-asset="img-small"]') as HTMLElement);
    await waitForApply();

    const params = await pressImport();

    expect(params).toEqual({
      name: "Renamed Moai",
      bundle: {
        shape: "one-project",
        cover: { mode: "asset", asset_id: "img-small" },
        metadata: {},
      },
    });
    // Guided never claims AUTO: that band is the engine's alone.
    expect(params.bundle).not.toHaveProperty("auto");
  });

  it("shows a system suggestion as a Suggested Systems row and accepts it", async () => {
    renderPanel(makeSystemsRow(["DragonLock"]));
    await waitForApply();

    const row = systemRow("DragonLock");
    // The shared suggestion grammar: the badge, the value and the provenance
    // line, exactly as a scalar field renders them.
    expect(row.querySelector("[data-suggestion-tag]")?.textContent).toBe("Suggested");
    expect(row.textContent).toContain("Systems");
    expect(row.querySelector("[data-suggestion-value]")?.textContent).toBe("DragonLock");
    expect(row.querySelector("[data-suggestion-source]")?.textContent).toContain("README.txt");

    fireEvent.click(row.querySelector("[data-suggestion-accept]") as HTMLElement);
    const params = await pressImport();

    // The create item's OWN key, and never a metadata key.
    expect(params.bundle.systems).toEqual(["DragonLock"]);
    expect(params.bundle.metadata ?? {}).not.toHaveProperty("systems");
  });

  it("carries every accepted system, because the field is multi-valued", async () => {
    renderPanel(makeSystemsRow(["DragonLock", "OpenForge"]));
    await waitForApply();

    // Accepting one must not replace the other: this is the first suggestion
    // whose field may hold several values.
    fireEvent.click(
      systemRow("DragonLock").querySelector("[data-suggestion-accept]") as HTMLElement,
    );
    fireEvent.click(
      systemRow("OpenForge").querySelector("[data-suggestion-accept]") as HTMLElement,
    );
    const params = await pressImport();

    expect(params.bundle.systems).toEqual(["DragonLock", "OpenForge"]);
    expect(params.bundle.metadata ?? {}).not.toHaveProperty("systems");
  });

  it("writes nothing when a system suggestion is dismissed", async () => {
    renderPanel(makeSystemsRow(["DragonLock", "OpenForge"]));
    await waitForApply();

    fireEvent.click(systemRow("DragonLock").querySelector("[data-suggestion-dismiss]") as HTMLElement);
    expect(document.querySelector("[data-suggestion-dismissed]")?.textContent).toContain(
      "DragonLock",
    );
    const params = await pressImport();

    // Nothing accepted, so the key is absent rather than an empty list.
    expect(params.bundle).not.toHaveProperty("systems");
    expect(params.bundle.metadata ?? {}).not.toHaveProperty("systems");
  });

  it("hands a split to the split door and never plans a create", async () => {
    renderPanel();
    await waitForApply();

    // Nothing is planned while the row's shape is one the server can enact.
    expect(planOperationMock).not.toHaveBeenCalled();

    fireEvent.click(document.querySelector('[data-guided-shape="split-top-folders"]') as HTMLElement);

    expect(screen.getByText(/Needs arranging:/)).toBeTruthy();
    // The panel that owns the WRITE is the one that plans: this panel no longer
    // fetches a second copy of the same move list.
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "split-and-create",
        target: "import/Renamed Moai",
        params: { shape: "split-top-folders" },
      }),
    );
    await waitFor(() => expect(document.querySelectorAll("[data-split-move]")).toHaveLength(2));
    const moves = Array.from(document.querySelectorAll("[data-split-move]")).map(
      node => node.textContent,
    );
    expect(moves[0]).toContain('move "Container/Alpha" -> "Alpha"');
    expect(moves[1]).toContain('move "Container/Beta" -> "Beta"');

    // The door that CAN move the bytes is right beside the disabled import.
    expect(document.querySelector("[data-split-action-button]")).toBeTruthy();
    expect(applyButton().disabled).toBe(true);
    fireEvent.click(applyButton());
    expect(createPlans()).toHaveLength(0);
  });

  it("narrates the create the operation ran, then offers the door again", async () => {
    const onChanged = vi.fn();
    submitOperationMock.mockResolvedValue(makeCreateOperation("import/Renamed Moai"));
    getOperationMock.mockResolvedValue(makeCreateOperation("import/Renamed Moai"));
    renderPanel(makeRow(), { onChanged });
    await waitForApply();

    fireEvent.click(applyButton());
    await waitFor(() => expect(createPlans()).toHaveLength(1));
    fireEvent.click(await screen.findByRole("button", { name: "Create 'Renamed Moai' from 3 files" }));

    // The done line is the operation's own, naming the project it made.
    await waitFor(() =>
      expect(screen.getByText("Done: project 'Renamed Moai' created")).toBeTruthy(),
    );
    // And the host heard about the change.
    expect(onChanged).toHaveBeenCalled();
    // The door comes back once the run ended, so the same archive can be
    // imported again under a different name.
    await waitFor(() => expect(applyButton()).toBeTruthy());
  });

  it("forwards a 401 from the plan read to the host", async () => {
    const onUnauthorized = vi.fn();
    planOperationMock.mockRejectedValue(new UnauthorizedError());
    renderPanel(makeRow(), { onUnauthorized });
    await waitForApply();

    fireEvent.click(applyButton());

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    // The session's news is the shell's; the panel writes no sentence.
    expect(document.querySelector("[data-guided-import-plan-failure]")).toBeNull();
  });

  it("reveals the enrichment operation's review instead of writing, then submits that plan", async () => {
    // The old door hid a blocking plan+submit+poll inside `lib/api/bundles`: one
    // click wrote and there was nothing to read, nothing narrating the run and
    // nothing to undo. The operation door reveals the server's plan first, and the
    // ONE action submits it.
    const onChanged = vi.fn();
    planOperationMock.mockResolvedValue(makeEnrichPlan());
    submitOperationMock.mockResolvedValue(makeEnrichOperation({ status: "queued" }));
    getOperationMock.mockResolvedValue(makeEnrichOperation());
    renderPanel(makeRow(), { onChanged });

    // Nothing is planned before the click: mounting the shared panel is what
    // issues its in-flight lookup, so a report of a hundred rows must not cost a
    // hundred reads.
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(document.querySelector("[data-guided-enrich-plan]")).toBeNull();

    fireEvent.click(document.querySelector("[data-guided-enrich]") as HTMLElement);

    // The review is the server's plan for THIS row's key, with an empty target:
    // enrichment names its subjects in `params`, and this leg carries no cookie
    // (the settings store is empty here) and no `refresh` key of its own.
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "enrich",
        target: "",
        params: { keys: ["import/Renamed Moai"] },
      }),
    );
    await waitFor(() => expect(document.querySelector("[data-guided-enrich-plan]")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Read 1 vendor page" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Read 1 vendor page" }));

    await waitFor(() =>
      expect(submitOperationMock).toHaveBeenCalledWith({
        planId: "plan-enrich",
        idempotencyKey: expect.any(String),
      }),
    );
    // Progress is the SHARED dialog, named from the ONE vocabulary, and the done
    // line is the enrich workflow's own sentence.
    const dialog = await screen.findByRole("dialog", { name: "Enrichment progress" });
    await waitFor(() =>
      expect(dialog.querySelector("[data-guided-enrich-result]")?.textContent).toBe(
        "Done: the source page was read.",
      ),
    );
    // The host hears about the run once, after it finished - not at submit time.
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("reports a failed enrichment run's sentence in the shared dialog", async () => {
    // A run that produced no report is a FAILURE, not a quiet "filled nothing":
    // the server's own sentence goes where every other failed run goes, and the
    // CREATE door's own failure line stays untouched.
    planOperationMock.mockResolvedValue(makeEnrichPlan());
    submitOperationMock.mockResolvedValue(
      makeEnrichOperation({
        status: "failed",
        error: "The source page refused to be read.",
        steps: [
          {
            index: 0,
            op: "enrich",
            status: "failed",
            result: null,
            error: "The source page refused to be read.",
            started_at: "2026-11-26T00:00:00Z",
            finished_at: "2026-11-26T00:00:01Z",
          },
        ],
      }),
    );
    renderPanel();

    fireEvent.click(document.querySelector("[data-guided-enrich]") as HTMLElement);
    fireEvent.click(await screen.findByRole("button", { name: "Read 1 vendor page" }));

    const dialog = await screen.findByRole("dialog", { name: "Enrichment progress" });
    await waitFor(() =>
      expect(dialog.querySelector("[data-guided-enrich-error]")?.textContent).toBe(
        "The source page refused to be read.",
      ),
    );
    expect(document.querySelector("[data-guided-failure]")).toBeNull();
  });

  it("offers the enrichment's undo while the server says it is available", async () => {
    // The third thing the old door lacked: the run can be folded back, and the
    // button is the server's own `undo_state`, not a client guess.
    planOperationMock.mockResolvedValue(makeEnrichPlan());
    submitOperationMock.mockResolvedValue(
      makeEnrichOperation({ undo_state: "available", status: "done" }),
    );
    renderPanel();

    fireEvent.click(document.querySelector("[data-guided-enrich]") as HTMLElement);
    fireEvent.click(await screen.findByRole("button", { name: "Read 1 vendor page" }));

    const dialog = await screen.findByRole("dialog", { name: "Enrichment progress" });
    await waitFor(() =>
      expect(dialog.querySelector("[data-guided-enrich-undo]")?.textContent).toBe(
        "Undo this enrichment",
      ),
    );
  });

  it("runs on the key it was handed, for both twins", async () => {
    for (const row of [makeRow(), makeRenamedTwin()]) {
      renderPanel(row);
      await waitForApply();

      fireEvent.click(applyButton());

      await waitFor(() =>
        expect(createPlans().map(input => input.target)).toEqual([row.key]),
      );
      cleanup();
      planOperationMock.mockClear();
    }
  });

  describe("the project name", () => {
    it("shows the typed name in the title box after Save", async () => {
      renderPanel(makeTitleRow());
      await waitForApply();

      typeTitle(TYPED_NAME);

      // The rendered value, never the state object: this is the read that used to
      // print the server's suggestion again and tell the operator their edit was
      // discarded.
      expect(suggestionBox("title").getAttribute("data-suggestion-accepted")).toBe("true");
      expect(titleBoxValue()).toBe(TYPED_NAME);

      // The door's confirm is a second, independent readout of the same string:
      // the plan echoes the submitted name, as the server's plan does.
      fireEvent.click(applyButton());
      expect(
        await screen.findByRole("button", { name: `Create '${TYPED_NAME}' from 3 files` }),
      ).toBeTruthy();
      const plans = createPlans();
      // And no `title` key ever reaches the wire: the name has its own field and
      // the server hard-refuses an unknown metadata key.
      expect(plans[plans.length - 1].params).toEqual({ name: TYPED_NAME, bundle: { metadata: {} } });
    });

    it("is controlled: the host holds the name, through Save and through Accept", async () => {
      renderPanel(makeTitleRow());
      expect(nameReadout()).toBe("Desk lamp, the engine's guess");

      typeTitle(TYPED_NAME);
      expect(nameReadout()).toBe(TYPED_NAME);

      // Accept Title is a SECOND code path with its own handler, so it is measured
      // separately rather than assumed to ride on Save's.
      cleanup();
      planOperationMock.mockClear();
      renderPanel(makeTitleRow());
      expect(nameReadout()).toBe("Desk lamp, the engine's guess");
      fireEvent.click(suggestionBox("title").querySelector("[data-suggestion-accept]") as HTMLElement);
      expect(nameReadout()).toBe(TITLE_SUGGESTION);
      expect(titleBoxValue()).toBe(TITLE_SUGGESTION);
    });

    it("prints the host's name before any click, when the detail pane typed it", () => {
      renderPanel(makeTitleRow(), { initialName: DETAIL_PANE_NAME });

      // No accept, no edit, no click: the UNCACCEPTED branch must already agree
      // with the string the detail pane's own input shows. This is the assertion
      // that catches "typed in the detail field, the guided box disagrees".
      expect(suggestionBox("title").getAttribute("data-suggestion-accepted")).toBeNull();
      expect(titleBoxValue()).toBe(DETAIL_PANE_NAME);
      expect(nameReadout()).toBe(DETAIL_PANE_NAME);
    });

    it("Undo accept restores the box's own suggestion, the name and the wire", async () => {
      renderPanel(makeTitleRow());
      await waitForApply();

      typeTitle(TYPED_NAME);
      fireEvent.click(
        suggestionBox("title").querySelector("[data-suggestion-undo-accept]") as HTMLElement,
      );

      // Guard (this half needed no change, and says so): the box goes back to the
      // box's OWN suggestion - deliberately not `row.name_suggestion`, which is a
      // different string in this fixture precisely so the two can be told apart.
      expect(suggestionBox("title").getAttribute("data-suggestion-accepted")).toBeNull();
      expect(titleBoxValue()).toBe(TITLE_SUGGESTION);
      // The half that was broken: the one holder goes back too...
      expect(nameReadout()).toBe(TITLE_SUGGESTION);

      // ...and the wire follows it.
      fireEvent.click(applyButton());
      await waitFor(() => expect(createPlans()).not.toHaveLength(0));
      const plans = createPlans();
      expect(plans[plans.length - 1].params).toEqual({
        name: TITLE_SUGGESTION,
        bundle: { metadata: {} },
      });
    });
  });
});
