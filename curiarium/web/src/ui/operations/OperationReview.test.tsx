// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import type { OperationPlan, OperationReview as Review } from "../../lib/api/operations";
import OperationReview from "./OperationReview";

/** A review with every count zeroed, so each test states only what it renders. */
function makeReview(overrides: Partial<Review> = {}): Review {
  return {
    workflow: "create-project",
    target: "Container",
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
    plan_id: "plan-1",
    workflow: "create-project",
    target: "Container",
    steps: [],
    review: makeReview(),
    ...overrides,
  };
}

/** The step summaries as rendered, in document order. */
function stepSummaries(container: HTMLElement): (string | null)[] {
  return Array.from(container.querySelectorAll("[data-review-step-summary]")).map(
    node => node.textContent,
  );
}

afterEach(cleanup);

describe("OperationReview", () => {
  it("lists a create-project plan's steps in index order with its facts", () => {
    // Catches a review that trusts the payload's step order and a fact list that
    // loses the machine word naming each count.
    const plan = makePlan({
      steps: [
        { index: 1, op: "register", summary: "register the new project's files" },
        { index: 0, op: "create-project", summary: "create a project named 'New'" },
      ],
      review: makeReview({
        members: 4,
        groups: [{ name: "Alpha", members: 4, models: 4 }],
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Create project" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(stepSummaries(container)).toEqual([
      "create a project named 'New'",
      "register the new project's files",
    ]);
    const files = container.querySelector('[data-review-fact="files"]');
    expect(files?.textContent).toBe("4 files");
    expect(files?.getAttribute("data-review-fact-text")).toBe("true");
    expect(container.querySelector('[data-review-fact="groups"]')?.textContent).toBe("1 group");

    // Exactly ONE action: a second confirm over one plan is a second queue entry.
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].textContent).toBe("Create project");
  });

  it("renders a split's moves, projects and its one action", () => {
    // Catches a split review that drops either half of the intent - the hoists
    // and the creates are approved in one click, so both must be listed.
    const plan = makePlan({
      workflow: "split-and-create",
      steps: [{ index: 0, op: "move", summary: "hoist three folders" }],
      review: makeReview({
        workflow: "split-and-create",
        moves: 3,
        members: 27,
        move_list: [
          { source: "Container/Alpha", target: "Alpha", kind: "dir", action: "hoist" },
          { source: "Container/Beta", target: "Beta", kind: "dir", action: "hoist" },
          { source: "Container/Gamma", target: "Gamma", kind: "dir", action: "hoist" },
        ],
        projects: [
          { name: "Alpha", root: "Alpha", members: 9 },
          { name: "Beta", root: "Beta", members: 9 },
          { name: "Gamma", root: "Gamma", members: 9 },
        ],
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Split into 3 projects" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(container.querySelectorAll("[data-review-move]")).toHaveLength(3);
    expect(screen.getByText('move "Container/Alpha" -> "Alpha"')).toBeTruthy();
    expect(screen.getAllByText("hoist")).toHaveLength(3);
    expect(container.querySelectorAll("[data-review-project]")).toHaveLength(3);
    expect(screen.getByText("Alpha from 9 files")).toBeTruthy();
    expect(screen.getByRole("button").textContent).toBe("Split into 3 projects");
  });

  it("renders an adopt's role census and its one action", () => {
    // Catches a census that prints every zero, a missing `text` -> `document`
    // reading, and a count that is not the plan's.
    const plan = makePlan({
      workflow: "adopt",
      steps: [{ index: 0, op: "adopt", summary: "add the grown files" }],
      review: makeReview({
        workflow: "adopt",
        members: 171,
        groups: Array.from({ length: 9 }, (_unused, index) => ({
          name: `G${index + 1}`,
          members: 19,
          models: 18,
        })),
        by_role: { model: 160, image: 7, text: 1, archive: 2, other: 1 },
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Add 171 files in 9 groups" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(container.querySelector('[data-review-role="model"]')?.textContent).toBe("160 models");
    expect(container.querySelector('[data-review-role="image"]')?.textContent).toBe("7 images");
    expect(container.querySelector('[data-review-role="text"]')?.textContent).toBe("1 document");
    expect(container.querySelector('[data-review-role="text"]')?.getAttribute("data-review-count")).toBe(
      "1",
    );
    // No zero-role line is written for a role the plan carries none of.
    expect(container.querySelector('[data-review-role="other"]')?.textContent).toBe("1 other");
    expect(screen.getByRole("button").textContent).toBe("Add 171 files in 9 groups");
  });

  it("renders an extract's groups with one action", () => {
    // Catches a group line that words the counts differently from the extract
    // door the operator already knows.
    const plan = makePlan({
      workflow: "extract",
      steps: [{ index: 0, op: "extract", summary: "extract the archive" }],
      review: makeReview({
        workflow: "extract",
        members: 6,
        groups: [{ name: "01_Wizard", members: 14, models: 12 }],
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Extract 6 files" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(container.querySelector('[data-review-group-name="01_Wizard"]')?.textContent).toBe(
      "01_Wizard - 14 files, 12 models",
    );
    expect(screen.getByRole("button").textContent).toBe("Extract 6 files");
  });

  it("renders the cover line for extract-and-create", () => {
    // Catches a review that drops the fact the operator needs to recognise the
    // archive: which image becomes the cover.
    const plan = makePlan({
      workflow: "extract-and-create",
      steps: [{ index: 0, op: "extract", summary: "extract the archive" }],
      review: makeReview({
        workflow: "extract-and-create",
        members: 6,
        creates: 1,
        cover: { asset_id: "asset-1", rel_path: "01_Wizard/cover.png", reason: "first image" },
        existing_project_name: "Old Tower",
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Extract and create 'Old Tower' from 6 files" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(container.querySelector("[data-review-cover]")?.textContent).toBe(
      'The project\'s cover is "01_Wizard/cover.png".',
    );
  });

  it("renders no facts container for a library scan but still lists its steps and exclusions", () => {
    // Catches a container printed empty (a scan measures no counts at plan time)
    // and an excluded member lost with its reason.
    const plan = makePlan({
      workflow: "library-scan",
      target: "",
      steps: [{ index: 0, op: "scan", summary: "walk the whole library" }],
      review: makeReview({
        workflow: "library-scan",
        target: "",
        members: 0,
        groups: [],
        excluded: [{ path: "Models/skip.psd", reason: "does not hold a model" }],
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Scan the whole library" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(container.querySelector("[data-review-facts]")).toBeNull();
    expect(stepSummaries(container)).toEqual(["walk the whole library"]);
    expect(screen.getByText("Models/skip.psd: does not hold a model")).toBeTruthy();
  });

  it("says Nothing is excluded for an empty list and the server's reason verbatim otherwise", () => {
    // Catches an empty exclusion list reading as a missing one, and a paraphrase
    // of a reason the client did not decide.
    const empty = render(
      <OperationReview
        plan={makePlan()}
        action={{ kind: "host" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );
    const nothing = empty.container.querySelector("[data-review-nothing-excluded]");
    expect(nothing?.textContent).toBe("Nothing is excluded");
    expect(empty.container.querySelector("[data-review-excluded]")).toBeNull();
    empty.unmount();

    const refused = render(
      <OperationReview
        plan={makePlan({
          review: makeReview({
            excluded: [{ path: "Container/notes.psd", reason: "does not hold a model" }],
          }),
        })}
        action={{ kind: "host" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );
    expect(refused.container.querySelector("[data-review-excluded]")?.textContent).toBe(
      "Container/notes.psd: does not hold a model",
    );
    expect(refused.container.querySelector("[data-review-nothing-excluded]")).toBeNull();
  });

  it("renders a grouped exclusion as ONE counted span carrying the group's paths", () => {
    // Catches one span per path (three rows saying one thing), a count split
    // from its line, and the group's members becoming unreachable: the paths
    // belong on the ONE span as a data attribute, not in the visible sentence.
    const plan = makePlan({
      review: makeReview({
        excluded: [
          {
            path: "Container/a.psd",
            reason: "does not hold a model",
            count: 3,
            paths: ["Container/a.psd", "Container/b.psd", "Container/c.psd"],
          },
        ],
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "host" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    const rows = container.querySelectorAll("[data-review-excluded]");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toBe("3 rows: does not hold a model");
    expect(rows[0].getAttribute("data-review-excluded-paths")).toBe(
      "Container/a.psd Container/b.psd Container/c.psd",
    );
  });

  it("renders a single-row exclusion unchanged, with its one path on the span", () => {
    // Catches the group shape leaking into a singleton: one row still reads
    // `path: reason`, and its own path is still the member a test can reach.
    const plan = makePlan({
      review: makeReview({
        excluded: [{ path: "Container/notes.psd", reason: "does not hold a model" }],
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "host" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    const rows = container.querySelectorAll("[data-review-excluded]");
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toBe("Container/notes.psd: does not hold a model");
    expect(rows[0].getAttribute("data-review-excluded-paths")).toBe("Container/notes.psd");
  });

  it("renders no button for a plan with nothing to approve", () => {
    // Catches a confirm offered over a zero-step plan: there is nothing to submit,
    // so there must be nothing to press.
    render(
      <OperationReview
        plan={makePlan()}
        action={{ kind: "host" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("refuses the action while a run is busy", () => {
    // Catches a double click that queues two operations over one plan.
    const onConfirm = vi.fn();
    render(
      <OperationReview
        plan={makePlan()}
        action={{ kind: "action", label: "Create project" }}
        busy
        onConfirm={onConfirm}
        dataPrefix="review"
      />,
    );

    expect((screen.getByRole("button", { name: "Create project" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("renders the action above the narration when the door asks for it", () => {
    // Catches the mutation this prop exists for: the action is rendered after the
    // whole narration again, so the bundle row's ONE outcome falls under the fold.
    const plan = makePlan({
      workflow: "extract-and-create",
      steps: [{ index: 0, op: "extract", summary: "extract the archive" }],
      review: makeReview({
        workflow: "extract-and-create",
        members: 14,
        creates: 1,
        excluded: [{ path: "import/Moai.zip", reason: "holds no model" }],
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Extract and create 'Moai' from 14 files" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
        actionFirst
      >
        <span data-review-picker="true">the picker</span>
      </OperationReview>,
    );

    const action = container.querySelector("[data-review-action-button]") as HTMLElement;
    const heading = screen.getByRole("heading", { name: "What will happen" });
    expect(action).toBeTruthy();
    expect(action.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The picker the door owns stays where it was: this seam moves the action only.
    expect(container.querySelector("[data-review-picker]")).toBeTruthy();
  });

  it("keeps the action after the narration by default, so no other door moves", () => {
    // Catches the mutation of the default: every door's action moved, so the
    // project page / split / guided doors changed too.
    const plan = makePlan({
      workflow: "extract-and-create",
      steps: [{ index: 0, op: "extract", summary: "extract the archive" }],
      review: makeReview({
        workflow: "extract-and-create",
        members: 14,
        creates: 1,
        excluded: [{ path: "import/Moai.zip", reason: "holds no model" }],
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Extract and create 'Moai' from 14 files" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    const action = container.querySelector("[data-review-action-button]");
    const excludedHeading = screen.getByRole("heading", { name: "What is excluded" });
    expect(action).toBeTruthy();
    expect(
      excludedHeading.compareDocumentPosition(action as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // And it is the group's LAST child, which is where every door but the bundle's
    // finds it.
    expect(container.querySelector(".review-detail-actions")?.parentElement?.lastElementChild).toBe(
      container.querySelector(".review-detail-actions"),
    );
  });

  it("states a nothing outcome's reason verbatim and offers no button", () => {
    // Catches silence: a plan with nothing to do must say WHY, in the server's
    // own sentence, rather than rendering an empty action slot.
    const { container } = render(
      <OperationReview
        plan={makePlan()}
        action={{
          kind: "nothing",
          reason: 'The project "Moai statue" already exists, so there is nothing to create.',
          projectId: null,
        }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(container.querySelector("[data-review-no-action-reason]")?.textContent).toBe(
      'The project "Moai statue" already exists, so there is nothing to create.',
    );
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("offers the existing project's own page when the outcome names one", () => {
    // "Nothing to do" is not a dead end: the create cannot run (the project
    // already exists), so the door is the project that can act.
    const { container } = render(
      <OperationReview
        plan={makePlan()}
        action={{
          kind: "nothing",
          reason: "There is no subfolder here to split into a project.",
          projectId: "project/7",
        }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    const door = container.querySelector("[data-review-no-action-door]");
    expect(door?.tagName).toBe("A");
    expect(door?.getAttribute("href")).toBe("/projects/project%2F7");
    expect(door?.textContent).toBe("Open the project");
  });

  it("renders no door when the outcome names no project", () => {
    // A reason without a project is still complete: an invented destination
    // would send the operator somewhere the server never named.
    const { container } = render(
      <OperationReview
        plan={makePlan()}
        action={{ kind: "nothing", reason: "No missing thumbnails", projectId: null }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(container.querySelector("[data-review-no-action-door]")).toBeNull();
  });

  it("renders the placement sentence verbatim, above the facts it summarises", () => {
    // Catches a client-assembled placement summary and a sentence printed below
    // the counts it explains: the server owns the sentence, and it reads as the
    // lead into the numbers rather than a footnote under them.
    const plan = makePlan({
      workflow: "relocate",
      review: makeReview({
        workflow: "relocate",
        moves: 2,
        members: 2,
        placement: {
          moves: 2,
          stays: 0,
          refused: 0,
          folders: ["Artisan Guild", "Thingiverse"],
          sentence: "Move 2 projects under 2 folders: Artisan Guild and Thingiverse.",
          nothing_reason: null,
          stay: [],
          unconfirmed: [],
          archive_reads: { read: 0, cached: 849 },
        },
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Move 2 projects under 2 folders" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    const sentence = container.querySelector("[data-review-placement-sentence]");
    expect(sentence?.textContent).toBe(
      "Move 2 projects under 2 folders: Artisan Guild and Thingiverse.",
    );
    // Document order is the assertion: the sentence comes BEFORE the facts.
    const order = Array.from(
      container.querySelectorAll("[data-review-placement-sentence], [data-review-facts]"),
    ).map(node => node.getAttribute("data-review-placement-sentence") !== null);
    expect(order).toEqual([true, false]);
  });

  it("names an unconfirmed maker and links the server's own door to confirm it", () => {
    // The maker is the folder the row would be moved under, so an unconfirmed one
    // is a caveat that names both halves; the href is the server's (the vocabulary
    // review), never a path this client guessed.
    const plan = makePlan({
      workflow: "relocate",
      review: makeReview({
        workflow: "relocate",
        moves: 1,
        placement: {
          moves: 1,
          stays: 0,
          refused: 0,
          folders: ["Stagetop"],
          sentence: "Move 1 project under 1 folder.",
          nothing_reason: null,
          stay: [],
          unconfirmed: [{ path: "Stagetop/Wave One", name: "Stagetop", href: "/review/vocabulary" }],
          archive_reads: { read: 0, cached: 0 },
        },
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Move 1 project under 1 folder" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    const caveat = container.querySelector("[data-review-placement-unconfirmed]");
    expect(caveat?.textContent).toContain("would be moved under");
    expect(caveat?.textContent).toContain("Stagetop/Wave One");
    expect(caveat?.textContent).toContain("Stagetop");
    const door = caveat?.querySelector("a");
    expect(door?.getAttribute("href")).toBe("/review/vocabulary");
    expect(door?.textContent).toBe("confirm the maker first");
  });

  it("renders a top-level lift out of the import area with the server's confirm-maker note", () => {
    // The engine files an import-area row with an unconfirmed maker to the TOP
    // level, not under the suggestion: the caveat says where it moves, states
    // the server's note verbatim, and links the server's own confirm door.
    const plan = makePlan({
      workflow: "relocate",
      review: makeReview({
        workflow: "relocate",
        moves: 1,
        placement: {
          moves: 1,
          stays: 0,
          refused: 0,
          folders: [],
          sentence: "1 project moves out of the import area, 0 stay, 0 refused - each refusal names the path and the reason it cannot move",
          nothing_reason: null,
          stay: [],
          unconfirmed: [
            {
              path: "import/Stagetop Wave One",
              name: "Stagetop",
              href: "/review/vocabulary",
              disposition: "top-level",
              note: "confirm 'Stagetop' and re-run to file it under the maker",
            },
          ],
          archive_reads: { read: 0, cached: 1 },
        },
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Move 1 project folder out of the import area" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    const caveat = container.querySelector("[data-review-placement-unconfirmed]");
    expect(caveat?.textContent).toContain(
      '"import/Stagetop Wave One" moves to the top level - confirm \'Stagetop\' and re-run to file it under the maker',
    );
    expect(caveat?.textContent).not.toContain("would be moved under");
    const door = caveat?.querySelector("a");
    expect(door?.getAttribute("href")).toBe("/review/vocabulary");
    expect(door?.textContent).toBe("confirm the maker");
  });

  it("renders the rebuild sentence verbatim, immediately above the one confirm", () => {
    // The sentence is the SERVER's: it is the one paragraph the operator reads
    // before pressing the button, so it is neither recomposed from the counts nor
    // printed after the action it explains. Catches a client-assembled summary
    // and a sentence ordered below the button.
    const sentence =
      "This would clear 12 suggestions the current rules no longer propose and keep 40; confirmed and rejected names are untouched. 3 suggestions would be merged into a name already queued.";
    const plan = makePlan({
      workflow: "vocabulary-rebuild",
      review: makeReview({
        workflow: "vocabulary-rebuild",
        rebuild: {
          clear: 12,
          merge: 3,
          create: 0,
          updated: 0,
          keep: 40,
          keep_makers: 30,
          keep_systems: 10,
          by_tier: { name: 30, document: 10 },
          skipped_pointed_at: 0,
          skipped_uncovered: 0,
          sentence,
          nothing_reason: null,
        },
      }),
    });
    const { container } = render(
      <OperationReview
        plan={plan}
        action={{ kind: "action", label: "Rebuild suggestions" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="split"
      />,
    );

    const rendered = container.querySelector("[data-split-rebuild-sentence]");
    expect(rendered?.textContent).toBe(sentence);
    // Document order is the assertion: the sentence comes BEFORE the button.
    const order = Array.from(
      container.querySelectorAll(
        "[data-split-rebuild-sentence], [data-split-action-button]",
      ),
    ).map(node => node.getAttribute("data-split-rebuild-sentence") !== null);
    expect(order).toEqual([true, false]);
  });

  it("renders no rebuild sentence for a review that carries none", () => {
    // Every other workflow's review is `rebuild: null`, so the paragraph must not
    // exist: an empty line above every confirm would be noise, and a client-made
    // sentence would be a second promise beside the plan.
    const { container } = render(
      <OperationReview
        plan={makePlan()}
        action={{ kind: "action", label: "Create project" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(container.querySelector("[data-review-rebuild-sentence]")).toBeNull();
  });

  it("renders neither a button nor a reason when the host owns the one action", () => {
    // `host` is not silence: the dialog describes the plan and the banner forty
    // lines away carries the action.
    const { container } = render(
      <OperationReview
        plan={makePlan()}
        action={{ kind: "host" }}
        busy={false}
        onConfirm={vi.fn()}
        dataPrefix="review"
      />,
    );

    expect(screen.getByText("What will happen")).toBeTruthy();
    expect(container.querySelector("[data-review-action-button]")).toBeNull();
    expect(container.querySelector("[data-review-no-action-reason]")).toBeNull();
  });
});
