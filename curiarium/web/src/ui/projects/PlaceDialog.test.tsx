// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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

import {
  planOperation,
  type OperationPlan,
  type OperationPlacement,
  type OperationReview as Review,
} from "../../lib/api/operations";
import type { Project } from "../../lib/api/projects";
import {
  fetchVocabulary,
  type VocabularyList,
  type VocabularyRow,
} from "../../lib/api/vocabulary";
import PlaceDialog, { placeTargetFor } from "./PlaceDialog";

const planOperationMock = vi.mocked(planOperation);
const fetchVocabularyMock = vi.mocked(fetchVocabulary);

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

function makeVocabulary(statuses: Array<VocabularyRow["status"]>): VocabularyList {
  const makers: VocabularyRow[] = statuses.map((status, index) => {
    const name = `Maker ${index + 1}`;
    return {
      id: index + 1,
      kind: "maker",
      name,
      canonical_name: name,
      aliases: [],
      status,
      evidence: [],
      witness_rows: 1,
      rank_points: 0,
      maker: null,
      decided_by: null,
      decided_at: null,
      impact: { kind: "maker", name, rows: 1, moves: 1, bytes: 1, computed_at: null, stale: false },
      signpost: {
        points: 0,
        ends_with: null,
        starts_with: null,
        part_words: [],
        operator_words: [],
        category: false,
      },
    };
  });
  // The server's own counts, per kind and by status: the dialog answers its one
  // question from `kind_counts.maker.confirmed`, never from the rows on the page
  // (the read asks for ONE row, so an empty page proves nothing).
  const byStatus = (status: VocabularyRow["status"]): number =>
    makers.filter(row => row.status === status).length;
  const counts = {
    suggested: byStatus("suggested"),
    confirmed: byStatus("confirmed"),
    rejected: byStatus("rejected"),
  };
  return {
    revision: "r1",
    makers,
    systems: [],
    counts,
    // The preflight asks for `kind=maker&status=confirmed&limit=1`, so the window
    // is one row of one kind and the other kind's total is 0 by design.
    limit: 1,
    offset: 0,
    totals: { makers: counts.confirmed, systems: 0 },
    kind_counts: {
      maker: counts,
      system: { suggested: 0, confirmed: 0, rejected: 0 },
    },
    impact: { as_of: null, stale: false, stale_reasons: [], computed: 0, total: 0, pending: 0 },
    rank: { stamp: "rank-stamp", computed: 0 },
  };
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  vi.resetAllMocks();
  planOperationMock.mockResolvedValue(makePlan());
  operationsApi.listOperations.mockResolvedValue([]);
  fetchVocabularyMock.mockResolvedValue(makeVocabulary(["confirmed"]));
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

  it("gates relocate planning behind a confirmed maker", async () => {
    fetchVocabularyMock.mockResolvedValue(makeVocabulary(["suggested", "rejected"]));

    render(<PlaceDialog target="" canContribute onClose={vi.fn()} />);

    expect(await screen.findByText("Confirm makers first.")).toBeTruthy();
    // The narrow question: one kind, the one status, one row. A whole-library read
    // to answer "is there a confirmed maker" is the read this ticket deletes.
    expect(fetchVocabularyMock).toHaveBeenCalledWith({
      kind: "maker",
      status: "confirmed",
      limit: 1,
    });
    const link = screen.getByRole("link", { name: "Confirm makers first." });
    expect(link.getAttribute("href")).toBe("/review/vocabulary");
    expect(fetchVocabularyMock).toHaveBeenCalledTimes(1);
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(operationsApi.listOperations).not.toHaveBeenCalled();
    expect(operationsApi.submitOperation).not.toHaveBeenCalled();
  });

  it("answers from the server's per-kind count, which an empty one-row page cannot", async () => {
    // The read asks for ONE row of one kind, so `makers` is a single-row page: an
    // empty array means "this page is empty", NOT "this library has no confirmed
    // maker". Reading `makers.some(...)` would show "Confirm makers first" to a
    // library holding 12 of them.
    planOperationMock.mockResolvedValue(
      makePlan({
        review: makeReview({
          moves: 1,
          members: 1,
          placement: makePlacement({ moves: 1, folders: ["Maker 1"] }),
        }),
      }),
    );
    const counts = { suggested: 5, confirmed: 12, rejected: 3 };
    fetchVocabularyMock.mockResolvedValue({
      ...makeVocabulary([]),
      makers: [],
      totals: { makers: 12, systems: 0 },
      kind_counts: { maker: counts, system: { suggested: 0, confirmed: 0, rejected: 0 } },
    });

    render(<PlaceDialog target="" canContribute onClose={vi.fn()} />);

    expect(await screen.findByRole("button", { name: "Move 1 project under 1 folder" })).toBeTruthy();
    expect(screen.queryByText("Confirm makers first.")).toBeNull();
  });

  it("retains ordinary relocate planning when a maker is confirmed", async () => {
    planOperationMock.mockResolvedValue(
      makePlan({
        review: makeReview({
          moves: 1,
          members: 1,
          placement: makePlacement({ moves: 1, folders: ["Maker 1"] }),
        }),
      }),
    );

    render(<PlaceDialog target="" canContribute onClose={vi.fn()} />);

    await screen.findByRole("button", { name: "Move 1 project under 1 folder" });
    expect(fetchVocabularyMock).toHaveBeenCalledTimes(1);
    expect(planOperationMock).toHaveBeenCalledWith({
      workflow: "relocate",
      target: "",
      params: {},
    });
  });

  it("waits for the maker preflight before any relocate lookup or plan", async () => {
    const read = deferred<VocabularyList>();
    fetchVocabularyMock.mockReturnValue(read.promise);

    render(<PlaceDialog target="" canContribute onClose={vi.fn()} />);

    expect(screen.queryByRole("button", { name: /Move .* under/ })).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(operationsApi.listOperations).not.toHaveBeenCalled();

    read.resolve(makeVocabulary([]));
    expect(await screen.findByText("Confirm makers first.")).toBeTruthy();
  });

  it("shows a maker-read failure and retries the preflight before planning", async () => {
    fetchVocabularyMock
      .mockRejectedValueOnce(new Error("The vocabulary queue is unavailable."))
      .mockResolvedValueOnce(makeVocabulary(["confirmed"]));
    planOperationMock.mockResolvedValue(
      makePlan({
        review: makeReview({
          moves: 1,
          members: 1,
          placement: makePlacement({ moves: 1, folders: ["Maker 1"] }),
        }),
      }),
    );

    render(<PlaceDialog target="" canContribute onClose={vi.fn()} />);

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("The vocabulary queue is unavailable.");
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(operationsApi.listOperations).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await screen.findByRole("button", { name: "Move 1 project under 1 folder" });
    expect(fetchVocabularyMock).toHaveBeenCalledTimes(2);
    expect(planOperationMock).toHaveBeenCalledTimes(1);
  });

  it("issues no vocabulary or operation reads for a viewer", async () => {
    render(<PlaceDialog target="" canContribute={false} onClose={vi.fn()} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchVocabularyMock).not.toHaveBeenCalled();
    expect(vocabularyApi.decideVocabulary).not.toHaveBeenCalled();
    expect(vocabularyApi.undoVocabulary).not.toHaveBeenCalled();
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(operationsApi.listOperations).not.toHaveBeenCalled();
    expect(operationsApi.submitOperation).not.toHaveBeenCalled();
  });

  it("plans the explicit paths without ever asking about makers", async () => {
    // Two ticked projects already say which folders move, so the dialog must
    // plan straight away: no vocabulary read, params.paths as given, and a head
    // that counts the projects rather than naming the whole library.
    const { container } = render(
      <PlaceDialog
        target=""
        paths={["A/Foo", "B/Bar"]}
        canContribute
        onClose={vi.fn()}
      />,
    );

    expect(await screen.findByRole("heading", { name: "Move 2 projects" })).toBeTruthy();
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "relocate",
        target: "",
        params: { paths: ["A/Foo", "B/Bar"] },
      }),
    );
    expect(fetchVocabularyMock).not.toHaveBeenCalled();
    expect(container.querySelector("[data-place-paths]")?.getAttribute("data-place-paths")).toBe(
      "2",
    );
  });

  it("names the one ticked project in the singular", async () => {
    render(<PlaceDialog target="" paths={["A/Foo"]} canContribute onClose={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "Move 1 project" })).toBeTruthy();
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "relocate",
        target: "",
        params: { paths: ["A/Foo"] },
      }),
    );
    expect(fetchVocabularyMock).not.toHaveBeenCalled();
  });

  it("still plans explicit paths on a library holding zero confirmed makers", async () => {
    // The preflight exists to explain why the library-wide move is empty, and a
    // move over ticked projects needs no maker to be chosen first.
    fetchVocabularyMock.mockResolvedValue(makeVocabulary([]));

    render(<PlaceDialog target="" paths={["A/Foo"]} canContribute onClose={vi.fn()} />);

    expect(await screen.findByRole("heading", { name: "Move 1 project" })).toBeTruthy();
    expect(screen.queryByText("Confirm makers first.")).toBeNull();
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "relocate",
        target: "",
        params: { paths: ["A/Foo"] },
      }),
    );
    expect(fetchVocabularyMock).not.toHaveBeenCalled();
  });

  it("forwards the panel's completion callback to onChanged", async () => {
    const onChanged = vi.fn();
    planOperationMock.mockResolvedValue(
      makePlan({
        review: makeReview({
          moves: 1,
          members: 1,
          placement: makePlacement({ moves: 1, folders: ["Maker 1"] }),
        }),
      }),
    );
    operationsApi.submitOperation.mockResolvedValue({
      id: "op-place-1",
      workflow: "relocate",
      target: "",
      status: "done",
      submitted_by: "u1",
      created_at: "2026-01-01T00:00:00Z",
      started_at: null,
      finished_at: "2026-01-01T00:00:01Z",
      error: null,
      undo_state: "available",
      superseded_by: null,
      steps: [],
    });

    const { container } = render(
      <PlaceDialog
        target=""
        paths={["A/Foo"]}
        canContribute
        onChanged={onChanged}
        onClose={vi.fn()}
      />,
    );

    const action = await waitFor(() => {
      const button = container.querySelector<HTMLButtonElement>("[data-place-action-button]");
      if (button === null) throw new Error("expected the plan's one action button");
      return button;
    });
    await act(async () => {
      fireEvent.click(action);
    });

    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("mirrors the server's folder rule for the root a project moves under", () => {
    // `metadata_json` is untrusted, so a marker that is not an object, or a
    // field that is not a non-blank string, is no root rather than a throw - and
    // the door must not appear for a project with no root. The order is the
    // server's: `rel_dir` first, then a `source` marker's identity key answers
    // null, then the detection door's `key`.
    const withMarker = (metadata_json: Record<string, unknown>): Project =>
      ({ metadata_json }) as Project;

    expect(placeTargetFor(withMarker({ _bundle: { key: " Stagetop/Wave One " } }))).toBe(
      "Stagetop/Wave One",
    );
    expect(placeTargetFor(withMarker({ _bundle: { key: "A", rel_dir: "R" } }))).toBe("R");
    expect(
      placeTargetFor(withMarker({ _bundle: { key: "zip-project:x", source: "https://x" } })),
    ).toBeNull();
    expect(
      placeTargetFor(withMarker({ _bundle: { key: "K", source: "https://x", rel_dir: "R" } })),
    ).toBe("R");
    expect(placeTargetFor(withMarker({}))).toBeNull();
    expect(placeTargetFor(withMarker({ _bundle: "not-a-dict" }))).toBeNull();
    expect(placeTargetFor(withMarker({ _bundle: [] }))).toBeNull();
    expect(placeTargetFor(withMarker({ _bundle: { key: 42 } }))).toBeNull();
    expect(placeTargetFor(withMarker({ _bundle: { key: "   " } }))).toBeNull();
  });
});
