import { describe, expect, it } from "vitest";

import type {
  Operation,
  OperationExcluded,
  OperationPlan,
  OperationRebuild,
  OperationReview,
  OperationStep,
  OperationUndo,
} from "../../lib/api/operations";
import {
  acknowledgedLine,
  actionLabel,
  canAcknowledge,
  createActionLabel,
  doneLine,
  emptyQueueLine,
  excludedLine,
  extractActionLabel,
  extractArchiveHomeLine,
  extractCoverLine,
  extractDoneLine,
  extractExistingLine,
  extractGroupLine,
  extractResult,
  extractSummaryLine,
  extractUndoLine,
  formatTimestamp,
  inFlightFor,
  OPERATION_WORKFLOWS,
  operationActionLabel,
  operationMoveLine,
  operationStatusLine,
  paramsMode,
  PLACEMENT_ACTION_LABEL,
  PLACEMENT_ACTION_OPEN_LABEL,
  PLACEMENT_PROJECT_ACTION_LABEL,
  planOutcome,
  planSteps,
  progressLine,
  projectLine,
  queueRows,
  queueSummary,
  resultLine,
  reviewFacts,
  rowAction,
  stateLine,
  statusLabel,
  statusTone,
  stepLine,
  stepStatusLabel,
  stepTone,
  targetLabel,
  tookLine,
  type PlanOutcome,
  undoLine,
  workChipText,
  workChipTone,
  workChipVerb,
  workflowLabel,
} from "./operationView";

/** A review with every count zeroed, so each test overrides only what it reads. */
function review(overrides: Partial<OperationReview> = {}): OperationReview {
  return {
    workflow: "split-and-create",
    target: "Widget",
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

const namedGroups = (count: number): OperationReview["groups"] =>
  Array.from({ length: count }, (_, index) => ({
    name: `Group ${index + 1}`,
    members: 19,
    models: 19,
  }));

/** The one step a `mount-import` operation plans, carrying the report the walk
 *  writes: the fields each done-line case reads are overridden per test. */
function mountImportStep(result: Record<string, unknown> | null): OperationStep {
  return {
    index: 0,
    op: "mount-import",
    status: "done",
    result,
    error: null,
    started_at: null,
    finished_at: null,
  };
}

/** The one step a `regenerate-thumbs` operation plans, carrying the report the
 *  fill writes: the fields each done-line case reads are overridden per test. */
function thumbsStep(result: Record<string, unknown> | null): OperationStep {
  return {
    index: 0,
    op: "regenerate-thumbs",
    status: "done",
    result,
    error: null,
    started_at: null,
    finished_at: null,
  };
}

/** One finished operation, with the create step the runner wrote. */
function doneOperation(status: string, name: string | null): OperationStep[] {
  return [
    {
      index: 0,
      op: "create-project",
      status: "done",
      result: { project_id: "p1", name, status, created: status === "created" },
      error: null,
      started_at: null,
      finished_at: null,
    },
  ];
}

function planWith(projects: OperationPlan["review"]["projects"]): OperationPlan {
  return {
    plan_id: "plan-1",
    workflow: "extract-and-create",
    target: "import/Tower.zip",
    steps: [],
    review: review({
      workflow: "extract-and-create",
      target: "import/Tower.zip",
      projects,
    }),
  };
}

/** One operation row with only the fields an assertion reads set. */
function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-1",
    workflow: "split-and-create",
    target: "Widget",
    status: "done",
    submitted_by: "u1",
    created_at: "2026-01-01T00:00:00Z",
    started_at: null,
    finished_at: null,
    error: null,
    undo_state: "available",
    superseded_by: null,
    steps: [],
    ...overrides,
  };
}

/** One step of a running operation, with only the two fields the narration may
 *  read set to anything interesting. */
function step(op: string, status: string): OperationStep {
  return {
    index: 0,
    op,
    status,
    result: null,
    error: null,
    started_at: null,
    finished_at: null,
  };
}

describe("extract-and-create words", () => {
  function extractReview(overrides: Partial<OperationReview> = {}): OperationReview {
    return {
      workflow: "extract-and-create",
      target: "import/Tower.zip",
      moves: 1,
      creates: 1,
      adopts: 0,
      deletes: 0,
      members: 20,
      groups: [
        { name: "01_Wizard", members: 14, models: 12 },
        { name: "", members: 6, models: 2 },
      ],
      cover: { asset_id: null, rel_path: "01_Wizard/tower.stl", reason: "first model" },
      excluded: [{ path: "01_Wizard/notes.psd", reason: "does not hold a model" }],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [
        {
          source: "import/Tower.zip",
          target: "import/Tower/_source/Tower.zip",
          kind: "file",
          action: "file-archive",
        },
      ],
      projects: [{ name: "Tower", root: "import/Tower", members: 20 }],
      ...overrides,
    };
  }

  it("names the action for its outcome, with the plan's own name and count", () => {
    // Catches a button named for the subsystem, or a count the client estimated:
    // the plan measured both, so the promise is the review's.
    expect(extractActionLabel(extractReview())).toBe(
      "Extract and create 'Tower' from 20 files",
    );
    expect(extractActionLabel(extractReview({ members: 1 }))).toBe(
      "Extract and create 'Tower' from 1 file",
    );
    // A plan that named no project still promises the one project it would make.
    expect(extractActionLabel(extractReview({ projects: [] }))).toBe(
      "Extract and create a project from 20 files",
    );
  });

  it("says how much the plan would write", () => {
    expect(extractSummaryLine(extractReview())).toBe("Would write 20 files.");
    expect(extractSummaryLine(extractReview({ members: 1 }))).toBe("Would write 1 file.");
  });

  it("renders the server's empty group name as loose files, never as a folder", () => {
    // The `""` bucket is the archive's own root files: naming it a directory
    // would point the operator at a folder that does not exist.
    expect(extractGroupLine({ name: "01_Wizard", members: 14, models: 12 })).toBe(
      "01_Wizard - 14 files, 12 models",
    );
    expect(extractGroupLine({ name: "", members: 6, models: 1 })).toBe(
      "loose files - 6 files, 1 model",
    );
    expect(extractGroupLine({ name: "", members: 1, models: 1 })).toBe(
      "loose files - 1 file, 1 model",
    );
  });

  it("names the archive's new home from the server's own move, and nothing when it has none", () => {
    // A plan with no move is an archive already in its place: the client must not
    // assemble a target for it.
    expect(extractArchiveHomeLine(extractReview())).toBe(
      'The archive moves to "import/Tower/_source/Tower.zip".',
    );
    expect(extractArchiveHomeLine(extractReview({ move_list: [] }))).toBeNull();
  });

  it("names the planned cover by path, and says nothing when the plan named none", () => {
    expect(extractCoverLine({ asset_id: null, rel_path: "a/b.stl", reason: "first model" })).toBe(
      'The project\'s cover is "a/b.stl".',
    );
    expect(extractCoverLine({ asset_id: null, rel_path: null, reason: "none" })).toBeNull();
    expect(extractCoverLine(null)).toBeNull();
  });

  it("says a zero-step plan already has its project, by the server's name", () => {
    expect(
      extractExistingLine(
        extractReview({ creates: 0, projects: [], existing_project_name: "Old Tower" }),
      ),
    ).toBe('The project "Old Tower" already exists, so there is nothing to create.');
    expect(
      extractExistingLine(extractReview({ creates: 0, projects: [], existing_project_name: null })),
    ).toBe("This archive already has a project, so there is nothing to create.");
  });

  it("reads the done line from the create step's own result", () => {
    // Catches a done line read from the PLAN: the runner can lose the race at run
    // time, and claiming a create that never happened is the one lie this line
    // must not tell.
    const plan = planWith([{ name: "Tower", root: "import/Tower", members: 20 }]);
    const operation = makeOperation({
      workflow: "extract-and-create",
      target: "import/Tower.zip",
      steps: doneOperation("created", "Tower"),
    });
    expect(extractDoneLine(operation, plan)).toBe("Done: project 'Tower' created");

    // The race: the step's own status is the authority, not the plan's promise.
    expect(
      extractDoneLine({ ...operation, steps: doneOperation("already_created", "Tower") }, plan),
    ).toBe("Done: project 'Tower' already existed - nothing new was created");

    // A step that named no project falls back to the plan's name, so the line
    // still says which project the dialog is about.
    expect(extractDoneLine({ ...operation, steps: doneOperation("created", null) }, plan)).toBe(
      "Done: project 'Tower' created",
    );
  });

  it("says an undo leaves the extracted files where they are", () => {
    // The residue is documented, so the toast must not imply the tree was erased.
    const answer: OperationUndo = {
      operation_id: "op-7",
      undone: true,
      project_id: null,
      project_name: null,
      moves: 1,
      projects_removed: ["Tower"],
    };
    expect(extractUndoLine(answer)).toBe(
      "Undone: 1 move folded back, removed 1 project. The extracted files stay in the library.",
    );
    expect(extractUndoLine({ ...answer, moves: null, projects_removed: null })).toBe(
      "Undone: 0 moves folded back, no projects removed. The extracted files stay in the library.",
    );
    // `undone: false` means the server changed nothing, and the line says so.
    expect(extractUndoLine({ ...answer, undone: false })).toBe("Nothing was undone.");
  });
});

describe("operationMoveLine / operationActionLabel / excludedLine", () => {
  it("quotes both paths of a move, so a path with spaces still reads as two", () => {
    // Catches dropping either pair of quotes: with the paths bare, `a b/c.stl ->
    // a b/d/c.stl` has four possible readings of where the source ends.
    expect(
      operationMoveLine({
        source: "Moai statue/a.stl",
        target: "Moai statue/Fates End/a.stl",
        kind: "file",
        action: "move",
      }),
    ).toBe('move "Moai statue/a.stl" -> "Moai statue/Fates End/a.stl"');
  });

  it("reads each known action token as its own word, and an unknown one verbatim", () => {
    // Catches a formatter that invents words for tokens it does not know, or
    // renders one as a dash: a newer server's token is still a real move, and a
    // dash would make it read as an absent one. The four known tokens are the
    // only ones the client may translate.
    expect(operationActionLabel("hoist")).toBe("hoist");
    expect(operationActionLabel("move")).toBe("move");
    expect(operationActionLabel("file-archive")).toBe("move archive");
    expect(operationActionLabel("rename")).toBe("rename");
    expect(operationActionLabel("retire-containerish")).toBe("retire-containerish");
  });

  it("renders an exclusion as the server's own reason beside its path, verbatim", () => {
    // Catches a sentence rebuilt or paraphrased here: the reason is the server's
    // measurement of the folder it walked, and a client that rewrote it would
    // print a second explanation of one exclusion.
    const entry: OperationExcluded = {
      path: "Moai statue/notes.psd",
      reason: "does not hold a model and is not a part of any group",
    };
    expect(excludedLine(entry)).toBe(
      "Moai statue/notes.psd: does not hold a model and is not a part of any group",
    );
  });

  it("reads a grouped exclusion as ONE counted line, with no path list in the text", () => {
    // Catches a grouped entry printed once per path (three lines saying the same
    // thing) and a path list leaking into the sentence a person reads: the
    // paths belong in a data attribute, the line is the group's count and the
    // server's path-free reason.
    const entry: OperationExcluded = {
      path: "Moai statue/a.psd",
      reason: "does not hold a model and is not a part of any group",
      count: 3,
      paths: ["Moai statue/a.psd", "Moai statue/b.psd", "Moai statue/c.psd"],
    };
    expect(excludedLine(entry)).toBe(
      "3 rows: does not hold a model and is not a part of any group",
    );
  });

  it("keeps a single row reading path: reason, whether count is 1 or absent", () => {
    // Catches a formatter that counts a singleton as "1 rows" and one that reads
    // a client built against an OLDER API (no count, no paths) as a zero-row
    // group: a missing count reads as one row, never as none.
    const counted: OperationExcluded = {
      path: "Container/notes.psd",
      reason: "does not hold a model",
      count: 1,
      paths: ["Container/notes.psd"],
    };
    expect(excludedLine(counted)).toBe("Container/notes.psd: does not hold a model");

    const older: OperationExcluded = {
      path: "Container/notes.psd",
      reason: "does not hold a model",
    };
    expect(excludedLine(older)).toBe("Container/notes.psd: does not hold a model");
  });
});

describe("operationStatusLine / stepLine", () => {
  it("narrates each known op from its own words, in every status", () => {
    // Catches a narration driven by a count, or one whose four statuses collapse:
    // the popup must say what the runner is DOING, and `waiting`, `doing`,
    // `done` and `refused` are four different things to the operator.
    expect(operationStatusLine(step("move", "done"))).toBe("moved the folders");
    expect(operationStatusLine(step("move", "running"))).toBe("moving the folders\u2026");
    expect(operationStatusLine(step("move", "failed"))).toBe("the move was refused");
    expect(operationStatusLine(step("move", "pending"))).toBe("waiting to move the folders");

    expect(operationStatusLine(step("create-project", "done"))).toBe("created a project");
    expect(operationStatusLine(step("create-project", "running"))).toBe(
      "creating a project\u2026",
    );
    expect(operationStatusLine(step("create-project", "failed"))).toBe("the create was refused");
    expect(operationStatusLine(step("create-project", "pending"))).toBe(
      "waiting to create a project",
    );

    expect(operationStatusLine(step("verify-members", "done"))).toBe(
      "checked the project's files",
    );
    expect(operationStatusLine(step("verify-members", "running"))).toBe(
      "checking the project's files\u2026",
    );
    expect(operationStatusLine(step("verify-members", "failed"))).toBe(
      "the project's files did not match",
    );
    expect(operationStatusLine(step("verify-members", "pending"))).toBe(
      "waiting to check the files",
    );

    expect(operationStatusLine(step("extract", "done"))).toBe("extracted the archive");
    expect(operationStatusLine(step("extract", "running"))).toBe("extracting the archive\u2026");
    expect(operationStatusLine(step("extract", "failed"))).toBe("the extraction was refused");
    expect(operationStatusLine(step("extract", "pending"))).toBe(
      "waiting to extract the archive",
    );

    expect(operationStatusLine(step("register", "done"))).toBe("registered the extracted files");
    expect(operationStatusLine(step("register", "running"))).toBe(
      "registering the extracted files\u2026",
    );
    expect(operationStatusLine(step("register", "failed"))).toBe(
      "the files could not be registered",
    );
    expect(operationStatusLine(step("register", "pending"))).toBe(
      "waiting to register the files",
    );

    expect(operationStatusLine(step("mount-import", "done"))).toBe(
      "imported the mounted folder",
    );
    expect(operationStatusLine(step("mount-import", "running"))).toBe(
      "importing the mounted folder\u2026",
    );
    expect(operationStatusLine(step("mount-import", "failed"))).toBe(
      "the mounted folder could not be imported",
    );
    expect(operationStatusLine(step("mount-import", "pending"))).toBe(
      "waiting to import the mounted folder",
    );

    expect(operationStatusLine(step("regenerate-thumbs", "done"))).toBe(
      "filled the missing thumbnails",
    );
    expect(operationStatusLine(step("regenerate-thumbs", "running"))).toBe(
      "filling the missing thumbnails\u2026",
    );
    expect(operationStatusLine(step("regenerate-thumbs", "failed"))).toBe(
      "the thumbnail fill was refused",
    );
    expect(operationStatusLine(step("regenerate-thumbs", "pending"))).toBe(
      "waiting to fill the missing thumbnails",
    );
  });

  it("shows an unknown op's two tokens verbatim rather than inventing a word", () => {
    // A newer server's step is still a real step, so it is named as the server
    // named it: the client has no word for an op it does not know.
    expect(operationStatusLine(step("reindex", "running"))).toBe("reindex running");
  });

  it("delegates stepLine to the step narration", () => {
    expect(stepLine(step("move", "done"))).toBe(operationStatusLine(step("move", "done")));
  });
});

describe("extractResult", () => {
  it("returns null when the extract step has not reported, not a zero", () => {
    // A row that has not reached the step has no report; reading it as a
    // zero-file extraction would claim the archive was empty.
    expect(extractResult(makeOperation({ steps: [] }))).toBeNull();
    expect(extractResult(makeOperation({ steps: [step("extract", "running")] }))).toBeNull();
  });

  it("re-assembles the step's report into the deleted route's shape", () => {
    const operation = makeOperation({
      target: "import/Tower.zip",
      steps: [
        {
          index: 0,
          op: "extract",
          status: "done",
          result: {
            path: "import/Tower.zip",
            destination: "import/Tower",
            files: 6,
            bytes: 120,
            already_present: false,
            scan_started: false,
          },
          error: null,
          started_at: null,
          finished_at: null,
        },
      ],
    });
    expect(extractResult(operation)).toEqual({
      path: "import/Tower.zip",
      destination: "import/Tower",
      files: 6,
      bytes: 120,
      already_present: false,
      scan_started: false,
    });
  });
});

describe("actionLabel", () => {
  it("labels a create with the project it will make and what it will hold", () => {
    // The outcome, not the subsystem: the button promises the project the plan
    // named and the files it measured.
    expect(
      actionLabel(
        "create-project",
        review({ members: 5, projects: [{ name: "Moai statue", root: "import/Moai", members: 5 }] }),
      ),
    ).toBe("Create 'Moai statue' from 5 files");
    // The plan is the ONLY source of the name; the door's submit param is not
    // read, so the label is the same whether or not a param is passed.
    expect(
      actionLabel(
        "create-project",
        review({ members: 5, projects: [{ name: "Planned", root: "import/Moai", members: 5 }] }),
      ),
    ).toBe("Create 'Planned' from 5 files");
    // A plan that names no project still has an outcome to say.
    expect(actionLabel("create-project", review({ members: 1 }))).toBe("Create a project from 1 file");
    expect(actionLabel("create-project", review({ members: 5 }))).toBe("Create a project from 5 files");
    // A whitespace-only name reads as no name at all, never as an empty quote.
    expect(
      actionLabel(
        "create-project",
        review({ members: 5, projects: [{ name: "   ", root: "import/Moai", members: 5 }] }),
      ),
    ).toBe("Create a project from 5 files");
    // And one that measured no files names no count.
    expect(actionLabel("create-project", review())).toBe("Create a project");
  });

  it("answers from the plan alone, so a second source cannot be reintroduced", () => {
    // @ts-expect-error - createActionLabel reads the plan and only the plan; a
    // second argument would be a second source, and a second source is what let
    // the hole survive. Removing this error re-opens the fallback chain.
    createActionLabel(review({ members: 3 }), { name: "Moai statue" });
    // The one-argument call still answers, so the lock is exercised here too.
    expect(createActionLabel(review({ members: 3 }))).toBe("Create a project from 3 files");
  });

  it("labels split-and-create from the plan's project count", () => {
    expect(
      actionLabel("split-and-create", review({ projects: [{ name: "a", root: "a", members: 1 }] })),
    ).toBe("Split into 1 project");
    expect(
      actionLabel(
        "split-and-create",
        review({
          projects: [
            { name: "a", root: "a", members: 1 },
            { name: "b", root: "b", members: 1 },
            { name: "c", root: "c", members: 1 },
          ],
        }),
      ),
    ).toBe("Split into 3 projects");
  });

  it("labels adopt from the plan's files and groups, skipping the root bucket", () => {
    expect(
      actionLabel("adopt", review({ members: 171, groups: namedGroups(9) })),
    ).toBe("Add 171 files in 9 groups");
    expect(
      actionLabel("adopt", review({ members: 3, groups: [{ name: "", members: 2, models: 2 }, { name: "Core", members: 1, models: 1 }] })),
    ).toBe("Add 3 files in 1 group");
  });

  it("labels extract from the plan's member count", () => {
    expect(actionLabel("extract", review({ members: 6 }))).toBe("Extract 6 files");
  });

  it("labels extract-and-create exactly as its own action label does", () => {
    const target = review({
      workflow: "extract-and-create",
      members: 20,
      projects: [{ name: "Tower", root: "import/Tower", members: 20 }],
    });
    expect(actionLabel("extract-and-create", target)).toBe(extractActionLabel(target));
  });

  it("labels the mount import by the folder it walks, not by a count", () => {
    expect(actionLabel("mount-import", review({ workflow: "mount-import", target: "/mnt/models" }))).toBe(
      "Import the mounted folder",
    );
  });

  it("labels library-scan for the whole library or one folder", () => {
    expect(actionLabel("library-scan", review({ target: "" }))).toBe("Scan the whole library");
    expect(actionLabel("library-scan", review({ target: "Tools" }))).toBe("Scan 'Tools'");
  });

  it("labels the thumbnail fill with the plan's members and its scope", () => {
    // The count is the plan's `members` - the rows the run would write NOW - so
    // the button promises the review's own measurement. A zero-member plan is
    // planOutcome's; a label names work that will happen.
    expect(actionLabel("regenerate-thumbs", review({ members: 41, target: "" }))).toBe(
      "Fill 41 thumbnails in the whole library",
    );
    expect(actionLabel("regenerate-thumbs", review({ members: 41, target: "Props" }))).toBe(
      "Fill 41 thumbnails in 'Props'",
    );
  });

  it("labels import-link for the page", () => {
    expect(actionLabel("import-link", review())).toBe("Import from the page");
  });

  it("labels import-zip from the plan's member count", () => {
    expect(actionLabel("import-zip", review({ members: 3 }))).toBe(
      "Import 3 files from the zip",
    );
  });

  it("labels enrich from the params keys, the working set the review cannot carry", () => {
    expect(actionLabel("enrich", review(), { keys: ["a", "b", "c"] })).toBe(
      "Read 3 vendor pages",
    );
  });

  it("falls back to a count-free sentence when enrich has no keys", () => {
    // Catches an invented count: enrich adds no files, so its `members` is 0 and
    // a number read from the review would be a fabrication.
    expect(actionLabel("enrich", review())).toBe("Read the source page");
    expect(actionLabel("enrich", review(), { keys: [] })).toBe("Read the source page");
  });

  it("names an unknown workflow without leaking a bare key or inventing a word", () => {
    expect(actionLabel("future-workflow", review())).toBe("Run future-workflow");
  });
});

describe("actionLabel for the thumbnail workflow's two modes", () => {
  it("reads fill-gaps byte-identically, with the mode in params or without it", () => {
    // The fill is the server's default, so a door that names no mode still reads
    // with the fill's words: that is the run the server would start.
    expect(
      actionLabel("regenerate-thumbs", review({ members: 3, target: "" }), { mode: "fill-gaps" }),
    ).toBe("Fill 3 thumbnails in the whole library");
    expect(actionLabel("regenerate-thumbs", review({ members: 3, target: "" }))).toBe(
      "Fill 3 thumbnails in the whole library",
    );
  });

  it("reads regenerate-stale with the rebuild's own verb", () => {
    expect(
      actionLabel("regenerate-thumbs", review({ members: 3, target: "" }), {
        mode: "regenerate-stale",
      }),
    ).toBe("Re-encode 3 thumbnails in the whole library");
    expect(
      actionLabel("regenerate-thumbs", review({ members: 3, target: "build" }), {
        mode: "regenerate-stale",
      }),
    ).toBe("Re-encode 3 thumbnails in 'build'");
  });

  it("reads an unknown mode as the server's own default", () => {
    expect(
      actionLabel("regenerate-thumbs", review({ members: 3, target: "" }), { mode: "future-mode" }),
    ).toBe("Fill 3 thumbnails in the whole library");
  });
});

describe("actionLabel singular and plural", () => {
  it("derives extract's noun from its count", () => {
    expect(actionLabel("extract", review({ members: 1 }))).toBe("Extract 1 file");
    expect(actionLabel("extract", review({ members: 3 }))).toBe("Extract 3 files");
  });

  it("derives import-zip's noun from its count", () => {
    expect(actionLabel("import-zip", review({ members: 1 }))).toBe("Import 1 file from the zip");
    expect(actionLabel("import-zip", review({ members: 3 }))).toBe(
      "Import 3 files from the zip",
    );
  });

  it("derives adopt's noun from its count", () => {
    expect(actionLabel("adopt", review({ members: 1 }))).toBe("Add 1 file");
    expect(actionLabel("adopt", review({ members: 3 }))).toBe("Add 3 files");
  });

  it("derives enrich's noun from the keys' count", () => {
    expect(actionLabel("enrich", review(), { keys: ["a"] })).toBe("Read 1 vendor page");
    expect(actionLabel("enrich", review(), { keys: ["a", "b", "c"] })).toBe(
      "Read 3 vendor pages",
    );
  });

  it("derives the thumbnail re-encode's noun from its count", () => {
    expect(
      actionLabel("regenerate-thumbs", review({ members: 1, target: "" }), {
        mode: "regenerate-stale",
      }),
    ).toBe("Re-encode 1 thumbnail in the whole library");
    expect(
      actionLabel("regenerate-thumbs", review({ members: 3, target: "" }), {
        mode: "regenerate-stale",
      }),
    ).toBe("Re-encode 3 thumbnails in the whole library");
  });
});

describe("planOutcome", () => {
  /** One plan per workflow, in the shape the SERVER issues it, and the one state
   *  it must end in. `creates: 0` appears on real work here on purpose: it is the
   *  trap this suite exists for. */
  type Case = {
    name: string;
    workflow: string;
    review: OperationReview;
    params?: Record<string, unknown>;
    expected: PlanOutcome;
  };

  const CASES: readonly Case[] = [
    {
      name: "create-project whose plan names the project it will make",
      workflow: "create-project",
      review: review({
        workflow: "create-project",
        creates: 1,
        members: 3,
        projects: [{ name: "Moai statue", root: "import/Moai", members: 3 }],
      }),
      expected: { kind: "action", label: "Create 'Moai statue' from 3 files" },
    },
    {
      name: "create-project whose project already exists",
      workflow: "create-project",
      review: review({
        workflow: "create-project",
        creates: 0,
        existing_project_id: "project-7",
        existing_project_name: "Moai statue",
      }),
      expected: {
        kind: "nothing",
        reason: 'The project "Moai statue" already exists, so there is nothing to create.',
        projectId: "project-7",
      },
    },
    {
      name: "create-project whose existing project has no name",
      workflow: "create-project",
      review: review({
        workflow: "create-project",
        creates: 0,
        existing_project_id: "project-7",
        existing_project_name: null,
      }),
      expected: {
        kind: "nothing",
        reason: "This archive already has a project, so there is nothing to create.",
        projectId: "project-7",
      },
    },
    {
      name: "adopt, which carries creates: 0 while adding 171 files",
      workflow: "adopt",
      review: review({ workflow: "adopt", creates: 0, members: 171 }),
      expected: { kind: "action", label: "Add 171 files" },
    },
    {
      name: "adopt with nothing left to add",
      workflow: "adopt",
      review: review({
        workflow: "adopt",
        creates: 0,
        members: 0,
        existing_project_id: "p1",
      }),
      expected: {
        kind: "nothing",
        reason: "Every file in this folder is already in the project.",
        projectId: "p1",
      },
    },
    {
      name: "library-scan, which measures nothing at plan time",
      workflow: "library-scan",
      review: review({ workflow: "library-scan", target: "" }),
      expected: { kind: "action", label: "Scan the whole library" },
    },
    {
      name: "extract, which carries creates: 0 while writing 14 files",
      workflow: "extract",
      review: review({ workflow: "extract", creates: 0, members: 14 }),
      expected: { kind: "action", label: "Extract 14 files" },
    },
    {
      name: "extract-and-create with an archive to extract",
      workflow: "extract-and-create",
      review: review({
        workflow: "extract-and-create",
        creates: 1,
        members: 14,
        projects: [{ name: "Moai", root: "Moai", members: 14 }],
      }),
      expected: { kind: "action", label: "Extract and create 'Moai' from 14 files" },
    },
    {
      name: "extract-and-create whose project already exists",
      workflow: "extract-and-create",
      review: review({
        workflow: "extract-and-create",
        creates: 0,
        existing_project_id: "project-7",
        existing_project_name: "Moai",
      }),
      expected: {
        kind: "nothing",
        reason: 'The project "Moai" already exists, so there is nothing to create.',
        projectId: "project-7",
      },
    },
    {
      name: "enrich, which adds no files",
      workflow: "enrich",
      review: review({ workflow: "enrich", target: "" }),
      expected: { kind: "action", label: "Read the source page" },
    },
    {
      name: "import-link",
      workflow: "import-link",
      review: review({ workflow: "import-link", target: "" }),
      expected: { kind: "action", label: "Import from the page" },
    },
    {
      name: "import-zip",
      workflow: "import-zip",
      review: review({ workflow: "import-zip", members: 3 }),
      expected: { kind: "action", label: "Import 3 files from the zip" },
    },
    {
      name: "mount-import",
      workflow: "mount-import",
      review: review({ workflow: "mount-import", target: "/mnt/models" }),
      expected: { kind: "action", label: "Import the mounted folder" },
    },
    {
      name: "regenerate-thumbs with thumbnails to fill",
      workflow: "regenerate-thumbs",
      review: review({ workflow: "regenerate-thumbs", members: 41, target: "" }),
      expected: { kind: "action", label: "Fill 41 thumbnails in the whole library" },
    },
    {
      name: "regenerate-thumbs with nothing missing",
      workflow: "regenerate-thumbs",
      review: review({ workflow: "regenerate-thumbs", members: 0, target: "" }),
      expected: { kind: "nothing", reason: "No missing thumbnails", projectId: null },
    },
    {
      name: "regenerate-thumbs with nothing to re-encode",
      workflow: "regenerate-thumbs",
      review: review({ workflow: "regenerate-thumbs", members: 0, target: "" }),
      params: { mode: "regenerate-stale" },
      expected: { kind: "nothing", reason: "No thumbnails to re-encode", projectId: null },
    },
    {
      name: "split-and-create with no subfolder to split",
      workflow: "split-and-create",
      review: review({ workflow: "split-and-create", projects: [] }),
      expected: {
        kind: "nothing",
        reason: "There is no subfolder here to split into a project.",
        projectId: null,
      },
    },
    {
      name: "relocate, whose plan moves projects under their makers",
      workflow: "relocate",
      review: review({
        workflow: "relocate",
        moves: 2,
        placement: {
          moves: 2,
          stays: 0,
          refused: 0,
          folders: ["Artisan Guild", "Thingiverse"],
          sentence: "Move 2 projects under 2 folders.",
          nothing_reason: null,
          stay: [],
          unconfirmed: [],
          archive_reads: { read: 0, cached: 849 },
        },
      }),
      expected: { kind: "action", label: "Move 2 projects under 2 folders" },
    },
    {
      name: "relocate with every row already where placement wants it",
      workflow: "relocate",
      review: review({
        workflow: "relocate",
        moves: 0,
        placement: {
          moves: 0,
          stays: 849,
          refused: 0,
          folders: [],
          sentence: "Nothing to move.",
          nothing_reason: "nothing to move: 849 row(s) are already where placement wants them",
          stay: [],
          unconfirmed: [],
          archive_reads: { read: 0, cached: 849 },
        },
      }),
      expected: {
        kind: "nothing",
        reason: "nothing to move: 849 row(s) are already where placement wants them",
        projectId: null,
      },
    },
    {
      name: "an unknown workflow is an action by default",
      workflow: "future-workflow",
      review: review({ workflow: "future-workflow" }),
      expected: { kind: "action", label: "Run future-workflow" },
    },
  ];

  it.each(CASES)("$name", testCase => {
    expect(planOutcome(testCase.workflow, testCase.review, testCase.params)).toEqual(
      testCase.expected,
    );
  });

  it("cannot express a nothing outcome without a stated reason", () => {
    // The union, not a convention, is what keeps silence out: `npm run
    // typecheck` fails on a `nothing` that names no reason.
    // @ts-expect-error - a nothing outcome must carry its reason.
    const silent: PlanOutcome = { kind: "nothing", projectId: null };
    expect(silent.kind).toBe("nothing");
  });
});

describe("reviewFacts", () => {
  it("prints the plan's counts in one order and skips the zeros", () => {
    const facts = reviewFacts(
      review({
        members: 7,
        groups: [{ name: "a", members: 4, models: 4 }],
        moves: 2,
        projects: [
          { name: "a", root: "a", members: 4 },
          { name: "b", root: "b", members: 3 },
        ],
        adopts: 1,
        deletes: 3,
        existing_project_name: "Old Tower",
      }),
    );
    expect(facts).toEqual([
      "7 files",
      "1 group",
      "2 moves",
      "2 projects",
      "1 adopted file",
      "3 deletions",
      'Existing project "Old Tower"',
    ]);
  });

  it("says nothing for a review that carries no counts", () => {
    expect(reviewFacts(review())).toEqual([]);
  });

  it("never prints `creates`, which means two different things", () => {
    // `creates` counts projects for one workflow and asset rows for another, so a
    // line built from it would be two facts wearing one number.
    expect(reviewFacts(review({ creates: 99 }))).toEqual([]);
  });
});

describe("extractGroupLine / projectLine", () => {
  it("reads a project's name and its member count, singular or plural", () => {
    // The wording the split door used before it moved here, so the shared review
    // and the door cannot disagree about the same project.
    expect(projectLine({ name: "Alpha", root: "Alpha", members: 9 })).toBe("Alpha from 9 files");
    expect(projectLine({ name: "Solo", root: "Solo", members: 1 })).toBe("Solo from 1 file");
  });
});

describe("planSteps", () => {
  it("reads the plan's summaries in index order, whatever order they arrived in", () => {
    const plan: OperationPlan = {
      plan_id: "plan-1",
      workflow: "library-scan",
      target: "",
      steps: [
        { index: 2, op: "scan", summary: "third" },
        { index: 0, op: "walk", summary: "first" },
        { index: 1, op: "index", summary: "second" },
      ],
      review: review({ workflow: "library-scan", target: "" }),
    };
    expect(planSteps(plan)).toEqual(["first", "second", "third"]);
  });
});

describe("inFlightFor", () => {
  const running = (overrides: Partial<Operation> = {}): Operation =>
    makeOperation({ status: "running", ...overrides });

  it("returns the running row for the exact workflow and target", () => {
    const row = running({ id: "op-1", workflow: "extract", target: "Tools/a.zip" });
    expect(inFlightFor([row], "extract", "Tools/a.zip")).toBe(row);
  });

  it("never returns a terminal row, because resuming finished work would lie", () => {
    // Catches a lookup that treats a done row as resumable: the confirm would
    // offer to run work the server already completed.
    const row = makeOperation({
      id: "op-1",
      workflow: "extract",
      target: "Tools/a.zip",
      status: "done",
    });
    expect(inFlightFor([row], "extract", "Tools/a.zip")).toBeNull();
  });

  it("ignores the same workflow on another target", () => {
    const row = running({ id: "op-1", workflow: "extract", target: "Tools/a.zip" });
    expect(inFlightFor([row], "extract", "Tools/b.zip")).toBeNull();
  });

  it("ignores a different workflow on the same target", () => {
    const row = running({ id: "op-1", workflow: "extract", target: "Tools/a.zip" });
    expect(inFlightFor([row], "import-zip", "Tools/a.zip")).toBeNull();
  });

  it("picks the NEWEST when two are in flight, regardless of the caller's order", () => {
    const older = running({
      id: "op-1",
      workflow: "extract",
      target: "Tools/a.zip",
      created_at: "2026-01-01T00:00:00Z",
    });
    const newer = running({
      id: "op-2",
      workflow: "extract",
      target: "Tools/a.zip",
      created_at: "2026-01-02T00:00:00Z",
    });
    expect(inFlightFor([older, newer], "extract", "Tools/a.zip")).toBe(newer);
    expect(inFlightFor([newer, older], "extract", "Tools/a.zip")).toBe(newer);
  });

  it("breaks a same-instant tie by id descending", () => {
    const low = running({ id: "op-1", workflow: "extract", target: "Tools/a.zip" });
    const high = running({ id: "op-2", workflow: "extract", target: "Tools/a.zip" });
    expect(inFlightFor([low, high], "extract", "Tools/a.zip")).toBe(high);
  });
});

describe("doneLine on the resume path", () => {
  it("counts the split's create steps when there is no plan", () => {
    const operation = makeOperation({
      steps: [
        step("create-project", "done"),
        {
          index: 1,
          op: "create-project",
          status: "done",
          result: { created: true },
          error: null,
          started_at: null,
          finished_at: null,
        },
      ],
    });
    operation.steps[0].result = { created: true };
    expect(doneLine("split-and-create", operation, null)).toBe("Done: 2 projects");
  });

  it("reads the adopt step's own member count when there is no plan", () => {
    const operation = makeOperation({
      workflow: "adopt",
      steps: [
        {
          index: 0,
          op: "adopt",
          status: "done",
          result: { members: 3 },
          error: null,
          started_at: null,
          finished_at: null,
        },
      ],
    });
    expect(doneLine("adopt", operation, null)).toBe("Done: 3 files added");
    expect(doneLine("adopt", makeOperation({ workflow: "adopt" }), null)).toBe(
      "Done: the files were added.",
    );
  });

  it("says the extraction finished when extract-and-create has no plan", () => {
    expect(
      doneLine("extract-and-create", makeOperation({ workflow: "extract-and-create" }), null),
    ).toBe("Done: the extraction finished.");
  });
});

describe("doneLine per workflow", () => {
  it("uses the plan's project count when the split has one", () => {
    const plan: OperationPlan = {
      plan_id: "plan-1",
      workflow: "split-and-create",
      target: "Widget",
      steps: [],
      review: review({
        projects: [
          { name: "a", root: "a", members: 1 },
          { name: "b", root: "b", members: 1 },
        ],
      }),
    };
    expect(doneLine("split-and-create", makeOperation(), plan)).toBe("Done: 2 projects");
  });

  it("reads create-project's own result, including the lost race", () => {
    const created = makeOperation({
      workflow: "create-project",
      steps: doneOperation("created", "Tower"),
    });
    expect(doneLine("create-project", created, null)).toBe("Done: project 'Tower' created");
    const raced = makeOperation({
      workflow: "create-project",
      steps: doneOperation("already_created", "Tower"),
    });
    expect(doneLine("create-project", raced, null)).toBe(
      "Done: project 'Tower' already existed - nothing new was created",
    );
    expect(doneLine("create-project", makeOperation({ workflow: "create-project" }), null)).toBe(
      "Done: the project was created",
    );
  });

  it("says when a site withheld the files, instead of counting zero", () => {
    const operation = makeOperation({
      workflow: "import-link",
      steps: [{ ...step("attach-project", "done"), result: { assets: [], gated: true } }],
    });
    expect(doneLine("import-link", operation, null)).toContain("did not hand over the files");
  });

  it("counts what an import stored, not what was asked for", () => {
    const operation = makeOperation({
      workflow: "import-zip",
      steps: [{ ...step("fetch-zip", "done"), result: { assets: [{}, {}], failed: ["a.stl"] } }],
    });
    expect(doneLine("import-zip", operation, null)).toBe("Done: imported 2 files, 1 refused.");
  });

  it("reads the import's count from the plan, and says nothing when it has none", () => {
    const plan: OperationPlan = {
      plan_id: "plan-1",
      workflow: "import-zip",
      target: "Tools/a.zip",
      steps: [],
      review: review({ workflow: "import-zip", target: "Tools/a.zip", members: 6 }),
    };
    expect(doneLine("import-zip", makeOperation({ workflow: "import-zip" }), plan)).toBe(
      "Done: imported 6 files.",
    );
    expect(doneLine("import-zip", makeOperation({ workflow: "import-zip" }), null)).toBe(
      "Done: the import finished.",
    );
  });

  it("says the scan finished and the page was read", () => {
    expect(doneLine("library-scan", makeOperation({ workflow: "library-scan" }), null)).toBe(
      "Done: the scan finished.",
    );
    expect(doneLine("enrich", makeOperation({ workflow: "enrich" }), null)).toBe(
      "Done: the source page was read.",
    );
  });

  it("reads the walk's own report, including a skip and a walk that counted nothing", () => {
    const walked = makeOperation({
      workflow: "mount-import",
      steps: [mountImportStep({ outcome: "registered", registered: 4, failed: 0 })],
    });
    expect(doneLine("mount-import", walked, null)).toBe(
      "Done: registered 4 files from the mounted folder.",
    );

    const partly = makeOperation({
      workflow: "mount-import",
      steps: [mountImportStep({ outcome: "registered", registered: 1, failed: 2 })],
    });
    expect(doneLine("mount-import", partly, null)).toBe(
      "Done: registered 1 file, 2 files could not be read.",
    );

    const empty = makeOperation({
      workflow: "mount-import",
      steps: [mountImportStep({ outcome: "registered", registered: 0, failed: 0 })],
    });
    expect(doneLine("mount-import", empty, null)).toBe(
      "Done: the import found nothing to register in the mounted folder.",
    );

    const skipped = makeOperation({
      workflow: "mount-import",
      steps: [mountImportStep({ outcome: "skipped", reason: "Mount path is not configured" })],
    });
    // The server's reason is rendered verbatim, so nothing is appended to it.
    expect(doneLine("mount-import", skipped, null)).toBe(
      "Done: the import skipped the mounted folder - Mount path is not configured",
    );

    const skippedSilently = makeOperation({
      workflow: "mount-import",
      steps: [mountImportStep({ outcome: "skipped", reason: "" })],
    });
    expect(doneLine("mount-import", skippedSilently, null)).toBe(
      "Done: the import skipped the mounted folder.",
    );
  });

  it("says the walk finished without a report rather than inventing zeros", () => {
    const unreported = makeOperation({ workflow: "mount-import" });
    expect(doneLine("mount-import", unreported, null)).toBe(
      "Done: the import finished without a report.",
    );
  });

  it("reads the thumbnail fill's own report, kind by kind", () => {
    const filled = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [
        thumbsStep({
          regenerated: 41,
          deferred: 362,
          by_kind: { image: 37, model_3mf: 4 },
        }),
      ],
    });
    expect(doneLine("regenerate-thumbs", filled, null)).toBe(
      "Done: filled 41 thumbnails (37 image, 4 embedded 3MF), 362 model previews rendered by the browser.",
    );

    // A resumed row from a build that reported no breakdown reads `–` per kind,
    // never an invented zero: the breakdown is the server's own census.
    const unbroken = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [thumbsStep({ regenerated: 41, deferred: 362 })],
    });
    expect(doneLine("regenerate-thumbs", unbroken, null)).toBe(
      "Done: filled 41 thumbnails (– image, – embedded 3MF), 362 model previews rendered by the browser.",
    );
  });

  it("reports the rows the encoder refused instead of a clean fill", () => {
    const refused = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [
        thumbsStep({
          regenerated: 3,
          deferred: 0,
          by_kind: { image: 3, model_3mf: 0 },
          failed: 2,
        }),
      ],
    });
    // Catches a run whose encoder refused two rows reporting a clean fill, with
    // the two blank previews silent.
    expect(doneLine("regenerate-thumbs", refused, null)).toBe(
      "Done: filled 3 thumbnails (3 image, 0 embedded 3MF); 2 thumbnails could not be encoded, 0 model previews rendered by the browser.",
    );

    // Catches a run that wrote nothing claiming "no thumbnail was missing" while
    // two rows have no preview at all.
    const refusedAll = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [thumbsStep({ regenerated: 0, deferred: 0, failed: 2 })],
    });
    expect(doneLine("regenerate-thumbs", refusedAll, null)).toBe(
      "Done: 2 thumbnails could not be encoded.",
    );
  });

  it("reports the rows whose bytes are gone", () => {
    const gone = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [
        thumbsStep({ regenerated: 3, deferred: 0, by_kind: { image: 3, model_3mf: 0 }, no_bytes: 3 }),
      ],
    });
    // `no_bytes` is not an encoder failure but it is still why the preview stays
    // blank, so it belongs in the sentence rather than in a log line.
    expect(doneLine("regenerate-thumbs", gone, null)).toBe(
      "Done: filled 3 thumbnails (3 image, 0 embedded 3MF); 3 thumbnails have no bytes left to read, 0 model previews rendered by the browser.",
    );

    // One row reads singular, never "1 thumbnails".
    const oneGone = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [
        thumbsStep({ regenerated: 2, deferred: 0, by_kind: { image: 2, model_3mf: 0 }, no_bytes: 1 }),
      ],
    });
    expect(doneLine("regenerate-thumbs", oneGone, null)).toBe(
      "Done: filled 2 thumbnails (2 image, 0 embedded 3MF); 1 thumbnail has no bytes left to read, 0 model previews rendered by the browser.",
    );
  });

  it("reports both an encoder failure and a missing source in one clause", () => {
    const both = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [
        thumbsStep({
          regenerated: 3,
          deferred: 0,
          by_kind: { image: 3, model_3mf: 0 },
          failed: 2,
          no_bytes: 3,
        }),
      ],
    });
    // The two reasons are one clause joined by `, `, so a run that hit both never
    // reports only half of why its previews are blank.
    expect(doneLine("regenerate-thumbs", both, null)).toBe(
      "Done: filled 3 thumbnails (3 image, 0 embedded 3MF); 2 thumbnails could not be encoded, 3 thumbnails have no bytes left to read, 0 model previews rendered by the browser.",
    );
  });

  it("says no thumbnail was missing when the fill regenerated nothing", () => {
    const empty = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [thumbsStep({ regenerated: 0, deferred: 0, by_kind: { image: 0, model_3mf: 0 } })],
    });
    expect(doneLine("regenerate-thumbs", empty, null)).toBe(
      "Done: no thumbnail was missing.",
    );
  });

  it("says a thumbnail fill with no report finished without one", () => {
    const unreported = makeOperation({ workflow: "regenerate-thumbs" });
    expect(doneLine("regenerate-thumbs", unreported, null)).toBe(
      "Done: the thumbnail fill finished without a report.",
    );
  });

  it("keeps the fill's deferred-thumbnail sentence byte-identical", () => {
    // The one sentence the re-encode split must not disturb: a fill that wrote
    // nothing but left one model preview to the browser.
    const blank = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [thumbsStep({ regenerated: 0, deferred: 1, by_kind: { image: 0, model_3mf: 0 } })],
    });
    expect(doneLine("regenerate-thumbs", blank, null)).toBe(
      "Done: no thumbnail was missing; 1 model preview is rendered by the browser.",
    );
  });

  it("reads the re-encode mode's own report, from the row", () => {
    // A reloaded stale row carries its own `result.mode`, so the done line is
    // built from the row even when the caller passes no mode.
    const stale = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [
        thumbsStep({
          mode: "regenerate-stale",
          regenerated: 3,
          deferred: 4,
          by_kind: { image: 2, model_3mf: 1 },
        }),
      ],
    });
    expect(doneLine("regenerate-thumbs", stale, null)).toBe(
      "Done: re-encoded 3 thumbnails (2 image, 1 embedded 3MF); 4 model previews cannot be re-encoded here - the browser renders them.",
    );
  });

  it("reads the re-encode mode from the door when the row has no report", () => {
    const unreported = makeOperation({ workflow: "regenerate-thumbs" });
    expect(doneLine("regenerate-thumbs", unreported, null, "regenerate-stale")).toBe(
      "Done: the thumbnail rebuild finished without a report.",
    );
  });

  it("says no thumbnail needed re-encoding when a stale run wrote nothing", () => {
    const empty = makeOperation({
      workflow: "regenerate-thumbs",
      steps: [thumbsStep({ mode: "regenerate-stale", regenerated: 0, deferred: 0 })],
    });
    expect(doneLine("regenerate-thumbs", empty, null)).toBe(
      "Done: no thumbnail needed re-encoding.",
    );
  });

  it("says only Done for a workflow it does not know", () => {
    expect(doneLine("future-workflow", makeOperation(), null)).toBe("Done.");
  });
});

describe("undoLine", () => {
  const extracted: OperationUndo = {
    operation_id: "op-7",
    undone: true,
    project_id: null,
    project_name: null,
    moves: 1,
    projects_removed: ["Tower"],
  };

  it("says the extract's residue stays, for both extract workflows", () => {
    const expected =
      "Undone: 1 move folded back, removed 1 project. The extracted files stay in the library.";
    expect(undoLine("extract", extracted)).toBe(expected);
    expect(undoLine("extract-and-create", extracted)).toBe(expected);
  });

  it("says nothing was undone when the answer changed nothing", () => {
    // A superseded or already-undone operation answers `undone: false`, and the
    // line must not claim an erasure that did not happen.
    expect(undoLine("extract", { ...extracted, undone: false })).toBe("Nothing was undone.");
    expect(undoLine("split-and-create", { ...extracted, undone: false })).toBe(
      "Nothing was undone.",
    );
    expect(undoLine("library-scan", extracted)).toBe("Nothing was undone.");
  });

  it("says nothing was undone for the thumbnail fill, which advertises no undo", () => {
    // A fill writes derived data nobody wants an undo to delete, so even an
    // `undone: true` answers the same sentence.
    expect(undoLine("regenerate-thumbs", extracted)).toBe("Nothing was undone.");
    expect(undoLine("regenerate-thumbs", { ...extracted, undone: false })).toBe(
      "Nothing was undone.",
    );
  });

  it("counts the adopt's removed files", () => {
    expect(
      undoLine("adopt", { ...extracted, members_removed: 3, moves: null, projects_removed: null }),
    ).toBe("Undone: 3 files removed.");
  });

  it("counts the split's folded moves and removed projects", () => {
    expect(undoLine("split-and-create", extracted)).toBe(
      "Undone: 1 move folded back, 1 project removed.",
    );
  });

  it("names the create-project's removed project", () => {
    expect(
      undoLine("create-project", { ...extracted, project_name: "Tower", moves: null }),
    ).toBe("Undone: project 'Tower' removed.");
    expect(
      undoLine("create-project", { ...extracted, project_name: null, moves: null }),
    ).toBe("Undone: the project was removed.");
  });

  it("counts the import's removed assets", () => {
    expect(
      undoLine("import-zip", { ...extracted, assets_removed: 4, moves: null, projects_removed: null }),
    ).toBe("Undone: 4 assets removed.");
  });

  it("says only Undone for a workflow it does not know", () => {
    expect(undoLine("future-workflow", extracted)).toBe("Undone.");
    expect(undoLine("future-workflow", { ...extracted, undone: false })).toBe(
      "Nothing was undone.",
    );
  });
});

describe("workflowLabel / statusLabel", () => {
  it("names the workflows it knows", () => {
    expect(workflowLabel("create-project")).toBe("Create a project");
    expect(workflowLabel("split-and-create")).toBe("Split into projects");
    expect(workflowLabel("adopt")).toBe("Adopt grown files");
    expect(workflowLabel("extract-and-create")).toBe("Extract and create");
    expect(workflowLabel("extract")).toBe("Extract an archive");
    expect(workflowLabel("library-scan")).toBe("Library scan");
    expect(workflowLabel("import-link")).toBe("Import a link");
    expect(workflowLabel("import-zip")).toBe("Import a zip");
    expect(workflowLabel("enrich")).toBe("Enrich from the source page");
    expect(workflowLabel("mount-import")).toBe("Mounted import");
    expect(workflowLabel("regenerate-thumbs")).toBe("Fill missing thumbnails");
    expect(workflowLabel("relocate")).toBe("Move under makers");
  });

  it("passes an unknown workflow through verbatim", () => {
    expect(workflowLabel("future-workflow")).toBe("future-workflow");
  });

  it("derives the placement chip from the dialog title, so the two cannot drift", () => {
    // The dialog title is the bare action; the chip is the same sentence plus
    // the ellipsis that promises it opens something. One constant owns the
    // words, and the ellipsis form is derived rather than hand-typed.
    expect(PLACEMENT_ACTION_LABEL).toBe("Move projects under their makers");
    expect(PLACEMENT_ACTION_OPEN_LABEL).toBe(`${PLACEMENT_ACTION_LABEL}\u2026`);
    expect(PLACEMENT_PROJECT_ACTION_LABEL).toBe("Move this project under its maker\u2026");
  });

  it("names the thumbnail workflow by the mode it was asked about", () => {
    // The trigger's default label and the review's aria name read the mode: a
    // re-encode door must not be announced as a fill.
    expect(workflowLabel("regenerate-thumbs")).toBe("Fill missing thumbnails");
    expect(workflowLabel("regenerate-thumbs", "regenerate-stale")).toBe(
      "Re-encode small thumbnails",
    );
  });

  it("names the statuses it knows and passes an unknown one through", () => {
    expect(statusLabel("queued")).toBe("Queued");
    expect(statusLabel("running")).toBe("Running");
    expect(statusLabel("cancelling")).toBe("Cancelling");
    expect(statusLabel("done")).toBe("Done");
    expect(statusLabel("failed")).toBe("Failed");
    expect(statusLabel("cancelled")).toBe("Cancelled");
    expect(statusLabel("paused")).toBe("paused");
  });
});

describe("stateLine", () => {
  it("names the workflow's noun in every status", () => {
    expect(stateLine("split-and-create", "queued")).toBe("The split is queued.");
    expect(stateLine("split-and-create", "running")).toBe("The split is running.");
    expect(stateLine("split-and-create", "cancelling")).toBe(
      "The split is being cancelled.",
    );
    expect(stateLine("extract", "running")).toBe("The extraction is running.");
    expect(stateLine("library-scan", "queued")).toBe("The scan is queued.");
    expect(stateLine("import-zip", "queued")).toBe("The import is queued.");
    expect(stateLine("enrich", "queued")).toBe("The enrichment is queued.");
    expect(stateLine("mount-import", "queued")).toBe("The import is queued.");
    expect(stateLine("regenerate-thumbs", "queued")).toBe("The thumbnail fill is queued.");
    expect(stateLine("relocate", "queued")).toBe("The move is queued.");
  });

  it("passes an unknown status through in the workflow's sentence", () => {
    expect(stateLine("split-and-create", "paused")).toBe("The split is paused.");
  });

  it("names the thumbnail mode's own noun", () => {
    // "The thumbnail rebuild is running." is the re-encode run; the fill keeps
    // its own noun, byte-identically.
    expect(stateLine("regenerate-thumbs", "running", "regenerate-stale")).toBe(
      "The thumbnail rebuild is running.",
    );
    expect(stateLine("regenerate-thumbs", "running")).toBe("The thumbnail fill is running.");
  });
});

describe("paramsMode", () => {
  it("reads a mode only when the door put a non-empty string there", () => {
    // Catches a generic panel treating any truthy `mode` as a word: only the
    // string the door meant to submit may narrate the run.
    expect(paramsMode(undefined)).toBeUndefined();
    expect(paramsMode({})).toBeUndefined();
    expect(paramsMode({ mode: 3 })).toBeUndefined();
    expect(paramsMode({ mode: "" })).toBeUndefined();
    expect(paramsMode({ mode: "regenerate-stale" })).toBe("regenerate-stale");
  });
});

// The panel is the one place that turns a door's params into narration. This
// suite is about the words, so the wiring is read as SOURCE rather than
// rendered: a mocked panel would prove nothing about which argument each line
// receives.
const RAW_UI_SOURCES = import.meta.glob("../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Glob keys are relative to this file (`"../operations/OperationPanel.tsx"`);
 *  resolve them to paths relative to `src` without pulling in `node:path`. */
function sourcePath(globKey: string): string {
  const resolved: string[] = ["ui", "operations"];
  for (const segment of globKey.split("/")) {
    if (segment === "..") resolved.pop();
    else if (segment && segment !== ".") resolved.push(segment);
  }
  return resolved.join("/");
}

/** Every non-test `.ts`/`.tsx` source under `src/ui`, keyed by `src`-relative path. */
const UI_SOURCES: Record<string, string> = {};
for (const [key, text] of Object.entries(RAW_UI_SOURCES)) {
  if (/\.test\.tsx?$/.test(key)) continue;
  UI_SOURCES[sourcePath(key)] = text;
}

describe("the panel's mode wiring (source scan)", () => {
  it("reads the mode out of the params the door will submit and threads it into every line", () => {
    // Catches a panel that narrates only the trigger's label: the status line,
    // the step line and the done line must be built from the same mode, or a
    // stale run would read half as a fill.
    const panel = UI_SOURCES["ui/operations/OperationPanel.tsx"];
    expect(panel).toContain("paramsMode(");
    expect(panel).toContain("wordsFor(workflow, mode)");
    expect(panel).toContain("workflowLabel(workflow, mode)");
    expect(panel).toContain("stateLine(workflow, status, mode)");
    expect(panel).toContain("stepLine(step, mode)");
    expect(panel).toContain("doneLine(workflow, operation, plan, mode)");
  });

  it("spells the second mode only where it is defined, not in prose around it", () => {
    // The literal lives in the word table (where `THUMB_STALE_MODE` is defined),
    // in the door (its own prop type and label table) and in the door's one host
    // (the prop that host hands it). Every other surface reads the mode from the
    // params or from the step's own report, so a third mode is not a prose edit.
    const spellers = Object.keys(UI_SOURCES)
      .filter(file => UI_SOURCES[file].includes('"regenerate-stale"'))
      .sort();
    expect(spellers).toEqual([
      "ui/operations/operationView.ts",
      "ui/review/RegenerateThumbsAction.tsx",
      "ui/settings/StorageSection.tsx",
    ]);
  });
});

describe("the work chip's words", () => {
  it("names each workflow with a present participle, and falls back to the workflow label", () => {
    // Catches a blank chip, a raw workflow key leaking through, and a verb that
    // speaks the subsystem's language instead of the operator's.
    const table: Array<[string, string]> = [
      ["extract", "Extracting"],
      ["extract-and-create", "Extracting"],
      ["library-scan", "Scanning"],
      ["regenerate-thumbs", "Rendering thumbnails"],
      ["create-project", "Creating a project"],
      ["split-and-create", "Splitting into projects"],
      ["adopt", "Adopting grown files"],
      ["import-link", "Importing"],
      ["import-zip", "Importing"],
      ["mount-import", "Importing"],
      ["enrich", "Enriching"],
    ];
    for (const [workflow, expected] of table) {
      expect(workChipVerb(workflow)).toBe(expected);
    }
    // An unknown workflow is never blank: it falls back to the label.
    expect(workChipVerb("brand-new-workflow")).toBe(workflowLabel("brand-new-workflow"));
  });

  it("builds the three label shapes: idle, running, failed", () => {
    // Catches a chip that words a progress line wrong, that reads a failed row
    // as running, and a zero-step operation that invents "0 of 0".
    expect(workChipText(null, 0)).toBe("No work running");

    const running = makeOperation({
      workflow: "extract",
      status: "running",
      steps: [
        step("extract", "done"),
        step("extract", "done"),
        step("extract", "running"),
        step("extract", "pending"),
      ],
    });
    expect(workChipText(running, 0)).toBe("Extracting · 2 of 4");

    const zeroStep = makeOperation({ workflow: "library-scan", status: "running", steps: [] });
    expect(workChipText(zeroStep, 0)).toBe("Scanning");

    expect(workChipText(running, 1)).toBe("1 failed");
    expect(workChipText(null, 3)).toBe("3 failed");
  });

  it("names a single-step run with the verb alone, no fraction", () => {
    // Catches the useless "0 of 1" fraction the owner decoded as a job count.
    const oneStepRunning = makeOperation({
      workflow: "library-scan",
      status: "running",
      steps: [step("scan", "running")],
    });
    expect(workChipText(oneStepRunning, 0)).toBe("Scanning");
  });

  it("drops the fraction for one step whatever that step's own status says", () => {
    // The rule counts steps, not progress: a one-step run reads the same before,
    // during and after its only step, so the chip never flips wording mid-run.
    for (const status of ["pending", "running", "done"]) {
      const oneStep = makeOperation({
        workflow: "library-scan",
        status: "running",
        steps: [step("scan", status)],
      });
      expect(workChipText(oneStep, 0)).toBe("Scanning");
    }
  });

  it("keeps the fraction once a run has more than one step", () => {
    // Catches a count-all bug ("3 of 3") and a count-non-pending bug ("2 of 3").
    const threeStepOneDone = makeOperation({
      workflow: "adopt",
      status: "running",
      steps: [step("x", "done"), step("x", "running"), step("x", "pending")],
    });
    expect(workChipText(threeStepOneDone, 0)).toBe("Adopting grown files · 1 of 3");
  });

  it("lets a failed count outrank a single-step run", () => {
    // Catches a failed row worded as running just because it has one step.
    const oneStepRunning = makeOperation({
      workflow: "library-scan",
      status: "running",
      steps: [step("scan", "running")],
    });
    expect(workChipText(oneStepRunning, 1)).toBe("1 failed");
    expect(workChipText(null, 3)).toBe("3 failed");
  });

  it("maps the tone to idle, running or failed", () => {
    // Catches a failed run painted as running, and an idle bar painting accent.
    const running = makeOperation({ workflow: "extract", status: "running" });
    expect(workChipTone(null, 0)).toBe("idle");
    expect(workChipTone(running, 0)).toBe("running");
    expect(workChipTone(running, 2)).toBe("failed");
    expect(workChipTone(null, 1)).toBe("failed");
  });
});

describe("OPERATION_WORKFLOWS", () => {
  it("names every workflow the ledger carries, mount-import and relocate included", () => {
    // The old private copy in OperationsQueue omitted the boot-submitted walk,
    // so the one workflow the server starts by itself could not be filtered for.
    // `relocate` joined later: a workflow the filter cannot name is a workflow
    // whose rows cannot be found. `curator-measure`, `vocabulary-impact` and
    // `vocabulary-rebuild` are the three the server carries today that this list
    // used to omit - a filter with a hole in it is the same defect again.
    expect(OPERATION_WORKFLOWS).toContain("mount-import");
    expect(OPERATION_WORKFLOWS).toContain("relocate");
    expect(OPERATION_WORKFLOWS).toContain("curator-measure");
    expect(OPERATION_WORKFLOWS).toContain("vocabulary-impact");
    expect(OPERATION_WORKFLOWS).toContain("vocabulary-rebuild");
    expect(OPERATION_WORKFLOWS).toHaveLength(16);
    expect(new Set(OPERATION_WORKFLOWS).size).toBe(OPERATION_WORKFLOWS.length);
    for (const workflow of OPERATION_WORKFLOWS) {
      expect(workflowLabel(workflow)).not.toBe(workflow);
    }
  });
});

describe("the queue's badges", () => {
  it("maps each operation status to its tone, neutral when unknown", () => {
    // A word and its tone move together; an unknown token must not borrow a
    // neighbour's colour.
    expect(statusTone("queued")).toBe("neutral");
    expect(statusTone("running")).toBe("accent");
    expect(statusTone("cancelling")).toBe("warning");
    expect(statusTone("cancelled")).toBe("neutral");
    expect(statusTone("done")).toBe("success");
    expect(statusTone("failed")).toBe("danger");
    expect(statusTone("exploded")).toBe("neutral");
  });

  it("maps each step status to its tone, pending included", () => {
    // A pending step is waiting, not a problem: a warning tone would claim one.
    expect(stepTone("done")).toBe("success");
    expect(stepTone("running")).toBe("accent");
    expect(stepTone("failed")).toBe("danger");
    expect(stepTone("cancelled")).toBe("neutral");
    expect(stepTone("pending")).toBe("neutral");
    expect(stepTone("waiting")).toBe("neutral");
  });

  it("gives every step badge a word, unknown tokens verbatim", () => {
    expect(stepStatusLabel("pending")).toBe("Pending");
    expect(stepStatusLabel("running")).toBe("Running");
    expect(stepStatusLabel("done")).toBe("Done");
    expect(stepStatusLabel("failed")).toBe("Failed");
    expect(stepStatusLabel("cancelled")).toBe("Cancelled");
    expect(stepStatusLabel("deferred")).toBe("deferred");
  });
});

describe("the queue's cells", () => {
  it("names a blank target as the whole library", () => {
    expect(targetLabel("")).toBe("The whole library");
    expect(targetLabel("Tools/Models")).toBe("Tools/Models");
  });

  it("reads a null timestamp as the dash and an unparsable one verbatim", () => {
    expect(formatTimestamp(null)).toBe("\u2013");
    expect(formatTimestamp("not a date")).toBe("not a date");
    // A real ISO string prints in the operator's locale; the raw value stays
    // on the row's data hook, so no test asserts the locale's rendering.
    expect(formatTimestamp("2026-01-01T00:00:01Z")).not.toBe("\u2013");
  });

  it("measures took in seconds below a minute and m:ss above it", () => {
    const start = "2026-01-01T00:00:00.000Z";
    expect(tookLine(start, "2026-01-01T00:00:00.040Z")).toBe("0.04 s");
    expect(tookLine(start, "2026-01-01T00:00:12.300Z")).toBe("12.30 s");
    expect(tookLine(start, "2026-01-01T00:01:12.000Z")).toBe("1:12");
    expect(tookLine(start, "2026-01-01T00:10:00.000Z")).toBe("10:00");
  });

  it("is the dash without a parsable start, or with a negative span", () => {
    expect(tookLine(null, null)).toBe("\u2013");
    expect(tookLine("not a date", null)).toBe("\u2013");
    expect(tookLine("2026-01-01T00:00:10Z", "2026-01-01T00:00:00Z")).toBe("\u2013");
  });

  it("measures an unfinished row against now, so its took advances", () => {
    // A running row's line must not freeze at the moment it started: the poll's
    // next render passes a later `now`, and the number grows.
    const start = "2026-01-01T00:00:00.000Z";
    expect(tookLine(start, null, Date.parse("2026-01-01T00:00:05.000Z"))).toBe("5.00 s");
  });

  it("narrates an active row's current step, and the last step once every step is terminal", () => {
    const operation = makeOperation({
      status: "running",
      steps: [
        { ...step("move", "pending"), index: 3 },
        { ...step("move", "done"), index: 0 },
        { ...step("move", "running"), index: 1 },
        { ...step("create-project", "pending"), index: 2 },
      ],
    });
    expect(progressLine(operation)).toBe("Step 2 of 4 \u00b7 moving the folders\u2026");

    const finished = makeOperation({
      status: "running",
      steps: [
        { ...step("move", "done"), index: 0 },
        { ...step("create-project", "cancelled"), index: 1 },
      ],
    });
    expect(progressLine(finished)).toBe("Step 2 of 2 \u00b7 waiting to create a project");

    expect(progressLine(makeOperation({ steps: [] }))).toBeNull();
  });

  it("reads a terminal row's one-line result", () => {
    const done = queueRows([
      makeOperation({
        status: "done",
        workflow: "library-scan",
        steps: [
          {
            index: 0,
            op: "scan",
            status: "done",
            result: { registered: 0, known: 2684, missing: 417, ignored: 78 },
            error: null,
            started_at: null,
            finished_at: null,
          },
        ],
      }),
    ])[0];
    expect(resultLine(done)).toBe("0 new \u00b7 2684 known \u00b7 417 missing \u00b7 78 ignored");

    const failed = queueRows([makeOperation({ status: "failed", error: "the move was refused" })])[0];
    expect(resultLine(failed)).toBe("the move was refused");

    const silent = queueRows([makeOperation({ status: "failed", error: null })])[0];
    expect(resultLine(silent)).toBe("The operation failed.");

    const cancelled = queueRows([makeOperation({ status: "cancelled" })])[0];
    expect(resultLine(cancelled)).toBe("This operation was cancelled.");

    // Active rows never read this: the table paints their progress track.
    expect(resultLine(queueRows([makeOperation({ status: "running" })])[0])).toBe("\u2013");
  });
});

describe("rowAction", () => {
  it("offers the one write a row has, and the words when it has none", () => {
    const active = queueRows([makeOperation({ status: "queued" })])[0];
    expect(rowAction(active, true)).toBe("cancel");
    expect(rowAction(active, false)).toBeNull();

    const available = queueRows([
      makeOperation({ status: "done", undo_state: "available" }),
    ])[0];
    expect(rowAction(available, true)).toBe("undo");
    expect(rowAction(available, false)).toBeNull();

    const superseded = queueRows([
      makeOperation({ status: "done", undo_state: "superseded" }),
    ])[0];
    expect(rowAction(superseded, true)).toBe("superseded");
    expect(rowAction(superseded, false)).toBe("superseded");

    const undone = queueRows([makeOperation({ status: "done", undo_state: "undone" })])[0];
    expect(rowAction(undone, true)).toBe("undone");

    const none = queueRows([makeOperation({ status: "done", undo_state: "none" })])[0];
    expect(rowAction(none, true)).toBeNull();
  });
});

describe("queueRows acknowledgement fields", () => {
  it("reads the acknowledgement off the row, and an older API's absent keys as not acknowledged", () => {
    // Catches a row that derives acknowledgement from a status, one that turns a
    // missing key into a fabricated ack, and one that loses the two stamps.
    const [seen, unseen, older] = queueRows([
      makeOperation({
        id: "op-seen",
        status: "failed",
        acknowledged_at: "2026-01-01T00:01:00Z",
        acknowledged_by: "alice",
      }),
      makeOperation({
        id: "op-unseen",
        status: "failed",
        acknowledged_at: null,
        acknowledged_by: null,
      }),
      // A client built against an older API receives neither key at all.
      makeOperation({ id: "op-older", status: "failed" }),
    ]);

    expect(seen.acknowledged).toBe(true);
    expect(seen.acknowledgedAt).toBe("2026-01-01T00:01:00Z");
    expect(seen.acknowledgedBy).toBe("alice");

    expect(unseen.acknowledged).toBe(false);
    expect(unseen.acknowledgedAt).toBeNull();
    expect(unseen.acknowledgedBy).toBeNull();

    expect(older.acknowledged).toBe(false);
    expect(older.acknowledgedAt).toBeNull();
    expect(older.acknowledgedBy).toBeNull();
  });
});

describe("acknowledgedLine", () => {
  it("says nothing for a row nobody has acknowledged", () => {
    const unseen = queueRows([makeOperation({ status: "failed" })])[0];
    expect(acknowledgedLine(unseen)).toBe("");
  });

  it("names when and by whom, and drops the actor rather than printing null", () => {
    // The actor column is NULLable: an auth-disabled session has no username to
    // write, and `Acknowledged <time> by null` would be worse than no clause at
    // all. The time is formatted like every other timestamp here, so the
    // expectation reads the same formatter rather than a locale literal.
    const at = "2026-01-01T00:01:00Z";
    const when = formatTimestamp(at);

    const named = queueRows([
      makeOperation({ status: "failed", acknowledged_at: at, acknowledged_by: "alice" }),
    ])[0];
    expect(acknowledgedLine(named)).toBe(`Acknowledged ${when} by alice`);

    const anonymous = queueRows([
      makeOperation({ status: "failed", acknowledged_at: at, acknowledged_by: null }),
    ])[0];
    expect(acknowledgedLine(anonymous)).toBe(`Acknowledged ${when}`);
    expect(acknowledgedLine(anonymous)).not.toContain("null");
    expect(acknowledgedLine(anonymous)).not.toContain("undefined");
  });
});

describe("canAcknowledge", () => {
  it("offers the write only to a contributor on an unacknowledged failed row", () => {
    // The one predicate the row's checkbox, the Acknowledge button and the
    // queue's bulk selection all read, so it is pinned as a matrix.
    const failed = queueRows([makeOperation({ status: "failed" })])[0];
    const seen = queueRows([
      makeOperation({
        status: "failed",
        acknowledged_at: "2026-01-01T00:01:00Z",
        acknowledged_by: "alice",
      }),
    ])[0];
    const done = queueRows([makeOperation({ status: "done" })])[0];
    const running = queueRows([makeOperation({ status: "running" })])[0];

    expect(canAcknowledge(failed, true)).toBe(true);
    // A viewer is offered no control at all.
    expect(canAcknowledge(failed, false)).toBe(false);
    // A failure somebody has already seen is one fact, not a second write.
    expect(canAcknowledge(seen, true)).toBe(false);
    expect(canAcknowledge(seen, false)).toBe(false);
    // No other status has anything to acknowledge.
    expect(canAcknowledge(done, true)).toBe(false);
    expect(canAcknowledge(running, true)).toBe(false);
  });
});

describe("queueSummary / emptyQueueLine", () => {
  it("says nothing for an empty window, and what it holds otherwise", () => {
    // Never a total: the route answers rows, not a count of the ledger. Never
    // the word "running": that number would disagree with the in-flight pill
    // for queued work.
    expect(queueSummary([], false)).toBe("");

    const rows = queueRows([
      makeOperation({ id: "op-q", status: "queued" }),
      makeOperation({ id: "op-r", status: "running" }),
      makeOperation({ id: "op-f", status: "failed" }),
    ]);
    expect(queueSummary(rows, false)).toBe("3 shown \u00b7 2 in flight \u00b7 1 failed");
    expect(queueSummary(rows, true)).toBe("3 shown (so far) \u00b7 2 in flight \u00b7 1 failed");
    expect(queueSummary(rows, false)).not.toContain("running");
    expect(queueSummary(rows, false)).not.toContain("of 3");
  });

  it("tells a filtered empty page from an empty ledger", () => {
    expect(emptyQueueLine(true)).toBe("No operations match these filters.");
    expect(emptyQueueLine(false)).toBe("No operations yet.");
  });
});

describe("vocabulary-suggest", () => {
  it("names the action, filter and active work without leaking the workflow key", () => {
    expect(actionLabel("vocabulary-suggest", review({ workflow: "vocabulary-suggest" }))).toBe(
      "Find makers and systems",
    );
    expect(workflowLabel("vocabulary-suggest")).toBe("Find makers and systems");
    expect(OPERATION_WORKFLOWS).toContain("vocabulary-suggest");
    expect(workChipVerb("vocabulary-suggest")).toBe("Finding makers and systems");
    expect(stateLine("vocabulary-suggest", "queued")).toBe("The suggestion run is queued.");
  });

  it("narrates the step and reports newly added suggestions, not a waiting total", () => {
    expect(operationStatusLine(step("vocabulary-suggest", "running"))).toBe(
      "finding makers and systems\u2026",
    );
    // The step result is the PRODUCTION shape: `vocabulary_service.suggest`
    // returns `{suggested, revision}`, and the count is `suggested`. Mutation:
    // read a key the server never sends and every real run renders the
    // "without a report" fallback - the one line that says what turned up.
    const operation = makeOperation({
      workflow: "vocabulary-suggest",
      steps: [
        {
          ...step("vocabulary-suggest", "done"),
          result: { suggested: 3, revision: "f".repeat(64) },
        },
      ],
    });
    expect(doneLine("vocabulary-suggest", operation, null)).toBe("3 new suggestions");
    expect(resultLine(queueRows([operation])[0])).toBe("3 new suggestions");
    // A run that found nothing is a REPORT of nothing, not a missing report.
    const empty = makeOperation({
      workflow: "vocabulary-suggest",
      steps: [
        {
          ...step("vocabulary-suggest", "done"),
          result: { suggested: 0, revision: "f".repeat(64) },
        },
      ],
    });
    expect(doneLine("vocabulary-suggest", empty, null)).toBe("0 new suggestions");
    expect(
      doneLine("vocabulary-suggest", makeOperation({ workflow: "vocabulary-suggest" }), null),
    ).toBe("Done: the suggestion run finished without a report.");
  });

  it("offers no undo even if a row incorrectly advertises one", () => {
    const row = queueRows([
      makeOperation({ workflow: "vocabulary-suggest", status: "done", undo_state: "available" }),
    ])[0];
    expect(rowAction(row, true)).toBeNull();
    expect(rowAction(row, false)).toBeNull();
  });
});

describe("vocabulary-rebuild", () => {
  /** The rebuild section a plan carries, zeroed so a test states only the counts
   *  the sentence it reads is built from. */
  function makeRebuild(overrides: Partial<OperationRebuild> = {}): OperationRebuild {
    return {
      clear: 0,
      merge: 0,
      create: 0,
      updated: 0,
      keep: 0,
      keep_makers: 0,
      keep_systems: 0,
      by_tier: {},
      skipped_pointed_at: 0,
      skipped_uncovered: 0,
      sentence: "Nothing would change.",
      nothing_reason: null,
      ...overrides,
    };
  }

  /** A rebuild plan's review: the workflow, the whole-library target and the
   *  server's own decisions, in one call. */
  function rebuildReview(
    rebuildOverrides: Partial<OperationRebuild> = {},
    reviewOverrides: Partial<OperationReview> = {},
  ): OperationReview {
    return review({
      workflow: "vocabulary-rebuild",
      target: "",
      rebuild: makeRebuild(rebuildOverrides),
      ...reviewOverrides,
    });
  }

  /** The one step a rebuild operation plans, carrying the report the run wrote. */
  function rebuildStep(result: Record<string, unknown> | null): OperationStep {
    return {
      index: 0,
      op: "vocabulary-rebuild",
      status: "done",
      result,
      error: null,
      started_at: null,
      finished_at: null,
    };
  }

  it("names the action, filter and active work without leaking the workflow key", () => {
    expect(actionLabel("vocabulary-rebuild", rebuildReview())).toBe("Rebuild suggestions");
    expect(workflowLabel("vocabulary-rebuild")).toBe("Rebuild suggestions");
    expect(OPERATION_WORKFLOWS).toContain("vocabulary-rebuild");
    expect(workChipVerb("vocabulary-rebuild")).toBe("Rebuilding suggestions");
    expect(stateLine("vocabulary-rebuild", "queued")).toBe("The suggestion rebuild is queued.");
    expect(stateLine("vocabulary-rebuild", "running")).toBe(
      "The suggestion rebuild is running.",
    );
  });

  it("narrates the step by its status, in the rebuild's own words", () => {
    expect(operationStatusLine(step("vocabulary-rebuild", "done"))).toBe(
      "rebuilt the suggestion queue",
    );
    expect(operationStatusLine(step("vocabulary-rebuild", "running"))).toBe(
      "rebuilding the suggestion queue\u2026",
    );
    expect(operationStatusLine(step("vocabulary-rebuild", "failed"))).toBe(
      "the rebuild was refused",
    );
    expect(operationStatusLine(step("vocabulary-rebuild", "pending"))).toBe(
      "waiting to rebuild the suggestion queue",
    );
  });

  it("offers the action exactly when the server's own decisions would change something", () => {
    // `clear` alone is work: a rebuild that only deletes stale suggestions still
    // has a queue to rewrite, and a button over it is honest.
    expect(
      planOutcome(
        "vocabulary-rebuild",
        rebuildReview({ clear: 12 }),
      ),
    ).toEqual({ kind: "action", label: "Rebuild suggestions" });
    // `create` alone is work too: a name the rules now propose that the queue has
    // never held is still a row the run adds.
    expect(
      planOutcome(
        "vocabulary-rebuild",
        rebuildReview({ create: 1 }),
      ).kind,
    ).toBe("action");
  });

  it("states the server's nothing_reason when every decision is zero", () => {
    // Mutation: read `keep` here and a quiet rebuild offers a button that changes
    // nothing. `keep` is what SURVIVES, never what the run would do.
    const outcome: PlanOutcome = planOutcome(
      "vocabulary-rebuild",
      rebuildReview({
        keep: 40,
        keep_makers: 30,
        keep_systems: 10,
        nothing_reason: "Every suggestion the current rules propose is already queued.",
      }),
    );
    expect(outcome).toEqual({
      kind: "nothing",
      reason: "Every suggestion the current rules propose is already queued.",
      projectId: null,
    });
  });

  it("states its own fallback reason when an older review carries no rebuild at all", () => {
    // An absent `rebuild` is no rebuild, never a plan with work in it: a button
    // over an unknown plan would queue a run nobody measured.
    expect(planOutcome("vocabulary-rebuild", review({ workflow: "vocabulary-rebuild" }))).toEqual({
      kind: "nothing",
      reason: "Nothing would change: no suggestion would be cleared, merged or added.",
      projectId: null,
    });
  });

  it("reads the run's own report for the done line, never the plan it was issued", () => {
    const operation = makeOperation({
      workflow: "vocabulary-rebuild",
      steps: [
        rebuildStep({
          clear: 12,
          merge: 3,
          create: 0,
          updated: 2,
          keep: 40,
          keep_makers: 30,
          keep_systems: 10,
          batch: "b1",
          revision: "f".repeat(64),
          cancelled: false,
        }),
      ],
    });
    expect(doneLine("vocabulary-rebuild", operation, null)).toBe(
      "Done: cleared 12 suggestions, kept 40.",
    );
    expect(resultLine(queueRows([operation])[0])).toBe("Done: cleared 12 suggestions, kept 40.");

    // A create is the clause worth naming, and one of them is singular.
    const added = makeOperation({
      workflow: "vocabulary-rebuild",
      steps: [rebuildStep({ clear: 1, create: 1, keep: 2 })],
    });
    expect(doneLine("vocabulary-rebuild", added, null)).toBe(
      "Done: cleared 1 suggestion, kept 2, added 1 suggestion.",
    );

    // A step from a build that reported nothing keeps the fallback sentence.
    expect(
      doneLine("vocabulary-rebuild", makeOperation({ workflow: "vocabulary-rebuild" }), null),
    ).toBe("Done: the rebuild finished without a report.");
  });

  it("counts what the undo restored and names the rows it could not", () => {
    const restored: OperationUndo = {
      operation_id: "op-8",
      undone: true,
      project_id: null,
      project_name: null,
      moves: null,
      projects_removed: null,
      restored: 17,
      skipped: [],
    };
    expect(undoLine("vocabulary-rebuild", restored)).toBe("Undone: 17 rows restored.");
    // One row is singular, and a refusal is a second sentence rather than a
    // silent subtraction: the operator has to know a name stayed stale.
    expect(
      undoLine("vocabulary-rebuild", {
        ...restored,
        restored: 1,
        skipped: [{ id: 4, reason: "another row took the name" }],
      }),
    ).toBe("Undone: 1 row restored. 1 row could not be restored.");
    // A refused undo claims nothing, and an older server's absent counts read as
    // not-measured rather than as a fabricated number.
    expect(undoLine("vocabulary-rebuild", { ...restored, undone: false })).toBe(
      "Nothing was undone.",
    );
    expect(undoLine("vocabulary-rebuild", { ...restored, restored: null, skipped: null })).toBe(
      "Undone: 0 rows restored.",
    );
  });

  it("offers the undo the server advertises, unlike the suggestion run", () => {
    // The rebuild writes an audited batch, so it IS undoable - the row's undo is
    // the server's `undo_state`, not a client-side allowlist.
    const row = queueRows([
      makeOperation({ workflow: "vocabulary-rebuild", status: "done", undo_state: "available" }),
    ])[0];
    expect(rowAction(row, true)).toBe("undo");
    expect(rowAction(row, false)).toBeNull();
  });
});

describe("curator-measure and vocabulary-impact", () => {
  it("names both workflows the server carries that the filter used to omit", () => {
    // A workflow the client cannot name reads as its raw key in every sentence:
    // `Run curator-measure` on a button is the defect this closes.
    expect(actionLabel("curator-measure", review({ target: "" }))).toBe(
      "Measure the whole library",
    );
    expect(actionLabel("curator-measure", review({ target: "Artisan Guild" }))).toBe(
      "Measure 'Artisan Guild'",
    );
    expect(workflowLabel("curator-measure")).toBe("Measure the library");
    expect(workChipVerb("curator-measure")).toBe("Measuring the library");
    expect(stateLine("curator-measure", "queued")).toBe("The measure pass is queued.");

    expect(actionLabel("vocabulary-impact", review({}))).toBe("Measure vocabulary impact");
    expect(workflowLabel("vocabulary-impact")).toBe("Measure vocabulary impact");
    expect(workChipVerb("vocabulary-impact")).toBe("Measuring vocabulary impact");
    expect(stateLine("vocabulary-impact", "queued")).toBe("The impact refresh is queued.");
  });
});

describe("the library scan's done line", () => {
  it("reads the scan step's own counters, plain numerals and zeros for absent keys", () => {
    // The mockup's Result cell: the census the run measured, not a generic
    // sentence. Digits are never grouped - the app groups nowhere, and a
    // locale-dependent format would make this test host-dependent.
    const measured = makeOperation({
      workflow: "library-scan",
      steps: [
        {
          index: 0,
          op: "scan",
          status: "done",
          result: { registered: 0, known: 2684, missing: 417, ignored: 78 },
          error: null,
          started_at: null,
          finished_at: null,
        },
      ],
    });
    expect(doneLine("library-scan", measured, null)).toBe(
      "0 new \u00b7 2684 known \u00b7 417 missing \u00b7 78 ignored",
    );

    const partial = makeOperation({
      workflow: "library-scan",
      steps: [
        {
          index: 0,
          op: "scan",
          status: "done",
          result: { known: "2684", missing: 417 },
          error: null,
          started_at: null,
          finished_at: null,
        },
      ],
    });
    // A non-numeric key reads 0 rather than being invented.
    expect(doneLine("library-scan", partial, null)).toBe(
      "0 new \u00b7 0 known \u00b7 417 missing \u00b7 0 ignored",
    );

    // No step (or a step from a build that reported none) keeps the sentence.
    expect(doneLine("library-scan", makeOperation({ workflow: "library-scan" }), null)).toBe(
      "Done: the scan finished.",
    );
  });
});
