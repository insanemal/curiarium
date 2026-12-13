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

import type { OperationPlan } from "../../lib/api/operations";
import type {
  VocabularyList,
  VocabularyRow,
  VocabularySignpost,
} from "../../lib/api/vocabulary";
import VocabularyReviewView from "./VocabularyReviewView";
import type { VocabularyState } from "./useVocabulary";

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
    maker: null,
    decided_by: null,
    decided_at: null,
    impact: { kind: "maker", name, rows: 2, moves: 3, bytes: 2048 },
    signpost: makeSignpost(),
    ...overrides,
  };
}

const MAKERS = [
  makeRow({ id: 1, name: "Grimhollow Forge" }),
  makeRow({
    id: 2,
    name: "Kestrel Works",
    impact: { kind: "maker", name: "Kestrel Works", rows: 0, moves: 0, bytes: 0 },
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
  counts: { suggested: 3, confirmed: 0, rejected: 0 },
};

function emptyList(completedAt: string | null): VocabularyList {
  return {
    revision: "r1",
    makers: [],
    systems: [],
    counts: { suggested: 0, confirmed: 0, rejected: 0 },
    suggestion_run: completedAt === null ? null : { completed_at: completedAt },
  } as VocabularyList;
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
    loading: false,
    refreshing: false,
    error: null,
    actionError: null,
    busy: false,
    lastBatch: null,
    undoResult: null,
    lastRefreshedAt: null,
    refresh: vi.fn(async () => {}),
    decide: vi.fn(async () => true),
    undo: vi.fn(async () => true),
    ...overrides,
  };
}

function renderView(state: VocabularyState = makeState(), canContribute = true) {
  return render(<VocabularyReviewView state={state} canContribute={canContribute} />);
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
beforeEach(() => {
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

  it("defaults a suggested row's order to Rank and shows its hint", () => {
    renderView();

    // Rank is the SUGGESTED tab's default: its score, not impact, decides which
    // name the operator reads first, and the hint says why in English.
    const order = screen.getByRole("radiogroup", { name: "Order" });
    expect(within(order).getByRole("radio", { name: "Rank" }).getAttribute("aria-checked")).toBe(
      "true",
    );
    const names = Array.from(document.querySelectorAll("[data-vocabulary-row] .n")).map(
      node => node.textContent,
    );
    expect(names).toEqual(["Kestrel Works", "Grimhollow Forge"]);
    expect(within(row("Kestrel Works")).getByText('ends in "works" (+2).')).toBeTruthy();
  });

  it("orders rows by the impact a decision would have once Impact is chosen", () => {
    renderView();

    fireEvent.click(screen.getByRole("radio", { name: "Impact" }));

    const names = Array.from(document.querySelectorAll("[data-vocabulary-row] .n")).map(
      node => node.textContent,
    );
    expect(names).toEqual(["Grimhollow Forge", "Kestrel Works"]);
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

  it("switches to the systems kind", () => {
    renderView();

    fireEvent.click(screen.getByRole("radio", { name: "Systems" }));

    expect(screen.getByText("Forge MK2")).toBeTruthy();
    expect(screen.queryByText("Grimhollow Forge")).toBeNull();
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
      revision: "r1",
      makers: [
        makeRow({
          id: 7,
          name: "Moth Studio",
          canonical_name: "Moth Studio",
          aliases: ["MOTH Studios"],
        }),
      ],
      systems: [],
      counts: { suggested: 1, confirmed: 0, rejected: 0 },
    };
    renderView(makeState({ list }));

    expect(within(row("Moth Studio (2 spellings)")).getByText("Moth Studio (2 spellings)")).toBeTruthy();
  });

  it("mounts the possible-duplicates panel on the suggested tab only", () => {
    renderView();

    expect(screen.getByRole("region", { name: "Possible duplicate names" })).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "Confirmed" }));

    expect(screen.queryByRole("region", { name: "Possible duplicate names" })).toBeNull();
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

  it("counts the currently waiting rows rather than an operation's added count", () => {
    const list = {
      ...LIST,
      counts: { ...LIST.counts, suggested: 41 },
      suggestion_run: { completed_at: "2026-01-01T00:00:00Z" },
    } as VocabularyList;
    const { container } = renderView(makeState({ list }));

    expect(container.querySelector(".review-queue-count")?.textContent).toBe("3 awaiting");
  });
});
