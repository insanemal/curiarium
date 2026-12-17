// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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

// The self-loading entry point owns the hook, so the domain module's read is the
// one seam that shows what the queue ASKS for: the page, the filter and the order
// are all request fields now, and nothing on this screen re-derives them.
//
// The two writes are seams for the same reason: a suite that wants a decision
// ANSWER injects it here rather than parsing a stubbed `fetch`, and the default
// implementation below stays the real one so every suite that answers the route
// through `fetch` still reaches it.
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

import type { OperationPlan } from "../../lib/api/operations";
import type {
  VocabularyAddListReport,
  VocabularyList,
  VocabularyRow,
  VocabularySignpost,
} from "../../lib/api/vocabulary";
import VocabularyReviewView from "./VocabularyReviewView";
import { DEFAULT_VOCABULARY_QUERY, type VocabularyState } from "./useVocabulary";

function makeSignpost(overrides: Partial<VocabularySignpost> = {}): VocabularySignpost {
  return {
    points: 0,
    ends_with: null,
    starts_with: null,
    part_words: [],
    operator_words: [],
    category: false,
    ...overrides,
  };
}

function makeRow(overrides: Partial<VocabularyRow> = {}): VocabularyRow {
  const name = overrides.name ?? "Grimhollow Forge";
  return {
    id: 1,
    kind: "maker",
    name,
    canonical_name: name,
    aliases: [],
    status: "suggested",
    evidence: [{ kind: "folder", where: "Models/Forge", detail: "" }],
    witness_rows: 2,
    rank_points: 0,
    maker: null,
    decided_by: null,
    decided_at: null,
    impact: {
      kind: "maker",
      name,
      rows: 2,
      moves: 3,
      bytes: 2048,
      computed_at: null,
      stale: false,
    },
    signpost: makeSignpost(),
    ...overrides,
  };
}

function counts(suggested = 0, confirmed = 0, rejected = 0) {
  return { suggested, confirmed, rejected };
}

/** The page the server served: rows already in the served order, the window echoed,
 *  and the counts that frame it. Nothing in the view sorts or filters these. */
const MAKERS = [
  makeRow({ id: 1, name: "Grimhollow Forge" }),
  makeRow({
    id: 2,
    name: "Kestrel Works",
    rank_points: 2,
    impact: {
      kind: "maker",
      name: "Kestrel Works",
      rows: 0,
      moves: 0,
      bytes: 0,
      computed_at: null,
      stale: false,
    },
    signpost: makeSignpost({ points: 2, ends_with: "works" }),
  }),
];

const LIST: VocabularyList = {
  revision: "r1",
  makers: MAKERS,
  systems: [
    makeRow({
      id: 3,
      kind: "system",
      name: "Forge MK2",
      evidence: [{ kind: "document", where: "readme.txt", detail: "" }],
    }),
  ],
  counts: counts(3, 0, 0),
  limit: 100,
  offset: 0,
  totals: { makers: 2, systems: 1 },
  kind_counts: { maker: counts(2, 0, 0), system: counts(1, 0, 0) },
  impact: {
    as_of: "2026-01-01T00:00:00Z",
    stale: false,
    stale_reasons: [],
    computed: 3,
    total: 3,
    pending: 0,
  },
  rank: { stamp: "rank-1", computed: 3 },
};

function emptyList(completedAt: string | null): VocabularyList {
  return {
    ...LIST,
    makers: [],
    systems: [],
    counts: counts(),
    totals: { makers: 0, systems: 0 },
    kind_counts: { maker: counts(), system: counts() },
    impact: { as_of: null, stale: false, stale_reasons: [], computed: 0, total: 0, pending: 0 },
    suggestion_run: completedAt === null ? null : { completed_at: completedAt },
  };
}

const SUGGESTION_PLAN: OperationPlan = {
  plan_id: "plan-vocabulary-1",
  workflow: "vocabulary-suggest",
  target: "",
  steps: [{ index: 0, op: "vocabulary-suggest", summary: "find makers and systems" }],
  review: {
    workflow: "vocabulary-suggest",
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
  },
};

function makeState(overrides: Partial<VocabularyState> = {}): VocabularyState {
  return {
    list: LIST,
    query: DEFAULT_VOCABULARY_QUERY,
    loading: false,
    refreshing: false,
    error: null,
    actionError: null,
    busy: false,
    lastBatch: null,
    undoResult: null,
    lastRefreshedAt: null,
    refresh: vi.fn(async () => {}),
    setQuery: vi.fn(),
    decide: vi.fn(async () => ({ batch: "b", changed: [] })),
    undo: vi.fn(async () => true),
    ...overrides,
  };
}

function renderView(state: VocabularyState = makeState(), canContribute = true) {
  return render(<VocabularyReviewView state={state} canContribute={canContribute} />);
}

/** The pager's range sentence, as printed. */
function rangeLineText(): string {
  return document.querySelector("[data-vocabulary-pager] span")?.textContent ?? "";
}

/** One pager button, by its label. */
function pagerButton(name: "Previous" | "Next"): HTMLButtonElement {
  const pager = document.querySelector("[data-vocabulary-pager]");
  if (!pager) throw new Error("no pager");
  return within(pager as HTMLElement).getByRole("button", { name }) as HTMLButtonElement;
}

function row(name: string): HTMLElement {
  const node = screen.getByText(name).closest("tr");
  if (!node) throw new Error(`no row for ${name}`);
  return node;
}

/**
 * Open one row's kebab and return the menu it portalled to the body. The
 * trigger's accessible name carries the row's name, so two rows' menus can
 * never be confused.
 */
function openRowMenu(name: string): HTMLElement {
  fireEvent.click(within(row(name)).getByRole("button", { name: `More actions for ${name}` }));
  return screen.getByRole("menu", { name: `More actions for ${name}` });
}

/** The row's Actions cell: the only one carrying its menu trigger. */
function actionsCell(name: string): HTMLElement {
  const trigger = within(row(name)).getByRole("button", { name: `More actions for ${name}` });
  const cell = trigger.closest("td");
  if (!cell) throw new Error(`no actions cell for ${name}`);
  return cell;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/**
 * The suggested tab mounts the possible-duplicates panel, which owns its own
 * read. Answering it here keeps the suite off the network guard; this file cares
 * about the QUEUE, so an empty pair list is the whole answer it needs.
 */
beforeEach(async () => {
  const actualVocabulary = await vi.importActual<typeof import("../../lib/api/vocabulary")>(
    "../../lib/api/vocabulary",
  );
  vocabularyApi.fetchVocabulary.mockReset();
  vocabularyApi.decideVocabulary.mockReset();
  vocabularyApi.undoVocabulary.mockReset();
  // The real writes, so a suite that answers `/curator/vocabulary/decision`
  // through the stubbed `fetch` keeps posting to it.
  vocabularyApi.decideVocabulary.mockImplementation(actualVocabulary.decideVocabulary);
  vocabularyApi.undoVocabulary.mockImplementation(actualVocabulary.undoVocabulary);
  operationsApi.planOperation.mockReset();
  operationsApi.submitOperation.mockReset();
  operationsApi.getOperation.mockReset();
  operationsApi.undoOperation.mockReset();
  operationsApi.listOperations.mockReset();
  operationsApi.planOperation.mockResolvedValue(SUGGESTION_PLAN);
  operationsApi.listOperations.mockResolvedValue([]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ revision: "r1", pairs: [] }),
      text: async () => "",
      headers: new Headers(),
    })),
  );
});

describe("VocabularyReviewView", () => {
  it("heads the queue with the suggested count", () => {
    const { container } = renderView();

    expect(screen.getByRole("region", { name: "Makers & Systems" })).toBeTruthy();
    expect(container.querySelector(".review-queue-count")?.textContent).toBe("3 awaiting");
  });

  /** The Name column, in the order the table prints it. */
  function shownNames(): Array<string | null> {
    return Array.from(document.querySelectorAll("[data-vocabulary-row] .n")).map(
      node => node.textContent,
    );
  }

  it("defaults the order to Rank, prints the served order, and shows the stored rank", () => {
    renderView();

    // Rank is the SUGGESTED tab's default, and the page arrives already in it:
    // Grimhollow (0 points) is served before Kestrel (2 points), which a client
    // sort would reverse. Printing that order untouched is the assertion - the
    // server sorted and windowed the page, and re-sorting a page here could only
    // reorder the hundred rows this screen happens to hold.
    const order = screen.getByRole("radiogroup", { name: "Order" });
    expect(within(order).getByRole("radio", { name: "Rank" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(shownNames()).toEqual(["Grimhollow Forge", "Kestrel Works"]);
    // The rank printed is the STORED value the page was sorted by, and the words
    // beside it stay the live annotation.
    expect(
      within(row("Kestrel Works")).getByText("Rank 2").getAttribute("data-vocabulary-rank"),
    ).toBe("2");
    expect(within(row("Kestrel Works")).getByText('ends in "works" (+2).')).toBeTruthy();
    expect(within(row("Grimhollow Forge")).getByText("Rank 0")).toBeTruthy();
  });

  it("drives the request order from the control instead of re-sorting the page", () => {
    // Impact and Name are the server's orders: the control sets `order` on the
    // request, the answer comes back sorted and windowed, and the rows keep the
    // order they were served in.
    const impact = makeState();
    const { unmount } = renderView(impact);
    fireEvent.click(screen.getByRole("radio", { name: "Impact" }));
    expect(impact.setQuery).toHaveBeenCalledWith({ order: "impact" });
    expect(shownNames()).toEqual(["Grimhollow Forge", "Kestrel Works"]);
    unmount();

    const byName = makeState();
    renderView(byName);
    fireEvent.click(screen.getByRole("radio", { name: "Name" }));
    expect(byName.setQuery).toHaveBeenCalledWith({ order: "name" });
  });

  it("says where a name came from when the row knows the rule", () => {
    // The ticket's D: "an ancestor folder of 3 projects" is a different claim from
    // "a folder name", and the operator's judgement is the only backstop there is.
    renderView(makeState({
      list: {
        ...LIST,
        makers: [
          makeRow({
            evidence: [
              { kind: "folder", where: "Vendor Name", detail: "", source: "ancestor", projects: 5 },
            ],
          }),
        ],
      },
    }));

    expect(screen.getByText(/an ancestor folder of 5 projects/)).toBeTruthy();
  });

  it("shows the evidence and impact sentences on each row", () => {
    renderView();

    const forge = row("Grimhollow Forge");
    expect(within(forge).getByText("a folder name: Models/Forge")).toBeTruthy();
    expect(
      within(forge).getByText(
        "Confirming Grimhollow Forge would propose 2 rows and move 3 (2.0 KB).",
      ),
    ).toBeTruthy();
    expect(within(forge).getByText("suggested")).toBeTruthy();
  });

  it("confirms one row through the same decision door", () => {
    const state = makeState();
    renderView(state);

    fireEvent.click(within(row("Grimhollow Forge")).getByRole("button", { name: "Confirm" }));

    expect(state.decide).toHaveBeenCalledWith({
      action: "confirm",
      kind: "maker",
      ids: [1],
    });
  });

  it("renames through the inline form", () => {
    const state = makeState();
    renderView(state);

    const menu = openRowMenu("Grimhollow Forge");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Rename" }));
    fireEvent.change(screen.getByLabelText("Canonical name"), {
      target: { value: "Grimhollow" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save rename" }));

    expect(state.decide).toHaveBeenCalledWith({
      action: "rename",
      kind: "maker",
      id: 1,
      canonical_name: "Grimhollow",
    });
  });

  it("splits a name into the comma-separated parts", () => {
    const state = makeState();
    renderView(state);

    const menu = openRowMenu("Grimhollow Forge");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Split" }));
    fireEvent.change(screen.getByLabelText("Names, comma separated"), {
      target: { value: "Grimhollow, Forge" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save split" }));

    expect(state.decide).toHaveBeenCalledWith({
      action: "split",
      kind: "maker",
      id: 1,
      names: ["Grimhollow", "Forge"],
    });
  });

  it("rejects one row from its menu, the destructive item marked as such", () => {
    const state = makeState();
    renderView(state);

    const menu = openRowMenu("Grimhollow Forge");
    const reject = within(menu).getByRole("menuitem", { name: "Reject" });
    expect(reject.className).toContain("danger");
    fireEvent.click(reject);

    expect(state.decide).toHaveBeenCalledWith({
      action: "reject",
      kind: "maker",
      ids: [1],
    });
  });

  it("keeps the actions cell to one line: Confirm and one menu trigger", () => {
    renderView();

    const cell = actionsCell("Grimhollow Forge");
    const controls = within(cell).getAllByRole("button");
    expect(
      controls.map(control => control.getAttribute("aria-label") ?? control.textContent),
    ).toEqual(["Confirm", "More actions for Grimhollow Forge"]);

    // The five-action stack is gone: the edits are not in the row's DOM while
    // its menu is closed, only behind the trigger.
    expect(within(row("Grimhollow Forge")).queryByRole("button", { name: "Rename" })).toBeNull();
    expect(within(row("Grimhollow Forge")).queryByRole("button", { name: "Reject" })).toBeNull();

    const line = cell.firstElementChild as HTMLElement;
    expect(line.className).toContain("flex-nowrap");
    expect(line.className).not.toContain("flex-wrap");
  });

  it("opens one row's menu with every edit and the destructive action inside", () => {
    renderView();

    fireEvent.click(
      within(row("Grimhollow Forge")).getByRole("button", {
        name: "More actions for Grimhollow Forge",
      }),
    );

    const items = screen.getAllByRole("menuitem");
    expect(items.map(item => item.textContent)).toEqual(["Rename", "Merge", "Split", "Reject"]);
    expect(items[items.length - 1].className).toContain("danger");
  });

  it("disables the menu trigger with its reason while a decision is in flight", () => {
    renderView(makeState({ busy: true }));

    const forge = row("Grimhollow Forge");
    const trigger = within(forge).getByRole("button", {
      name: "More actions for Grimhollow Forge",
    }) as HTMLButtonElement;
    expect(trigger.disabled).toBe(true);
    expect(trigger.getAttribute("title")).toContain("Another decision is in progress");
    // `Confirm` says the same thing, so neither control is a silent dead end.
    const confirm = within(forge).getByRole("button", { name: "Confirm" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    expect(confirm.getAttribute("title")).toContain("Another decision is in progress");
  });

  it("adds a name the engine never proposed", () => {
    const state = makeState();
    renderView(state);

    fireEvent.click(screen.getByRole("button", { name: "Add a name" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "Grimhollow Forge MK3" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add name" }));

    expect(state.decide).toHaveBeenCalledWith({
      action: "add",
      kind: "maker",
      canonical_name: "Grimhollow Forge MK3",
      aliases: [],
    });
  });

  it("asks the server for the other kind, with that kind's own count on the tab", () => {
    const state = makeState();
    renderView(state);

    // The tab's badge is that kind's waiting count from `kind_counts`, so the two
    // tabs' pills add up to the header's kind-blind pill.
    fireEvent.click(screen.getByRole("radio", { name: "Systems: 1" }));

    expect(state.setQuery).toHaveBeenCalledWith({ kind: "system" });
  });

  it("renders the served page of whichever kind was asked for", () => {
    renderView(makeState({ query: { ...DEFAULT_VOCABULARY_QUERY, kind: "system" } }));

    expect(screen.getByText("Forge MK2")).toBeTruthy();
    expect(screen.queryByText("Grimhollow Forge")).toBeNull();
    expect(rangeLineText()).toBe("Showing 1\u20131 of 1");
  });

  it("gives a viewer no decision controls", () => {
    renderView(makeState(), false);

    expect(screen.queryByRole("button", { name: "Confirm" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Vocabulary actions" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "More actions for Grimhollow Forge" }),
    ).toBeNull();
    // The names, their evidence and their impact are still read.
    expect(screen.getByText("Grimhollow Forge")).toBeTruthy();
  });

  it("shows how many spellings a name already covers in the Name cell", () => {
    const list: VocabularyList = {
      ...LIST,
      makers: [
        makeRow({
          id: 7,
          name: "Moth Studio",
          canonical_name: "Moth Studio",
          aliases: ["MOTH Studios"],
        }),
      ],
      systems: [],
      counts: counts(1, 0, 0),
      totals: { makers: 1, systems: 0 },
      kind_counts: { maker: counts(1, 0, 0), system: counts() },
    };
    renderView(makeState({ list }));

    expect(within(row("Moth Studio (2 spellings)")).getByText("Moth Studio (2 spellings)")).toBeTruthy();
  });

  it("mounts the possible-duplicates panel on the suggested tab only", () => {
    const { unmount } = render(<VocabularyReviewView state={makeState()} canContribute />);
    expect(screen.getByRole("region", { name: "Possible duplicate names" })).toBeTruthy();
    unmount();

    render(
      <VocabularyReviewView
        state={makeState({ query: { ...DEFAULT_VOCABULARY_QUERY, status: "confirmed" } })}
        canContribute
      />,
    );

    expect(screen.queryByRole("region", { name: "Possible duplicate names" })).toBeNull();
  });

  it("drives the request status from the control", () => {
    const state = makeState();
    renderView(state);

    fireEvent.click(screen.getByRole("radio", { name: "Confirmed" }));

    expect(state.setQuery).toHaveBeenCalledWith({ status: "confirmed" });
  });

  it("says a failed decision out loud without blaming the rows", () => {
    renderView(makeState({ actionError: "The batch was refused." }));

    expect(screen.getByRole("alert").textContent).toContain("The batch was refused.");
    expect(screen.getByText("Grimhollow Forge")).toBeTruthy();
  });

  it("distinguishes a library that has not had a suggestion run", () => {
    renderView(makeState({ list: emptyList(null) }));

    expect(
      screen.getByText("The Curator has not completed a whole-library suggestion run yet."),
    ).toBeTruthy();
    expect(screen.queryByText("The Curator has looked; no suggestions are waiting.")).toBeNull();
  });

  it("distinguishes a completed suggestion run with nothing waiting", () => {
    renderView(makeState({ list: emptyList("2026-01-01T00:00:00Z") }));

    expect(screen.getByText("The Curator has looked; no suggestions are waiting.")).toBeTruthy();
    expect(
      screen.queryByText("The Curator has not completed a whole-library suggestion run yet."),
    ).toBeNull();
  });

  it("shows the five guide lines in order, with placement linked to projects", () => {
    renderView(makeState({ list: emptyList("2026-01-01T00:00:00Z") }), false);

    const lines = [
      "Scan the library.",
      "The Curator measures it.",
      "Suggestions appear here.",
      "Confirm makers and systems.",
      "Move projects under their makers",
    ].map(line => screen.getByText(line));
    for (let index = 0; index < lines.length - 1; index += 1) {
      expect(
        lines[index].compareDocumentPosition(lines[index + 1]) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    const placement = screen.getByRole("link", { name: "Move projects under their makers" });
    expect(placement.getAttribute("href")).toBe("/projects");
    expect(lines[4].contains(placement)).toBe(true);
  });

  it("offers one suggestion operation with its cached-only cost", async () => {
    renderView(makeState({ list: emptyList(null) }));

    expect(
      screen.getByText(
        "Reads cached folder, file and project names. It does not scan storage or open archives.",
      ),
    ).toBeTruthy();
    const action = screen.getAllByRole("button", { name: "Find makers and systems" });
    expect(action).toHaveLength(1);
    fireEvent.click(action[0]);

    await waitFor(() =>
      expect(operationsApi.planOperation).toHaveBeenCalledWith({
        workflow: "vocabulary-suggest",
        target: "",
        params: {},
      }),
    );
  });

  it("keeps the viewer's healthy copy and guide without operation reads or action", () => {
    renderView(makeState({ list: emptyList("2026-01-01T00:00:00Z") }), false);

    expect(screen.getByText("The Curator has looked; no suggestions are waiting.")).toBeTruthy();
    expect(screen.getByText("Scan the library.")).toBeTruthy();
    expect(screen.getByText("Move projects under their makers")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Find makers and systems" })).toBeNull();
    expect(operationsApi.planOperation).not.toHaveBeenCalled();
    expect(operationsApi.listOperations).not.toHaveBeenCalled();
  });

  it("takes the awaiting pill from the per-kind counts, never from counts.suggested", () => {
    // The two numbers are made to DISAGREE, because that is the case the old
    // `counts.suggested` read got wrong: a page cannot count a library, and the
    // kind-blind `counts` tally is a second answer that drifts. The pill is the sum
    // of the two per-kind suggested counts - what the tabs' pagers add up to - so
    // the tab pills above it and the pill itself are one arithmetic.
    const list: VocabularyList = {
      ...LIST,
      counts: counts(41, 0, 0),
      kind_counts: { maker: counts(2, 0, 0), system: counts(1, 0, 0) },
      suggestion_run: { completed_at: "2026-01-01T00:00:00Z" },
    };
    const { container } = renderView(makeState({ list }));

    expect(container.querySelector(".review-queue-count")?.textContent).toBe("3 awaiting");
    expect(screen.getByRole("radio", { name: "Makers: 2" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Systems: 1" })).toBeTruthy();
  });

  it("states the range it holds from the server's total", () => {
    // 100 rows of 1,283, starting at page two: the sentence is the WINDOW plus the
    // server's `totals.makers`, never a recount of the rows in hand.
    const list: VocabularyList = {
      ...LIST,
      makers: Array.from({ length: 100 }, (_unused, index) =>
        makeRow({ id: index + 101, name: `Maker ${index + 101}` }),
      ),
      offset: 100,
      totals: { makers: 1283, systems: 0 },
    };
    renderView(makeState({ list }));

    expect(rangeLineText()).toBe("Showing 101\u2013200 of 1283");
  });

  it("says No entries rather than claiming a range of zero", () => {
    renderView(makeState({ list: emptyList("2026-01-01T00:00:00Z") }));

    expect(rangeLineText()).toBe("No entries");
    expect(screen.queryByText(/Showing/)).toBeNull();
  });

  it("pages with the server's window, and the ends say which end they are", () => {
    const rows100 = Array.from({ length: 100 }, (_unused, index) =>
      makeRow({ id: index + 1, name: `Maker ${index + 1}` }),
    );
    const first = makeState({ list: { ...LIST, makers: rows100, totals: { makers: 420, systems: 0 } } });
    const { unmount } = renderView(first);

    expect(pagerButton("Previous").disabled).toBe(true);
    expect(pagerButton("Previous").getAttribute("title")).toContain("This is the first page.");
    fireEvent.click(pagerButton("Next"));
    expect(first.setQuery).toHaveBeenCalledWith({ offset: 100 });
    unmount();

    // Page two of three: both controls act, and the next page's offset is the
    // served offset plus the SERVED limit.
    const second = makeState({
      list: { ...LIST, makers: rows100, offset: 100, totals: { makers: 420, systems: 0 } },
    });
    const mounted = renderView(second);
    fireEvent.click(pagerButton("Next"));
    expect(second.setQuery).toHaveBeenCalledWith({ offset: 200 });
    fireEvent.click(pagerButton("Previous"));
    expect(second.setQuery).toHaveBeenCalledWith({ offset: 0 });
    mounted.unmount();

    // The last page disables Next: `offset + rows.length >= total`.
    renderView(
      makeState({
        list: { ...LIST, makers: rows100, offset: 400, totals: { makers: 420, systems: 0 } },
      }),
    );
    expect(pagerButton("Next").disabled).toBe(true);
    expect(pagerButton("Next").getAttribute("title")).toContain("This is the last page.");
  });

  it("says a library has never been measured, in the never-measured voice", () => {
    const list: VocabularyList = {
      ...LIST,
      impact: {
        as_of: null,
        stale: true,
        stale_reasons: ["never-computed"],
        computed: 0,
        total: 3,
        pending: 3,
      },
    };
    renderView(makeState({ list }));

    const banner = document.querySelector("[data-vocabulary-stale]");
    expect(banner?.textContent).toBe(
      "What confirming each name would move has not been measured yet on this library; " +
        "it is measured after the next suggestion run.",
    );
    // The reason is the title, so the banner stays one line.
    expect(banner?.getAttribute("title")).toContain("nothing has been measured yet");
  });

  it("dates the banner when the numbers were measured and have since moved", () => {
    const list: VocabularyList = {
      ...LIST,
      impact: {
        as_of: "2026-01-02T03:04:05Z",
        stale: true,
        stale_reasons: ["vocabulary-changed", "facts-changed"],
        computed: 3,
        total: 3,
        pending: 0,
      },
    };
    renderView(makeState({ list }));

    const banner = document.querySelector("[data-vocabulary-stale]");
    expect(banner?.textContent).toBe(
      "What confirming each name would move was last computed at 2026-01-02T03:04:05Z; " +
        "it refreshes after the next suggestion run.",
    );
    expect(banner?.getAttribute("title")).toContain("the maker vocabulary changed");
  });

  it("shows no stale banner while the stored numbers hold", () => {
    renderView();

    expect(document.querySelector("[data-vocabulary-stale]")).toBeNull();
  });

  it("prints no rank under the two orders that are not rank", () => {
    // Under Name or Impact the page is not in rank order, so a score beside the
    // name would read as the order it is in. The live words stay either way.
    renderView(makeState({ query: { ...DEFAULT_VOCABULARY_QUERY, order: "name" } }));

    expect(document.querySelector("[data-vocabulary-rank]")).toBeNull();
    expect(shownNames()).toEqual(["Grimhollow Forge", "Kestrel Works"]);
    expect(document.querySelector("[data-vocabulary-hint]")?.textContent).toBe(
      "No signpost either way.",
    );
  });

  it("prints no rank on a rank-ordered page the server could not sort by rank", () => {
    // A migrated install carries no `rank_stamp`, so the route serves the 022
    // witness fallback and orders by `witness_rows` while `order` still reads
    // "rank". `rank.computed` is the wire's own count of stamped rows, and zero of
    // them is the false state this gate names: `Rank 0` beside a witness-sorted
    // page is a rank the page was never in.
    const list: VocabularyList = { ...LIST, rank: { stamp: "", computed: 0 } };
    renderView(makeState({ list }));

    expect(document.querySelector("[data-vocabulary-rank]")).toBeNull();
    expect(shownNames()).toEqual(["Grimhollow Forge", "Kestrel Works"]);
  });

  it("prints the stored rank once the rows carry stamps", () => {
    // The other side of the same gate: stamped rows mean the page really was
    // sorted by the stored score, so the score is the order and belongs on screen.
    const list: VocabularyList = { ...LIST, rank: { stamp: "rank-1", computed: 3 } };
    renderView(makeState({ list }));

    expect(
      within(row("Kestrel Works")).getByText("Rank 2").getAttribute("data-vocabulary-rank"),
    ).toBe("2");
  });

  it("keeps a stale row's stored number on screen with the moment it was measured", () => {
    // The impact cell prints a STORED measurement, so it must say when: a number
    // with no age reads as a promise.
    const list: VocabularyList = {
      ...LIST,
      makers: [
        makeRow({
          id: 1,
          name: "Grimhollow Forge",
          impact: {
            kind: "maker",
            name: "Grimhollow Forge",
            rows: 7,
            moves: 12,
            bytes: 2048,
            computed_at: "2026-01-02T03:04:05Z",
            stale: true,
          },
        }),
        makeRow({ id: 2, name: "Kestrel Works", rank_points: 2 }),
      ],
      totals: { makers: 2, systems: 0 },
      impact: {
        as_of: "2026-01-02T03:04:05Z",
        stale: true,
        stale_reasons: ["vocabulary-changed"],
        computed: 1,
        total: 2,
        pending: 1,
      },
    };
    renderView(makeState({ list }));

    const forge = row("Grimhollow Forge");
    expect(
      within(forge).getByText("Confirming Grimhollow Forge would propose 7 rows and move 12 (2.0 KB)."),
    ).toBeTruthy();
    const measured = forge.querySelector("[data-vocabulary-measured]");
    expect(measured?.getAttribute("data-vocabulary-measured")).toBe("2026-01-02T03:04:05Z");
    expect(measured?.getAttribute("title")).toBe("2026-01-02T03:04:05Z");
    // The never-measured row says so instead of dating a measurement nobody took.
    expect(within(row("Kestrel Works")).getByText(/Not measured yet/)).toBeTruthy();
  });

  it("asks the route for the page and the order the controls name", async () => {
    // The self-loading view owns the REAL hook, so this is the whole chain: an
    // order change or a page step becomes a new request, and the request carries
    // the filter and the window the controls name.
    vocabularyApi.fetchVocabulary.mockResolvedValue({
      ...LIST,
      totals: { makers: 420, systems: 0 },
    });
    render(<VocabularyReviewView canContribute />);

    await waitFor(() => expect(vocabularyApi.fetchVocabulary).toHaveBeenCalledTimes(1));
    expect(vocabularyApi.fetchVocabulary).toHaveBeenLastCalledWith({
      kind: "maker",
      status: "suggested",
      order: "rank",
      offset: 0,
      limit: 100,
    });

    fireEvent.click(pagerButton("Next"));
    await waitFor(() => expect(vocabularyApi.fetchVocabulary).toHaveBeenCalledTimes(2));
    expect(vocabularyApi.fetchVocabulary).toHaveBeenLastCalledWith(
      expect.objectContaining({ offset: 100, order: "rank" }),
    );

    // An ORDER change is a different list, so the page goes back to the first one
    // in the same update: there is no render that fetches the old page number
    // under the new order.
    fireEvent.click(screen.getByRole("radio", { name: "Impact" }));
    await waitFor(() => expect(vocabularyApi.fetchVocabulary).toHaveBeenCalledTimes(3));
    expect(vocabularyApi.fetchVocabulary).toHaveBeenLastCalledWith(
      expect.objectContaining({ order: "impact", offset: 0 }),
    );
  });
});

describe("VocabularyReviewView: the rebuild door", () => {
  /** The door's own button. The panel names a trigger by its workflow, so the
   *  label is `workflowLabel`'s and never a raw key. */
  function rebuildDoor(): HTMLElement | null {
    return screen.queryByRole("button", { name: "Rebuild suggestions" });
  }

  it("offers the rebuild beside Add a name on the Suggested tab, and plans the whole library", async () => {
    // The re-derivation acts on the rows in the table, so its door lives in the
    // toolbar rather than in the empty state. The plan is the SERVER's: the door
    // submits a workflow and an empty target, never a count.
    renderView();

    const door = rebuildDoor();
    expect(door).toBeTruthy();
    // One confirm per press: the review is not shown until the trigger is.
    expect(operationsApi.planOperation).not.toHaveBeenCalled();

    fireEvent.click(door as HTMLElement);
    await waitFor(() =>
      expect(operationsApi.planOperation).toHaveBeenCalledWith({
        workflow: "vocabulary-rebuild",
        target: "",
        params: {},
      }),
    );
  });

  it("gives a viewer no rebuild door at all", () => {
    // A write is contribute: a viewer gets the word about the queue and no door
    // that could only be refused, and the panel is not even mounted (so it makes
    // no read).
    renderView(makeState(), false);

    expect(rebuildDoor()).toBeNull();
    expect(operationsApi.listOperations).not.toHaveBeenCalled();
  });

  it("keeps the rebuild off the decided tabs, which have nothing to re-derive", () => {
    // Confirmed and Rejected are the operator's own decisions: a run over them is
    // a no-op by contract, so the door would promise work it cannot do.
    renderView(makeState({ query: { ...DEFAULT_VOCABULARY_QUERY, status: "confirmed" } }));

    expect(rebuildDoor()).toBeNull();
  });

  it("leaves the EMPTY state's door the suggestion run", () => {
    // Two different jobs and two different doors: an empty queue that was never
    // derived offers the RUN in the empty state, and the rebuild stays in the
    // toolbar where the rows are. Exactly one run button, so the empty state did
    // not gain a second way to start the same walk.
    renderView(makeState({ list: emptyList(null) }));

    expect(screen.getAllByRole("button", { name: "Find makers and systems" })).toHaveLength(1);
  });
});

describe("VocabularyReviewView: merging from the row kebab", () => {
  function mergeRow(
    id: number,
    canonical: string,
    status: VocabularyRow["status"],
    witnessRows: number,
    aliases: string[] = [],
  ): VocabularyRow {
    return makeRow({
      id,
      name: canonical,
      canonical_name: canonical,
      aliases,
      status,
      witness_rows: witnessRows,
    });
  }

  function listWith(makers: VocabularyRow[]): VocabularyList {
    return {
      ...LIST,
      makers,
      systems: [],
      counts: counts(makers.length, 0, 0),
      totals: { makers: makers.length, systems: 0 },
      kind_counts: { maker: counts(makers.length, 0, 0), system: counts() },
    };
  }

  /** Route the merge picker's reads by status: confirmed first, then suggested. */
  function mergeRead(
    confirmed: VocabularyRow[],
    suggested: VocabularyRow[],
    opts?: { totals?: { confirmed: number; suggested: number } },
  ): void {
    vocabularyApi.fetchVocabulary.mockImplementation(
      async (query: { status?: string; offset?: number; limit?: number }) => {
        const status = query.status ?? "suggested";
        const rows = status === "confirmed" ? confirmed : status === "suggested" ? suggested : [];
        const offset = query.offset ?? 0;
        const limit = query.limit ?? 100;
        const page = rows.slice(offset, offset + limit);
        const total =
          opts?.totals === undefined
            ? rows.length
            : status === "confirmed"
              ? opts.totals.confirmed
              : opts.totals.suggested;
        return {
          ...listWith(page),
          totals: { makers: total, systems: 0 },
          offset,
          limit,
        };
      },
    );
  }

  function openMerge(name: string): HTMLInputElement {
    const menu = openRowMenu(name);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Merge" }));
    return screen.getByLabelText("Merge into") as HTMLInputElement;
  }

  function saveButton(): HTMLButtonElement {
    return screen.getByRole("button", { name: "Save merge" }) as HTMLButtonElement;
  }

  it("opens an empty picker with Save disabled until a target is chosen", async () => {
    mergeRead([mergeRow(2, "Kestrel Works", "confirmed", 1)], []);
    renderView();

    const field = openMerge("Grimhollow Forge");

    // The field starts EMPTY: a row is never prefilled with its own name.
    expect(field.value).toBe("");
    const save = saveButton();
    await waitFor(() => expect(save.title).toBe("Choose a name to merge into."));
    expect(save.disabled).toBe(true);
    expect(save.className).not.toContain("btn-primary");
    await waitFor(() =>
      expect(document.querySelector("[data-vocabulary-merge-listing]")?.textContent).toBe(
        "Listing 1 of 1 names.",
      ),
    );
  });

  it("lists the other names of the same kind, dropping the source and rejected rows", async () => {
    mergeRead(
      [mergeRow(2, "Kestrel Works", "confirmed", 1)],
      [
        mergeRow(1, "Grimhollow Forge", "suggested", 2),
        mergeRow(3, "Moth Studio", "suggested", 1),
        mergeRow(4, "Rejected Name", "rejected", 0),
      ],
    );
    renderView();

    openMerge("Grimhollow Forge");

    const listbox = await screen.findByRole("listbox", { name: "Names to merge into" });
    expect(within(listbox).getByRole("option", { name: "Kestrel Works" })).toBeTruthy();
    expect(within(listbox).getByRole("option", { name: "Moth Studio" })).toBeTruthy();
    expect(within(listbox).queryByRole("option", { name: "Rejected Name" })).toBeNull();
    expect(within(listbox).queryByRole("option", { name: "Grimhollow Forge" })).toBeNull();
    expect(saveButton().disabled).toBe(true);
  });

  it("resolves a typed canonical name and posts the merge on Save", async () => {
    const state = makeState();
    mergeRead([mergeRow(2, "Kestrel Works", "confirmed", 2)], []);
    renderView(state);

    const field = openMerge("Grimhollow Forge");
    await screen.findByRole("option", { name: "Kestrel Works" });
    fireEvent.change(field, { target: { value: "Kestrel Works" } });

    expect(document.querySelector("[data-vocabulary-merge-outcome]")?.textContent).toContain(
      '"Kestrel Works" survives; "Grimhollow Forge" merges into it.',
    );
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());

    expect(state.decide).toHaveBeenCalledWith({
      action: "merge",
      kind: "maker",
      ids: [1, 2],
      canonical_name: "Kestrel Works",
    });
  });

  it("resolves a typed alias to the owning row and posts the same merge", async () => {
    const state = makeState();
    mergeRead([mergeRow(2, "Kestrel Works", "confirmed", 2, ["Kestrel"])], []);
    renderView(state);

    const field = openMerge("Grimhollow Forge");
    await screen.findByRole("option", { name: "Kestrel Works" });
    fireEvent.change(field, { target: { value: "kestrel" } });

    expect(document.querySelector("[data-vocabulary-merge-outcome]")).toBeTruthy();
    fireEvent.click(saveButton());

    expect(state.decide).toHaveBeenCalledWith({
      action: "merge",
      kind: "maker",
      ids: [1, 2],
      canonical_name: "Kestrel Works",
    });
  });

  it("fills the field from a clicked listbox option and resolves it", async () => {
    mergeRead([mergeRow(2, "Kestrel Works", "confirmed", 2)], []);
    renderView();

    const field = openMerge("Grimhollow Forge");
    const option = await screen.findByRole("option", { name: "Kestrel Works" });
    fireEvent.click(option);

    expect(field.value).toBe("Kestrel Works");
    expect(document.querySelector("[data-vocabulary-merge-outcome]")?.textContent).toContain(
      '"Kestrel Works" survives',
    );
    expect(saveButton().disabled).toBe(false);
  });

  it("picks the active option with the keyboard while focus stays in the field", async () => {
    mergeRead(
      [mergeRow(2, "Kestrel Works", "confirmed", 2)],
      [mergeRow(3, "Moth Studio", "suggested", 1)],
    );
    renderView();

    const field = openMerge("Grimhollow Forge");
    await screen.findByRole("option", { name: "Kestrel Works" });
    field.focus();
    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(field.getAttribute("aria-activedescendant")).toBeTruthy();
    fireEvent.keyDown(field, { key: "Enter" });

    expect(field.value).toBe("Kestrel Works");
    expect(document.activeElement).toBe(field);
    expect(saveButton().disabled).toBe(false);
  });

  it("refuses the row's own name and says why without calling it unknown", async () => {
    const state = makeState();
    mergeRead([mergeRow(2, "Kestrel Works", "confirmed", 2)], []);
    renderView(state);

    const field = openMerge("Grimhollow Forge");
    await screen.findByRole("option", { name: "Kestrel Works" });
    fireEvent.change(field, { target: { value: "Grimhollow Forge" } });

    expect(document.querySelector("[data-vocabulary-merge-own]")?.textContent).toBe(
      "Choose a different name: a row cannot merge into itself.",
    );
    expect(document.querySelector("[data-vocabulary-merge-unknown]")).toBeNull();
    const save = saveButton();
    expect(save.disabled).toBe(true);
    expect(save.title).toBe("Choose a different name: a row cannot merge into itself.");
    fireEvent.click(save);
    expect(state.decide).not.toHaveBeenCalled();
  });

  it("refuses the row's own alias and says why without calling it unknown", async () => {
    const state = makeState({
      list: listWith([mergeRow(1, "Grimhollow Forge", "suggested", 2, ["Grimhollow"])]),
    });
    mergeRead([mergeRow(2, "Kestrel Works", "confirmed", 2)], []);
    renderView(state);

    fireEvent.click(screen.getByRole("button", { name: "More actions for Grimhollow Forge" }));
    const menu = screen.getByRole("menu", { name: "More actions for Grimhollow Forge" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Merge" }));
    const field = screen.getByLabelText("Merge into") as HTMLInputElement;
    await screen.findByRole("option", { name: "Kestrel Works" });
    fireEvent.change(field, { target: { value: "grimhollow" } });

    expect(document.querySelector("[data-vocabulary-merge-own]")?.textContent).toBe(
      "Choose a different name: a row cannot merge into itself.",
    );
    expect(document.querySelector("[data-vocabulary-merge-unknown]")).toBeNull();
    const save = saveButton();
    expect(save.disabled).toBe(true);
    expect(save.title).toBe("Choose a different name: a row cannot merge into itself.");
    fireEvent.click(save);
    expect(state.decide).not.toHaveBeenCalled();
  });

  it("reads confirmed then suggested names, and pages a full first page at offset 500", async () => {
    const confirmed = Array.from({ length: 500 }, (_, index) =>
      mergeRow(1000 + index, `Confirmed ${index}`, "confirmed", 1),
    );
    vocabularyApi.fetchVocabulary.mockImplementation(
      async (query: { status?: string; offset?: number; limit?: number }) => {
        const offset = query.offset ?? 0;
        if (query.status === "confirmed") {
          const page =
            offset === 0 ? confirmed : [mergeRow(2000, "Last Confirmed", "confirmed", 1)];
          return {
            ...listWith(page),
            totals: { makers: 501, systems: 0 },
            offset,
            limit: query.limit ?? 100,
          };
        }
        return {
          ...listWith([]),
          totals: { makers: 0, systems: 0 },
          offset,
          limit: query.limit ?? 100,
        };
      },
    );
    renderView();

    openMerge("Grimhollow Forge");

    await waitFor(() =>
      expect(document.querySelector("[data-vocabulary-merge-listing]")).toBeTruthy(),
    );
    const queries = vocabularyApi.fetchVocabulary.mock.calls.map(call => call[0]);
    expect(queries).toEqual([
      { kind: "maker", status: "confirmed", order: "name", limit: 500, offset: 0 },
      { kind: "maker", status: "confirmed", order: "name", limit: 500, offset: 500 },
      { kind: "maker", status: "suggested", order: "name", limit: 500, offset: 0 },
    ]);
  });

  it("treats an unknown typed name as unknown and never tells the operator to add it", async () => {
    const state = makeState();
    mergeRead([mergeRow(2, "Kestrel Works", "confirmed", 2)], [], {
      totals: { confirmed: 4, suggested: 8 },
    });
    renderView(state);

    const field = openMerge("Grimhollow Forge");
    await screen.findByRole("option", { name: "Kestrel Works" });
    fireEvent.change(field, { target: { value: "Totally Unknown" } });

    const sentence = document.querySelector("[data-vocabulary-merge-unknown]");
    expect(sentence?.textContent).toBe(
      'No name "Totally Unknown" among the 1 name listed here; the library has 12 names of this kind. ' +
        "Check the spelling, or use Rename to change this row's name instead.",
    );
    expect(sentence?.textContent ?? "").not.toMatch(/add it/i);
    const save = saveButton();
    expect(save.disabled).toBe(true);
    expect(save.title).toBe('No name "Totally Unknown" to merge into.');
    fireEvent.click(save);
    expect(state.decide).not.toHaveBeenCalled();
  });

  it("treats a name that exists only as a rejected row as unknown", async () => {
    const state = makeState();
    mergeRead([], [mergeRow(4, "Rejected Name", "rejected", 0)]);
    renderView(state);

    const field = openMerge("Grimhollow Forge");
    await waitFor(() =>
      expect(document.querySelector("[data-vocabulary-merge-listing]")).toBeTruthy(),
    );
    expect(screen.queryByRole("option", { name: "Rejected Name" })).toBeNull();
    fireEvent.change(field, { target: { value: "Rejected Name" } });

    expect(document.querySelector("[data-vocabulary-merge-unknown]")).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    fireEvent.click(saveButton());
    expect(state.decide).not.toHaveBeenCalled();
  });

  it("renders the rarer-spelling note but keeps Save enabled for the live 50-vs-1 merge", async () => {
    const source = mergeRow(1, "CA 3D Studios", "suggested", 50);
    const target = mergeRow(2, "CA3d Studios", "confirmed", 1);
    const state = makeState({ list: listWith([source, target]) });
    mergeRead([target], [source]);
    renderView(state);

    const field = openMerge("CA 3D Studios");
    await screen.findByRole("option", { name: "CA3d Studios" });
    fireEvent.change(field, { target: { value: "CA3d Studios" } });

    const note = document.querySelector("[data-vocabulary-merge-note]");
    expect(note?.textContent).toBe(
      "Note: this keeps the row with fewer rows behind it - 1 against 50.",
    );
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());

    expect(state.decide).toHaveBeenCalledWith({
      action: "merge",
      kind: "maker",
      ids: [1, 2],
      canonical_name: "CA3d Studios",
    });
  });

  it("says the confirmed source survives and is renamed when merged into a suggested spelling", async () => {
    const source = mergeRow(1, "CA3d Studios", "confirmed", 1);
    const target = mergeRow(2, "CA 3D Studios", "suggested", 50);
    const state = makeState({ list: listWith([source, target]) });
    mergeRead([source], [target]);
    renderView(state);

    const field = openMerge("CA3d Studios");
    await screen.findByRole("option", { name: "CA 3D Studios" });
    fireEvent.change(field, { target: { value: "CA 3D Studios" } });

    expect(document.querySelector("[data-vocabulary-merge-outcome]")?.textContent).toContain(
      '"CA3d Studios" survives and is renamed to "CA 3D Studios".',
    );
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());

    expect(state.decide).toHaveBeenCalledWith({
      action: "merge",
      kind: "maker",
      ids: [1, 2],
      canonical_name: "CA 3D Studios",
    });
  });

  it("re-reads the queue after a successful merge and shows the surviving row", async () => {
    const source = mergeRow(1, "CA 3D Studios", "suggested", 50);
    const target = mergeRow(2, "CA3d Studios", "confirmed", 1);
    const merged = mergeRow(2, "CA3d Studios", "confirmed", 1, ["CA 3D Studios"]);
    const posts: unknown[] = [];
    let mergedNow = false;

    vocabularyApi.fetchVocabulary.mockImplementation(async (query: { status?: string }) => {
      const status = query.status ?? "suggested";
      if (status === "confirmed") return listWith([target]);
      if (status === "suggested") return listWith(mergedNow ? [merged] : [source]);
      return listWith([]);
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes("/curator/vocabulary/decision")) {
          posts.push(JSON.parse(String(init?.body ?? "{}")));
          mergedNow = true;
          return {
            ok: true,
            status: 200,
            json: async () => ({ batch: "batch-1", changed: [] }),
            text: async (): Promise<string> => "",
            headers: new Headers(),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ revision: "r1", pairs: [] }),
          text: async (): Promise<string> => "",
          headers: new Headers(),
        };
      }),
    );

    render(<VocabularyReviewView canContribute />);

    await screen.findByRole("button", { name: "More actions for CA 3D Studios" });
    const field = openMerge("CA 3D Studios");
    await screen.findByRole("option", { name: "CA3d Studios" });
    fireEvent.change(field, { target: { value: "CA3d Studios" } });
    fireEvent.click(screen.getByRole("button", { name: "Save merge" }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      action: "merge",
      kind: "maker",
      ids: [1, 2],
      canonical_name: "CA3d Studios",
    });
    await waitFor(() =>
      expect(document.querySelector('[data-vocabulary-form="merge"]')).toBeNull(),
    );
    await waitFor(() => expect(screen.getByText("CA3d Studios (2 spellings)")).toBeTruthy());
  });

  it("keeps the merge form open and shows the server's refusal", async () => {
    const source = mergeRow(1, "CA 3D Studios", "suggested", 50);
    const target = mergeRow(2, "CA3d Studios", "confirmed", 1);

    vocabularyApi.fetchVocabulary.mockImplementation(async (query: { status?: string }) => {
      const status = query.status ?? "suggested";
      if (status === "confirmed") return listWith([target]);
      if (status === "suggested") return listWith([source]);
      return listWith([]);
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/curator/vocabulary/decision")) {
          const body = JSON.stringify({ detail: "merge needs at least two rows" });
          return {
            ok: false,
            status: 422,
            json: async () => ({ detail: "merge needs at least two rows" }),
            text: async (): Promise<string> => body,
            headers: new Headers(),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ revision: "r1", pairs: [] }),
          text: async (): Promise<string> => "",
          headers: new Headers(),
        };
      }),
    );

    render(<VocabularyReviewView canContribute />);

    await screen.findByRole("button", { name: "More actions for CA 3D Studios" });
    const field = openMerge("CA 3D Studios");
    await screen.findByRole("option", { name: "CA3d Studios" });
    fireEvent.change(field, { target: { value: "CA3d Studios" } });
    fireEvent.click(screen.getByRole("button", { name: "Save merge" }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("merge needs at least two rows"),
    );
    expect(document.querySelector('[data-vocabulary-form="merge"]')).toBeTruthy();
  });

  it("shows a failed candidate read with a Try again button and a disabled Save", async () => {
    const state = makeState();
    vocabularyApi.fetchVocabulary.mockRejectedValue(new Error("The names could not be read."));
    renderView(state);

    openMerge("Grimhollow Forge");

    await waitFor(() =>
      expect(document.querySelector(".review-notice")?.textContent).toBe(
        "The names could not be read.",
      ),
    );
    const save = saveButton();
    expect(save.disabled).toBe(true);
    expect(save.title).toBe("The names could not be read.");
    fireEvent.click(save);
    expect(state.decide).not.toHaveBeenCalled();

    const callsBefore = vocabularyApi.fetchVocabulary.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(vocabularyApi.fetchVocabulary.mock.calls.length).toBeGreaterThan(callsBefore),
    );
  });

  it("shows the suggested-as hint only on a suggested row whose name differs", () => {
    const list: VocabularyList = {
      ...LIST,
      makers: [
        makeRow({
          id: 1,
          name: "lowercase maker",
          canonical_name: "Lowercase Maker",
          status: "confirmed",
        }),
        makeRow({
          id: 2,
          name: "suggested lower",
          canonical_name: "Suggested Lower",
          status: "suggested",
        }),
      ],
      totals: { makers: 2, systems: 0 },
    };
    renderView(makeState({ list }));

    const confirmedRow = document.querySelector('[data-vocabulary-row="1"]') as HTMLElement;
    expect(within(confirmedRow).queryByText(/suggested as/)).toBeNull();

    const suggestedRow = document.querySelector('[data-vocabulary-row="2"]') as HTMLElement;
    expect(
      within(suggestedRow).getByText("(suggested as suggested lower)"),
    ).toBeTruthy();
  });
});

describe("VocabularyReviewView: the bulk add door", () => {
  const MAKERS_DOOR = "Add a list of makers...";
  const SYSTEMS_DOOR = "Add a list of systems...";

  it("gives a viewer neither the door nor the dialog", () => {
    renderView(makeState(), false);

    expect(screen.queryByRole("button", { name: MAKERS_DOOR })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a name" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("puts the door beside Add a name, and opens the dialog it names", () => {
    renderView();

    expect(screen.getByRole("button", { name: "Add a name" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: MAKERS_DOOR }));

    expect(screen.getByRole("dialog", { name: "Add a list of makers" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Names, one per line" })).toBeTruthy();
    // A maker is its own name: the maker box belongs to the systems queue only.
    expect(screen.queryByRole("textbox", { name: "Maker (optional)" })).toBeNull();
  });

  it("posts a five-line paste raw, one name per line, and never a maker", () => {
    // The web is not a normaliser: every physical line is one element of `names`,
    // untrimmed, and a blank line in the middle is the server's to count.
    const state = makeState();
    renderView(state);

    fireEvent.click(screen.getByRole("button", { name: MAKERS_DOOR }));
    fireEvent.change(screen.getByRole("textbox", { name: "Names, one per line" }), {
      target: { value: "  Grimhollow Forge \nKestrel Works\n\nMoth Studio\nCA 3D Studios\n" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add names" }));

    expect(state.decide).toHaveBeenCalledWith({
      action: "add_list",
      kind: "maker",
      names: ["  Grimhollow Forge ", "Kestrel Works", "", "Moth Studio", "CA 3D Studios"],
    });
    const posted = vi.mocked(state.decide).mock.calls[0][0];
    expect("maker" in posted).toBe(false);
  });

  it("names the door and the dialog for the systems queue, with the maker box", () => {
    renderView(makeState({ query: { ...DEFAULT_VOCABULARY_QUERY, kind: "system" } }));

    expect(screen.queryByRole("button", { name: MAKERS_DOOR })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: SYSTEMS_DOOR }));

    expect(screen.getByRole("dialog", { name: "Add a list of systems" })).toBeTruthy();
    expect(screen.getByRole("textbox", { name: "Maker (optional)" })).toBeTruthy();
  });
});

describe("VocabularyReviewView: undoing a paste that added nothing", () => {
  /** Paste one name through the real hook and wait for the dialog's report. */
  async function pasteOneName(report: VocabularyAddListReport): Promise<void> {
    vocabularyApi.fetchVocabulary.mockResolvedValue(LIST);
    vocabularyApi.decideVocabulary.mockResolvedValueOnce({
      batch: "batch-1",
      changed: [],
      add_list: report,
    });

    render(<VocabularyReviewView canContribute />);

    fireEvent.click(await screen.findByRole("button", { name: "Add a list of makers..." }));
    fireEvent.change(screen.getByRole("textbox", { name: "Names, one per line" }), {
      target: { value: "Grimhollow Forge" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add names" }));
    await waitFor(() => expect(document.querySelector("[role='status']")).toBeTruthy());
  }

  it("leaves no Undo door when the paste added nothing", async () => {
    // Every line was already known: no row changed, so the batch id must not
    // become the Undo target - with no selection the bar does not render at all.
    await pasteOneName({
      lines: 1,
      added: 0,
      already_exist: 1,
      duplicates_in_paste: 0,
      blanks: 0,
      invalid: [],
    });

    expect(screen.getByText("Added 0 names \u00b7 1 already exists")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo last batch" })).toBeNull();
  });

  it("keeps the Undo door when the paste added a name", async () => {
    await pasteOneName({
      lines: 1,
      added: 1,
      already_exist: 0,
      duplicates_in_paste: 0,
      blanks: 0,
      invalid: [],
    });

    expect(screen.getByText("Added 1 name")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo last batch" })).toBeTruthy();
  });
});
