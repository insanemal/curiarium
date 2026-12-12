// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

// The panel reads and writes the domain module directly, so the mock lives
// there. The original is spread back so every other export keeps working - the
// same seam `OperationPanel.test.tsx` installs.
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

import {
  planOperation,
  type OperationPlan,
  type OperationPlacement,
  type OperationReview as Review,
} from "../../lib/api/operations";
import type { Project } from "../../lib/api/projects";
import PlaceDialog, { placeTargetFor } from "./PlaceDialog";

const planOperationMock = vi.mocked(planOperation);

/** The placement half a relocate review carries, defaulted so a case states only
 *  the number it is about. */
function makePlacement(overrides: Partial<OperationPlacement> = {}): OperationPlacement {
  return {
    moves: 0,
    stays: 0,
    refused: 0,
    folders: [],
    sentence: "",
    nothing_reason: null,
    stay: [],
    unconfirmed: [],
    archive_reads: { read: 0, cached: 0 },
    ...overrides,
  };
}

/** A review with every count zeroed, so each case states only what it reads. */
function makeReview(overrides: Partial<Review> = {}): Review {
  return {
    workflow: "relocate",
    target: "",
    moves: 0,
    creates: 0,
    adopts: 0,
    deletes: 0,
    members: 0,
    groups: [],
    cover: null,
    excluded: [],
    existing_project_id: null,
    existing_project_name: null,
    move_list: [],
    projects: [],
    ...overrides,
  };
}

function makePlan(overrides: Partial<OperationPlan> = {}): OperationPlan {
  return {
    plan_id: "plan-place-1",
    workflow: "relocate",
    target: "",
    steps: [{ index: 0, op: "relocate", summary: "move 2 projects under their makers" }],
    review: makeReview(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  planOperationMock.mockResolvedValue(makePlan());
  operationsApi.listOperations.mockResolvedValue([]);
});

afterEach(cleanup);

describe("PlaceDialog", () => {
  it("renders the plan's action label and the server's placement sentence", async () => {
    // Catches a dialog that previews the plan and then asks again, and a
    // placement summary the client assembled: the action names the plan's own
    // counts and the sentence is the server's, verbatim.
    planOperationMock.mockResolvedValue(
      makePlan({
        review: makeReview({
          moves: 2,
          members: 2,
          placement: makePlacement({
            moves: 2,
            folders: ["Artisan Guild", "Thingiverse"],
            sentence: "Move 2 projects under 2 folders: Artisan Guild and Thingiverse.",
            archive_reads: { read: 0, cached: 849 },
          }),
        }),
      }),
    );

    const { container } = render(<PlaceDialog target="" canContribute onClose={vi.fn()} />);

    await screen.findByRole("button", { name: "Move 2 projects under 2 folders" });
    expect(
      container.querySelector("[data-place-placement-sentence]")?.textContent,
    ).toBe("Move 2 projects under 2 folders: Artisan Guild and Thingiverse.");
    // ONE action in this dialog: the panel owns the plan's only submit.
    expect(container.querySelectorAll("[data-place-action-button]")).toHaveLength(1);
  });

  it("states the server's nothing reason and offers no action when a plan moves nothing", async () => {
    // Placement's zero is the ticket's own proof, so the door must say the
    // server's sentence rather than press a button that would move nothing.
    const nothingReason = "nothing to move: 849 row(s) are already where placement wants them";
    planOperationMock.mockResolvedValue(
      makePlan({
        review: makeReview({
          moves: 0,
          placement: makePlacement({
            stays: 849,
            sentence: "Nothing to move.",
            nothing_reason: nothingReason,
          }),
        }),
      }),
    );

    const { container } = render(<PlaceDialog target="" canContribute onClose={vi.fn()} />);

    expect(await screen.findByText(nothingReason)).toBeTruthy();
    expect(container.querySelector("[data-place-action-button]")).toBeNull();
    expect(container.querySelector("[data-place-no-action-reason]")?.textContent).toBe(
      nothingReason,
    );
  });

  it("reads the placement root off the bundle marker, and null from anything unusable", () => {
    // `metadata_json` is untrusted: a marker that is not an object, or a key that
    // is not a non-blank string, is no root rather than a throw - and the door
    // must not appear for a project with no root.
    const withMarker = (metadata_json: Record<string, unknown>): Project =>
      ({ metadata_json }) as Project;

    expect(placeTargetFor(withMarker({ _bundle: { key: " Stagetop/Wave One " } }))).toBe(
      "Stagetop/Wave One",
    );
    expect(placeTargetFor(withMarker({}))).toBeNull();
    expect(placeTargetFor(withMarker({ _bundle: "not-a-dict" }))).toBeNull();
    expect(placeTargetFor(withMarker({ _bundle: { key: 42 } }))).toBeNull();
  });
});
