// The one vocabulary the operations surfaces speak. Pure: no JSX, no React, and
// no request. The plan and the operation are the server's, and every function
// here only says what one of their lines reads as - never what the server should
// have done. One owner for every sentence also means two doors cannot word the
// same step or the same count differently.

import type { ArchiveExtractResult } from "../../lib/api/imports";
import type { BadgeTone } from "../primitives/Badge";
import type {
  Operation,
  OperationCover,
  OperationExcluded,
  OperationGroup,
  OperationMove,
  OperationPlan,
  OperationRebuild,
  OperationReview,
  OperationStep,
  OperationUndo,
} from "../../lib/api/operations";

/** `1 file` / `9 files`, so a count of one does not read as a bug. */
function fileCount(count: number): string {
  return counted(count, "file", "files");
}

/** `1 move` / `3 moves`, with the noun chosen by the count. */
function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The two modes of the `regenerate-thumbs` workflow, as the server names them
 *  (`thumb_regenerate.MODES`). `fill-gaps` is the server's own default, so an
 *  absent or unrecognised mode reads with ITS words: that is what the server
 *  runs. */
export const THUMB_FILL_MODE = "fill-gaps";
export const THUMB_STALE_MODE = "regenerate-stale";

/** Every sentence the thumbnail workflow owns that depends on its mode, in one
 *  row per mode. The five builders below read this table and never spell a mode
 *  string themselves, so a third mode is one entry here rather than a branch in
 *  every sentence. */
type ThumbModeWords = {
  /** The workflow as a noun phrase: the trigger's default label and the review's
   *  aria name. */
  label: string;
  /** The noun `stateLine` builds its sentence around. */
  noun: string;
  /** The action label's verb. */
  action: string;
  /** The action label's zero case. */
  nothing: string;
  /** The count phrase the action label and the done line count. */
  member: [string, string]; // singular, plural
  /** The finished step's line. */
  stepDone: string;
  stepRunning: string;
  stepFailed: string;
  stepPending: string;
  /** The finished run's verb, before the counts. */
  doneHead: string;
  /** The finished run's zero case, without the `Done:` prefix or the period. */
  nothingDone: string;
  /** The clause after the counts, given how many previews were deferred. */
  deferredTail: (deferred: number) => string;
};

const THUMB_MODE_WORDS: Record<string, ThumbModeWords> = {
  [THUMB_FILL_MODE]: {
    label: "Fill missing thumbnails",
    noun: "thumbnail fill",
    action: "Fill",
    nothing: "No missing thumbnails",
    member: ["thumbnail", "thumbnails"],
    stepDone: "filled the missing thumbnails",
    stepRunning: "filling the missing thumbnails\u2026",
    stepFailed: "the thumbnail fill was refused",
    stepPending: "waiting to fill the missing thumbnails",
    doneHead: "filled",
    nothingDone: "no thumbnail was missing",
    deferredTail: deferred =>
      `, ${counted(deferred, "model preview", "model previews")} rendered by the browser.`,
  },
  [THUMB_STALE_MODE]: {
    label: "Re-encode small thumbnails",
    noun: "thumbnail rebuild",
    action: "Re-encode",
    nothing: "No thumbnails to re-encode",
    member: ["thumbnail", "thumbnails"],
    stepDone: "re-encoded the small thumbnails",
    stepRunning: "re-encoding the small thumbnails\u2026",
    stepFailed: "the thumbnail rebuild was refused",
    stepPending: "waiting to re-encode the small thumbnails",
    doneHead: "re-encoded",
    nothingDone: "no thumbnail needed re-encoding",
    deferredTail: deferred =>
      `; ${counted(deferred, "model preview", "model previews")} cannot be re-encoded here - the browser renders them.`,
  },
};

/** The words for one thumbnail mode; absent or unknown reads as `fill-gaps`,
 *  which is the server's own default (`thumb_regenerate.DEFAULT_MODE`). */
function thumbWords(mode: string | undefined): ThumbModeWords {
  return THUMB_MODE_WORDS[mode ?? THUMB_FILL_MODE] ?? THUMB_MODE_WORDS[THUMB_FILL_MODE];
}

/** The `mode` a door put in its plan params, if it put one there. The panel is
 *  generic: a workflow whose params carry a `mode` string narrates by it, and
 *  every other workflow has none and narrates exactly as it did. */
export function paramsMode(params: Record<string, unknown> | undefined): string | undefined {
  const mode = params?.mode;
  return typeof mode === "string" && mode !== "" ? mode : undefined;
}

/** One move, with both paths quoted: a path may hold spaces, and the separator
 *  between the two is the only thing that says which half is which. */
export function operationMoveLine(move: OperationMove): string {
  return `move "${move.source}" -> "${move.target}"`;
}

/** The word for WHY a move exists. The four tokens this client knows each get
 *  their own reading; any other token (a newer server's) is shown verbatim,
 *  because the client invents no word for a token it does not know - and never
 *  a dash, which would make a real move read as an absent one. */
export function operationActionLabel(action: string): string {
  switch (action) {
    case "hoist":
      return "hoist";
    case "move":
      return "move";
    case "file-archive":
      return "move archive";
    case "rename":
      return "rename";
    default:
      return action;
  }
}

/** One group of files the plan would leave out, as ONE line: the server's path
 *  and its own reason beside it, VERBATIM. The client decided no exclusion, so
 *  it writes no words for one - a reason paraphrased here would drift from the
 *  sentence the plan actually carries. That the reason is the server's and is
 *  path-free on purpose is what lets identical reasons collapse into one
 *  counted line: the members live in a data attribute, not in this sentence.
 *  A missing or 1 count reads as one row, so an older API's entry (and a
 *  singleton) still reads `path: reason` byte for byte. */
export function excludedLine(entry: OperationExcluded): string {
  const count = entry.count ?? 1;
  if (count > 1) {
    return `${count} rows: ${entry.reason}`;
  }
  return `${entry.path}: ${entry.reason}`;
}

/** The four phrases one step's narration is chosen from: the runner's own
 *  vocabulary, one phrase per status a step can be in. */
type StepPhrases = { done: string; running: string; failed: string; pending: string };

/** One step's phrase for its status. A status outside the three finished ones
 *  reads as still-waiting, which is what anything not yet done means to the
 *  operator - the client invents no fifth word for it. */
function stepPhrase(status: string, phrases: StepPhrases): string {
  switch (status) {
    case "done":
      return phrases.done;
    case "running":
      return phrases.running;
    case "failed":
      return phrases.failed;
    default:
      return phrases.pending;
  }
}

/** The mode a finished step's own report names, if it named one: a resumed row
 *  must narrate from the row, and a row from a build that predates the second
 *  mode names none and reads with the fill's words. */
function stepResultMode(step: OperationStep | undefined): string | undefined {
  const mode = step?.result?.mode;
  return typeof mode === "string" && mode !== "" ? mode : undefined;
}

/** The line a running operation's step reads as, driven by `op` and `status`
 *  alone - never by a count, which only the server's own result carries. A step
 *  whose `op` this client does not know is narrated with its two tokens
 *  verbatim: the client invents no word for a step it does not know. */
export function operationStatusLine(step: OperationStep, mode?: string): string {
  switch (step.op) {
    case "extract":
      return stepPhrase(step.status, {
        done: "extracted the archive",
        running: "extracting the archive\u2026",
        failed: "the extraction was refused",
        pending: "waiting to extract the archive",
      });
    case "move":
      return stepPhrase(step.status, {
        done: "moved the folders",
        running: "moving the folders\u2026",
        failed: "the move was refused",
        pending: "waiting to move the folders",
      });
    case "create-project":
      return stepPhrase(step.status, {
        done: "created a project",
        running: "creating a project\u2026",
        failed: "the create was refused",
        pending: "waiting to create a project",
      });
    case "verify-members":
      return stepPhrase(step.status, {
        done: "checked the project's files",
        running: "checking the project's files\u2026",
        failed: "the project's files did not match",
        pending: "waiting to check the files",
      });
    case "register":
      // The extract-and-create runner's third step registers exactly the files
      // the plan named, so the phrase is about registration rather than about a
      // scan of the whole library.
      return stepPhrase(step.status, {
        done: "registered the extracted files",
        running: "registering the extracted files\u2026",
        failed: "the files could not be registered",
        pending: "waiting to register the files",
      });
    case "mount-import":
      // One step, and it is the import itself: the mounted folder is read and
      // what it holds is registered, so the phrase says "imported" - the
      // operator asked for an import, and the folder walk is how it happens.
      return stepPhrase(step.status, {
        done: "imported the mounted folder",
        running: "importing the mounted folder\u2026",
        failed: "the mounted folder could not be imported",
        pending: "waiting to import the mounted folder",
      });
    case "regenerate-thumbs": {
      // One step, whichever mode the door asked for: the door's guess narrates a
      // step that has not reported yet, and a finished step's own report outranks
      // it so a reloaded row narrates from the row rather than from a prop.
      const words = thumbWords(mode ?? stepResultMode(step));
      return stepPhrase(step.status, {
        done: words.stepDone,
        running: words.stepRunning,
        failed: words.stepFailed,
        pending: words.stepPending,
      });
    }
    case "vocabulary-suggest":
      return stepPhrase(step.status, {
        done: "found makers and systems",
        running: "finding makers and systems…",
        failed: "the suggestion run was refused",
        pending: "waiting to find makers and systems",
      });
    case "vocabulary-rebuild":
      return stepPhrase(step.status, {
        done: "rebuilt the suggestion queue",
        running: "rebuilding the suggestion queue…",
        failed: "the rebuild was refused",
        pending: "waiting to rebuild the suggestion queue",
      });
    default:
      return `${step.op} ${step.status}`;
  }
}

/** The dialog's line for one step, delegated so the Progress dialog's `stepLine`
 *  prop and this module's narration cannot drift. */
export function stepLine(step: OperationStep, mode?: string): string {
  return operationStatusLine(step, mode);
}

/** One group the plan would write. The `""` bucket is the archive's own root
 *  files, not a folder: the server keeps it so `sum(groups) === members` holds
 *  structurally, and calling it a directory would point the operator at a folder
 *  that does not exist. */
export function extractGroupLine(group: OperationGroup): string {
  const label = group.name === "" ? "loose files" : group.name;
  const models = `${group.models} ${group.models === 1 ? "model" : "models"}`;
  return `${label} - ${fileCount(group.members)}, ${models}`;
}

/** How much the plan would write, said once above the groups. */
export function extractSummaryLine(review: OperationReview): string {
  return `Would write ${fileCount(review.members)}.`;
}

/** One project the plan would create: its name and the members it would hold.
 *  The split door's wording, moved here so the shared review surface and the
 *  door cannot word the same project differently. */
export function projectLine(project: OperationPlan["review"]["projects"][number]): string {
  return `${project.name} from ${fileCount(project.members)}`;
}

/** Where the archive would be moved. `move_list` carries exactly one move for
 *  this workflow, and a plan with none is an archive already in its place - the
 *  server said so by naming no move, so no sentence is invented for a target. */
export function extractArchiveHomeLine(review: OperationReview): string | null {
  const move = review.move_list[0];
  if (move === undefined) return null;
  return `The archive moves to "${move.target}".`;
}

/** The planned cover, by path. The asset id is resolved later by the server, so
 *  only the path is shown - a null path means the plan named no cover at all. */
export function extractCoverLine(cover: OperationCover | null): string | null {
  if (cover === null || cover.rel_path === null) return null;
  return `The project's cover is "${cover.rel_path}".`;
}

/** The zero-step plan's sentence: the server found a project already, so there is
 *  nothing to approve. The name is the server's `existing_project_name`; a null
 *  name is reported as unavailable rather than guessed from the archive path. */
export function extractExistingLine(review: OperationReview): string {
  const name = (review.existing_project_name ?? "").trim();
  if (!name) return "This archive already has a project, so there is nothing to create.";
  return `The project "${name}" already exists, so there is nothing to create.`;
}

/**
 * The create's one action, named for the project it will MAKE and the files it
 * will hold. A nameless project says "a project" rather than printing nothing,
 * and a plan that measured no files names no count.
 *
 * The NAME has exactly one source: the plan. The API emits the one project the
 * create would make in `projects`, so that is what this reads. A door's submit
 * param is deliberately NOT a source: it is not what the plan measured, and a
 * chain of two sources (plan first, submit param as fallback) is exactly what
 * let the create-project hole survive. The COUNT is likewise always the
 * review's own measurement - a number read from a param would promise files the
 * plan never counted.
 */
export function createActionLabel(review: OperationReview): string {
  const name = (review.projects[0]?.name ?? "").trim();
  const subject = name ? `'${name}'` : "a project";
  if (review.members > 0) return `Create ${subject} from ${fileCount(review.members)}`;
  return `Create ${subject}`;
}

/** The one action's label, named for the OUTCOME and never for the subsystem.
 *  Counts and the project name come from the plan the server issued, so the
 *  button promises exactly what the review measured. A zero-step plan gets no
 *  label at all, because it gets no button. */
export function extractActionLabel(review: OperationReview): string {
  const name = (review.projects[0]?.name ?? "").trim();
  const subject = name ? `'${name}'` : "a project";
  return `Extract and create ${subject} from ${fileCount(review.members)}`;
}

/** The dialog's done line, read from the CREATE STEP's own result. The server can
 *  lose a race at run time, so a step that answers `already_created` must say so
 *  instead of claiming a create the runner did not perform. */
export function extractDoneLine(operation: Operation, plan: OperationPlan): string {
  const create = operation.steps.find(step => step.op === "create-project");
  if (create === undefined) return "Done: no project was created";
  const status = create.result?.status;
  const resultName = create.result?.name;
  const plannedName = plan.review.projects[0]?.name;
  const name = typeof resultName === "string" && resultName ? resultName : (plannedName ?? "");
  const subject = name ? `project '${name}'` : "the project";
  if (status === "already_created") {
    return `Done: ${subject} already existed - nothing new was created`;
  }
  return `Done: ${subject} created`;
}

/** The news an undo answers with. The extracted files deliberately stay (the
 *  server documents the residue), so the sentence says so rather than implying an
 *  undo erased the tree. Every number is the server's own answer. */
export function extractUndoLine(answer: OperationUndo): string {
  if (!answer.undone) return "Nothing was undone.";
  const removed = answer.projects_removed ?? [];
  const moves = answer.moves ?? 0;
  const projects =
    removed.length === 0
      ? "no projects removed"
      : `removed ${removed.length} ${removed.length === 1 ? "project" : "projects"}`;
  return `Undone: ${moves} ${moves === 1 ? "move" : "moves"} folded back, ${projects}. The extracted files stay in the library.`;
}

/**
 * The extract step's own report, re-assembled into the shape the deleted route
 * answered. The server writes exactly these six fields there (it is the
 * `ArchiveExtractResult` the deleted route used to answer), so this only guards
 * the reader against a step that has not reported yet: null means no report, not
 * a zero.
 */
export function extractResult(operation: Operation): ArchiveExtractResult | null {
  const step = operation.steps.find(candidate => candidate.op === "extract");
  if (step === undefined || step.result === null) return null;
  const result = step.result;
  return {
    path: typeof result.path === "string" ? result.path : operation.target,
    destination: typeof result.destination === "string" ? result.destination : "",
    files: typeof result.files === "number" ? result.files : 0,
    bytes: typeof result.bytes === "number" ? result.bytes : 0,
    already_present: result.already_present === true,
    scan_started: result.scan_started === true,
  };
}

/** One step's raw report by `op`, or null when the runner wrote none. The report
 *  is the server's JSON of a shape the client only half-knows, so every reader
 *  below guards the field it takes - and null stays "no report", never a zero. */
function stepResult(operation: Operation, op: string): Record<string, unknown> | null {
  const step = operation.steps.find(candidate => candidate.op === op);
  return step?.result ?? null;
}

/** A count a step reported, or zero. */
function stepCount(result: Record<string, unknown>, key: string): number {
  const value = result[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** A count a step reported, or `–` when it reported none: an unknown count is
 *  never invented as a zero, and a resumed row from a build that reported no
 *  breakdown must read as unknown rather than as "nothing happened". */
function countOrDash(result: Record<string, unknown>, key: string): string {
  const value = result[key];
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "–";
}

/** A sentence a step reported, or the empty string. */
function stepText(result: Record<string, unknown>, key: string): string {
  const value = result[key];
  return typeof value === "string" ? value.trim() : "";
}

/** The rows a thumbnail run scanned but could not write, as one clause, or `""` when
 *  every candidate was written. Neither count is reported anywhere else, so a run
 *  whose encoder refused rows - `save_thumb_image` swallows every exception into
 *  `None` - would otherwise finish as a clean "nothing was missing". `failed` is the
 *  encoder refusing an image; `no_bytes` is a row whose source bytes are gone, which
 *  is exactly why that preview will stay blank. */
function thumbsUnwrittenClause(report: Record<string, unknown>): string {
  const failed = stepCount(report, "failed");
  const noBytes = stepCount(report, "no_bytes");
  const clauses: string[] = [];
  if (failed > 0) clauses.push(`${counted(failed, "thumbnail", "thumbnails")} could not be encoded`);
  if (noBytes > 0) {
    clauses.push(
      `${counted(noBytes, "thumbnail", "thumbnails")} ${noBytes === 1 ? "has" : "have"} no bytes left to read`,
    );
  }
  return clauses.join(", ");
}

/** The adopt action's label, named for the OUTCOME and never for the subsystem.
 *  Counts come from the plan the server issued. The `""` bucket is the folder's
 *  own root files, not a group: counting it would promise a group the operator
 *  cannot see. */
function adoptActionLabel(review: OperationReview): string {
  const groups = review.groups.filter(group => group.name !== "").length;
  const files = fileCount(review.members);
  if (groups === 0) return `Add ${files}`;
  if (groups === 1) return `Add ${files} in 1 group`;
  return `Add ${files} in ${groups} groups`;
}

/** What a plan can end in. A plan that spent a round trip must land on one of
 *  these: an action the operator can press, or a stated reason why there is
 *  nothing to press. There is deliberately no third, silent case. */
export type PlanOutcome =
  | { kind: "action"; label: string }
  | { kind: "nothing"; reason: string; projectId: string | null };

/** What a review surface is handed: the plan's own outcome, or `host` when the
 *  surface is read-only because the host owns the one action (the project page's
 *  "What will happen" dialog). `host` is never silence: the host's own banner
 *  carries the action. */
export type ReviewAction = PlanOutcome | { kind: "host" };

/**
 * ONE outcome label per workflow, singular or plural derived from the review's
 * own counts - never a hardcoded count, never a raw workflow key.
 *
 * `params` is the third argument for the working sets the review deliberately
 * does not carry: enrich's bundle keys (enrich adds no files, so its `members`
 * is 0 and a count read from the review would be a fabrication) and the
 * regenerate-thumbs mode. The create-project arm reads the plan alone and does
 * not forward `params`. Absent keys fall back to a sentence that names no
 * number.
 *
 * A zero-count plan is deliberately NOT answered here: `planOutcome` owns the
 * "nothing to press" case and the reason it states, so this function only ever
 * answers with a label for work that will happen.
 */
export function actionLabel(
  workflow: string,
  review: OperationReview,
  params: Record<string, unknown> = {},
): string {
  switch (workflow) {
    case "create-project":
      return createActionLabel(review);
    case "split-and-create":
      return review.projects.length <= 1
        ? "Split into 1 project"
        : `Split into ${review.projects.length} projects`;
    case "adopt":
      return adoptActionLabel(review);
    case "extract":
      return `Extract ${fileCount(review.members)}`;
    case "extract-and-create":
      return extractActionLabel(review);
    case "library-scan":
      return review.target === "" ? "Scan the whole library" : `Scan '${review.target}'`;
    case "regenerate-thumbs": {
      // The count is the plan's own `members`: the rows the run would write now.
      // A zero-member plan is planOutcome's; a label names work that will happen.
      const words = thumbWords(paramsMode(params));
      const where = review.target === "" ? "the whole library" : `'${review.target}'`;
      return `${words.action} ${counted(review.members, ...words.member)} in ${where}`;
    }
    case "import-link":
      return "Import from the page";
    case "import-zip":
      return `Import ${fileCount(review.members)} from the zip`;
    case "enrich": {
      const keys = params.keys;
      if (Array.isArray(keys) && keys.length > 0) {
        return `Read ${counted(keys.length, "vendor page", "vendor pages")}`;
      }
      return "Read the source page";
    }
    case "mount-import":
      // The scope is the configured mount, not a library path, so the label
      // names the folder the operator configured rather than a count the plan
      // cannot know - the mount is read, nothing is enumerated first.
      return "Import the mounted folder";
    case "vocabulary-suggest":
      return "Find makers and systems";
    case "vocabulary-rebuild":
      return "Rebuild suggestions";
    case "vocabulary-impact":
      return "Measure vocabulary impact";
    case "curator-measure":
      // The measure pass CAN be scoped, so the label names the scope the plan
      // carries: `""` is the whole library, which is a scope and not a blank.
      return review.target === ""
        ? "Measure the whole library"
        : `Measure '${review.target}'`;
    case "relocate":
      return `Move ${counted(review.moves, "project", "projects")} under ${counted(
        review.placement?.folders.length ?? 0,
        "folder",
        "folders",
      )}`;
    default:
      return `Run ${workflow}`;
  }
}

/**
 * What this plan ENDS in, decided once here so a door cannot answer "no button"
 * and "no reason" at the same time.
 *
 * `creates === 0` is NOT a global nothing signal. Adopt, extract, library-scan,
 * enrich and the thumbnail fill all carry it while having real work to do - the
 * server counts what a workflow creates, and a workflow that creates nothing is
 * not a workflow with nothing to do. Only the two workflows whose CREATE is the
 * work read it that way.
 *
 * A button over `creates === 0` would be a LIE: `project_create_service`
 * answers `already_created` on a dedupe hit and writes nothing, so the run would
 * report success over work it did not do. The honest answer is the reason the
 * plan already carries plus a door to the existing project's own page, which is
 * what can act on it.
 *
 * The panel used to read `review.projects.length` for create-project, but the
 * create-project planners once sent `projects: []` (they send `creates: 0 if
 * existing else 1`), so that read killed the action for EVERY create-project
 * plan and the submit was never reached. The API now emits the one project the
 * create would make in `projects`, so the read is honest - but this function
 * still branches on `creates` first, because a dedupe hit writes nothing and a
 * button over it would be a lie.
 *
 * The default arm is an action on purpose: a new workflow can be badly worded,
 * but it can never be silent.
 */
export function planOutcome(
  workflow: string,
  review: OperationReview,
  params: Record<string, unknown> = {},
): PlanOutcome {
  switch (workflow) {
    case "create-project":
      if (review.creates === 0) {
        return {
          kind: "nothing",
          reason: extractExistingLine(review),
          projectId: review.existing_project_id,
        };
      }
      return { kind: "action", label: createActionLabel(review) };
    case "extract-and-create":
      if (review.creates === 0) {
        return {
          kind: "nothing",
          reason: extractExistingLine(review),
          projectId: review.existing_project_id,
        };
      }
      return { kind: "action", label: extractActionLabel(review) };
    case "split-and-create":
      if (review.projects.length === 0) {
        return {
          kind: "nothing",
          reason: "There is no subfolder here to split into a project.",
          projectId: review.existing_project_id,
        };
      }
      return { kind: "action", label: actionLabel(workflow, review, params) };
    case "adopt":
      if (review.members === 0) {
        return {
          kind: "nothing",
          reason: "Every file in this folder is already in the project.",
          projectId: review.existing_project_id,
        };
      }
      return { kind: "action", label: actionLabel(workflow, review, params) };
    case "regenerate-thumbs":
      // `members` is the rows the run would write NOW, so a zero-member plan is
      // the server saying every thumbnail is already there. The mode decides
      // WHICH zero sentence: the two doors promise two different jobs.
      if (review.members === 0) {
        return {
          kind: "nothing",
          reason: thumbWords(paramsMode(params)).nothing,
          projectId: null,
        };
      }
      return { kind: "action", label: actionLabel(workflow, review, params) };
    case "relocate":
      // Placement's zero is the ticket's own proof: a row already where the
      // engine wants it plans 0 moves and says why in its own words. The reason
      // is the SERVER's - a client that invented one could disagree with the
      // plan it is describing.
      if (review.moves === 0) {
        return { kind: "nothing", reason: placementNothingReason(review), projectId: null };
      }
      return { kind: "action", label: actionLabel(workflow, review, params) };
    case "vocabulary-rebuild": {
      // The server's own decisions are the only count of work: a rebuild that
      // would clear nothing, merge nothing, create nothing and update nothing is
      // a run that changes nothing, and the server says so in its own words.
      // `keep` is deliberately absent here - it is what SURVIVES, so reading it as
      // work would offer a button that changes nothing.
      const rebuild = review.rebuild;
      const changes =
        rebuild === undefined
          ? 0
          : rebuild.clear + rebuild.merge + rebuild.create + rebuild.updated;
      if (changes === 0) {
        return { kind: "nothing", reason: rebuildNothingReason(rebuild), projectId: null };
      }
      return { kind: "action", label: actionLabel(workflow, review, params) };
    }
    default:
      return { kind: "action", label: actionLabel(workflow, review, params) };
  }
}

/**
 * Why a placement plan moves nothing, in the plan's own words.
 *
 * `nothing_reason` is present exactly when there is no work; `sentence` is the
 * fallback so an older API still yields the server's own sentence rather than an
 * empty paragraph. A client never composes this reason.
 */
function placementNothingReason(review: OperationReview): string {
  return review.placement?.nothing_reason ?? review.placement?.sentence ?? "";
}

/** Why a rebuild plan changes nothing, in the plan's own words.
 *
 *  `nothing_reason` is present exactly when the server decided there is no work;
 *  the fallback speaks for a review from an older API, which carries no rebuild
 *  section at all. A client never composes the reason for a rebuild it can see -
 *  it only names the absence of one.
 */
function rebuildNothingReason(rebuild: OperationRebuild | undefined): string {
  return (
    rebuild?.nothing_reason ??
    "Nothing would change: no suggestion would be cleared, merged or added."
  );
}

/**
 * The plan's own counts, in one order, so two workflows never disagree about
 * where a number sits. Zeros are skipped, so a review prints only the facts it
 * actually carries. `creates` is deliberately absent: it counts projects for one
 * workflow and asset rows for another, so a line built from it would mean two
 * things depending on which review it read.
 */
export function reviewFacts(review: OperationReview): string[] {
  const facts: string[] = [];
  if (review.members > 0) facts.push(fileCount(review.members));
  if (review.groups.length > 0) facts.push(counted(review.groups.length, "group", "groups"));
  if (review.moves > 0) facts.push(counted(review.moves, "move", "moves"));
  if (review.projects.length > 0) {
    facts.push(counted(review.projects.length, "project", "projects"));
  }
  if (review.adopts > 0) facts.push(counted(review.adopts, "adopted file", "adopted files"));
  if (review.deletes > 0) facts.push(counted(review.deletes, "deletion", "deletions"));
  const existing = (review.existing_project_name ?? "").trim();
  if (existing) facts.push(`Existing project "${existing}"`);
  return facts;
}

/**
 * The plan's own step summaries in index order. This is the "what will happen"
 * list, and it is what makes the surface uniform for the workflows whose review
 * is thin: a library scan cannot count files at plan time, and enrich names one
 * working set rather than a set of files.
 */
export function planSteps(plan: OperationPlan): string[] {
  return [...plan.steps]
    .sort((left, right) => left.index - right.index)
    .map(step => step.summary);
}

/** Every workflow the ledger carries, so the filter names them all in one
 *  place. `OperationsQueue`'s old private copy omitted `mount-import`, so a
 *  walk the server submitted at boot could not be filtered for. */
export const OPERATION_WORKFLOWS: readonly string[] = [
  "create-project",
  "split-and-create",
  "adopt",
  "extract-and-create",
  "extract",
  "library-scan",
  "import-link",
  "import-zip",
  "enrich",
  "regenerate-thumbs",
  "relocate",
  "mount-import",
  "vocabulary-suggest",
  "curator-measure",
  "vocabulary-impact",
  "vocabulary-rebuild",
];

/** Whether a status is one the runner is still working through: a queued,
 *  running or cancelling row is in flight, and a terminal row is not. */
export function isActiveStatus(status: string): boolean {
  return status === "queued" || status === "running" || status === "cancelling";
}

/** The status as a word. A token this client does not know reads verbatim rather
 *  than being flattened into a neighbour it is not. */
export function statusLabel(status: string): string {
  switch (status) {
    case "queued":
      return "Queued";
    case "running":
      return "Running";
    case "cancelling":
      return "Cancelling";
    case "done":
      return "Done";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return status;
  }
}

/** The tone the status badge wears. Queued and cancelled are neutral because
 *  neither is a claim about work happening; an unknown token is neutral too,
 *  so the word is what carries the state and the colour only repeats it. */
export function statusTone(status: string): BadgeTone {
  switch (status) {
    case "running":
      return "accent";
    case "cancelling":
      return "warning";
    case "done":
      return "success";
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}

/** The tone a step badge wears. A pending step is neutral: it has not started,
 *  and a warning colour would claim a problem where there is only waiting. */
export function stepTone(status: string): BadgeTone {
  switch (status) {
    case "done":
      return "success";
    case "running":
      return "accent";
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}

/** The step's status as a word. `Badge` needs a word, so a step badge is never
 *  colour-only; an unknown token reads verbatim rather than as a neighbour. */
export function stepStatusLabel(status: string): string {
  switch (status) {
    case "pending":
      return "Pending";
    case "running":
      return "Running";
    case "done":
      return "Done";
    case "failed":
      return "Failed";
    case "cancelled":
      return "Cancelled";
    default:
      return status;
  }
}

/** The target as a phrase. The server writes `""` for the whole library, and a
 *  blank cell would leave the operator guessing what scope the run had. */
export function targetLabel(target: string): string {
  return target === "" ? "The whole library" : target;
}

/** The server's timestamps are ISO strings; a row reads them in the operator's
 *  own locale rather than as a machine token. A null reads as the dash, and an
 *  unparsable value is shown verbatim, never as "Invalid Date". */
export function formatTimestamp(value: string | null): string {
  if (value === null) return "\u2013";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

/** How long a row took. An unfinished row measures against `now`, so its took
 *  advances on each poll render rather than freezing at the moment it started;
 *  a row with no parsable start, or a negative span, is the dash. */
export function tookLine(
  started: string | null,
  finished: string | null,
  now: number = Date.now(),
): string {
  if (started === null) return "\u2013";
  const start = new Date(started).getTime();
  if (Number.isNaN(start)) return "\u2013";
  const end = finished === null ? now : new Date(finished).getTime();
  const ms = end - start;
  if (!Number.isFinite(ms) || ms < 0) return "\u2013";
  if (ms < 60_000) return `${(ms / 1000).toFixed(2)} s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/** The progress line under an active row's track: where the runner is, in the
 *  module's own step narration. The current step is the first one (in `index`
 *  order) that is neither done nor cancelled; when every step is terminal the
 *  last one is the outcome. Null when the operation has no steps at all. */
export function progressLine(operation: Operation): string | null {
  if (operation.steps.length === 0) return null;
  const ordered = [...operation.steps].sort((left, right) => left.index - right.index);
  const current =
    ordered.find(step => step.status !== "done" && step.status !== "cancelled") ??
    ordered[ordered.length - 1];
  return `Step ${ordered.indexOf(current) + 1} of ${ordered.length} \u00b7 ${stepLine(current)}`;
}

/** The one-line outcome for a terminal row. Active rows never read this: the
 *  table paints their progress track instead. A failed row keeps the server's
 *  own error verbatim, and a status this client cannot narrate is the dash. */
export function resultLine(row: QueueRow): string {
  switch (row.status) {
    case "done":
      return doneLine(row.workflow, row.operation, null);
    case "failed":
      return typeof row.operation.error === "string" && row.operation.error !== ""
        ? row.operation.error
        : "The operation failed.";
    case "cancelled":
      return "This operation was cancelled.";
    default:
      return "\u2013";
  }
}

/** The acknowledgement fact as ONE line, or `""` when the row carries none: a
 *  row nobody has acknowledged says nothing at all, rather than a dash that
 *  would read as a missing value. The time is the server's own stamp, formatted
 *  like every other timestamp here.
 *
 *  The actor is nullable on purpose - an auth-disabled session has no username
 *  to write - so the "by" clause is dropped rather than printed as `by null`: the
 *  operator learns WHEN the failure was seen either way. */
export function acknowledgedLine(row: QueueRow): string {
  if (row.acknowledgedAt === null) return "";
  const when = formatTimestamp(row.acknowledgedAt);
  const by = row.acknowledgedBy;
  if (by === null || by === "") return `Acknowledged ${when}`;
  return `Acknowledged ${when} by ${by}`;
}

/** The one action a row offers. A write is contribute, so a viewer sees the
 *  word (superseded/undone) or nothing - never a button that can only be
 *  refused. An active row offers Cancel; a finished one offers Undo only while
 *  the server still says it is available. */
export type RowAction = "undo" | "cancel" | "superseded" | "undone" | null;

export function rowAction(row: QueueRow, canContribute: boolean): RowAction {
  if (row.active) return canContribute ? "cancel" : null;
  if (row.workflow === "vocabulary-suggest") return null;
  if (row.undoState === "available") return canContribute ? "undo" : null;
  if (row.undoState === "superseded") return "superseded";
  if (row.undoState === "undone") return "undone";
  return null;
}

/** Whether the row offers Acknowledge at all: only a finished FAILED row nobody
 *  has acknowledged yet, and only for a contributor - acknowledging is a
 *  contribute write, so a viewer is offered no control here either. This is the
 *  one predicate the row's checkbox, the Acknowledge button and the queue's
 *  "Select all shown" all read, so the three cannot disagree about which rows
 *  the bulk write would touch. */
export function canAcknowledge(row: QueueRow, canContribute: boolean): boolean {
  return canContribute && row.status === "failed" && !row.acknowledged;
}

/** What the table holds, in the screens' one unit word. The route returns no
 *  total, so this never says "of 3"; it also never says "running", because
 *  that count would disagree with the in-flight pills for queued work. `rows`
 *  is the table's own window, and `hasMore` marks it as a partial read. */
export function queueSummary(rows: QueueRow[], hasMore: boolean): string {
  if (rows.length === 0) return "";
  const inFlight = rows.filter(row => isActiveStatus(row.status)).length;
  const failed = rows.filter(row => row.status === "failed").length;
  return `${rows.length} shown${hasMore ? " (so far)" : ""} \u00b7 ${inFlight} in flight \u00b7 ${failed} failed`;
}

/** The empty page's sentence: a filtered queue that matched nothing is a
 *  different fact from a ledger with no rows at all. */
export function emptyQueueLine(filtered: boolean): string {
  return filtered ? "No operations match these filters." : "No operations yet.";
}

/** The placement action's name. ONE constant: the toolbar chip and the dialog
 *  title are the same action and must agree by construction. This is the
 *  dialog title, so it carries no ellipsis - nothing follows it but the plan. */
export const PLACEMENT_ACTION_LABEL = "Move projects under their makers";
/** The chip/trigger form: the same label plus the ellipsis that promises a
 *  dialog. Derived, never hand-typed, so the two cannot drift. */
export const PLACEMENT_ACTION_OPEN_LABEL = `${PLACEMENT_ACTION_LABEL}…`;
/** The per-project form. Near-identical on purpose: one project, its maker. */
export const PLACEMENT_PROJECT_ACTION_LABEL = "Move this project under its maker…";

/** The workflow as a sentence. An unknown workflow reads verbatim: the client
 *  invents no word for a workflow it does not know, and never hides the key. A
 *  workflow with two modes is named by the mode it was asked about; no mode (or
 *  an unknown one) reads as the server's own default. */
export function workflowLabel(workflow: string, mode?: string): string {
  switch (workflow) {
    case "create-project":
      return "Create a project";
    case "split-and-create":
      return "Split into projects";
    case "adopt":
      return "Adopt grown files";
    case "extract-and-create":
      return "Extract and create";
    case "extract":
      return "Extract an archive";
    case "library-scan":
      return "Library scan";
    case "regenerate-thumbs":
      return thumbWords(mode).label;
    case "relocate":
      return "Move under makers";
    case "import-link":
      return "Import a link";
    case "import-zip":
      return "Import a zip";
    case "enrich":
      return "Enrich from the source page";
    case "mount-import":
      return "Mounted import";
    case "vocabulary-suggest":
      return "Find makers and systems";
    case "vocabulary-rebuild":
      return "Rebuild suggestions";
    case "vocabulary-impact":
      return "Measure vocabulary impact";
    case "curator-measure":
      return "Measure the library";
    default:
      return workflow;
  }
}

/** The chip's short present-participle for a running workflow ("Extracting").
 *  An unknown workflow falls back to `workflowLabel`, so the chip is never
 *  blank - it names the run even when this client has no short verb for it. */
export function workChipVerb(workflow: string, mode?: string): string {
  switch (workflow) {
    case "extract":
    case "extract-and-create":
      return "Extracting";
    case "library-scan":
      return "Scanning";
    case "regenerate-thumbs":
      return "Rendering thumbnails";
    case "create-project":
      return "Creating a project";
    case "split-and-create":
      return "Splitting into projects";
    case "adopt":
      return "Adopting grown files";
    case "import-link":
    case "import-zip":
    case "mount-import":
      return "Importing";
    case "enrich":
      return "Enriching";
    case "relocate":
      return "Moving under makers";
    case "vocabulary-suggest":
      return "Finding makers and systems";
    case "vocabulary-rebuild":
      return "Rebuilding suggestions";
    case "vocabulary-impact":
      return "Measuring vocabulary impact";
    case "curator-measure":
      return "Measuring the library";
    default:
      return workflowLabel(workflow, mode);
  }
}

/** The work chip's whole label: "No work running" | "Extracting \u00b7 2 of 4" |
 *  "1 failed". A failed run outranks whatever else is moving, because a failed
 *  row is the news; a single failure still reads `failed`, never `failures`.
 *  The fraction earns its place only past one step: a fraction of one is not a
 *  fraction, and a status line the reader has to decode is worse than no number.
 *  One step is the verb alone, whatever that step's own status says. */
export function workChipText(operation: Operation | null, failedCount: number): string {
  if (failedCount > 0) return `${failedCount} failed`;
  if (operation === null) return "No work running";
  const verb = workChipVerb(operation.workflow);
  if (operation.steps.length <= 1) return verb;
  const done = operation.steps.filter(step => step.status === "done").length;
  return `${verb} \u00b7 ${done} of ${operation.steps.length}`;
}

/** The chip's tone word, which maps to its class: "idle" | "running" | "failed".
 *  Failed wins over running, for the same reason it wins in `workChipText`. */
export function workChipTone(
  operation: Operation | null,
  failedCount: number,
): "idle" | "running" | "failed" {
  if (failedCount > 0) return "failed";
  if (operation !== null) return "running";
  return "idle";
}

/** The noun a workflow's status sentence is built around. Unknown workflows fall
 *  back to their own key, so the sentence still names what is running. */
function operationNoun(workflow: string, mode?: string): string {
  switch (workflow) {
    case "create-project":
      return "create";
    case "split-and-create":
      return "split";
    case "adopt":
      return "adopt";
    case "extract-and-create":
      return "extraction";
    case "extract":
      return "extraction";
    case "library-scan":
      return "scan";
    case "regenerate-thumbs":
      return thumbWords(mode).noun;
    case "import-link":
      return "import";
    case "import-zip":
      return "import";
    case "enrich":
      return "enrichment";
    case "relocate":
      return "move";
    case "mount-import":
      return "import";
    case "vocabulary-suggest":
      return "suggestion run";
    case "vocabulary-rebuild":
      return "suggestion rebuild";
    case "vocabulary-impact":
      return "impact refresh";
    case "curator-measure":
      return "measure pass";
    default:
      return workflow;
  }
}

/** The progress dialog's line about where the runner is, for the statuses that
 *  are not an outcome. Per workflow, so "The split is queued." names the split
 *  rather than borrowing another door's noun. */
export function stateLine(workflow: string, status: string, mode?: string): string {
  const noun = operationNoun(workflow, mode);
  switch (status) {
    case "queued":
      return `The ${noun} is queued.`;
    case "running":
      return `The ${noun} is running.`;
    case "cancelling":
      return `The ${noun} is being cancelled.`;
    default:
      return `The ${noun} is ${status}.`;
  }
}

/** One finished operation's outcome line. Tolerates `plan === null`, which is
 *  what a resumed row has: a finished split can legitimately refuse a re-plan,
 *  and refusing to narrate it would defeat the resume. Every missing number
 *  falls back to the operation's own step result and then to a sentence that
 *  names no number, so a done line never throws and never lies. */
export function doneLine(
  workflow: string,
  operation: Operation,
  plan: OperationPlan | null,
  mode?: string,
): string {
  switch (workflow) {
    case "split-and-create": {
      if (plan !== null) {
        return `Done: ${counted(plan.review.projects.length, "project", "projects")}`;
      }
      const created = operation.steps.filter(
        step => step.op === "create-project" && step.result?.created === true,
      ).length;
      return `Done: ${counted(created, "project", "projects")}`;
    }
    case "adopt": {
      if (plan !== null) return `Done: ${fileCount(plan.review.members)} added`;
      const adopt = operation.steps.find(step => step.op === "adopt");
      const members = adopt?.result?.members;
      if (typeof members === "number") return `Done: ${fileCount(members)} added`;
      return "Done: the files were added.";
    }
    case "extract": {
      const result = extractResult(operation);
      if (result === null) return "The extraction finished without a report.";
      if (result.already_present) return "Already extracted - nothing to do.";
      if (result.files === 0) {
        return "Nothing was written - the archive held no extractable files.";
      }
      return `Extracted ${fileCount(result.files)}. The files are registered.`;
    }
    case "extract-and-create":
      if (plan !== null) return extractDoneLine(operation, plan);
      return "Done: the extraction finished.";
    case "create-project": {
      const create = operation.steps.find(step => step.op === "create-project");
      const status = create?.result?.status;
      const resultName = create?.result?.name;
      const plannedName = plan?.review.projects[0]?.name ?? "";
      const name = typeof resultName === "string" && resultName ? resultName : plannedName;
      if (name) {
        if (status === "already_created") {
          return `Done: project '${name}' already existed - nothing new was created`;
        }
        return `Done: project '${name}' created`;
      }
      if (status === "already_created") {
        return "Done: the project already existed - nothing new was created";
      }
      return "Done: the project was created";
    }
    case "library-scan": {
      // The scan's own report is the census the mockup prints: how many files
      // were new, already known, gone, and ignored. The runner's step op is
      // `scan` (the workflow's name is `library-scan`); the workflow-named
      // spelling is tolerated so a hand-built row still narrates. A step from a
      // build that reported no counters keeps the historic sentence rather than
      // printing four zeroes it did not measure.
      const report =
        stepResult(operation, "scan") ?? stepResult(operation, "library-scan");
      if (report === null) return "Done: the scan finished.";
      return `${stepCount(report, "registered")} new \u00b7 ${stepCount(
        report,
        "known",
      )} known \u00b7 ${stepCount(report, "missing")} missing \u00b7 ${stepCount(
        report,
        "ignored",
      )} ignored`;
    }
    case "regenerate-thumbs": {
      const report = stepResult(operation, "regenerate-thumbs");
      // The server's own report outranks the door's guess: a resumed row narrates
      // from the row, and the door's mode only speaks for a run that has not
      // reported yet.
      const step = operation.steps.find(candidate => candidate.op === "regenerate-thumbs");
      const words = thumbWords(stepResultMode(step) ?? mode);
      if (report === null) return `Done: the ${words.noun} finished without a report.`;
      const regenerated = stepCount(report, "regenerated");
      const deferred = stepCount(report, "deferred");
      const byKind = (report.by_kind ?? {}) as Record<string, unknown>;
      // A row that is still missing a preview because the encoder refused it, or
      // because its bytes are gone, is part of the outcome and not a footnote:
      // `mount-import` states its failed rows the same way.
      const unwritten = thumbsUnwrittenClause(report);
      if (regenerated === 0) {
        // A deferred preview is rendered by the browser in either mode, so the
        // zero case's suffix is the one sentence both modes share.
        const tail =
          deferred === 0
            ? "."
            : `; ${counted(deferred, "model preview is", "model previews are")} rendered by the browser.`;
        // `${words.nothingDone}` claims no row wanted a thumbnail. A row that failed
        // DID want one and still has none, so the clause replaces that claim rather
        // than sitting beside a contradiction - the same reason `mount-import` gates
        // its own zero case on `failed === 0`.
        if (unwritten !== "") return `Done: ${unwritten}${tail}`;
        return `Done: ${words.nothingDone}${tail}`;
      }
      // A resumed row from a build that reported no breakdown reads `–`, never an
      // invented zero: the breakdown is the server's own census.
      const head = `${words.doneHead} ${counted(regenerated, ...words.member)} (${countOrDash(
        byKind,
        "image",
      )} image, ${countOrDash(byKind, "model_3mf")} embedded 3MF)`;
      if (unwritten === "") return `Done: ${head}${words.deferredTail(deferred)}`;
      return `Done: ${head}; ${unwritten}${words.deferredTail(deferred)}`;
    }
    case "mount-import": {
      const report = stepResult(operation, "mount-import");
      if (report === null) return "Done: the import finished without a report.";
      // A skipped import never looked at the mount, so its reason IS the outcome
      // and printing counters beside it would claim an import that did not
      // happen.
      if (report.outcome === "skipped") {
        const why = stepText(report, "reason");
        if (why) return `Done: the import skipped the mounted folder - ${why}`;
        return "Done: the import skipped the mounted folder.";
      }
      const registered = stepCount(report, "registered");
      const failed = stepCount(report, "failed");
      if (registered === 0 && failed === 0) {
        return "Done: the import found nothing to register in the mounted folder.";
      }
      if (failed > 0) {
        return `Done: registered ${fileCount(registered)}, ${counted(
          failed,
          "file",
          "files",
        )} could not be read.`;
      }
      return `Done: registered ${fileCount(registered)} from the mounted folder.`;
    }
    case "vocabulary-suggest": {
      // `suggested` is the step's own key - the count of rows the run ADDED - and
      // it is the field `vocabulary_service.suggest` returns. A run that added
      // nothing reports `0`, which is a report and reads as one: "0 new
      // suggestions" is the answer to "did anything turn up", and the fallback
      // sentence is reserved for a step that reported nothing at all.
      const report = stepResult(operation, "vocabulary-suggest");
      const added = report?.suggested;
      if (typeof added === "number" && Number.isFinite(added)) {
        return `${added} new suggestions`;
      }
      return "Done: the suggestion run finished without a report.";
    }
    case "import-link":
    case "import-zip": {
      // What was stored, from the step's own report. The plan only says what was
      // asked for, and an import can store fewer files than that.
      const report = stepResult(operation, "fetch-zip") ?? stepResult(operation, "attach-project");
      if (report?.gated === true) {
        return "The site did not hand over the files. The project holds only its details.";
      }
      if (report !== null && Array.isArray(report.assets)) {
        const refused = Array.isArray(report.failed) ? report.failed.length : 0;
        const tail = refused > 0 ? `, ${refused} refused` : "";
        return `Done: imported ${fileCount(report.assets.length)}${tail}.`;
      }
      if (plan !== null && plan.review.members > 0) {
        return `Done: imported ${fileCount(plan.review.members)}.`;
      }
      return "Done: the import finished.";
    }
    case "enrich":
      return "Done: the source page was read.";
    case "vocabulary-rebuild": {
      // The step's own report is the run's answer: `vocabulary_service.rebuild`
      // returns `{clear, merge, create, updated, keep, ..., batch, revision}`,
      // flattened from `_plan_rebuild`'s counts. `clear` and `keep` are the two
      // facts the operator asked for; `create` is only worth a clause when there
      // is one, because a rebuild usually adds nothing.
      const report = stepResult(operation, "vocabulary-rebuild");
      if (report === null) return "Done: the rebuild finished without a report.";
      const clear = stepCount(report, "clear");
      const keep = stepCount(report, "keep");
      const created = stepCount(report, "create");
      const added =
        created > 0 ? `, added ${counted(created, "suggestion", "suggestions")}` : "";
      return `Done: cleared ${counted(clear, "suggestion", "suggestions")}, kept ${keep}${added}.`;
    }
    default:
      return "Done.";
  }
}

/** The news an undo answers with, per workflow. Every number is the server's own
 *  answer, and each workflow reads only the keys its own restore writes - a leg
 *  that says nothing stays null rather than becoming a fabricated zero. */
export function undoLine(workflow: string, answer: OperationUndo): string {
  switch (workflow) {
    case "extract":
    case "extract-and-create":
      return extractUndoLine(answer);
    case "adopt":
      if (answer.undone === false) return "Nothing was undone.";
      return `Undone: ${counted(answer.members_removed ?? 0, "file", "files")} removed.`;
    case "split-and-create": {
      if (!answer.undone) return "Nothing was undone.";
      const moves = answer.moves ?? 0;
      const projects = (answer.projects_removed ?? []).length;
      return `Undone: ${counted(moves, "move", "moves")} folded back, ${counted(
        projects,
        "project",
        "projects",
      )} removed.`;
    }
    case "create-project": {
      if (!answer.undone) return "Nothing was undone.";
      const name = answer.project_name;
      if (name) return `Undone: project '${name}' removed.`;
      return "Undone: the project was removed.";
    }
    case "import-link":
    case "import-zip":
      if (!answer.undone) return "Nothing was undone.";
      return `Undone: ${counted(answer.assets_removed ?? 0, "asset", "assets")} removed.`;
    case "library-scan":
    case "regenerate-thumbs":
    case "vocabulary-suggest":
      // These runs write derived data nobody wants an undo to delete, so the
      // server never advertises one and the answer is always the same.
      return "Nothing was undone.";
    case "vocabulary-rebuild": {
      // The rebuild IS undoable and every number is the server's own answer: a
      // batch restored every row it captured, and a row it could not restore
      // names the reason it could not (a name another row has taken since).
      if (!answer.undone) return "Nothing was undone.";
      const restored = answer.restored ?? 0;
      const skipped = (answer.skipped ?? []).length;
      let line = `Undone: ${counted(restored, "row", "rows")} restored.`;
      if (skipped > 0) line += ` ${counted(skipped, "row", "rows")} could not be restored.`;
      return line;
    }
    default:
      return answer.undone ? "Undone." : "Nothing was undone.";
  }
}

/** One row of the operations queue, said in the one vocabulary. `resumable` is
 *  true for an in-flight row the queue may offer to resume: an operation that
 *  already ended is never resumable.
 *
 *  `acknowledged` and the two stamps beneath it are the server's record of an
 *  operator having seen a failure. They are read off the row rather than derived
 *  from a status, so an older API's row (which sends neither key) reads as not
 *  acknowledged, and the failure still reaches the chip. */
export type QueueRow = {
  id: string;
  workflow: string;
  workflowLabel: string;
  target: string;
  submitter: string;
  status: string;
  statusLabel: string;
  created: string;
  started: string | null;
  finished: string | null;
  undoState: string;
  active: boolean;
  resumable: boolean;
  acknowledged: boolean;
  acknowledgedAt: string | null;
  acknowledgedBy: string | null;
  /** The row itself, so an expanded row can narrate its own steps. */
  operation: Operation;
};

/** The queue's view models, in the server's order (newest first). The order is
 *  preserved rather than re-sorted: the server already answered the order the
 *  ledger stores. */
export function queueRows(operations: Operation[]): QueueRow[] {
  return operations.map(operation => {
    const active = isActiveStatus(operation.status);
    return {
      id: operation.id,
      workflow: operation.workflow,
      workflowLabel: workflowLabel(operation.workflow),
      target: operation.target,
      submitter: operation.submitted_by,
      status: operation.status,
      statusLabel: statusLabel(operation.status),
      created: operation.created_at,
      started: operation.started_at,
      finished: operation.finished_at,
      undoState: operation.undo_state,
      active,
      resumable: active && operation.undo_state !== "undone",
      acknowledged: (operation.acknowledged_at ?? null) !== null,
      acknowledgedAt: operation.acknowledged_at ?? null,
      acknowledgedBy: operation.acknowledged_by ?? null,
      operation,
    };
  });
}

/** The newest in-flight operation for one workflow and target, or null.
 *
 *  The lookup is what makes "an operation is already in flight for this target"
 *  one server read rather than a client guess. A terminal row is NEVER returned:
 *  resuming a finished operation would offer a confirm over work already done.
 *  The newest row wins (created_at descending, then id descending), and the list
 *  is sorted defensively rather than trusting the caller's order. */
export function inFlightFor(
  operations: Operation[],
  workflow: string,
  target: string,
): Operation | null {
  const matches = operations
    .filter(
      operation =>
        operation.workflow === workflow &&
        operation.target === target &&
        isActiveStatus(operation.status),
    )
    .sort((left, right) => {
      if (left.created_at !== right.created_at) {
        return left.created_at < right.created_at ? 1 : -1;
      }
      if (left.id === right.id) return 0;
      return left.id < right.id ? 1 : -1;
    });
  return matches[0] ?? null;
}
