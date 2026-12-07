// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within, type RenderResult } from "@testing-library/react";

// The cover's derived half renders a snapshot. Hoisted so the props can be
// asserted (a null renderer would prove nothing), and lazy-resolved the same way
// `ui/asset-grid/preview.test.tsx` does it. `generateModelSnapshot` is part of
// the factory because `bundleCovers` imports it for its default renderer: a
// missing key would make the fire-and-forget create path throw.
const modelSnapshotProps = vi.hoisted(() => [] as Array<Record<string, unknown>>);

vi.mock("../ModelViewer", () => ({
  ModelSnapshot: (props: Record<string, unknown>) => {
    modelSnapshotProps.push(props);
    // A marker, not `null`: the props alone cannot tell the row cell from the
    // detail fact (they are identical), so the two sites are only countable if
    // each one leaves something in the DOM to find.
    return <span data-model-snapshot="" />;
  },
  generateModelSnapshot: vi.fn(),
}));

// The split door and the guided panel import their domain modules directly, so
// their calls are mocked there rather than on the barrel. The originals are
// spread back so the suite's other imports keep working.
const bundleApi = vi.hoisted(() => ({
  enrichBundles: vi.fn(),
}));
vi.mock("../../lib/api/bundles", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/bundles")>()),
  enrichBundles: bundleApi.enrichBundles,
}));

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

import type { ArchiveExtractResult } from "../../lib/api/imports";
import type { LibraryScanStatus } from "../../lib/api/settings";
import {
  ENRICH_MAX_KEYS,
  type BundleDetectItem,
  type BundleDuplicateGroup,
  type BundleMatch,
  type BundleReport,
} from "../../lib/api/bundles";
import {
  getOperation,
  listOperations,
  planOperation,
  submitOperation,
  undoOperation,
  type Operation,
  type OperationPlan,
  type OperationReview,
  type OperationStep,
  type OperationUndo,
} from "../../lib/api/operations";
import type { SettleOutcome } from "../../lib/scanSettle";
import { UnauthorizedError } from "../../lib/api/http";
import { getToasts, resetToasts } from "../../lib/toast";
import BundleReviewView from "./BundleReviewView";
import {
  EXTRACT_AND_CREATE_ROW_TITLE,
  NO_PAYLOAD_DOOR_REASON,
  NO_SOURCE_PAGE_REASON,
  SHAPE_LABELS,
  SHAPE_MANUAL,
  bulkEnrichTitle,
  createdProjectLine,
  isArchiveOnly,
  needsDecision,
} from "./bundleRows";
import type { BundleDetectState } from "./useBundleDetect";
import type { LibraryScanState } from "./useLibraryScan";

const planOperationMock = vi.mocked(planOperation);
const submitOperationMock = vi.mocked(submitOperation);
const undoOperationMock = vi.mocked(undoOperation);
const getOperationMock = vi.mocked(getOperation);
const listOperationsMock = vi.mocked(listOperations);

const EXTRACT_RESULT: ArchiveExtractResult = {
  path: "import/Moai.zip",
  destination: "import/Moai",
  files: 2,
  bytes: 2560,
  already_present: false,
  // The `extract` step runs with the walk off: its `register` step writes the
  // asset rows in-process, so no scan is started by an extraction any more.
  scan_started: false,
};

/** The matches every fixture serves, from the one helper that knows the wire's
 *  order: the shape the row was detected as first (the recommendation), `manual`
 *  last. A row with groups is offered as `compound`, because that is the shape
 *  its groups belong to. No fixture spells a `matches` list out, so a test that
 *  wants a different set is visibly overriding rather than mutating a copy. */
function servedMatches(row: BundleDetectItem): BundleMatch[] {
  const recommended = row.groups && row.groups.length > 0 ? "compound" : row.metadata_shape;
  const counts = {
    model_count: row.model_count,
    image_count: row.image_count,
    text_count: row.text_count,
    other_count: row.other_count,
  };
  return [
    {
      shape: recommended,
      rule: row.detector,
      confidence: row.confidence,
      ...counts,
      ...(row.groups ? { groups: row.groups } : {}),
      note: null,
    },
    { shape: "manual", rule: "manual", confidence: row.confidence, ...counts, note: null },
  ];
}

function makeBundle(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  const row: BundleDetectItem = {
    key: "Moai",
    rel_path: "Moai",
    title: "Moai statue",
    name_suggestion: "Moai statue",
    creator: "sculpteo",
    licence: "CC BY",
    licence_url: "https://creativecommons.org/licenses/by/4.0/",
    source_url: "https://www.thingiverse.com/thing:2493386",
    detector: "thingiverse-readme",
    confidence: "high",
    metadata_shape: "root-docs",
    description_excerpt: "A Moai statue.",
    model_count: 3,
    image_count: 5,
    text_count: 2,
    other_count: 0,
    cover: {
      asset_id: "asset-1",
      rel_path: "images/hero.jpg",
      reason: "largest-image",
      url: "/file/asset-1/hero.jpg",
      thumb_url: "/thumb/asset-1.jpg?v=1",
    },
    assets_total: 8,
    status: "ready",
    blocked_reason: null,
    archive: null,
    existing_project_id: null,
    existing_project_name: null,
    dismissed: false,
    ...overrides,
  };
  // Built AFTER the overrides merged, so the matches speak about the fields the
  // fixture ended up with. A test that needs no `matches` at all deletes it, the
  // way the payload-shape witnesses delete `assets_total`.
  return { ...row, matches: overrides.matches ?? servedMatches(row) };
}

/** A row the detail pane offers its one-step create on: high confidence, ready,
 *  and a shape the server's AUTO run accepts. Only such a row renders
 *  `Create project`; every other live row is a guided review. A row with groups
 *  still recommends `compound` (that is where `exclude_groups` is built), so the
 *  AUTO fixture is about the BAND and the door, not the chosen shape. */
function autoRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return makeBundle({ ...overrides, metadata_shape: "one-project" });
}

const moai = makeBundle();
const cableClip = makeBundle({
  key: "Cable_clip",
  rel_path: "Cable_clip",
  title: "Cable clip",
  name_suggestion: "Cable clip",
  creator: null,
  licence: null,
  licence_url: null,
  source_url: null,
  detector: "generic-bundle",
  confidence: "low",
  metadata_shape: "generic",
  description_excerpt: null,
  model_count: 1,
  image_count: 1,
  text_count: 1,
  other_count: 0,
  cover: {
    asset_id: null,
    rel_path: "preview.png",
    reason: "largest-image-unregistered",
    url: null,
    thumb_url: null,
  },
  assets_total: 0,
});
const legacyVase = makeBundle({
  key: "Legacy_vase",
  rel_path: "Legacy_vase",
  title: "Legacy vase",
  name_suggestion: "Legacy vase",
  creator: null,
  licence: null,
  licence_url: null,
  source_url: null,
  detector: "thingiverse-sibling-docs",
  metadata_shape: "sibling-docs",
  description_excerpt: null,
  model_count: 1,
  image_count: 2,
  text_count: 0,
  cover: {
    asset_id: "asset-3",
    rel_path: "images/vase.jpg",
    reason: "largest-image",
    url: "/file/asset-3/vase.jpg",
    thumb_url: "/thumb/asset-3.jpg?v=2",
  },
  assets_total: 3,
  status: "blocked",
  blocked_reason: "unresolved_directory",
});
/** A zip-only bundle: the row IS the archive, so the wire sends `archive: null`
 *  and its own path ends `.zip`. The nested path is a shape the zip-only pass can
 *  emit - an archive in `import/` whose extracted twin is not beside it - and the
 *  parent split from the ready `Moai` row is what makes it a row of its own: a
 *  zip a directory was paired with is consumed as that directory's twin. */
const moaiZip = makeBundle({
  key: "import/Moai.zip",
  rel_path: "import/Moai.zip",
  title: "Moai zip",
  name_suggestion: "Moai zip",
  creator: null,
  licence: null,
  licence_url: null,
  source_url: null,
  detector: "generic-bundle",
  confidence: "low",
  metadata_shape: "generic",
  description_excerpt: null,
  model_count: 0,
  image_count: 0,
  text_count: 0,
  other_count: 1,
  cover: {
    asset_id: null,
    rel_path: null,
    reason: "largest-image-unregistered",
    url: null,
    thumb_url: null,
  },
  assets_total: 1,
  status: "blocked",
  blocked_reason: "archive_only",
  archive: null,
});

/** Two zip-only rows, the same shape, so a row change swaps `path` and `label`
 *  without changing which children render: the extract action stays the same
 *  instance unless something keys it. */
const ALPHA_KEY = "Alpha.zip";
const BETA_KEY = "Beta.zip";
const alphaZip = makeBundle({
  key: ALPHA_KEY,
  rel_path: ALPHA_KEY,
  title: "Alpha",
  name_suggestion: "Alpha",
  creator: null,
  licence: null,
  licence_url: null,
  source_url: null,
  detector: "generic-bundle",
  confidence: "low",
  metadata_shape: "generic",
  description_excerpt: null,
  model_count: 0,
  image_count: 0,
  text_count: 0,
  other_count: 1,
  cover: {
    asset_id: null,
    rel_path: null,
    reason: "largest-image-unregistered",
    url: null,
    thumb_url: null,
  },
  assets_total: 1,
  status: "blocked",
  blocked_reason: "archive_only",
  archive: null,
});
const betaZip = makeBundle({
  key: BETA_KEY,
  rel_path: BETA_KEY,
  title: "Beta",
  name_suggestion: "Beta",
  creator: null,
  licence: null,
  licence_url: null,
  source_url: null,
  detector: "generic-bundle",
  confidence: "low",
  metadata_shape: "generic",
  description_excerpt: null,
  model_count: 0,
  image_count: 0,
  text_count: 0,
  other_count: 1,
  cover: {
    asset_id: null,
    rel_path: null,
    reason: "largest-image-unregistered",
    url: null,
    thumb_url: null,
  },
  assets_total: 1,
  status: "blocked",
  blocked_reason: "archive_only",
  archive: null,
});
/** A third archive of the identical shape, so the many-archive notice can name
 *  more than two verdicts - and so the three verdicts it names (created,
 *  partial, already-created) are one render's worth of the same door. */

/** A medium row: the folder name carried a Thingiverse id, so the source URL is
 *  derived from it and no creator or licence is known. */
const mediumDragon = makeBundle({
  key: "Dragon_5390184",
  rel_path: "Dragon_5390184",
  title: "Articulated ice dragon",
  name_suggestion: "Articulated ice dragon",
  creator: null,
  licence: null,
  licence_url: null,
  source_url: "https://www.thingiverse.com/thing:5390184",
  detector: "thingiverse-id-name",
  confidence: "medium",
  metadata_shape: "id-name",
  description_excerpt: null,
  model_count: 1,
  image_count: 0,
  text_count: 0,
  other_count: 0,
  cover: {
    asset_id: null,
    rel_path: "dragon.stl",
    reason: "largest-image-unregistered",
    url: null,
    thumb_url: null,
  },
  assets_total: 0,
});

/** A compound row: one product in several parts, one of them somebody else's
 *  thing. `separable` is the service's answer to "was this a directory of its
 *  own before the compound rule absorbed it?", and only a separable group may be
 *  excluded - the server refuses the rest. */
const compound = makeBundle({
  key: "StageTop",
  rel_path: "StageTop",
  title: "StageTop Wave One",
  name_suggestion: "StageTop Wave One",
  confidence: "low",
  groups: [
    {
      name: "StageTop Wave One - Personal Use",
      model_count: 45,
      foreign: false,
      separable: true,
    },
    { name: "Gearbox", model_count: 3, foreign: true, separable: true },
  ],
});

/** The same shape with no foreign part, so nothing here may be excluded. */
const compoundOwn = makeBundle({
  key: "Vase",
  rel_path: "Vase",
  title: "Vase",
  name_suggestion: "Vase",
  groups: [
    { name: "Body", model_count: 2, foreign: false, separable: true },
    { name: "Lid", model_count: 1, foreign: false, separable: true },
  ],
});

/** A foreign group the server would NOT accept an exclusion for: it was never a
 *  row of its own, so the checkbox must not exist at all. */
const compoundNotSeparable = makeBundle({
  key: "Borrowed",
  rel_path: "Borrowed",
  title: "Borrowed",
  name_suggestion: "Borrowed",
  groups: [{ name: "Gearbox", model_count: 3, foreign: true, separable: false }],
});

/** A row whose served readings disagree about cardinality: the recommendation
 *  imports the whole folder as one project, and the proposal engine's dissenting
 *  readings (`split-top-folders` / `split-model-folders`) are offered VISIBLY but
 *  with `creatable: false`, because the server refuses them with `needs-arrange`
 *  and writes nothing. Their `note` is the server's own reason, copied verbatim:
 *  the client invents no copy for a refusal it did not decide. */
const SPLIT_NOTE =
  "needs arranging first: one project per top folder; fragments a single product if it was one";
const splitTopFolders = makeBundle({
  key: "Multi",
  rel_path: "Multi",
  title: "Multi folder",
  name_suggestion: "Multi folder",
  creator: null,
  licence: null,
  licence_url: null,
  source_url: null,
  detector: "generic-bundle",
  confidence: "low",
  metadata_shape: "generic",
  description_excerpt: null,
  matches: [
    {
      shape: "generic",
      rule: "generic-bundle",
      confidence: "low",
      model_count: 3,
      image_count: 0,
      text_count: 0,
      other_count: 0,
      note: null,
    },
    {
      shape: "split-top-folders",
      rule: "engine:split-top-folders",
      confidence: "low",
      model_count: 3,
      image_count: 0,
      text_count: 0,
      other_count: 0,
      note: SPLIT_NOTE,
      creatable: false,
    },
    {
      shape: SHAPE_MANUAL,
      rule: "manual",
      confidence: "low",
      model_count: 3,
      image_count: 0,
      text_count: 0,
      other_count: 0,
      note: null,
    },
  ],
});

/** The compound row the pane's `Create project` body is reachable on. Only an
 *  AUTO row renders that door now, and AUTO is decided by the BAND and the
 *  detector's shape - not the chosen reading - so the fixture is high/one-project
 *  while the served recommendation stays `compound` (from its groups), which is
 *  where `exclude_groups` is built. The exclusion wiring is what these tests
 *  cover; the guided panel does not carry it. */
const autoCompound = autoRow({ ...compound, confidence: "high" });

/** The same repin for the chooser rows: a `generic`/low folder is a guided
 *  review now, so the tests about a chosen reading refusing the create door need
 *  the AUTO band that door renders on. The served readings are untouched. */
const autoSplitTopFolders = autoRow({ ...splitTopFolders, confidence: "high" });

function makeReport(
  bundles: BundleDetectItem[],
  overrides: Partial<BundleReport> = {},
): BundleReport {
  const ready = bundles.filter(row => row.status === "ready").length;
  return {
    root: "",
    truncated: false,
    counts: {
      total: bundles.length,
      // The wire always carries the pair now: this fixture has every row on it,
      // so nothing is withheld unless a test overrides the numbers.
      offered: bundles.length,
      withheld: 0,
      high: bundles.filter(row => row.confidence === "high").length,
      medium: bundles.filter(row => row.confidence === "medium").length,
      low: bundles.filter(row => row.confidence === "low").length,
      ready,
      blocked: bundles.length - ready,
      dismissed: bundles.filter(row => row.dismissed).length,
      already_created: bundles.filter(row => row.existing_project_id).length,
    },
    bundles,
    stale_dismissals: [],
    ...overrides,
  };
}

const DUPLICATE_GROUPS: BundleDuplicateGroup[] = [
  { sha256: "a".repeat(64), size: 2048, paths: ["Moai.zip", "Moai (1).zip"], reclaimable_bytes: 2048 },
  { sha256: "b".repeat(64), size: 1024, paths: ["Ender3.zip", "Ender3 (1).zip"], reclaimable_bytes: 1024 },
];

// Deliberately disagrees with duplicates_total_bytes (3072): a copy built from
// the group fields would not equal this, so only a verbatim copy can pass.
const DUPLICATES_TEXT = [
  "# duplicate archives: 2 group(s), 5120 bytes reclaimable",
  `# sha256 ${"a".repeat(64)} size 2048 reclaimable 2048`,
  "keep\t2048\tMoai.zip",
  "duplicate\t2048\tMoai (1).zip",
  `# sha256 ${"b".repeat(64)} size 1024 reclaimable 1024`,
  "keep\t1024\tEnder3.zip",
  "duplicate\t1024\tEnder3 (1).zip",
].join("\n");

function withDuplicates(overrides: Partial<BundleReport> = {}): BundleReport {
  return makeReport([moai], {
    duplicates: DUPLICATE_GROUPS,
    duplicates_total_bytes: 3072,
    duplicates_text: DUPLICATES_TEXT,
    ...overrides,
  });
}

/** Open a meta-line disclosure by its own link text. */
function openDisclosure(label: RegExp | string): void {
  fireEvent.click(screen.getByRole("button", { name: label }));
}

/** The duplicate notice, found by its own attribute: it is not a landmark. */
function duplicatePanel(): HTMLElement {
  const node = document.querySelector("[data-duplicate-report]");
  if (!node) throw new Error("no duplicate panel");
  return node as HTMLElement;
}

const FIDELITY_STAMP = "c".repeat(64);
const FIDELITY_RULE_SET = { version: "2026-11-04.2", stamp: FIDELITY_STAMP };
const FIDELITY_REFUSALS = [
  { rel_path: "import/models-only.zip", rule: "R3:trio-no-image", kind: "archive" },
  { rel_path: "import/stray-folder", rule: "R1:no-markers", kind: "directory" },
];

function withFidelity(overrides: Partial<BundleReport> = {}): BundleReport {
  return makeReport([moai], {
    rule_set: FIDELITY_RULE_SET,
    refused: FIDELITY_REFUSALS,
    ...overrides,
  });
}

/** The fidelity notice, found by its own attribute: it is not a landmark. */
function scanFidelityPanel(): HTMLElement {
  const node = document.querySelector("[data-scan-fidelity]");
  if (!node) throw new Error("no scan fidelity panel");
  return node as HTMLElement;
}

function makeState(overrides: Partial<BundleDetectState> = {}): BundleDetectState {
  return {
    report: makeReport([moai, cableClip, legacyVase, moaiZip]),
    loading: false,
    busy: false,
    error: null,
    lastRefreshedAt: null,
    refresh: vi.fn(async () => {}),
    dismiss: vi.fn(async () => {}),
    enrich: vi.fn(async () => {}),
    notice: null,
    afterExtract: vi.fn(async (): Promise<SettleOutcome> => "settled"),
    waitAfterExtract: vi.fn(async (): Promise<SettleOutcome> => "settled"),
    ...overrides,
  };
}

function renderView(
  state: BundleDetectState,
  canContribute = true,
  options: {
    canScan?: boolean;
    onScanChanged?: () => void;
    onUnauthorized?: () => void;
    onProjectsChanged?: () => void;
    onFoldersChanged?: () => void;
  } = {},
): RenderResult {
  return render(
    <BundleReviewView
      state={state}
      canContribute={canContribute}
      scan={makeScanState()}
      canScan={options.canScan ?? false}
      onScanChanged={options.onScanChanged ?? vi.fn()}
      onProjectsChanged={options.onProjectsChanged}
      onFoldersChanged={options.onFoldersChanged}
      onUnauthorized={options.onUnauthorized}
    />,
  );
}

/** A sanitised scan state for the detail-pane action; no test here reads it. */
function makeScanState(): LibraryScanState {
  const scan: LibraryScanStatus = {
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
  };
  return {
    scan,
    running: scan.running,
    error: null,
    loaded: true,
    refresh: vi.fn(),
    adopt: vi.fn(),
  };
}

/** The scan props a direct render needs; `canScan: false`, so no action renders. */
function scanProps(): { scan: LibraryScanState; canScan: boolean; onScanChanged: () => void } {
  return { scan: makeScanState(), canScan: false, onScanChanged: vi.fn() };
}

/** The create door's ONE trigger, by its outcome label. */
const CREATE_DOOR = "Create project";

function createDoor(): HTMLButtonElement | null {
  return screen.queryByRole("button", { name: CREATE_DOOR }) as HTMLButtonElement | null;
}

/** Every `create-project` plan this view asked for, oldest first. */
function createPlans(): Array<{ workflow: string; target: string; params?: Record<string, unknown> }> {
  return planOperationMock.mock.calls
    .map(([input]) => input as { workflow: string; target: string; params?: Record<string, unknown> })
    .filter(input => input.workflow === "create-project");
}

/** Press the create door and hand back the params it planned. Nothing in the
 *  queue may shape a create body any other way, so every create assertion reads
 *  this one function. */
async function pressCreate(): Promise<{ name: string; bundle: Record<string, unknown> }> {
  const door = createDoor();
  if (door === null) throw new Error("no create door");
  fireEvent.click(door);
  await waitFor(() => expect(createPlans().length).toBeGreaterThan(0));
  const plans = createPlans();
  const params = plans[plans.length - 1].params as {
    name: string;
    bundle: Record<string, unknown>;
  };
  return params;
}

/** The listbox, when the queue renders one at all. */
function listboxOrNull(): HTMLElement | null {
  return screen.queryByRole("grid", { name: "Bundles to confirm" });
}

function listbox(): HTMLElement {
  return screen.getByRole("grid", { name: "Bundles to confirm" });
}

/** The header's select-all, the one focusable control outside a data row. */
function selectAllBox(): HTMLInputElement {
  const box = listbox().querySelector<HTMLInputElement>("thead input[type='checkbox']");
  if (!box) throw new Error("no select-all box");
  return box;
}

/** Select every row the current segment/filter shows. */
function selectAllShown(): void {
  fireEvent.click(selectAllBox());
}

/** The queue header's own count, the number the badge paints. */
function headerCount(): string {
  const node = document.querySelector(".review-queue-count");
  if (!node) throw new Error("no queue count");
  return node.textContent ?? "";
}

function detail(): HTMLElement {
  return screen.getByRole("complementary", { name: "Bundle details" });
}

/** The detail pane's compound-row breakdown; only a row carrying groups renders it. */
function groupsBlock(): HTMLElement {
  return screen.getByRole("group", { name: "Groups in this bundle" });
}

function rowKeys(): string[] {
  return Array.from(listbox().querySelectorAll("[data-bundle-row]")).map(
    node => node.getAttribute("data-bundle-row") ?? "",
  );
}

function rowElement(key: string): HTMLElement {
  const row = listbox().querySelector<HTMLElement>(`[data-bundle-row="${key}"]`);
  if (!row) throw new Error(`no row for ${key}`);
  return row;
}

/** The row's Status badge: the mouse's door to the extract dialog on an
 *  archive-first row, and a plain state word everywhere else. */
function statusCell(key: string): HTMLElement {
  const cell = rowElement(key).querySelector<HTMLElement>("td:last-child [data-tone]");
  if (!cell) throw new Error(`no status badge for ${key}`);
  return cell;
}

/** The row's own words for who made the project, which is not the queue's
 *  bucket verdict: the two are allowed to disagree. */
/** The row's Status badge: the state's word and, for a project, its chip. */
function stateCell(key: string): HTMLElement {
  const cell = rowElement(key).querySelector<HTMLElement>("td:last-child [data-tone]");
  if (!cell) throw new Error(`no status badge for ${key}`);
  return cell;
}

/** The inspector's state badge: the same word the row's Status cell prints. */
function panelBadge(key: string): HTMLElement {
  const badge = detail().querySelector<HTMLElement>(".review-detail-badges [data-tone]");
  if (!badge) throw new Error(`no detail badge for ${key}`);
  return badge;
}

/** The row's bulk-selection glyph, which is how a selection is made by mouse. */
function selectionCheck(key: string): HTMLElement {
  const glyph = rowElement(key).querySelector<HTMLElement>(".review-check");
  if (!glyph) throw new Error(`no selection glyph for ${key}`);
  return glyph;
}

function detailTitle(): string | null {
  return within(detail()).getByRole("heading").textContent;
}

/** Pick a segment from the filter bar. */
function showSegment(name: string): void {
  fireEvent.click(screen.getByRole("radio", { name: new RegExp(`^${name}: `) }));
}

/** Pick a confidence band from the select. */
function showConfidence(value: string): void {
  fireEvent.change(screen.getByRole("combobox", { name: "Confidence" }), {
    target: { value },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetToasts();
  modelSnapshotProps.length = 0;
  // Both operation doors plan on mount, so a test that reaches one without
  // saying what the server answers gets a real plan rather than an undefined
  // `.then`. The suite that cares asserts the call; the others are unaffected.
  planOperationMock.mockReset();
  planOperationMock.mockImplementation(async input => {
    if (input.workflow === "extract-and-create") return extractPlanFor(input.target);
    if (input.workflow === "extract") return extractOnlyPlanFor(input.target);
    if (input.workflow === "create-project") return createPlanFor(input.target);
    return makeOperationPlan();
  });
  submitOperationMock.mockReset();
  getOperationMock.mockReset();
  undoOperationMock.mockReset();
  // Every shared operation panel issues an in-flight lookup READ on mount; the
  // answer is "nothing is running for this target" unless a test says otherwise,
  // so a mounted panel resolves without a network call.
  listOperationsMock.mockReset();
  listOperationsMock.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, "clipboard");
});

describe("BundleReviewView states", () => {
  it("says detection is running before the first report, with no rows", () => {
    renderView(makeState({ report: null, loading: true }));

    const loading = screen.getByText("Detecting vendor bundles…");
    expect(loading.className).toBe("review-loading");
    expect(loading.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByRole("grid", { name: "Bundles to confirm" })).toBeNull();
  });

  it("offers a retry when the first fetch failed and there is nothing to show", () => {
    const state = makeState({ report: null, loading: false, error: "Bundle detection is unavailable." });
    renderView(state);

    expect(screen.getByRole("alert").textContent).toContain("Bundle detection is unavailable.");
    expect(screen.queryByRole("grid", { name: "Bundles to confirm" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(state.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps the server's mutation message above the rows and offers no retry", () => {
    renderView(makeState({ error: "Failed to create the selected bundles." }));

    expect(screen.getByRole("alert").textContent).toContain("Failed to create the selected bundles.");
    expect(rowKeys()).toEqual(["Moai", "Cable_clip", "Legacy_vase", "import/Moai.zip"]);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("says nothing was detected when the report is genuinely empty", () => {
    renderView(makeState({ report: makeReport([]) }));

    expect(screen.getByText("No vendor bundles were detected.")).toBeTruthy();
    expect(screen.queryByText("Every detected bundle is dismissed.")).toBeNull();
  });

  it("gives a dismissed row its own segment, not an empty report", () => {
    const dismissed = makeBundle({ key: "Dismissed_one", title: "Dismissed one", dismissed: true });
    renderView(makeState({ report: makeReport([dismissed]) }));

    // The default Awaiting segment is empty, and says so with its own way out.
    expect(screen.getByText("No bundles in this segment.")).toBeTruthy();
    expect(screen.queryByText("No vendor bundles were detected.")).toBeNull();

    showSegment("Dismissed");
    expect(rowKeys()).toEqual(["Dismissed_one"]);
  });

  it("says no bundles match a filter and clears it on request", () => {
    renderView(makeState({ report: makeReport([moai, cableClip]) }));

    fireEvent.change(screen.getByRole("searchbox", { name: "Filter by name or path" }), {
      target: { value: "zzz" },
    });
    expect(screen.getByText("No bundles match this filter.")).toBeTruthy();
    expect(listboxOrNull()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show all bundles" }));
    expect(screen.queryByText("No bundles match this filter.")).toBeNull();
    expect(rowKeys()).toEqual(["Moai", "Cable_clip"]);
  });

  it("says how many bundles the report bound left off the wire", () => {
    const report = makeReport([moai, cableClip], { truncated: true });
    // The report HAS five rows and the wire carried two of them: the notice says
    // what the operator is looking at, not merely that something is missing.
    report.counts.offered = 5;
    report.counts.withheld = 3;

    renderView(makeState({ report }));

    expect(screen.getByText("Showing 2 of 5 \u2014 3 bundles are not in this list.")).toBeTruthy();
    // The old guess at a fixed sentence is gone, not merely outnumbered.
    expect(
      screen.queryByText("The walk stopped at the report limit; some bundles may be missing."),
    ).toBeNull();
  });

  it("says nothing about the bound when the report is not truncated", () => {
    renderView(makeState({ report: makeReport([moai, cableClip]) }));

    expect(screen.queryByText(/bundles are not in this list\./)).toBeNull();
  });

  it("counts stale dismissals in the singular and the plural", () => {
    const { unmount } = render(
      <BundleReviewView
        {...scanProps()}
        state={makeState({ report: makeReport([moai], { stale_dismissals: ["Gone"] }) })}
        canContribute
      />,
    );
    expect(screen.getByText("1 dismissal no longer match a bundle on disk.")).toBeTruthy();
    unmount();

    renderView(makeState({ report: makeReport([moai], { stale_dismissals: ["Gone", "Also_gone"] }) }));
    expect(screen.getByText("2 dismissals no longer match a bundle on disk.")).toBeTruthy();
  });
});

describe("BundleReviewView layout", () => {
  it("puts the table and its footer in ONE grid item, with the panel as the second", () => {
    renderView(makeState({ report: makeReport([moai, cableClip]) }));

    const layout = document.querySelector(".review-layout");
    expect(layout).not.toBeNull();
    if (!(layout instanceof HTMLElement)) throw new Error("no review layout");
    const items = Array.from(layout.children);
    // A component returning a fragment into a grid is auto-placed as two items,
    // which pushes the aside below the table.
    expect(items).toHaveLength(2);

    const list = items[0];
    expect(list.querySelector("[data-bundle-table]")).not.toBeNull();
    expect(list.querySelector(".review-toolbar")).not.toBeNull();
    // The footer is the list column's child, never a sibling of it.
    expect(items.some(item => item.classList.contains("review-toolbar"))).toBe(false);

    expect(items[1]).toBe(detail());
    expect(detail().parentElement).toBe(layout);

    // The virtualiser contract is untouched: jsdom has no layout, so the honest
    // assertion is that the wrapper adds no inline height/overflow of its own.
    expect(items[0].querySelector("[data-virtual-list]")).not.toBeNull();
    expect(items[0].getAttribute("style")).toBeNull();
  });

  it("keeps the detail as the grid's second child, so a stacked layout reads list then detail", () => {
    // Mf-36k9 makes `.review-layout` single-column for 1181-1280. In one column
    // the child order IS the visual order, so the pane must stay the second item
    // or the detail would sit above the rows it describes. jsdom evaluates no
    // media query, so the sheet's half of this pair is asserted on the raw CSS in
    // lib/projectBodyLayout.test.ts; this is the DOM half.
    renderView(makeState({ report: makeReport([moai, cableClip]) }));

    const layout = document.querySelector(".review-layout");
    if (!(layout instanceof HTMLElement)) throw new Error("no review layout");
    expect(layout.children).toHaveLength(2);
    expect(layout.children[1].classList.contains("review-detail")).toBe(true);
    expect(layout.children[1]).toBe(detail());
  });
});

describe("BundleReviewView count", () => {
  it("says it is still counting instead of a zero it does not have", () => {
    const { unmount } = renderView(makeState({ report: null, loading: true }));

    // A running walk has no number yet: no digit may reach the h1, whose pill
    // says the same word the tab does.
    expect(headerCount()).toBe("counting…");
    expect(headerCount()).not.toMatch(/\d/);
    expect(document.querySelector(".review-queue-count")?.getAttribute("title")).toBe(
      "Counting…",
    );
    unmount();

    // A settled report keeps its number, untouched by the pending branch.
    renderView(makeState({ report: makeReport([moai, cableClip, legacyVase, moaiZip]) }));
    expect(headerCount()).toMatch(/^\d+ awaiting$/);
    expect(headerCount()).not.toBe("counting…");
  });
});

describe("BundleReviewView segments", () => {
  it("shows exactly the rows each segment names", () => {
    renderView(makeState());

    // Awaiting is the default: the three actionable states, in queue order.
    expect(rowKeys()).toEqual(["Moai", "Cable_clip", "Legacy_vase", "import/Moai.zip"]);

    showSegment("Ready");
    expect(rowKeys()).toEqual(["Moai", "Cable_clip"]);

    showSegment("Extract first");
    expect(rowKeys()).toEqual(["import/Moai.zip"]);

    showSegment("Not scanned");
    expect(rowKeys()).toEqual(["Legacy_vase"]);

    showSegment("All");
    expect(rowKeys()).toEqual(["Moai", "Cable_clip", "Legacy_vase", "import/Moai.zip"]);
  });

  it("partitions the total: the seven printed counts name exactly the rows each segment shows", () => {
    const dismissed = makeBundle({ key: "Dismissed_one", title: "Dismissed one", dismissed: true });
    const settled = makeBundle({
      key: "Settled",
      title: "Settled",
      existing_project_id: "p-settled",
      existing_project_name: "Settled project",
      existing_project_match: "marker",
    });
    const report = makeReport([moai, cableClip, legacyVase, moaiZip, dismissed, settled]);
    renderView(makeState({ report }));

    // The printed counts, read off the DOM: the fixture is 2 ready, 1 extract,
    // 1 not-scanned, 1 project, 1 dismissed.
    const countOf = (label: string): number =>
      Number(
        screen
          .getByRole("radio", { name: new RegExp(`^${label}: `) })
          .querySelector(".sidebar-count")?.textContent,
      );
    expect(countOf("Awaiting")).toBe(4);
    expect(countOf("Ready")).toBe(2);
    expect(countOf("Extract first")).toBe(1);
    expect(countOf("Not scanned")).toBe(1);
    expect(countOf("Already projects")).toBe(1);
    expect(countOf("Dismissed")).toBe(1);
    expect(countOf("All")).toBe(6);

    // The count NAMES the rows the segment reveals.
    showSegment("Already projects");
    expect(rowKeys()).toEqual(["Settled"]);

    showSegment("Dismissed");
    expect(rowKeys()).toEqual(["Dismissed_one"]);
  });

  it("filters by confidence without folding two bands together", () => {
    renderView(makeState({ report: makeReport([moai, mediumDragon, cableClip]) }));

    showConfidence("medium");
    expect(rowKeys()).toEqual(["Dragon_5390184"]);

    showConfidence("low");
    expect(rowKeys()).toEqual(["Cable_clip"]);

    showConfidence("high");
    expect(rowKeys()).toEqual(["Moai"]);

    showConfidence("any");
    expect(rowKeys()).toEqual(["Moai", "Dragon_5390184", "Cable_clip"]);
  });
});

describe("BundleReviewView confidence", () => {
  it("draws three bars and the band's own word for each confidence", () => {
    renderView(makeState({ report: makeReport([moai, mediumDragon, cableClip]) }));

    const cell = (key: string): HTMLElement =>
      rowElement(key).querySelectorAll("td")[3] as HTMLElement;

    expect(cell(moai.key).textContent).toContain("High");
    expect(cell(mediumDragon.key).textContent).toContain("Medium");
    expect(cell(cableClip.key).textContent).toContain("Low");
    // Three bars each, and the whole cell names the detector in its title.
    for (const key of [moai.key, mediumDragon.key, cableClip.key]) {
      expect(cell(key).querySelectorAll(".review-conf-bar")).toHaveLength(3);
      expect(cell(key).getAttribute("title")).toBeTruthy();
    }
  });
});

describe("BundleReviewView badge agreement", () => {
  it("counts exactly the rows it shows, from the same predicate", () => {
    const pending = makeBundle();
    const dismissed = makeBundle({ key: "Old", title: "Old bundle", dismissed: true });
    const created = makeBundle({
      key: "Settled",
      title: "Settled bundle",
      existing_project_id: "3f2a6c1e-8f4b-4c7d-9a1e-2b5c8d0f4a61",
      existing_project_name: "Settled project",
    });
    const report = makeReport([pending, dismissed, created]);
    renderView(makeState({ report }));

    // The view's own predicate, on the report's own array: the assertion pins
    // the shared rule rather than a second copy of it.
    const expected = report.bundles.filter(needsDecision).map(row => row.key);

    expect(expected).toEqual(["Moai"]);
    // What the operator sees: the header's number and the rows it heads.
    const rendered = rowKeys();
    expect(rendered).toEqual(expected);
    expect(headerCount()).toBe("1 awaiting");
    // ...and the Awaiting segment prints the same number, once.
    expect(
      screen
        .getByRole("radio", { name: "Awaiting: 1" })
        .querySelector(".sidebar-count")?.textContent,
    ).toBe("1");
  });
});

describe("BundleReviewView empty states", () => {
  it("says nothing was detected only when the report is genuinely empty", () => {
    renderView(makeState({ report: makeReport([]) }));

    expect(screen.getByText("No vendor bundles were detected.")).toBeTruthy();
    expect(screen.queryByText("No bundles in this segment.")).toBeNull();
  });

  it("names an empty segment and offers one way back to everything", () => {
    const createdRow = makeBundle({
      key: "Settled",
      title: "Settled bundle",
      existing_project_id: "3f2a6c1e-8f4b-4c7d-9a1e-2b5c8d0f4a61",
      existing_project_name: "Settled project",
    });
    renderView(makeState({ report: makeReport([createdRow]) }));

    // Awaiting is empty, but the report is not: the words say which.
    expect(screen.getByText("No bundles in this segment.")).toBeTruthy();
    expect(screen.queryByText("No vendor bundles were detected.")).toBeNull();
    expect(listboxOrNull()).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Show all bundles" }));

    expect(rowKeys()).toEqual(["Settled"]);
    expect(screen.queryByText("No bundles in this segment.")).toBeNull();
  });
});

describe("BundleReviewView existing-project chips", () => {
  const projectId = "3f2a6c1e-8f4b-4c7d-9a1e-2b5c8d0f4a61";
  const assetRow = makeBundle({
    key: "Clockwork",
    rel_path: "Clockwork",
    title: "Clockwork",
    existing_project_id: projectId,
    existing_project_name: "Fates End - ClockworkMonster Tower",
    existing_project_match: "assets",
  });

  it("says the bundle is in a project, not that the app created it", () => {
    renderView(makeState({ report: makeReport([assetRow]) }));

    showSegment("Already projects");

    expect(stateCell("Clockwork").textContent).toBe("In project");
    expect(stateCell("Clockwork").textContent).not.toBe("Created");
    // The hover title is the detail line's own sentence, so the badge cannot
    // abbreviate one claim while the panel makes another.
    expect(stateCell("Clockwork").getAttribute("title")).toBe(
      "Already in Fates End - ClockworkMonster Tower (matched by shared files)",
    );
    expect(
      within(detail()).getAllByText(
        "Already in Fates End - ClockworkMonster Tower (matched by shared files)",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("still says Created for the marker identity beside an asset row", () => {
    const markedRow = makeBundle({
      key: "Moai_marked",
      rel_path: "Moai_marked",
      title: "Moai marked",
      existing_project_id: projectId,
      existing_project_name: "Moai statue",
      existing_project_match: "marker",
    });
    renderView(makeState({ report: makeReport([markedRow, assetRow]) }));

    showSegment("Already projects");

    // One render, two identities: the badge must follow the match, not the id.
    expect(stateCell("Moai_marked").textContent).toBe("Created");
    expect(stateCell("Clockwork").textContent).toBe("In project");
  });

  it("prints the cell's word in the panel and keeps the long phrase beside it", () => {
    const markedRow = makeBundle({
      key: "Moai_marked",
      rel_path: "Moai_marked",
      title: "Moai marked",
      existing_project_id: projectId,
      existing_project_name: "Moai statue",
      existing_project_match: "marker",
    });
    const specimens = [
      { row: markedRow, visible: "Created", line: "Created (Already a project)" },
      { row: assetRow, visible: "In project", line: "In project (Already a project)" },
    ];

    for (const specimen of specimens) {
      renderView(makeState({ report: makeReport([specimen.row]) }));
      showSegment("Already projects");

      // The defect: two surfaces, two words for one state.
      expect(stateCell(specimen.row.key).textContent).toBe(
        panelBadge(specimen.row.key).textContent,
      );
      expect(stateCell(specimen.row.key).textContent).toBe(specimen.visible);
      // The phrase moves to the panel badge's title and to a sibling span the
      // badge's `children: string` cannot hold.
      expect(panelBadge(specimen.row.key).getAttribute("title")).toBe("Already a project");
      const phrases = within(detail()).getAllByText("Already a project");
      expect(phrases.length).toBe(1);
      expect(phrases[0].className).toContain("sr-only");
      // And to the parenthetical of the row's one tooltip/accessible label.
      const label = rowElement(specimen.row.key).getAttribute("title") ?? "";
      expect(label.endsWith(` \u00b7 ${specimen.line}`)).toBe(true);
      expect(rowElement(specimen.row.key).getAttribute("aria-label")).toBe(label);
      // The cell badge's hover title is still the chip's sentence.
      expect(stateCell(specimen.row.key).getAttribute("title")).toBe(
        createdProjectLine(specimen.row),
      );

      cleanup();
    }
  });

  it("keeps an asset-matched row in the projects segment, off the awaiting count", () => {
    renderView(makeState({ report: makeReport([assetRow]) }));

    // The words changed; the bucket did not. The row is settled, so the default
    // segment is empty rather than the report being.
    expect(screen.queryByRole("grid", { name: "Bundles to confirm" })).toBeNull();
    expect(screen.getByText("No bundles in this segment.")).toBeTruthy();
    expect(headerCount()).toBe("0 awaiting");
    expect(
      screen
        .getByRole("radio", { name: "Already projects: 1" })
        .querySelector(".sidebar-count")?.textContent,
    ).toBe("1");
  });
});

describe("BundleReviewView writes", () => {
  it("dismisses the selection, and the detail panel's own row with the true flag", () => {
    const state = makeState({ report: makeReport([moai, cableClip]) });
    renderView(state);

    selectAllShown();
    fireEvent.click(screen.getByRole("button", { name: /^Dismiss selected/ }));
    expect(state.dismiss).toHaveBeenCalledWith(["Moai", "Cable_clip"], true);

    vi.mocked(state.dismiss).mockClear();
    fireEvent.click(within(detail()).getByRole("button", { name: "Dismiss" }));
    expect(state.dismiss).toHaveBeenCalledWith(["Moai"], true);
  });

  it("undoes a dismissal from the detail panel with the false flag", () => {
    const state = makeState({ report: makeReport([makeBundle({ dismissed: true })]) });
    renderView(state);

    // A dismissed row lives in its own segment now.
    showSegment("Dismissed");
    fireEvent.click(within(detail()).getByRole("button", { name: "Undo dismiss" }));

    expect(state.dismiss).toHaveBeenCalledWith(["Moai"], false);
  });

  it("offers the archive door only on the zip-only row", () => {
    renderView(makeState({ report: makeReport([moaiZip, moai]) }));
    // The archive-first row's status badge is the mouse's door to the extract
    // dialog; a ready row's badge is inert.
    expect(
      statusCell("import/Moai.zip").className,
    ).toContain("underline");
    expect(statusCell(moai.key).className).not.toContain("underline");
    cleanup();

    renderView(makeState({ report: makeReport([moaiZip]) }), false);
    // A viewer has no door: the badge is a plain status word.
    expect(statusCell("import/Moai.zip").className).not.toContain("underline");
  });

  it("reports the extraction to the hook and leaves the refetch to it", async () => {
    const state = makeState({ report: makeReport([moaiZip]) });
    serveExtract("import/Moai.zip", EXTRACT_RESULT);
    renderView(state);

    fireEvent.click(statusCell("import/Moai.zip"));
    const dialog = screen.getByRole("dialog", { name: "Extract Moai zip" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Extract Moai zip" }));
    fireEvent.click(await screen.findByRole("button", { name: "Extract 2 files" }));

    await waitFor(() => expect(state.afterExtract).toHaveBeenCalledTimes(1));
    expect(state.afterExtract).toHaveBeenCalledWith([EXTRACT_RESULT]);
    await waitFor(() =>
      expect(screen.queryByText(/waiting for the library scan to register/)).toBeNull(),
    );

    // This view's half is the report. The row actually turning `ready` is the
    // hook's half, pinned by `useBundleDetect.test.tsx`'s "settles the library
    // scan and then refetches, so an extracted bundle turns ready".
    // The hook owns the refetch: a refresh here would race the walk that has to
    // register the extracted files before the row can read `ready`.
    expect(state.refresh).not.toHaveBeenCalled();
    // The write is the plan's id handed back, and nothing else: the door cannot
    // name an archive the plan did not describe.
    expect(submitOperationMock).toHaveBeenCalledWith({
      planId: `plan-extract-only:import/Moai.zip`,
      idempotencyKey: expect.any(String),
    });
  });

  it("promises no scan and reports nothing when the extract wrote no files", async () => {
    // The server's junk-only early return: no bytes, no scan, and
    // `already_present: false` because no destination existed to be already there.
    serveExtract("import/Moai.zip", {
      path: "import/Moai.zip",
      destination: "import/Moai",
      files: 0,
      bytes: 0,
      already_present: false,
      scan_started: false,
    });
    const state = makeState({ report: makeReport([moaiZip]) });
    renderView(state);

    fireEvent.click(statusCell("import/Moai.zip"));
    const dialog = screen.getByRole("dialog", { name: "Extract Moai zip" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Extract Moai zip" }));
    await waitFor(() => expect(plannedExtractTargets()).toEqual(["import/Moai.zip"]));
    fireEvent.click(await screen.findByRole("button", { name: "Extract 2 files" }));

    // The dialog's own done line is the anchor that says the round trip finished.
    await screen.findByText("Nothing was written - the archive held no extractable files.");
    // A junk-only extract registers nothing, so the wait would be a fiction and
    // the notice would promise a refetch that no scan will ever justify.
    expect(screen.queryByText(/waiting for the library scan to register/)).toBeNull();
    expect(screen.queryByText(/library scan/i)).toBeNull();
    expect(state.afterExtract).not.toHaveBeenCalled();
  });

  it("shows a read-only view with rows and details but no write control", () => {
    renderView(makeState({ report: makeReport([moai, moaiZip]) }), false);

    expect(rowKeys()).toEqual(["Moai", "import/Moai.zip"]);
    expect(within(detail()).getByRole("heading").textContent).toBe("Moai statue");
    expect(within(detail()).getByText("sculpteo")).toBeTruthy();

    expect(screen.queryByRole("button", { name: /^Create/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Dismiss/ })).toBeNull();
    expect(screen.queryByLabelText("Name for Moai statue")).toBeNull();
    expect(screen.queryByRole("group", { name: "Bundle actions" })).toBeNull();
    // The segment bar, the confidence select and the search are read controls
    // and stay; the reveal toggles are gone.
    expect(screen.getByRole("radiogroup", { name: "Show" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Confidence" })).toBeTruthy();
    expect(screen.getByRole("searchbox", { name: "Filter by name or path" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /Show / })).toBeNull();
  });

  it("keeps an already-created bundle in its own segment and names its project", () => {
    // The wire sends the existing project's uuid AND its name, so the panel can
    // name the project without ever putting the uuid on screen.
    const projectId = "3f2a6c1e-8f4b-4c7d-9a1e-2b5c8d0f4a61";
    const created = makeBundle({
      key: "Moai_created",
      title: "Moai created",
      existing_project_id: projectId,
      existing_project_name: "Moai statue",
    });
    renderView(makeState({ report: makeReport([created]) }));

    // Created rows are settled, so the default segment is empty - and the queue
    // says which, rather than claiming nothing was detected. With no rows there
    // is no table, and no detail panel for the hidden row either.
    expect(screen.queryByRole("grid", { name: "Bundles to confirm" })).toBeNull();
    expect(screen.queryByRole("complementary", { name: "Bundle details" })).toBeNull();
    expect(screen.getByText("No bundles in this segment.")).toBeTruthy();

    showSegment("Already projects");

    expect(rowKeys()).toEqual(["Moai_created"]);
    expect(within(listbox()).getByText("Created")).toBeTruthy();
    expect(
      within(detail()).getAllByText("Already created as project Moai statue").length,
    ).toBeGreaterThan(0);
    // The identity is never rendered: a uuid on screen is the bug this ticket
    // removes, so the panel must not contain it anywhere.
    expect(within(detail()).queryByText(new RegExp(projectId))).toBeNull();
    // There is nothing to create, so neither the name field nor the primary
    // door is offered; dismissing is still a real decision, so that stays.
    expect(within(detail()).queryByRole("button", { name: "Create project" })).toBeNull();
    expect(within(detail()).queryByLabelText("Name for Moai created")).toBeNull();
    expect(within(detail()).getByRole("button", { name: "Dismiss" })).toBeTruthy();
  });
});

describe("BundleReviewView source-page enrichment", () => {
  const ENRICHED_AT = "2026-11-05T12:00:00+00:00";

  /** A medium row: the folder name carried the Thingiverse id, so the source
   *  URL exists while both fields are still empty - the first pass's row. */
  function enrichableRow(index: number): BundleDetectItem {
    return makeBundle({
      key: `Dragon_${index}`,
      rel_path: `Dragon_${index}`,
      title: `Dragon ${index}`,
      name_suggestion: `Dragon ${index}`,
      creator: null,
      licence: null,
      licence_url: null,
      source_url: `https://www.thingiverse.com/thing:${index}`,
      confidence: "medium",
    });
  }

  function answeredRow(fields: string[]): BundleDetectItem {
    return makeBundle({
      key: "Dragon_5390184",
      rel_path: "Dragon_5390184",
      title: "Articulated ice dragon",
      name_suggestion: "Articulated ice dragon",
      creator: "P1lotz",
      licence: "CC BY-NC-SA",
      licence_url: "https://creativecommons.org/licenses/by-nc-sa/4.0/",
      source_url: "https://www.thingiverse.com/thing:5390184",
      confidence: "medium",
      enrichment: {
        source_url: "https://www.thingiverse.com/thing:5390184",
        fetched_at: ENRICHED_AT,
        fields,
      },
    });
  }

  it("offers the first pass for a row with a source and a gap, and sends only that row", () => {
    const state = makeState({ report: makeReport([mediumDragon]) });
    renderView(state);

    const button = within(detail()).getByRole("button", { name: "Enrich from source page" });
    expect(button.getAttribute("data-bundle-enrich")).toBe("true");
    // The title has to say what the action will and will not do: it reads the
    // page but never overwrites a value the row already has.
    expect(button.getAttribute("title")).toContain("only empty fields are filled");

    fireEvent.click(button);
    expect(state.enrich).toHaveBeenCalledTimes(1);
    // Exactly one argument: a first pass sends no options at all.
    expect(state.enrich).toHaveBeenCalledWith(["Dragon_5390184"]);
  });

  it("offers a re-check once the page has answered, and it forces a refetch", () => {
    const state = makeState({ report: makeReport([answeredRow(["creator", "licence"])]) });
    renderView(state);

    // The two doors are exclusive: a row the page already answered belongs to
    // the re-check, not the first pass, or the label would understate the call.
    expect(within(detail()).queryByRole("button", { name: "Enrich from source page" })).toBeNull();
    fireEvent.click(within(detail()).getByRole("button", { name: "Re-check source page" }));

    expect(state.enrich).toHaveBeenCalledWith(["Dragon_5390184"], { refresh: true });
  });

  it("renders no enrichment door for a row that names no source page, and gives the reason instead", () => {
    renderView(makeState({ report: makeReport([cableClip]) }));

    expect(detail().querySelector("[data-bundle-enrich]")).toBeNull();
    expect(screen.queryByRole("button", { name: /source page/ })).toBeNull();

    const reason = detail().querySelector<HTMLElement>("[data-bundle-enrich-reason]");
    expect(reason?.textContent).toBe(NO_SOURCE_PAGE_REASON);
    // Not a live region: a third one in the aside would re-announce this on
    // every ArrowDown.
    expect(reason?.getAttribute("role")).toBeNull();
    expect(reason?.getAttribute("aria-live")).toBeNull();
  });

  it("counts only the enrichable selected rows in the bulk label", () => {
    const state = makeState({ report: makeReport([moai, mediumDragon, cableClip]) });
    renderView(state);

    // No selection, no bar: nothing advertises a bulk write it cannot make.
    expect(screen.queryByRole("group", { name: "Bundle actions" })).toBeNull();

    selectAllShown();

    // Moai has both fields (no gap) and Cable_clip has no source, so only the
    // dragon is enrichable even though three rows are selected.
    const mixed = screen.getByRole("button", {
      name: "Enrich selected (1 of 3)",
    }) as HTMLButtonElement;
    expect(mixed.getAttribute("data-bundle-enrich-selected")).toBe("true");
    expect(mixed.getAttribute("title")).toBe(bulkEnrichTitle(1, 3));
    expect(mixed.getAttribute("title")).toContain("1 of the 3");
    expect(mixed.disabled).toBe(false);
    // The visible sentence belongs to the wholly-unenrichable case only: a
    // partial shortfall is spoken by the counts, not by a paragraph. And now that
    // the sentence is per row, a selection that HAS a sendable row speaks nothing:
    // neither of the two refusal sentences may appear while a request is live.
    expect(screen.queryByText(NO_SOURCE_PAGE_REASON)).toBeNull();
    expect(screen.queryByText(NO_PAYLOAD_DOOR_REASON)).toBeNull();

    fireEvent.click(mixed);
    expect(state.enrich).toHaveBeenCalledWith(["Dragon_5390184"]);
  });

  it("says a wholly unenrichable selection is (0 of 3) rather than a bare zero", () => {
    // All three refuse at the same gate - none names a source page - while their
    // row status differs (an archive when a zip could be extracted, a generic
    // folder, an unresolved directory). One gate, three row shapes: the count is
    // not a quirk of one detector.
    const state = makeState({ report: makeReport([moaiZip, cableClip, legacyVase]) });
    renderView(state);

    // Nothing is selected yet, so there is no bar and no sentence to speak. The
    // sentence is per row now, so once the bar exists neither cause speaks in it.
    const bar = () => screen.getByRole("group", { name: "Bundle actions" });
    expect(screen.queryByRole("group", { name: "Bundle actions" })).toBeNull();

    selectAllShown();

    const none = screen.getByRole("button", {
      name: "Enrich selected (0 of 3)",
    }) as HTMLButtonElement;
    expect(none.disabled).toBe(true);
    // The paragraph this ticket deleted is gone from the disabled button too: the
    // title speaks a count or nothing, and here there is no count to speak - so
    // the attribute is not merely empty, it is absent (`bulkEnrichTitle` returned
    // undefined and React rendered no attribute at all).
    expect(none.getAttribute("title")).toBeNull();
    expect(none.hasAttribute("title")).toBe(false);

    // A disabled control's title is not reliably surfaced as a tooltip, and the
    // control is not focusable, so the same sentence is also rendered visibly -
    // but as plain text: `.review-selection` already speaks the count, and this
    // must not become a live region too. The three rows name no source page, so
    // the honest per-row sentence is the one about the page - which is also what
    // the detail pane says about the active row, hence the scoped query.
    const reason = within(bar()).getByText(NO_SOURCE_PAGE_REASON);
    expect(reason.getAttribute("data-bundle-enrich-none-reason")).toBe("true");
    expect(reason.getAttribute("aria-live")).toBeNull();
    expect(reason.getAttribute("role")).toBeNull();
    // Last in the bar, and `basis-full` gives it a line of its own; nothing
    // follows it, so no button is pushed down with it.
    expect(reason.parentElement?.lastElementChild).toBe(reason);
    expect(reason.className).toContain("basis-full");

    fireEvent.click(none);
    expect(state.enrich).not.toHaveBeenCalled();
  });

  it("keeps the reason beside the extract door it does not displace", async () => {
    renderView(makeState({ report: makeReport([moaiZip]) }));

    expect(detail().querySelector("[data-bundle-enrich-reason]")?.textContent).toBe(
      NO_SOURCE_PAGE_REASON,
    );
    // The zip-only door is still a real action, so the sentence must not shove
    // it aside: the extract-and-create panel stands beside it.
    await waitFor(() =>
      expect(
        within(detail()).getByRole("button", {
          name: "Extract and create 'Moai' from 2 files",
        }),
      ).toBeTruthy(),
    );
  });

  it("flips both the reason and the door when ArrowDown leaves a source-less row", () => {
    renderView(makeState({ report: makeReport([moaiZip, mediumDragon]) }));

    // import/Moai.zip is the active row: it has no page, so the reason stands and the
    // door does not.
    expect(detail().querySelector("[data-bundle-enrich-reason]")?.textContent).toBe(
      NO_SOURCE_PAGE_REASON,
    );
    expect(within(detail()).queryByRole("button", { name: "Enrich from source page" })).toBeNull();

    fireEvent.keyDown(rowElement("import/Moai.zip"), { key: "ArrowDown" });

    // The dragon does name a page, so the sentence goes and the door appears:
    // the two claims are the same predicate read from both sides.
    expect(detailTitle()).toBe("Articulated ice dragon");
    expect(detail().querySelector("[data-bundle-enrich-reason]")).toBeNull();
    expect(within(detail()).getByRole("button", { name: "Enrich from source page" })).toBeTruthy();
  });

  it("gives a viewer neither the door nor the reason", () => {
    renderView(makeState({ report: makeReport([cableClip]) }), false);

    // The sentence lives inside `canContribute`: it stands where the door would,
    // and a viewer has no door to be missing. Pinned so a later ticket has to
    // relocate it on purpose rather than lose it by accident.
    expect(detail().querySelector("[data-bundle-enrich-reason]")).toBeNull();
    expect(within(detail()).queryByRole("button", { name: /source page/ })).toBeNull();
  });

  it("caps the bulk request at 25 and says how many it leaves behind", () => {
    const rows = Array.from({ length: ENRICH_MAX_KEYS + 5 }, (_, index) =>
      enrichableRow(index + 1),
    );
    const state = makeState({ report: makeReport(rows) });
    renderView(state);

    selectAllShown();
    fireEvent.click(screen.getByRole("button", { name: "Enrich selected (25 of 30)" }));

    expect(state.enrich).toHaveBeenCalledTimes(1);
    expect(vi.mocked(state.enrich).mock.calls[0][0]).toEqual(
      rows.slice(0, ENRICH_MAX_KEYS).map(row => row.key),
    );
  });

  it("puts the page's provenance after the detector's own line", () => {
    renderView(
      makeState({
        report: makeReport([answeredRow(["creator", "licence", "licence_url"])]),
      }),
    );

    const line = detail().querySelector<HTMLElement>("[data-bundle-enrichment]");
    expect(line?.textContent).toBe(
      "From the source page: creator, licence, licence URL (fetched 2026-11-05)",
    );

    // The order is the point: the detector is named by the confidence badge in
    // the FIRST section, and the page's provenance is a later fact row, so the
    // two claims cannot be read as one.
    const badge = within(detail()).getByTitle("Matched by the root-docs rule");
    const enrichment = detail().querySelector("[data-bundle-enrichment]");
    expect(badge).toBeTruthy();
    expect(enrichment).toBeTruthy();
    expect(
      badge.compareDocumentPosition(enrichment as Node) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps the server's refusal sentence verbatim in the alert", () => {
    const reason = "The site refused to be read. Set THINGIVERSE_COOKIE and try again.";
    renderView(makeState({ report: makeReport([mediumDragon]), error: reason }));

    expect(screen.getByRole("alert").textContent).toBe(reason);
  });

  it("shows a not-news notice as a status line, not an alert", () => {
    renderView(makeState({ notice: "Already checked from the source page" }));

    const notice = screen.getByText("Already checked from the source page");
    expect(notice.getAttribute("role")).toBe("status");
    expect(notice.className).toBe("review-notice");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

/** --------------------------------------------------------------------------
 *  MEASURED FIXTURES for this file's ticket specimen. POINTER: `bundleRows.test.ts`
 *  transcribes the same measured rows for the unit-level pins - a shared module is
 *  outside this ticket's touch-set, so the two blocks are kept in step by hand.
 *
 *  Every field is quoted from
 *  the recorded reports in the lane at `.plans/measurements/` -
 *  `2026-11-10-bundles-mfquv4-rows-after.json` (`rel_path`, `status`,
 *  `blocked_reason`, `assets_total`, `model_count`, `detector`, `confidence`,
 *  `cover_reason`, `cover_asset`, `existing_project_match`) and
 *  `2026-11-10-bundles-mfquv4-after.json` (`counts.image|text|other`, `shape`,
 *  `twin_verified`, `existing_project_name`) - and each fixture names its row.
 *  `creator`/`licence`/`licence_url`/`description_excerpt` are null on a
 *  `generic-bundle` row because that detector is a folder-shape guess no vendor
 *  page ever answered; `title`/`name_suggestion` are the measured `rel_path`'s
 *  basename; a row whose measured `existing_project_match` implies an id carries
 *  `MEASURED_PROJECT_ID`, which the measurement itself does not print. */
const MEASURED_PROJECT_ID = "3f2a6c1e-8f4b-4c7d-9a1e-2b5c8d0f4a61";

/** `import/endorphin` - `blocked`/`archive_only`, `assets_total 8`, counts 1/1/0/0,
 *  `generic-bundle`, `low`, shape `generic`, verified twin
 *  `import/endorphin.zip`, `source_url` null, registered `largest-image` cover
 *  (`cover_asset: true`, `cover_reason: "largest-image"` - the builder's cover
 *  already is that shape). */
function endorphinRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return makeBundle({
    key: "import/endorphin",
    rel_path: "import/endorphin",
    title: "endorphin",
    name_suggestion: "endorphin",
    creator: null,
    licence: null,
    licence_url: null,
    description_excerpt: null,
    source_url: null,
    detector: "generic-bundle",
    confidence: "low",
    metadata_shape: "generic",
    model_count: 1,
    image_count: 1,
    text_count: 0,
    other_count: 0,
    assets_total: 8,
    status: "blocked",
    blocked_reason: "archive_only",
    archive: { rel_path: "import/endorphin.zip", twin_verified: true },
    ...overrides,
  });
}

/** `import/Q` - `archive_only`, `assets_total 6`, counts 3/1/2/0,
 *  `generic-bundle`, `low`, shape `generic`, verified twin `import/Q.zip`. */
function queueQRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return makeBundle({
    key: "import/Q",
    rel_path: "import/Q",
    title: "Q",
    name_suggestion: "Q",
    creator: null,
    licence: null,
    licence_url: null,
    description_excerpt: null,
    source_url: null,
    detector: "generic-bundle",
    confidence: "low",
    metadata_shape: "generic",
    model_count: 3,
    image_count: 1,
    text_count: 2,
    other_count: 0,
    assets_total: 6,
    status: "blocked",
    blocked_reason: "archive_only",
    archive: { rel_path: "import/Q.zip", twin_verified: true },
    ...overrides,
  });
}

/** `import/X` - `archive_only`, `assets_total 7`, counts 1/0/0/0,
 *  `generic-bundle`, `low`, shape `generic`, twin `import/X.zip` NOT verified. */
function queueXRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return makeBundle({
    key: "import/X",
    rel_path: "import/X",
    title: "X",
    name_suggestion: "X",
    creator: null,
    licence: null,
    licence_url: null,
    description_excerpt: null,
    source_url: null,
    detector: "generic-bundle",
    confidence: "low",
    metadata_shape: "generic",
    model_count: 1,
    image_count: 0,
    text_count: 0,
    other_count: 0,
    assets_total: 7,
    status: "blocked",
    blocked_reason: "archive_only",
    archive: { rel_path: "import/X.zip", twin_verified: false },
    ...overrides,
  });
}

/** `import/Pile` - `archive_only` with the verified twin
 *  `import/Pile Download.zip`, `assets_total 8`, counts 1/1/0/0,
 *  `generic-bundle`, `low`, shape `generic`, AND claimed by a project through
 *  shared files (`existing_project_match: "assets"`,
 *  `existing_project_name: "Project of the pile's own part"`, id
 *  `MEASURED_PROJECT_ID`). Rendered in the Already projects segment, which is
 *  the only way this row reaches the list at all. */
function pileRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return makeBundle({
    key: "import/Pile",
    rel_path: "import/Pile",
    title: "Pile",
    name_suggestion: "Pile",
    creator: null,
    licence: null,
    licence_url: null,
    description_excerpt: null,
    source_url: null,
    detector: "generic-bundle",
    confidence: "low",
    metadata_shape: "generic",
    model_count: 1,
    image_count: 1,
    text_count: 0,
    other_count: 0,
    assets_total: 8,
    status: "blocked",
    blocked_reason: "archive_only",
    archive: { rel_path: "import/Pile Download.zip", twin_verified: true },
    existing_project_id: MEASURED_PROJECT_ID,
    existing_project_name: "Project of the pile's own part",
    existing_project_match: "assets",
    ...overrides,
  });
}

/** `import/xbox360_shell` - `ready` with `assets_total 33`, `compound-bundle`,
 *  `low`, shape `compound`, counts 31/0/2/0, and an existing project claimed by
 *  the app's own marker (`existing_project_match: "marker"`,
 *  `existing_project_name: "xbox360 shell"`, id `MEASURED_PROJECT_ID`). The
 *  measured compound group is left out - no words here read it. Transcribed from
 *  `bundleRows.test.ts`. */
function xbox360Row(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return makeBundle({
    key: "import/xbox360_shell",
    rel_path: "import/xbox360_shell",
    title: "xbox360_shell",
    name_suggestion: "xbox360_shell",
    source_url: null,
    detector: "compound-bundle",
    confidence: "low",
    metadata_shape: "compound",
    model_count: 31,
    image_count: 0,
    text_count: 2,
    other_count: 0,
    assets_total: 33,
    status: "ready",
    blocked_reason: null,
    archive: null,
    existing_project_id: MEASURED_PROJECT_ID,
    existing_project_name: "xbox360 shell",
    existing_project_match: "marker",
    ...overrides,
  });
}

/** `import/Pile/Alpha` - `ready` with `assets_total 3`, `generic-bundle`, `low`,
 *  shape `generic`, counts 1/1/1/0, claimed by a project through shared files
 *  (`existing_project_name: "Project of the two children"`, id
 *  `MEASURED_PROJECT_ID`). Transcribed from `bundleRows.test.ts`. */
function pileAlphaRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return makeBundle({
    key: "import/Pile/Alpha",
    rel_path: "import/Pile/Alpha",
    title: "Alpha",
    name_suggestion: "Alpha",
    creator: null,
    licence: null,
    licence_url: null,
    description_excerpt: null,
    source_url: null,
    detector: "generic-bundle",
    confidence: "low",
    metadata_shape: "generic",
    model_count: 1,
    image_count: 1,
    text_count: 1,
    other_count: 0,
    assets_total: 3,
    status: "ready",
    blocked_reason: null,
    archive: null,
    existing_project_id: MEASURED_PROJECT_ID,
    existing_project_name: "Project of the two children",
    existing_project_match: "assets",
    ...overrides,
  });
}

/** THE ORPHAN SHAPE HAS NO MEASURED INSTANCE: no recorded report of this corpus
 *  ever produced a `not_scanned` row the report calls non-empty. This fixture is
 *  the DECLARED union of the named measured rows, field by field:
 *
 *  - `status` "blocked", `blocked_reason` "not_scanned", `archive` null, counts
 *    1/1/1/0 and `metadata_shape` "generic" from `import/Not Scanned Thing`;
 *  - `detector` "thingiverse-readme", `confidence` "high" and `source_url`
 *    `https://www.thingiverse.com/thing:2493386` from `import/Q/Moai_statue`;
 *  - `assets_total: 8` and the registered `largest-image` cover from
 *    `import/endorphin`;
 *  - `creator`/`licence`/`licence_url` null, because the ticket's specimen is a
 *    row the server would still happily enrich. */
function orphanRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return makeBundle({
    key: "import/Not Scanned Thing",
    rel_path: "import/Not Scanned Thing",
    title: "Not Scanned Thing",
    name_suggestion: "Not Scanned Thing",
    creator: null,
    licence: null,
    licence_url: null,
    description_excerpt: null,
    source_url: "https://www.thingiverse.com/thing:2493386",
    detector: "thingiverse-readme",
    confidence: "high",
    metadata_shape: "generic",
    model_count: 1,
    image_count: 1,
    text_count: 1,
    other_count: 0,
    status: "blocked",
    blocked_reason: "not_scanned",
    archive: null,
    assets_total: 8,
    cover: {
      asset_id: "asset-1",
      rel_path: "images/hero.jpg",
      reason: "largest-image",
      url: "/file/asset-1/hero.jpg",
      thumb_url: "/thumb/asset-1.jpg?v=1",
    },
    ...overrides,
  });
}

/** The row with files and NO door at all, now that a blocked status no longer
 *  refuses a create: an `archive_only` DIRECTORY with no twin. Extract has no
 *  target and Create refuses (that reason names the other door), so
 *  `NO_PAYLOAD_DOOR_REASON` is still true of it - and it names a page with a
 *  metadata gap, so no earlier cause speaks for it. */
function danglingRow(overrides: Partial<BundleDetectItem> = {}): BundleDetectItem {
  return makeBundle({
    key: "import/endorphin",
    rel_path: "import/endorphin",
    title: "endorphin",
    name_suggestion: "endorphin",
    creator: null,
    licence: null,
    licence_url: null,
    description_excerpt: null,
    source_url: "https://www.thingiverse.com/thing:2493386",
    detector: "generic-bundle",
    confidence: "low",
    metadata_shape: "generic",
    model_count: 1,
    image_count: 1,
    text_count: 0,
    other_count: 0,
    assets_total: 8,
    status: "blocked",
    blocked_reason: "archive_only",
    archive: null,
    ...overrides,
  });
}

/** The first words of the paragraph this ticket deleted. Hard-coded rather than
 *  imported, because the constant is gone from the module and only a verbatim
 *  fragment can witness that neither bar nor pane still speaks it. */
const DELETED_BULK_PARAGRAPH = "None of the selected bundles can be enriched";

describe("BundleReviewView offers only the actions that can succeed", () => {
  function bulkBar(): HTMLElement {
    return screen.getByRole("group", { name: "Bundle actions" });
  }

  function enrichButton(): HTMLButtonElement {
    return screen.getByRole("button", {
      name: /^Enrich selected/,
    }) as HTMLButtonElement;
  }

  it("refuses to offer enrichment as the only live action on an on-disk row", () => {
    const dangling = danglingRow();
    renderView(makeState({ report: makeReport([dangling]) }));

    // The row is in the queue and the report says its key holds files.
    expect(rowKeys()).toContain(dangling.key);
    // No enrichment door of either kind, so no click can reach a refusal.
    expect(detail().querySelector("[data-bundle-enrich]")).toBeNull();
    expect(within(detail()).queryByRole("button", { name: "Enrich from source page" })).toBeNull();
    expect(within(detail()).queryByRole("button", { name: "Re-check source page" })).toBeNull();
    // The reason span speaks the refusal of the very predicate that gated the
    // button - not the old universal paragraph about four gates this row fails none of.
    // REPINNED from the orphan: a `not_scanned` row can be created now, so the
    // only row this refusal is still true of is an `archive_only` folder with no
    // twin and nothing to extract.
    const reason = detail().querySelector<HTMLElement>("[data-bundle-enrich-reason]");
    expect(reason?.textContent).toBe(NO_PAYLOAD_DOOR_REASON);
    expect(screen.queryByText(DELETED_BULK_PARAGRAPH)).toBeNull();
    // Not a live region, exactly as the other refusal sentence: the queue already
    // speaks through the selection count and the notice.
    expect(reason?.getAttribute("aria-live")).toBeNull();
    expect(reason?.getAttribute("role")).toBeNull();
  });

  it("offers enrichment on the blocked row that now has a guided import", () => {
    // REPINNED: the orphan used to be refused both doors. Its import is live now,
    // so the theorem this block exists for holds the other way round - enrichment
    // is never the ONLY live action, because the import door stands beside it.
    // A `not_scanned` row is not a band/shape AUTO may run unattended, so that
    // door is the guided panel's.
    const orphan = orphanRow();
    renderView(makeState({ report: makeReport([orphan]) }));

    expect(within(detail()).getByRole("button", { name: "Enrich from source page" })).toBeTruthy();
    const gate = within(detail()).getByRole("button", {
      name: "Review and import",
    }) as HTMLButtonElement;
    expect(gate.disabled).toBe(false);
    expect(gate.getAttribute("data-guided-open")).toBe("true");
    // Nothing is refused, so the pane says nothing about a missing door.
    expect(detail().querySelector("[data-bundle-enrich-reason]")).toBeNull();
    expect(screen.queryByText(NO_PAYLOAD_DOOR_REASON)).toBeNull();
  });

  it("keeps the guided import live and the extract door absent on that same row", () => {
    const orphan = orphanRow();
    renderView(makeState({ report: makeReport([orphan]) }));

    // REPINNED: `not_scanned` is a readiness fact, not an import refusal, so the
    // primary door is live - and the row's own cell must not call it blocked.
    const gate = within(detail()).getByRole("button", {
      name: "Review and import",
    }) as HTMLButtonElement;
    expect(gate.disabled).toBe(false);
    // The status badge is the state's word, not a refusal sentence.
    expect(statusCell(orphan.key).textContent).toBe("Not scanned");
    // And no extraction in place, no one-step: `extractPathFor` answers null, so
    // neither control renders. The primary slot is the folder scan instead.
    expect(detail().querySelector("[data-extract-plan]")).toBeNull();
    expect(within(detail()).queryByRole("button", { name: /^Extract/ })).toBeNull();
    expect(detail().querySelector("[data-bundle-primary='not-scanned']")).toBeTruthy();
  });

  it("counts nothing in the bulk bar, disables the button, and says why in the row's words", () => {
    // REPINNED from the orphan, which the bar can now send: the row whose words
    // the bar speaks is the doorless one.
    const dangling = danglingRow();
    renderView(makeState({ report: makeReport([dangling]) }));

    selectAllShown();

    const button = enrichButton();
    expect(button.textContent).toBe("Enrich selected (0 of 1)");
    expect(button.disabled).toBe(true);
    // The deleted paragraph is gone from the title too: a count or nothing.
    expect(button.hasAttribute("title")).toBe(false);

    const none = within(bulkBar()).getByText(NO_PAYLOAD_DOOR_REASON);
    expect(none.getAttribute("data-bundle-enrich-none-reason")).toBe("true");
    expect(none.getAttribute("aria-live")).toBeNull();
    expect(none.getAttribute("role")).toBeNull();
    expect(none.className).toContain("basis-full");
    // Last in the bar, so nothing is pushed down with it.
    expect(none.parentElement?.lastElementChild).toBe(none);
    // And the sentence is not the page one: this row DOES name a page.
    expect(within(bulkBar()).queryByText(NO_SOURCE_PAGE_REASON)).toBeNull();
  });

  it("counts the orphan the bar can now send, and speaks nothing", () => {
    // REPINNED: the create door makes the orphan sendable, so the bar counts it
    // and has no refusal to explain. The deleted paragraph stays gone either way.
    renderView(makeState({ report: makeReport([orphanRow()]) }));

    selectAllShown();

    const button = enrichButton();
    expect(button.textContent).toBe("Enrich selected (1)");
    expect(button.disabled).toBe(false);
    expect(button.hasAttribute("title")).toBe(false);
    expect(bulkBar().querySelector("[data-bundle-enrich-none-reason]")).toBeNull();
    expect(screen.queryByText(DELETED_BULK_PARAGRAPH)).toBeNull();
  });

  it("says nothing in the bar when the selected rows do not agree on a cause", () => {
    // THE MIS-ATTRIBUTION WITNESS, rendered. `Legacy_vase` names no page, so its own sentence
    // is the page one; the doorless row DOES name a page whose payload no door can reach, so
    // its own sentence is the payload one. Each is true of its row and false of the other, so
    // a bar that recites the first one it found in queue order is the paragraph this ticket
    // deleted in miniature. Both queue orders are asked because which sentence such a bar would
    // have spoken is exactly what the order decided - and neither order is saved by the two
    // guards, since neither row is creatable or extractable and only the doorless row names a
    // page. REPINNED from the orphan: that row can be created now, so it is not a doorless
    // specimen any more.
    const noPage = legacyVase;
    const withPage = danglingRow();
    for (const rows of [[noPage, withPage], [withPage, noPage]]) {
      const view = renderView(makeState({ report: makeReport(rows) }));

      selectAllShown();

      const button = enrichButton();
      expect(button.textContent).toBe("Enrich selected (0 of 2)");
      expect(button.disabled).toBe(true);
      // No node at all - not an empty span, and not one row's verdict about both. The two
      // single-row cases above pin that each of these rows DOES speak on its own.
      expect(bulkBar().querySelector("[data-bundle-enrich-none-reason]")).toBeNull();
      view.unmount();
    }
  });

  it("renders no sentence node at all when every selected row is silent", () => {
    // The branch a "first non-null line" cannot distinguish: two settled rows - 
    // `import/Pile/Alpha` and `import/xbox360_shell`, each with real measured fields. Nothing is
    // sendable, so the bar is in its explain-the-refusal state, and every row in it has no
    // sentence of its own (a settled project says itself in `createdProjectLine`). The honest
    // answer is that the bar has nothing to say, so it renders nothing - while the button stays
    // where it was, still disabled, still counting the selection.
    const rows = [pileAlphaRow(), xbox360Row()];
    renderView(makeState({ report: makeReport(rows) }));

    // Both rows are settled, so they live in the projects segment.
    showSegment("Already projects");
    selectAllShown();

    expect(bulkBar().querySelector("[data-bundle-enrich-none-reason]")).toBeNull();
    expect(bulkBar().querySelector(".review-detail-reason")).toBeNull();
    const button = enrichButton();
    expect(button.textContent).toBe("Enrich selected (0 of 2)");
    expect(button.disabled).toBe(true);
    // The title stays absent too: `bulkEnrichTitle` has no count to speak here either.
    expect(button.hasAttribute("title")).toBe(false);
  });

  it("keeps Dismiss live - hiding the row is never company for the refusal", () => {
    // REPINNED from the orphan: that row now has a live create, so the row this
    // sentence is about is the doorless one.
    const dangling = danglingRow();
    const state = makeState({ report: makeReport([dangling]) });
    renderView(state);

    const dismiss = within(detail()).getByRole("button", {
      name: "Dismiss",
    }) as HTMLButtonElement;
    expect(dismiss.disabled).toBe(false);
    fireEvent.click(dismiss);
    expect(state.dismiss).toHaveBeenCalledWith([dangling.key], true);

    // The bulk Dismiss is live too, while the Enrich button beside it stays shut.
    selectAllShown();
    expect(enrichButton().disabled).toBe(true);
    const dismissSelected = screen.getByRole("button", {
      name: "Dismiss selected (1)",
    }) as HTMLButtonElement;
    expect(dismissSelected.disabled).toBe(false);
  });

  it("gives the Enrich door back to the same row the report calls empty", () => {
    // THE DISCRIMINATOR: one field, `assets_total`, from the measured
    // `import/Not Scanned Thing` value of 0 to `import/endorphin`'s 8. Everything
    // else - page, gap, status, reason - is identical to the row above, and the
    // door returns.
    const empty = orphanRow({ assets_total: 0 });
    renderView(makeState({ report: makeReport([empty]) }));

    expect(within(detail()).getByRole("button", { name: "Enrich from source page" })).toBeTruthy();
    expect(detail().querySelector("[data-bundle-enrich-reason]")).toBeNull();
    expect(screen.queryByText(NO_PAYLOAD_DOOR_REASON)).toBeNull();

    selectAllShown();
    const button = enrichButton();
    expect(button.textContent).toBe("Enrich selected (1)");
    expect(button.disabled).toBe(false);
    // Nothing sendable means nothing to explain, so the bar renders no span at all
    // rather than an empty one.
    expect(bulkBar().querySelector("[data-bundle-enrich-none-reason]")).toBeNull();
  });

  it("keeps every measured on-disk archive_only row extractable and never enrichable", () => {
    // The four rows the corpus really produced with files AND `archive_only`.
    // Their Extract door stays live - the twin is a real action - and none of them
    // names a page, so the enrichment door is refused by the page gate with the
    // sentence that says so, never by the payload rule. The expected sentence is
    // part of the table: `import/Pile` is already settled, and a settled project
    // says so in `createdProjectLine`, so its enrichment line stays silent.
    const cases: [BundleDetectItem, string | null][] = [
      [endorphinRow(), NO_SOURCE_PAGE_REASON],
      [queueQRow(), NO_SOURCE_PAGE_REASON],
      [queueXRow(), NO_SOURCE_PAGE_REASON],
      [pileRow(), null],
    ];
    renderView(makeState({ report: makeReport(cases.map(([row]) => row)) }));

    expect(rowKeys()).toEqual(cases.map(([row]) => row.key));
    for (const [row, expectedReason] of cases) {
      expect(isArchiveOnly(row)).toBe(true);
      fireEvent.click(rowElement(row.key));

      // The primary slot's ONE door for these rows: extract-and-create, which
      // plans on mount and carries the archive's own file count.
      expect(detail().querySelector("[data-bundle-primary='extract-first']")).toBeTruthy();
      // No enrichment door for a row whose files a door can reach.
      expect(detail().querySelector("[data-bundle-enrich]")).toBeNull();
      const reason = detail().querySelector<HTMLElement>("[data-bundle-enrich-reason]");
      if (expectedReason === null) {
        expect(reason).toBeNull();
      } else {
        // The cause that really applies is the missing page - the payload refusal
        // would have accused a row that HAS a door of having none.
        expect(reason?.textContent).toBe(expectedReason);
      }
    }
  });
});

describe("BundleReviewView archive extraction", () => {
  it("opens the extract flow from an archive-only row's blocked reason", () => {
    renderView(makeState());

    // The detail target before the click: a click that reaches the row would
    // move it to import/Moai.zip, so this is what proves `stopPropagation` works.
    const before = detailTitle();
    expect(before).toBe("Moai statue");

    fireEvent.click(statusCell("import/Moai.zip"));

    expect(screen.getByRole("dialog", { name: "Extract Moai zip" })).toBeTruthy();
    expect(detailTitle()).toBe(before);
  });

  it("extracts the archive a real-shaped row IS, then reports it", async () => {
    // The wire shape for a zip-only row: `archive: null`, and the row's own path
    // is the archive. Every door above is driven by this fixture; this one proves
    // the bulk door plans that path rather than a twin that does not exist.
    const state = makeState({ report: makeReport([moaiZip]) });
    serveExtract("import/Moai.zip", EXTRACT_RESULT);
    renderView(state);

    fireEvent.click(selectionCheck(moaiZip.key));
    const door = screen.getByRole("button", {
      name: "Extract selected archives (1)",
    }) as HTMLButtonElement;
    expect(door.disabled).toBe(false);
    fireEvent.click(door);

    expect(screen.getByRole("dialog", { name: "Extract Moai zip" })).toBeTruthy();
    // The dialog holds the same idle action the detail pane does: its trigger
    // opens the plan's confirmation, and the confirmation is the step that writes.
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "Extract Moai zip" })).getByRole("button", {
        name: "Extract Moai zip",
      }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "Extract 2 files" }));

    await waitFor(() =>
      expect(submitOperationMock).toHaveBeenCalledWith({
        planId: "plan-extract-only:import/Moai.zip",
        idempotencyKey: expect.any(String),
      }),
    );
    await waitFor(() => expect(state.afterExtract).toHaveBeenCalledWith([EXTRACT_RESULT]));
  });

  it("keeps the door on a refused pair, which names its archive as a twin", async () => {
    // A directory the container rule refuses ships `blocked_reason: archive_only`
    // WITH its twin zip in `archive`. Its key is a directory, so the twin is the
    // only possible target.
    const refusedPair = makeBundle({
      key: "import/endorphin",
      rel_path: "import/endorphin",
      title: "Endorphin pile",
      status: "blocked",
      blocked_reason: "archive_only",
      archive: { rel_path: "import/endorphin.zip", twin_verified: true },
    });
    renderView(makeState({ report: makeReport([refusedPair]) }));

    expect(rowElement("import/endorphin").getAttribute("aria-keyshortcuts")).toBe("Enter");
    fireEvent.click(statusCell("import/endorphin"));
    const dialog = screen.getByRole("dialog", { name: "Extract Endorphin pile" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Extract Endorphin pile" }));
    // The twin is what is planned - never the directory the row's key names.
    await waitFor(() => expect(plannedExtractTargets()).toEqual(["import/endorphin.zip"]));
  });

  it("offers no extract door on a blocked row that is not an archive", () => {
    // The twin is attached whatever the status, so an unresolved directory can
    // name one; extracting it is not this row's remedy and must stay shut.
    const unresolvedWithTwin = makeBundle({
      ...legacyVase,
      archive: { rel_path: "Legacy_vase.zip", twin_verified: true },
    });
    renderView(makeState({ report: makeReport([unresolvedWithTwin]) }));

    const key = unresolvedWithTwin.key;
    expect(rowElement(key).getAttribute("aria-keyshortcuts")).toBeNull();
    expect(statusCell(key).getAttribute("title")).toBeNull();
    expect(within(detail()).queryByRole("button", { name: /^Extract / })).toBeNull();
    fireEvent.click(statusCell(key));
    expect(screen.queryByRole("dialog", { name: /^Extract / })).toBeNull();
    cleanup();

    // A ready row names a twin too - as provenance for the folder. Same answer:
    // the reason gate, not the mere presence of a path, decides the door.
    const readyWithTwin = makeBundle({
      archive: { rel_path: "Moai.zip", twin_verified: true },
    });
    renderView(makeState({ report: makeReport([readyWithTwin]) }));

    expect(rowElement(readyWithTwin.key).getAttribute("aria-keyshortcuts")).toBeNull();
    expect(statusCell(readyWithTwin.key).getAttribute("title")).toBeNull();
    expect(within(detail()).queryByRole("button", { name: /^Extract / })).toBeNull();
  });

  it("draws no create among the bulk doors, and no bulk bar before a selection", () => {
    renderView(makeState({ report: makeReport([moaiZip]) }));

    // A zip-only row's own door is extract-and-create: there is no create door
    // to be disabled, and nothing to press here.
    expect(createDoor()).toBeNull();
    expect(createPlans()).toHaveLength(0);

    // No selection, no bar: the only control that could open one is the header's
    // select-all.
    expect(screen.queryByRole("group", { name: "Bundle actions" })).toBeNull();

    selectAllShown();
    const actions = screen.getByRole("group", { name: "Bundle actions" });
    expect(within(actions).queryByRole("button", { name: /create/i })).toBeNull();
    const extract = within(actions).getByRole("button", {
      name: "Extract selected archives (1)",
    }) as HTMLButtonElement;
    expect(extract.disabled).toBe(false);
    expect(
      (screen.getByRole("button", { name: "Dismiss selected (1)" }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it("opens the extract flow from the keyboard with Enter on an archive-only row", () => {
    renderView(makeState());

    // Enter on a ready row opens nothing: only the archive-only row advertises
    // the shortcut, and the two halves must agree about that.
    fireEvent.keyDown(rowElement("Moai"), { key: "Enter" });
    expect(screen.queryByRole("dialog", { name: /^Extract / })).toBeNull();

    // The handler keys off the active row, which End moves - exactly how the
    // existing arrow/Space tests drive the listbox.
    fireEvent.keyDown(rowElement("Moai"), { key: "End" });
    expect(detailTitle()).toBe("Moai zip");
    fireEvent.keyDown(rowElement("import/Moai.zip"), { key: "Enter" });

    expect(screen.getByRole("dialog", { name: "Extract Moai zip" })).toBeTruthy();
    // Advertised without a tab stop: the option says Enter, and nothing else does.
    expect(rowElement("import/Moai.zip").getAttribute("aria-keyshortcuts")).toBe("Enter");
    expect(rowElement("Moai").getAttribute("aria-keyshortcuts")).toBeNull();
  });

  it("gives a viewer no affordance on the blocked reason", () => {
    renderView(makeState(), false);

    fireEvent.click(rowElement("import/Moai.zip"));
    expect(detailTitle()).toBe("Moai zip");

    const cell = statusCell("import/Moai.zip");
    expect(cell.getAttribute("title")).toBeNull();
    fireEvent.click(cell);

    expect(screen.queryByRole("dialog", { name: /^Extract / })).toBeNull();
    expect(rowElement("import/Moai.zip").getAttribute("aria-keyshortcuts")).toBeNull();
    expect(within(detail()).queryByRole("button", { name: /^Extract / })).toBeNull();
  });

  it("says what the queue is waiting for while the scan registers the archive", async () => {
    let settle: (outcome: SettleOutcome) => void = () => {};
    const afterExtract = vi.fn(
      () =>
        new Promise<SettleOutcome>(resolve => {
          settle = resolve;
        }),
    );
    const state = makeState({ report: makeReport([moaiZip]), afterExtract });
    serveExtract("import/Moai.zip", EXTRACT_RESULT);
    renderView(state);

    fireEvent.click(statusCell("import/Moai.zip"));
    const dialog = screen.getByRole("dialog", { name: "Extract Moai zip" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Extract Moai zip" }));
    fireEvent.click(await screen.findByRole("button", { name: "Extract 2 files" }));

    const notice = await screen.findByText(/waiting for the library scan to register/);
    expect(notice.getAttribute("role")).toBe("status");
    expect(afterExtract).toHaveBeenCalledWith([EXTRACT_RESULT]);

    settle("settled");
    await waitFor(() =>
      expect(screen.queryByText(/waiting for the library scan to register/)).toBeNull(),
    );
    // A settle that finished is not a slow one, so the queue says nothing.
    expect(screen.queryByText(/taking longer than expected/)).toBeNull();

    cleanup();

    // The walk can give up: the notice has to stop promising and say so.
    renderView(
      makeState({
        report: makeReport([moaiZip]),
        afterExtract: vi.fn(async (): Promise<SettleOutcome> => "timeout"),
      }),
    );
    fireEvent.click(statusCell("import/Moai.zip"));
    const timeoutDialog = screen.getByRole("dialog", { name: "Extract Moai zip" });
    fireEvent.click(within(timeoutDialog).getByRole("button", { name: "Extract Moai zip" }));
    fireEvent.click(await screen.findByRole("button", { name: "Extract 2 files" }));

    const timedOut = await screen.findByText(/taking longer than expected/);
    expect(timedOut.getAttribute("role")).toBe("status");

    // That line tells the operator to refresh the queue, so taking its advice
    // has to clear it: a notice that outlives its own instruction is a lie.
    fireEvent.click(screen.getByRole("button", { name: "Detect again" }));
    await waitFor(() =>
      expect(screen.queryByText(/taking longer than expected/)).toBeNull(),
    );
  });

  it("offers the bulk extract only for a selection of archive-only rows", () => {
    renderView(makeState());

    // Nothing selected: there is no bar at all, which is the strongest form of
    // "the extract door cannot act".
    expect(screen.queryByRole("group", { name: "Bundle actions" })).toBeNull();

    // One archive-only row: the button opens the same dialog the row does.
    fireEvent.click(selectionCheck("import/Moai.zip"));
    const one = screen.getByRole("button", {
      name: "Extract selected archives (1)",
    }) as HTMLButtonElement;
    expect(one.disabled).toBe(false);
    fireEvent.click(one);
    expect(screen.getByRole("dialog", { name: "Extract Moai zip" })).toBeTruthy();
    cleanup();

    // Mixed: two rows are selected, but only the zip-only one is extractable.
    renderView(makeState());
    fireEvent.click(selectionCheck("import/Moai.zip"));
    fireEvent.click(selectionCheck("Moai"));
    expect(screen.getByText("2 bundles selected")).toBeTruthy();
    const mixed = screen.getByRole("button", {
      name: "Extract selected archives (1)",
    }) as HTMLButtonElement;
    expect(mixed.disabled).toBe(false);
    cleanup();

    // No zip-only row in the selection: the bar stands, and the extract door says
    // why it cannot act.
    renderView(makeState());
    fireEvent.click(selectionCheck("Moai"));
    const ready = screen.getByRole("button", {
      name: "Extract selected archives (0)",
    }) as HTMLButtonElement;
    expect(ready.disabled).toBe(true);
    expect(ready.title).toBe("None of the selected rows is an archive");
  });

  it("writes the archive its own dialog names, whatever row is active behind it", async () => {
    serveExtract(ALPHA_KEY);
    renderView(makeState({ report: makeReport([alphaZip, betaZip]) }));

    fireEvent.click(rowElement(ALPHA_KEY));
    fireEvent.click(statusCell(ALPHA_KEY));
    const dialog = screen.getByRole("dialog", { name: "Extract Alpha" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Extract Alpha" }));
    await screen.findByRole("button", { name: "Extract 2 files" });

    // The row behind the dialog changes; the dialog still names Alpha.
    fireEvent.click(rowElement(BETA_KEY));
    expect(detailTitle()).toBe("Beta");

    fireEvent.click(within(dialog).getByRole("button", { name: "Extract 2 files" }));

    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
    expect(submitOperationMock).toHaveBeenCalledWith({
      planId: `plan-extract-only:${ALPHA_KEY}`,
      idempotencyKey: expect.any(String),
    });
  });

  it("does not steal a caret the operator left on the document", () => {
    renderView(makeState({ report: makeReport([alphaZip, betaZip]) }));

    // A row activation is a read: it must not focus anything on its own.
    (document.activeElement as HTMLElement | null)?.blur?.();
    expect(document.activeElement).toBe(document.body);

    fireEvent.click(rowElement(BETA_KEY));

    expect(document.activeElement).toBe(document.body);
    expect(detailTitle()).toBe("Beta");
  });

  it("leaves the operator's caret on the row that changed", () => {
    renderView(makeState({ report: makeReport([alphaZip, betaZip]) }));

    const betaRow = rowElement(BETA_KEY);
    betaRow.focus();
    fireEvent.click(betaRow);

    expect(document.activeElement).toBe(betaRow);
  });

  it("returns focus from the extract dialog to the row that replaces the archive", async () => {
    // The queue as the settle refetch leaves it: the zip-only row is gone and
    // the extracted directory has registered as a ready row.
    function RefetchHarness() {
      const [bundles, setBundles] = React.useState([moaiZip]);
      const state = makeState({
        report: makeReport(bundles),
        afterExtract: vi.fn(async (): Promise<SettleOutcome> => {
          setBundles([moai]);
          return "settled";
        }),
      });
      return <BundleReviewView state={state} canContribute {...scanProps()} />;
    }
    serveExtract("import/Moai.zip", EXTRACT_RESULT);
    render(<RefetchHarness />);

    const zipRow = rowElement("import/Moai.zip");
    zipRow.focus();
    expect(document.activeElement).toBe(zipRow);

    fireEvent.click(statusCell("import/Moai.zip"));
    const dialog = screen.getByRole("dialog", { name: "Extract Moai zip" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Extract Moai zip" }));
    fireEvent.click(await screen.findByRole("button", { name: "Extract 2 files" }));

    await waitFor(() => expect(detailTitle()).toBe("Moai statue"));
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.getAttribute("data-bundle-row")).toBe("Moai");
  });

  it("returns focus to the row that opened the extract dialog when it closes", () => {
    renderView(makeState());

    fireEvent.click(rowElement("import/Moai.zip"));
    fireEvent.click(statusCell("import/Moai.zip"));
    expect(screen.getByRole("dialog", { name: "Extract Moai zip" })).toBeTruthy();

    // The precondition: the dialog put the caret on a real control of its own.
    // Without this the Escape below could be firing anywhere.
    const close = within(screen.getByRole("dialog", { name: "Extract Moai zip" }))
      .getByRole("button", { name: "Close" });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(close, { key: "Escape" });

    expect(screen.queryByRole("dialog", { name: "Extract Moai zip" })).toBeNull();
    expect(document.activeElement).toBe(rowElement("import/Moai.zip"));
  });

});

describe("BundleReviewView keyboard and focus", () => {
  it("keeps exactly one tab stop in the listbox", () => {
    renderView(makeState());

    const options = Array.from(listbox().querySelectorAll("[data-bundle-row]"));
    expect(options.length).toBe(4);
    expect(options.filter(option => option.getAttribute("tabindex") === "0").length).toBe(1);
    expect(options[0].getAttribute("tabindex")).toBe("0");
  });

  it("moves the active row and the detail panel with the arrow keys and Home/End", () => {
    renderView(makeState());

    expect(detailTitle()).toBe("Moai statue");

    fireEvent.keyDown(rowElement("Moai"), { key: "ArrowDown" });
    expect(detailTitle()).toBe("Cable clip");
    expect(document.activeElement?.getAttribute("data-bundle-row")).toBe("Cable_clip");

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" });
    expect(detailTitle()).toBe("Moai zip");

    // Clamped, no wrap: the last row stays the last row.
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowDown" });
    expect(detailTitle()).toBe("Moai zip");

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Home" });
    expect(detailTitle()).toBe("Moai statue");

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" });
    expect(detailTitle()).toBe("Moai statue");
    expect(document.activeElement?.getAttribute("data-bundle-row")).toBe("Moai");
  });

  it("toggles the active row's selection with Space without moving the detail panel", () => {
    renderView(makeState());

    fireEvent.keyDown(rowElement("Moai"), { key: "ArrowDown" });
    expect(detailTitle()).toBe("Cable clip");
    expect(rowElement("Cable_clip").getAttribute("aria-selected")).toBe("false");

    fireEvent.keyDown(rowElement("Cable_clip"), { key: " " });

    expect(rowElement("Cable_clip").getAttribute("aria-selected")).toBe("true");
    expect(detailTitle()).toBe("Cable clip");
    expect(screen.getByText("1 bundle selected")).toBeTruthy();
  });

  it("moves focus to the row that replaces a vanished one on a programmatic refetch", () => {
    const { rerender } = render(
      <BundleReviewView state={makeState({ report: makeReport([moai, cableClip]) })} canContribute {...scanProps()} />,
    );

    rowElement("Moai").focus();
    expect(document.activeElement?.getAttribute("data-bundle-row")).toBe("Moai");

    // Programmatic-refetch path: a mouse click on a write button moves focus to
    // that button first, so this is not a claim that a click never steals the
    // operator's focus - it is the case where the row vanishes without one.
    rerender(
      <BundleReviewView
        {...scanProps()}
        state={makeState({ report: makeReport([cableClip, legacyVase]) })}
        canContribute
      />,
    );

    expect(rowKeys()).toEqual(["Cable_clip", "Legacy_vase"]);
    expect(document.activeElement?.getAttribute("data-bundle-row")).toBe("Cable_clip");
  });

  it("moves focus to the row that replaces a dismissed one", async () => {
    const remaining = [cableClip, legacyVase];
    function RefetchHarness() {
      const [bundles, setBundles] = React.useState([moai, cableClip, legacyVase]);
      const state = makeState({
        report: makeReport(bundles),
        dismiss: vi.fn(async (keys: string[]) => {
          setBundles(bundles.filter(row => !keys.includes(row.key)));
        }),
      });
      return <BundleReviewView state={state} canContribute {...scanProps()} />;
    }
    render(<RefetchHarness />);

    rowElement("Moai").focus();
    expect(document.activeElement?.getAttribute("data-bundle-row")).toBe("Moai");

    fireEvent.click(within(detail()).getByRole("button", { name: "Dismiss" }));

    await waitFor(() => expect(rowKeys()).toEqual(remaining.map(row => row.key)));
    expect(document.activeElement?.getAttribute("data-bundle-row")).toBe("Cable_clip");
  });

  it("moves focus to the queue itself when the aside's extract empties the queue", async () => {
    function EmptyingHarness() {
      const [bundles, setBundles] = React.useState([moaiZip]);
      const state = makeState({
        report: makeReport(bundles),
        afterExtract: vi.fn(async (): Promise<SettleOutcome> => {
          setBundles([]);
          return "settled";
        }),
      });
      return <BundleReviewView state={state} canContribute {...scanProps()} />;
    }
    serveExtract("import/Moai.zip", EXTRACT_RESULT);
    render(<EmptyingHarness />);

    const row = rowElement("import/Moai.zip");
    row.focus();
    expect(document.activeElement).toBe(row);

    fireEvent.click(statusCell("import/Moai.zip"));
    const dialog = screen.getByRole("dialog", { name: "Extract Moai zip" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Extract Moai zip" }));
    fireEvent.click(await screen.findByRole("button", { name: "Extract 2 files" }));

    // Nothing survived to take the row's place: neither the listbox nor the
    // detail pane renders, so the queue's own region is the only home. It is
    // only a home because it accepts programmatic focus.
    await waitFor(() => expect(screen.queryByRole("grid", { name: "Bundles to confirm" })).toBeNull());
    const queue = screen.getByRole("region", { name: "Bundles to confirm" });
    expect(document.activeElement).toBe(queue);
    expect(document.activeElement).not.toBe(document.body);
  });

  it("does not pull a filter control's caret to the queue after an aside recovery", async () => {
    function RefetchHarness() {
      const [bundles, setBundles] = React.useState([moaiZip]);
      const state = makeState({
        report: makeReport(bundles),
        afterExtract: vi.fn(async (): Promise<SettleOutcome> => {
          setBundles([moai]);
          return "settled";
        }),
      });
      return <BundleReviewView state={state} canContribute {...scanProps()} />;
    }
    serveExtract("import/Moai.zip", EXTRACT_RESULT);
    render(<RefetchHarness />);

    // First the queue's own recovery, which is what leaves a stale flag behind
    // if the ladder does not consume it.
    rowElement("import/Moai.zip").focus();
    fireEvent.click(statusCell("import/Moai.zip"));
    const dialog = screen.getByRole("dialog", { name: "Extract Moai zip" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Extract Moai zip" }));
    fireEvent.click(await screen.findByRole("button", { name: "Extract 2 files" }));
    await waitFor(() => expect(detailTitle()).toBe("Moai statue"));
    expect(document.activeElement?.getAttribute("data-bundle-row")).toBe("Moai");

    // Now the operator filters the one row away. `Moai` is high-confidence, so
    // the medium band empties the filtered list while `rows` stays non-empty -
    // the branch that renders the toolbar, and with it this select.
    const band = screen.getByRole("combobox", { name: "Confidence" });
    band.focus();
    expect(document.activeElement).toBe(band);
    fireEvent.change(band, { target: { value: "medium" } });

    await screen.findByText("No bundles match this filter.");
    expect(screen.queryByRole("combobox", { name: "Confidence" })).not.toBeNull();
    expect(document.activeElement).toBe(band);
  });
});

describe("BundleReviewView detail panel", () => {
  it("renders the whole row: counts, cover, archive, metadata, licence and excerpt", () => {
    const populated = makeBundle({ archive: { rel_path: "Moai.zip", twin_verified: true } });
    renderView(makeState({ report: makeReport([populated]) }));

    const panel = detail();
    expect(within(panel).getByRole("heading", { name: "Moai statue" })).toBeTruthy();
    expect(within(panel).getByText("Ready")).toBeTruthy();
    expect(within(panel).getByText("Moai")).toBeTruthy();
    expect(
      within(panel).getByText(
        "3 models, 5 images, 2 documents, 0 other files, \u2013 archives - 8 registered assets",
      ),
    ).toBeTruthy();
    expect(within(panel).getByText("Cover images/hero.jpg")).toBeTruthy();
    expect(within(panel).getByText("Archive Moai.zip - twin verified")).toBeTruthy();
    expect(within(panel).getByText("sculpteo")).toBeTruthy();
    expect(within(panel).getByText("CC BY")).toBeTruthy();
    expect(
      within(panel).getByText("https://www.thingiverse.com/thing:2493386"),
    ).toBeTruthy();
    // The shape is the confidence badge's title now, in the operator's words.
    expect(within(panel).getByTitle("Matched by the root-docs rule").textContent).toBe(
      "High confidence",
    );
    expect(within(panel).getByText("A Moai statue.")).toBeTruthy();
    // The labelled fact rows, in section order.
    const terms = Array.from(panel.querySelectorAll(".kv dt")).map(node => node.textContent);
    expect(terms).toEqual([
      "Source",
      "In the archive",
      "Cover",
      "Archive",
      "Creator",
      "Licence",
      "Excerpt",
    ]);
  });

  it("leaves the inspector empty when a filter hides every row", () => {
    renderView(makeState({ report: makeReport([moai]) }));

    fireEvent.change(screen.getByRole("searchbox", { name: "Filter by name or path" }), {
      target: { value: "zzz" },
    });

    // Filtered-empty replaces the layout: there is no detail pane to address.
    expect(screen.queryByRole("complementary", { name: "Bundle details" })).toBeNull();
    expect(screen.getByText("No bundles match this filter.")).toBeTruthy();
  });
});

describe("BundleReviewView compound groups", () => {
  it("renders every group's name and part count, and no checkbox when none is foreign", () => {
    renderView(makeState({ report: makeReport([compoundOwn]) }));

    const block = groupsBlock();
    expect(within(block).getByText("Body - 2 parts")).toBeTruthy();
    // Singular on purpose: 1 must read "1 part", not "1 parts".
    expect(within(block).getByText("Lid - 1 part")).toBeTruthy();
    // Nothing is somebody else's thing, so the operator has nothing to decide:
    // a checkbox here would offer an exclusion the server has no reason to take.
    expect(within(block).queryByRole("checkbox")).toBeNull();
  });

  it("names a foreign group as unrelated and offers one checked exclusion", () => {
    renderView(makeState({ report: makeReport([compound]) }));

    const block = groupsBlock();
    expect(within(block).getByText("Gearbox - 3 parts")).toBeTruthy();
    expect(within(block).getByText("unrelated")).toBeTruthy();

    // Exactly one, and only the foreign group gets it: the row's own part is not
    // the operator's to remove.
    const boxes = within(block).getAllByRole("checkbox");
    expect(boxes).toHaveLength(1);
    expect(within(block).getByRole("checkbox", { name: "Include Gearbox" })).toBeTruthy();
    // Checked by default: excluding is opt-in, so an untouched row includes
    // every group.
    expect((boxes[0] as HTMLInputElement).checked).toBe(true);
  });

  it("offers no checkbox for a foreign group the server would refuse to exclude", () => {
    renderView(makeState({ report: makeReport([compoundNotSeparable]) }));

    const block = groupsBlock();
    expect(within(block).getByText("Gearbox - 3 parts")).toBeTruthy();
    expect(within(block).getByText("unrelated")).toBeTruthy();
    // Not separable means it was never a row of its own, so an exclusion would
    // come back `not_separable_group`; the control must not exist to ask for it.
    expect(within(block).queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Include Gearbox" })).toBeNull();
  });

  it("plans the project without an unchecked foreign group", async () => {
    renderView(makeState({ report: makeReport([autoCompound]) }));

    fireEvent.click(screen.getByRole("checkbox", { name: "Include Gearbox" }));

    // No plan is asked for until the door is pressed: the review is the
    // operator's, not the render's.
    expect(createPlans()).toHaveLength(0);
    const params = await pressCreate();

    // The name is part of the body as it always was; the exclusion is the only
    // new key, and it carries the group's own name verbatim.
    expect(params).toEqual({
      name: "StageTop Wave One",
      bundle: { exclude_groups: ["Gearbox"], auto: true },
    });
  });

  it("omits exclude_groups entirely when nothing was unchecked", async () => {
    renderView(makeState({ report: makeReport([autoCompound]) }));

    const params = await pressCreate();

    // Absent, not present-and-empty: the server reads the missing field as
    // "include every group", and the old body stays byte-identical (modulo the
    // AUTO flag this door now carries).
    expect(params.bundle).not.toHaveProperty("exclude_groups");
    expect(params.bundle).toEqual({ auto: true });
  });

  it("renders no group block for an empty list and plans the old body", async () => {
    renderView(makeState({ report: makeReport([autoRow({ groups: [] })]) }));

    expect(screen.queryByRole("group", { name: "Groups in this bundle" })).toBeNull();

    const params = await pressCreate();
    expect(params).toEqual({ name: "Moai statue", bundle: { auto: true } });
  });
});


describe("BundleReviewView import-as chooser", () => {
  function importAs(): HTMLElement {
    return within(detail()).getByRole("radiogroup", { name: "Import as" });
  }

  it("offers exactly one chooser, in the detail pane, in the served order", () => {
    renderView(makeState({ report: makeReport([moai]) }));

    expect(within(detail()).getAllByRole("radiogroup", { name: "Import as" })).toHaveLength(1);
    // Never in the list: an option must stay free of focusable controls.
    expect(listbox().querySelector("[role='radiogroup']")).toBeNull();

    const radios = within(importAs()).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map(radio => radio.value)).toEqual(["root-docs", SHAPE_MANUAL]);
    // A VISIBLE label per option, in human words rather than the wire tokens.
    expect(radios.map(radio => radio.labels?.[0]?.textContent)).toEqual([
      SHAPE_LABELS["root-docs"],
      SHAPE_LABELS[SHAPE_MANUAL],
    ]);
  });

  it("checks the recommended shape and shows that shape's counts", () => {
    renderView(makeState({ report: makeReport([moai]) }));

    const checked = within(importAs()).getByRole("radio", { checked: true }) as HTMLInputElement;
    expect(checked.value).toBe("root-docs");
    expect(detail().querySelector("[data-bundle-shape-counts]")?.textContent).toBe(
      "3 models, 5 images, 2 texts, 0 other",
    );
  });

  it("follows the choice with that shape's counts and note", () => {
    // The chosen match's own numbers, so the operator can see what `manual` would
    // import - including the parts the recommendation leaves out.
    const row = makeBundle({
      key: "StageTop",
      rel_path: "StageTop",
      title: "StageTop Wave One",
      name_suggestion: "StageTop Wave One",
      matches: [
        {
          shape: "compound",
          rule: "compound-bundle",
          confidence: "low",
          model_count: 45,
          image_count: 0,
          text_count: 1,
          other_count: 0,
          note: null,
        },
        {
          shape: SHAPE_MANUAL,
          rule: "manual",
          confidence: "low",
          model_count: 48,
          image_count: 2,
          text_count: 1,
          other_count: 3,
          note: "Everything under the folder, including the unrelated part.",
        },
      ],
    });
    renderView(makeState({ report: makeReport([row]) }));

    expect(detail().querySelector("[data-bundle-shape-counts]")?.textContent).toBe(
      "45 models, 0 images, 1 texts, 0 other",
    );

    fireEvent.click(within(importAs()).getByRole("radio", { name: SHAPE_LABELS[SHAPE_MANUAL] }));

    expect(detail().querySelector("[data-bundle-shape-counts]")?.textContent).toBe(
      "48 models, 2 images, 1 texts, 3 other",
    );
    expect(
      within(detail()).getByText("Everything under the folder, including the unrelated part."),
    ).toBeTruthy();
  });

  it("shows a reading the server cannot enact as a visible, selectable radio carrying its note", () => {
    // Catches a chooser that DROPS a non-enactable reading (the operator loses
    // the cardinality question) and one that DISABLES it: the split door is the
    // only way to make that reading true, and a disabled radio makes the door
    // unreachable from any payload the server actually emits.
    renderView(makeState({ report: makeReport([splitTopFolders]) }));

    const radios = within(importAs()).getAllByRole("radio") as HTMLInputElement[];
    expect(radios.map(radio => radio.value)).toEqual([
      "generic",
      "split-top-folders",
      SHAPE_MANUAL,
    ]);

    const split = within(importAs()).getByRole("radio", {
      name: SHAPE_LABELS["split-top-folders"],
    }) as HTMLInputElement;
    // Not busy, so the reading is a normal control the operator may choose.
    expect(split.disabled).toBe(false);
    expect(split.checked).toBe(false);

    // The recommendation still stands until the operator makes the choice.
    const checked = within(importAs()).getByRole("radio", { checked: true }) as HTMLInputElement;
    expect(checked.value).toBe("generic");

    // The reason is the SERVER's own `note`, visible beside the option and on the
    // wrapper's title so it is reachable on hover.
    const blocked = importAs().querySelector("[data-bundle-shape-blocked='true']");
    expect(blocked).not.toBeNull();
    expect(within(detail()).getByText(SPLIT_NOTE)).toBeTruthy();
    expect(blocked?.getAttribute("title")).toBe(SPLIT_NOTE);
    // Its own counts line still speaks about the recommendation until chosen.
    expect(detail().querySelector("[data-bundle-shape-counts]")?.textContent).toBe(
      "3 models, 0 images, 0 texts, 0 other",
    );
  });

  it("selects that reading, stands a sentence where the create door was, and offers the split door", async () => {
    // The contract change: choosing a reading the server cannot enact must not
    // silently create the recommendation. The primary slot becomes the server's
    // own reason, and the split door takes the create door's place.
    const state = makeState({ report: makeReport([autoSplitTopFolders]) });
    renderView(state);

    const split = within(importAs()).getByRole("radio", {
      name: SHAPE_LABELS["split-top-folders"],
    }) as HTMLInputElement;
    fireEvent.click(split);

    expect(split.checked).toBe(true);
    expect(
      (within(importAs()).getByRole("radio", { checked: true }) as HTMLInputElement).value,
    ).toBe("split-top-folders");

    expect(createDoor()).toBeNull();
    expect(document.querySelector(".review-primary-reason")?.textContent).toBe(SPLIT_NOTE);

    // The split door takes the create door's place, and its one action is live
    // once the plan names something to do.
    await waitFor(() => expect(splitPreview()).toBeTruthy());
    expect(splitActionButton().disabled).toBe(false);
  });

  it("never plans a shape the server cannot enact", async () => {
    // Catches a door that trusts a stored choice: the server answers
    // `needs-arrange` and writes nothing, so the request must never carry that
    // shape. The click is made first, so a build that only shades the disabled
    // control is caught here too: a disabled button fires no handler.
    renderView(makeState({ report: makeReport([autoSplitTopFolders]) }));

    fireEvent.click(
      within(importAs()).getByRole("radio", { name: SHAPE_LABELS["split-top-folders"] }),
    );

    // The door is not disabled - it is ABSENT, with the server's reason standing
    // where it would have been.
    expect(createDoor()).toBeNull();
    expect(createPlans()).toHaveLength(0);
    expect(document.querySelector(".review-primary-reason")?.textContent).toBe(SPLIT_NOTE);
  });

  it("keeps the create door shut when a refetch marks the stored choice unenactable", () => {
    // The real hole the guard closes: the operator picks a split reading while the
    // server still offers it, a refetch marks that same reading `creatable: false`,
    // and the stored choice must now shut the create door rather than snap back to
    // the recommendation and create something the operator did not choose.
    const enactable = makeBundle({
      ...autoSplitTopFolders,
      matches: autoSplitTopFolders.matches?.map(match =>
        match.shape === "split-top-folders" ? { ...match, creatable: true } : match,
      ),
    });
    const view = renderView(makeState({ report: makeReport([enactable]) }));

    fireEvent.click(
      within(importAs()).getByRole("radio", { name: SHAPE_LABELS["split-top-folders"] }),
    );
    expect(
      (within(importAs()).getByRole("radio", { checked: true }) as HTMLInputElement).value,
    ).toBe("split-top-folders");

    view.rerender(
      <BundleReviewView
        state={makeState({ report: makeReport([autoSplitTopFolders]) })}
        canContribute
        scan={makeScanState()}
        canScan={false}
        onScanChanged={vi.fn()}
      />,
    );

    // The choice is still offered, so it still stands - and the create door is
    // gone rather than dead, with the server's reason in its place.
    expect(
      (within(importAs()).getByRole("radio", { checked: true }) as HTMLInputElement).value,
    ).toBe("split-top-folders");
    expect(createDoor()).toBeNull();
    expect(createPlans()).toHaveLength(0);
  });

  it("offers manual on every row, high confidence and archive-only included", () => {
    renderView(makeState({ report: makeReport([moai]) }));
    expect(
      within(importAs()).getByRole("radio", { name: SHAPE_LABELS[SHAPE_MANUAL] }),
    ).toBeTruthy();
    cleanup();

    renderView(makeState({ report: makeReport([moaiZip]) }));
    expect(
      within(importAs()).getByRole("radio", { name: SHAPE_LABELS[SHAPE_MANUAL] }),
    ).toBeTruthy();
  });

  it("sends the chosen shape and never an exclusion when manual is picked", async () => {
    renderView(makeState({ report: makeReport([autoCompound]) }));

    // An exclusion the operator made on the recommended compound shape...
    fireEvent.click(screen.getByRole("checkbox", { name: "Include Gearbox" }));
    fireEvent.click(within(importAs()).getByRole("radio", { name: SHAPE_LABELS[SHAPE_MANUAL] }));
    const params = await pressCreate();

    // ...must not travel with a manual import: there are no groups to leave out.
    expect(params).toEqual({
      name: "StageTop Wave One",
      bundle: { shape: SHAPE_MANUAL, auto: true },
    });
    expect(params.bundle).not.toHaveProperty("exclude_groups");
  });

  it("keeps the group chooser only while compound is the chosen shape", () => {
    renderView(makeState({ report: makeReport([compound]) }));

    // The fixture's recommended shape is compound, so the chooser stands.
    expect(
      within(importAs()).getByRole("radio", {
        name: SHAPE_LABELS.compound,
        checked: true,
      }),
    ).toBeTruthy();
    expect(screen.getByRole("group", { name: "Groups in this bundle" })).toBeTruthy();

    fireEvent.click(within(importAs()).getByRole("radio", { name: SHAPE_LABELS[SHAPE_MANUAL] }));

    expect(screen.queryByRole("group", { name: "Groups in this bundle" })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Include Gearbox" })).toBeNull();

    // Choosing the recommendation again puts it back: one piece of state, and the
    // chooser is reversible.
    fireEvent.click(within(importAs()).getByRole("radio", { name: SHAPE_LABELS.compound }));
    expect(screen.getByRole("group", { name: "Groups in this bundle" })).toBeTruthy();
  });

  it("gains no focusable control in the option, and the listbox keeps one tab stop", () => {
    renderView(makeState());

    const options = Array.from(listbox().querySelectorAll("[data-bundle-row]"));
    expect(options.length).toBe(4);
    for (const option of options) {
      // Not a button, not a radio, not the glyph: the chooser lives in the pane.
      expect(
        option.querySelector("button, input, [role='radio'], [role='checkbox'], [role='switch']"),
      ).toBeNull();
    }
    expect(options.filter(option => option.getAttribute("tabindex") === "0")).toHaveLength(1);
  });

  it("treats a payload with no matches as the one recommendation, and renders no wrapper", () => {
    // A cached payload from before the field was served: one shape, so there is
    // nothing to choose and no empty wrapper is left behind.
    const legacy = { ...moai } as Partial<BundleDetectItem>;
    delete legacy.matches;
    renderView(makeState({ report: makeReport([legacy as BundleDetectItem]) }));

    expect(within(detail()).queryByRole("radiogroup", { name: "Import as" })).toBeNull();
    expect(detail().querySelector("[data-bundle-shape-counts]")).toBeNull();
    // The pane still renders its facts: nothing was disturbed.
    expect(within(detail()).getByText("Ready")).toBeTruthy();
  });

  it("keeps the guided door live on a creatable blocked row and shut on the archive-only row", () => {
    renderView(makeState({ report: makeReport([legacyVase]) }));

    // `unresolved_directory` is a readiness fact now: the import door is live, and
    // the row does not call itself blocked beside it. A generic low row is a
    // guided review, so that live door is the panel's.
    expect(statusCell(legacyVase.key).textContent).toBe("Not scanned");
    expect(
      (within(detail()).getByRole("button", { name: "Review and import" }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    cleanup();

    renderView(makeState({ report: makeReport([moaiZip]) }));

    // The zip-only row offers its own door instead of a create. This fixture's
    // recommendation sets no `creatable: false`, so the words follow that door:
    // the sentence says what the row is and the refusal word is not spoken beside
    // a live Extract button.
    expect(statusCell(moaiZip.key).textContent).toBe("Extract first");
    expect(statusCell(moaiZip.key).textContent).not.toContain("Blocked");
    expect(createDoor()).toBeNull();
    expect(detail().querySelector("[data-bundle-primary='extract-first']")).toBeTruthy();
  });

  it("takes the project's name from the guided panel's title edit, everywhere the queue reads it", async () => {
    const typed = "LED Lamp MK2 (operator typed)";
    const row = autoRow({
      metadata_suggestions: [
        {
          field: "title",
          value: "LED Lamp MK2, in the page's own words",
          where: "README.txt",
          confidence: "high",
        },
      ],
    });
    // The plan echoes the submitted body, which is what the server does, so the
    // confirm button reads the name the door actually sent.
    planOperationMock.mockImplementation(async input =>
      input.workflow === "create-project"
        ? createPlanNamed(input.target, input.params)
        : makeOperationPlan(),
    );
    renderView(makeState({ report: makeReport([row]) }));

    // Open the panel BEFORE typing. The order is load-bearing: a panel that
    // seeded a private copy of the name at mount looks right here and lies on
    // the next keystroke.
    fireEvent.click(within(detail()).getByRole("button", { name: "Review first" }));
    fireEvent.click(within(detail()).getByRole("button", { name: "Edit Title" }));
    fireEvent.change(document.querySelector("[data-suggestion-edit-input]") as HTMLElement, {
      target: { value: typed },
    });
    fireEvent.click(document.querySelector("[data-suggestion-save]") as HTMLElement);

    // ONE holder: the detail pane's own input shows the text typed two inches
    // above it in the guided panel.
    const nameInput = within(detail()).getByLabelText(`Name for ${row.title}`) as HTMLInputElement;
    expect(nameInput.value).toBe(typed);

    // And the queue's primary create door plans that same string...
    const params = await pressCreate();
    expect(params.name).toBe(typed);
    // ...which the server's own plan repeats back as the confirm's subject.
    expect(
      await screen.findByRole("button", { name: `Create '${typed}' from 3 files` }),
    ).toBeTruthy();
  });
});

describe("BundleReviewView covers", () => {
  function coverRow(cover: BundleDetectItem["cover"]): BundleDetectItem {
    return makeBundle({ key: "Cover", title: "Cover bundle", rel_path: "Cover", cover });
  }

  it("renders a derived cover thumbnail from the served thumb url", () => {
    const row = coverRow({
      asset_id: "asset-7",
      rel_path: "images/hero.jpg",
      reason: "largest-image",
      url: "/file/asset-7/hero.jpg",
      thumb_url: "/thumb/asset-7.jpg?v=3",
    });
    const { container } = render(
      <BundleReviewView state={makeState({ report: makeReport([row]) })} canContribute {...scanProps()} />,
    );

    const images = Array.from(container.querySelectorAll("img"));
    expect(images.length).toBeGreaterThan(0);
    for (const image of images) {
      // `fileUrl()` prefixes the API base, so the path is contained, not equal.
      expect(image.getAttribute("src")).toContain("/thumb/asset-7.jpg?v=3");
      expect(image.getAttribute("alt")).toBe("");
      expect(image.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("renders the model snapshot as the row cover when only a preview is derivable", async () => {
    const row = coverRow({
      asset_id: "asset-9",
      rel_path: "model.stl",
      reason: "model-preview",
      url: "/file/asset-9/model.stl",
      thumb_url: null,
    });
    renderView(makeState({ report: makeReport([row]) }));

    await waitFor(() => expect(modelSnapshotProps.length).toBeGreaterThan(0));
    // The row cell and the detail fact are the two mounted sites, so every call
    // has to carry the same derivation.
    for (const props of modelSnapshotProps) {
      expect(props).toMatchObject({ ext: "stl", assetId: "asset-9", showStatus: false });
      expect(props.url).toContain("/file/asset-9/model.stl");
    }
    // The loop above is satisfied by one call, so it cannot prove both sites are
    // mounted. The props are identical at both, so the containers are the only
    // thing that tells them apart - and either site going missing turns this red.
    expect(rowElement("Cover").querySelector(".review-thumb [data-model-snapshot]")).not.toBeNull();
    expect(detail().querySelector(".review-thumb [data-model-snapshot]")).not.toBeNull();
  });

  it("renders no image element for a bundle with no cover", () => {
    const row = coverRow({
      asset_id: null,
      rel_path: null,
      reason: "none",
      url: null,
      thumb_url: null,
    });
    const { container } = render(
      <BundleReviewView state={makeState({ report: makeReport([row]) })} canContribute {...scanProps()} />,
    );

    expect(container.querySelector("img")).toBeNull();
    expect(modelSnapshotProps).toHaveLength(0);
    expect(within(detail()).getByText("Cover: none")).toBeTruthy();
  });

  it("keeps the cover cell in the row for a bundle with no cover", () => {
    const row = coverRow({
      asset_id: null,
      rel_path: null,
      reason: "none",
      url: null,
      thumb_url: null,
    });
    renderView(makeState({ report: makeReport([row]) }));

    // jsdom does no layout, so the structure that guarantees the six-track grid
    // is what gets pinned: a `null` CoverThumb is not a grid item at all, which
    // left the leading track empty and shifted every later cell one track left.
    expect(rowElement("Cover").querySelector(".review-thumb")).not.toBeNull();
  });

  it("gives a no-cover row the same six cells as a model-preview row", () => {
    const noCover = coverRow({
      asset_id: null,
      rel_path: null,
      reason: "none",
      url: null,
      thumb_url: null,
    });
    const preview = makeBundle({
      key: "Preview",
      title: "Preview bundle",
      rel_path: "Preview",
      cover: {
        asset_id: "asset-9",
        rel_path: "model.stl",
        reason: "model-preview",
        url: "/file/asset-9/model.stl",
        thumb_url: null,
      },
    });
    renderView(makeState({ report: makeReport([noCover, preview]) }));

    const cells = rowElement("Cover").children.length;
    expect(cells).toBe(5);
    expect(rowElement("Preview").children.length).toBe(cells);
  });
});

describe("BundleReviewView duplicate archives", () => {
  it("links the duplicate groups and their reclaimable size from the meta line", () => {
    renderView(makeState({ report: withDuplicates() }));

    const link = screen.getByRole("button", { name: "2 duplicate groups (3.0 KB)" });
    expect(link.getAttribute("aria-expanded")).toBe("false");
    // Shut until the operator asks: the queue is not a stack of full-width cards.
    expect(document.querySelector("[data-duplicate-report]")).toBeNull();

    fireEvent.click(link);
    expect(link.getAttribute("aria-expanded")).toBe("true");

    const panel = duplicatePanel();
    expect(within(panel).getByText("2 duplicate groups - 3.0 KB reclaimable")).toBeTruthy();
    // The notice is a reading aid, and says so where the operator reads it.
    expect(panel.textContent).toContain("Report only — nothing here deletes files");
  });

  it("copies the server's duplicate text verbatim, not one it rebuilt", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderView(makeState({ report: withDuplicates() }));
    openDisclosure(/duplicate groups/);

    fireEvent.click(screen.getByRole("button", { name: "Copy report" }));

    // `DUPLICATES_TEXT` contradicts `duplicates_total_bytes`, so a client-side
    // rebuild from the group fields could not match it.
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(DUPLICATES_TEXT));
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(getToasts()[0].tone).toBe("info");
  });

  it("toasts an error instead of pretending it copied", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
    renderView(makeState({ report: withDuplicates() }));
    openDisclosure(/duplicate groups/);

    fireEvent.click(screen.getByRole("button", { name: "Copy report" }));

    await waitFor(() => expect(getToasts()[0]?.tone).toBe("error"));
    Reflect.deleteProperty(document, "execCommand");
  });

  it("offers neither the link nor the body when the report has no duplicates", () => {
    const withoutDuplicates = [
      makeReport([moai], { duplicates: [], duplicates_total_bytes: 0, duplicates_text: "" }),
      makeReport([moai]),
    ];
    for (const report of withoutDuplicates) {
      renderView(makeState({ report }));
      expect(document.querySelector("[data-duplicate-report]")).toBeNull();
      expect(screen.queryByRole("button", { name: /duplicate groups/ })).toBeNull();
      cleanup();
    }
  });

  it("says the walk was cut short in the notice rather than offering a false count", () => {
    renderView(
      makeState({
        report: makeReport([moai], {
          duplicates: [],
          duplicates_total_bytes: 0,
          duplicates_text: "",
          truncated: true,
        }),
      }),
    );

    // The truncation notice is the sentence; with no group to name there is no
    // disclosure link to open, and so nothing that could print a plausible zero.
    expect(screen.getByText(/bundles are not in this list\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /duplicate groups/ })).toBeNull();
    expect(document.querySelector("[data-duplicate-report]")).toBeNull();
  });

  it("prints an en dash inside the link when the walk was cut short", () => {
    renderView(makeState({ report: withDuplicates({ truncated: true }) }));

    const link = screen.getByRole("button", { name: /duplicate groups \(/ });
    const label = link.textContent ?? "";
    expect(label).toContain("\u2013");
    expect(label).not.toContain("0 duplicate groups");

    fireEvent.click(link);
    const panel = duplicatePanel();
    expect(
      within(panel).getByText(
        "The scan stopped at the report limit, so this list is a lower bound: some duplicate groups may be missing.",
      ),
    ).toBeTruthy();
    expect(panel.textContent ?? "").toContain("\u2013");
  });

  it("offers no destructive control", () => {
    renderView(makeState({ report: withDuplicates() }));
    openDisclosure(/duplicate groups/);

    const names = screen.getAllByRole("button").map(button => button.textContent ?? "");
    expect(names.length).toBeGreaterThan(0);
    // Not even a disabled one: a control that names a delete is a claim that
    // something here can delete.
    expect(names.filter(name => /delete|remove|move|rename|prune|clean|purge/i.test(name))).toEqual(
      [],
    );
  });

  it("lists the groups' sizes, copy counts and paths", () => {
    renderView(makeState({ report: withDuplicates() }));
    openDisclosure(/duplicate groups/);

    const panel = duplicatePanel();
    expect(within(panel).getByText("2.0 KB - 2 copies - 2.0 KB reclaimable")).toBeTruthy();
    expect(within(panel).getByText("Moai.zip")).toBeTruthy();
    expect(within(panel).getByText("Moai (1).zip")).toBeTruthy();
    expect(within(panel).getByText("Ender3 (1).zip")).toBeTruthy();
  });

  it("offers no copy when the server sent no report text", () => {
    renderView(makeState({ report: withDuplicates({ duplicates_text: "" }) }));
    openDisclosure(/duplicate groups/);

    // Nothing to copy means no button: a copy that copies nothing would only
    // toast a lie.
    expect(screen.queryByRole("button", { name: "Copy report" })).toBeNull();
    expect(
      within(duplicatePanel()).getByText("2 duplicate groups - 3.0 KB reclaimable"),
    ).toBeTruthy();
  });
});

describe("BundleReviewView scan fidelity", () => {
  it("links the refused count from the meta line, beside the duplicate link", () => {
    renderView(
      makeState({
        report: withDuplicates({ rule_set: FIDELITY_RULE_SET, refused: FIDELITY_REFUSALS }),
      }),
    );

    const link = screen.getByRole("button", { name: "2 paths not considered" });
    fireEvent.click(link);

    const panel = scanFidelityPanel();
    expect(within(panel).getByText("2 paths refused")).toBeTruthy();
    // The full stamp stays reachable in the sr-only span; the visible line only
    // carries the version and a prefix, which is enough to spot a change.
    expect(panel.textContent).toContain(FIDELITY_STAMP);
    expect(panel.textContent).toContain(FIDELITY_RULE_SET.version);
    expect(panel.textContent).toContain(FIDELITY_STAMP.slice(0, 8));
    // Both disclosures hold their own place.
    expect(screen.getByRole("button", { name: "2 duplicate groups (3.0 KB)" })).toBeTruthy();
  });

  it("offers no element at all when the server said nothing about the scan", () => {
    const shapes: Array<Partial<BundleReport>> = [{}, { truncated: true }];
    for (const shape of shapes) {
      renderView(makeState({ report: makeReport([moai], shape) }));
      expect(document.querySelector("[data-scan-fidelity]")).toBeNull();
      expect(screen.queryByRole("button", { name: /not considered/ })).toBeNull();
      cleanup();
    }
  });

  it("offers no refused link when nothing was refused", () => {
    // A real zero is the server's answer, but the meta link exists only when
    // there is something to disclose.
    renderView(makeState({ report: withFidelity({ refused: [] }) }));

    expect(screen.queryByRole("button", { name: /not considered/ })).toBeNull();
    expect(document.querySelector("[data-scan-fidelity]")).toBeNull();
  });

  it("offers no control that acts on a path", () => {
    renderView(makeState({ report: withFidelity() }));
    openDisclosure(/not considered/);

    const panel = scanFidelityPanel();
    expect(panel.querySelectorAll("button, a")).toHaveLength(0);
    // Not even a disabled one: a control that names a delete is a claim that
    // something here can delete.
    const names = screen.getAllByRole("button").map(button => button.textContent ?? "");
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter(name => /delete|remove|move|rename|prune|clean|purge/i.test(name))).toEqual(
      [],
    );
  });
});

describe("BundleReviewView disclosure keyboard", () => {
  it("closes the open notice on Escape and hands the caret back to its link", () => {
    renderView(
      makeState({
        report: withDuplicates({ rule_set: FIDELITY_RULE_SET, refused: FIDELITY_REFUSALS }),
      }),
    );

    const duplicates = screen.getByRole("button", { name: "2 duplicate groups (3.0 KB)" });
    openDisclosure("2 duplicate groups (3.0 KB)");
    expect(duplicates.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("[data-duplicate-report]")).not.toBeNull();

    // Dispatched from a control INSIDE the expanded body: the listener is on
    // `document` precisely because that panel is not a descendant of the meta
    // line, so this is the key that would be lost to a handler on the links.
    fireEvent.keyDown(within(duplicatePanel()).getByRole("button", { name: "Copy report" }), {
      key: "Escape",
    });

    expect(document.querySelector("[data-duplicate-report]")).toBeNull();
    expect(duplicates.getAttribute("aria-expanded")).toBe("false");
    // Not <body>: the panel the caret was in is gone, and the link it came from
    // is the only home left.
    expect(document.activeElement).toBe(duplicates);

    // The second disclosure owes the same, from a key pressed with the focus
    // nowhere in the panel.
    const refused = screen.getByRole("button", { name: "2 paths not considered" });
    fireEvent.click(refused);
    expect(refused.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("[data-scan-fidelity]")).not.toBeNull();

    fireEvent.keyDown(document, { key: "Escape" });

    expect(document.querySelector("[data-scan-fidelity]")).toBeNull();
    expect(refused.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(refused);
  });
});

describe("BundleReviewView extract and create door", () => {
  /** The panel's preview, found by the attribute the shared operation panels use. */
  function extractPanel(): HTMLElement | null {
    return detail().querySelector<HTMLElement>("[data-extract-plan]");
  }

  function extractAction(): HTMLButtonElement | null {
    return detail().querySelector<HTMLButtonElement>("[data-extract-action-button]");
  }

  it("mounts the panel on a zip-only row, and only there", async () => {
    // Catches a viewer gate that still plans, and a door left on a row that has
    // nothing to extract: the panel is the only extract-and-create door left.
    renderView(makeState({ report: makeReport([moaiZip]) }));
    await waitFor(() => expect(extractPanel()).toBeTruthy());
    expect(planOperationMock).toHaveBeenCalledWith({
      workflow: "extract-and-create",
      target: "import/Moai.zip",
      params: { name: "Moai zip" },
    });
    cleanup();

    // A ready row needs no extraction, so the door is not offered.
    planOperationMock.mockClear();
    renderView(makeState({ report: makeReport([moai]) }));
    expect(detail().querySelector("[data-extract-plan]")).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ workflow: "extract-and-create" }),
    );
    cleanup();

    // A zip-only row that already became a project has nothing left to do.
    const alreadyCreated = makeBundle({
      ...moaiZip,
      existing_project_id: "p1",
      existing_project_name: "Moai zip",
    });
    renderView(makeState({ report: makeReport([alreadyCreated]) }));
    showSegment("Already projects");
    expect(detailTitle()).toBe("Moai zip");
    expect(detail().querySelector("[data-extract-plan]")).toBeNull();
    cleanup();

    // A viewer never sees a write door, and must not cause a plan request.
    planOperationMock.mockClear();
    renderView(makeState({ report: makeReport([moaiZip]) }), false);
    expect(detail().querySelector("[data-extract-plan]")).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalledWith(
      expect.objectContaining({ workflow: "extract-and-create" }),
    );
  });

  it("keeps the panel beside the row's archive door, and the bulk label byte-identical", async () => {
    renderView(makeState({ report: makeReport([moaiZip]) }));
    await waitFor(() => expect(extractPanel()).toBeTruthy());

    // The panel is the aside's ONE extract-and-create door; the row's badge is
    // the in-place extract door, and it points at the whole job.
    expect(extractAction()?.textContent).toBe("Extract and create 'Moai' from 2 files");
    expect(statusCell("import/Moai.zip").getAttribute("title")).toBe(EXTRACT_AND_CREATE_ROW_TITLE);

    // The bulk bar's own door and its words are untouched.
    expect(screen.queryByRole("group", { name: "Bundle actions" })).toBeNull();
    fireEvent.click(selectionCheck("import/Moai.zip"));
    expect(screen.getByRole("button", { name: "Extract selected archives (1)" })).toBeTruthy();
  });

  it("reports a completed run to the host: the queue is re-walked and the list bumped", async () => {
    // The one-step door's landing machinery is gone with the route it called, so
    // the panel only says "something changed": the host re-walks the queue and
    // bumps the project list once.
    planOperationMock.mockResolvedValue(makeExtractPlan());
    submitOperationMock.mockResolvedValue(
      makeOperation({
        status: "done",
        steps: [
          makeOperationStep({ index: 0, op: "extract" }),
          makeOperationStep({ index: 1, op: "move" }),
          makeOperationStep({ index: 2, op: "register" }),
          makeOperationStep({
            index: 3,
            op: "create-project",
            result: { project_id: "p1", name: "Moai", status: "created", created: true },
          }),
        ],
      }),
    );
    const onProjectsChanged = vi.fn();
    const state = makeState({ report: makeReport([moaiZip]) });
    render(
      <BundleReviewView
        {...scanProps()}
        state={state}
        canContribute
        onProjectsChanged={onProjectsChanged}
      />,
    );
    await waitFor(() => expect(extractAction()).toBeTruthy());

    fireEvent.click(extractAction() as HTMLButtonElement);

    await waitFor(() => expect(state.refresh).toHaveBeenCalledTimes(1));
    expect(onProjectsChanged).toHaveBeenCalledTimes(1);
    // The dialog narrates the operation rather than replacing it with a notice.
    expect(detail().querySelector("[data-extract-result]")?.textContent).toBe(
      "Done: project 'Moai' created",
    );
  });

  it("forwards a 401 from the panel's plan read to the shell's sign-out", async () => {
    // Catches a view that mounts the panel without the shell's sign-out: every
    // other door on this screen signs the operator out, so this one must too.
    const onUnauthorized = vi.fn();
    planOperationMock.mockImplementation(async input => {
      if (input.workflow === "extract-and-create") throw new UnauthorizedError();
      return makeOperationPlan();
    });
    renderView(makeState({ report: makeReport([moaiZip]) }), true, { onUnauthorized });

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    // The session's news is the shell's; the panel writes no sentence of its own.
    expect(detail().querySelector("[data-extract-failure]")).toBeNull();
  });
});

describe("BundleReviewView new parts on an already-created row", () => {
  const projectId = "3f2a6c1e-8f4b-4c7d-9a1e-2b5c8d0f4a61";

  /** A created row lives in the Already projects segment, so the harness starts
   *  there: the sentence lives in the detail panel of a row a reader opened. */
  function renderCreated(overrides: Partial<BundleDetectItem>) {
    const row = makeBundle({
      key: "Moai_created",
      title: "Moai created",
      existing_project_id: projectId,
      existing_project_name: "Moai statue",
      ...overrides,
    });
    renderView(makeState({ report: makeReport([row]) }));
    showSegment("Already projects");
    return row;
  }

  /** The sentence's own span, found by its attribute: it sits beside the
   *  created line rather than replacing any pinned string. */
  function newPartsSpan(): HTMLElement | null {
    return document.querySelector("[data-bundle-new-parts]");
  }

  it("reports the new parts beside the unchanged created line, with no create", () => {
    renderCreated({ bundle_drift_state: "known", bundle_drift_count: 3 });

    expect(newPartsSpan()?.textContent).toBe("3 new parts since this was created");
    // The existing sentence is untouched and still present: this is a second
    // fact about the same row, not a replacement.
    expect(
      within(detail()).getAllByText("Already created as project Moai statue").length,
    ).toBeGreaterThan(0);
    // A second project for one folder is exactly what the marker prevents.
    expect(within(detail()).queryByRole("button", { name: "Create project" })).toBeNull();
    expect(within(detail()).queryByLabelText("Name for Moai created")).toBeNull();
  });

  it("stays quiet when the folder has not grown", () => {
    renderCreated({ bundle_drift_state: "known", bundle_drift_count: 0 });

    expect(newPartsSpan()).toBeNull();
    expect(within(detail()).queryByText(/new parts since this was created/)).toBeNull();
  });

  it("renders an en dash when the server cannot tell, never a zero", () => {
    renderCreated({ bundle_drift_state: "unknown", bundle_drift_count: null });

    // U+2013, and the sentence counts nothing rather than claiming a zero.
    expect(newPartsSpan()?.textContent).toBe("\u2013 new parts since this was created");
    expect(newPartsSpan()?.textContent).not.toContain("0");
  });
});



describe("BundleReviewView storage scan on an unresolved row", () => {
  // The row's folder is not registered, so a scan is the one action that can
  // change the verdict. The control lives in the detail pane: the listbox keeps
  // exactly one tab stop and no option gains a focusable control.
  it("offers the scan in the detail pane for an unregistered folder", async () => {
    const onScanChanged = vi.fn();
    renderView(makeState({ report: makeReport([legacyVase]) }), true, {
      canScan: true,
      onScanChanged,
    });

    fireEvent.click(rowElement("Legacy_vase"));

    const action = within(detail()).getByRole("button", { name: "Scan this folder" });
    expect(detail().querySelector('[data-scan-surface="detail"]')).toBeTruthy();
    expect(within(detail()).getAllByRole("button", { name: "Scan this folder" })).toHaveLength(
      1,
    );

    // The door is the shared operation surface: pressing it asks for the plan
    // for THIS row's folder, and nothing is submitted.
    fireEvent.click(action);
    await waitFor(() =>
      expect(planOperationMock).toHaveBeenCalledWith({
        workflow: "library-scan",
        target: "Legacy_vase",
        params: {},
      }),
    );
    expect(submitOperationMock).not.toHaveBeenCalled();
  });

  it("keeps the list row free of controls and the listbox at one tab stop", () => {
    renderView(makeState({ report: makeReport([legacyVase]) }), true, { canScan: true });

    const rows = Array.from(listbox().querySelectorAll("[data-bundle-row]"));
    expect(rows).toHaveLength(1);
    for (const row of rows) {
      expect(row.querySelectorAll("button, input, select, textarea, a[href]")).toHaveLength(0);
    }

    // The one-tab-stop invariant this file pins everywhere: a single roving
    // option carries tabindex 0.
    const options = Array.from(listbox().querySelectorAll("[data-bundle-row]"));
    expect(options.filter(option => option.getAttribute("tabindex") === "0")).toHaveLength(1);

    // The action is in the pane, not absent.
    expect(within(detail()).getByRole("button", { name: "Scan this folder" })).toBeTruthy();
  });

  // The level claim that used to live here was the falsifier: the scan used to
  // be WRITE, so a contributor was shown nothing. It is CONTRIBUTE now, so a
  // contributor sees the action - and a mount can still withhold it by passing
  // `canScan={false}`.
  it("shows a contributor the scan action, because the scan is CONTRIBUTE", () => {
    const state = makeState({ report: makeReport([legacyVase]) });
    const view = renderView(state, true, { canScan: true });

    fireEvent.click(rowElement("Legacy_vase"));

    expect(within(detail()).getByRole("button", { name: "Scan this folder" })).toBeTruthy();
    expect(detail().querySelector('[data-scan-surface="detail"]')).toBeTruthy();

    // The same mount withholds it on request: the prop is independent of the
    // capability, so a mount that does not want the action passes `false`.
    view.rerender(
      <BundleReviewView
        state={state}
        canContribute
        scan={makeScanState()}
        canScan={false}
        onScanChanged={vi.fn()}
      />,
    );

    // The door goes; the READ lines stay, because they are true for a viewer.
    expect(within(detail()).queryByRole("button", { name: "Scan this folder" })).toBeNull();
    expect(detail().querySelector('[data-scan-surface="detail"]')).toBeTruthy();
  });
});

/** A row whose EVERY served reading needs arranging first, so the shape the pane
 *  falls back to is `creatable: false` - the one state the split door exists for.
 *  `activeShape` answers the first offered reading when nothing on offer can be
 *  enacted (`bundleRows`), and that reading is the one a plan is built for. */
const MODEL_SPLIT_NOTE =
  "needs arranging first: one project per model folder; fragments a single product if it was one";
const arrangingRow = makeBundle({
  key: "Container",
  rel_path: "Container",
  title: "Container folder",
  name_suggestion: "Container folder",
  creator: null,
  licence: null,
  licence_url: null,
  source_url: null,
  detector: "generic-bundle",
  confidence: "low",
  metadata_shape: "generic",
  description_excerpt: null,
  matches: [
    {
      shape: "split-top-folders",
      rule: "engine:split-top-folders",
      confidence: "low",
      model_count: 2,
      image_count: 0,
      text_count: 0,
      other_count: 0,
      note: SPLIT_NOTE,
      creatable: false,
    },
    {
      shape: "split-model-folders",
      rule: "engine:split-model-folders",
      confidence: "low",
      model_count: 2,
      image_count: 0,
      text_count: 0,
      other_count: 0,
      note: MODEL_SPLIT_NOTE,
      creatable: false,
    },
  ],
});

/** The Mf-jsw5 payload: the RECOMMENDATION itself is the shape the server cannot
 *  enact, and the enactable reading is offered second. `activeShape` prefers the
 *  first enactable reading while nothing is chosen, so this is the one row where
 *  clicking the recommendation's own radio has to STORE the choice for the split
 *  door to be reachable at all. */
const recommendedRefused = makeBundle({
  key: "Multi",
  rel_path: "Multi",
  title: "Multi folder",
  name_suggestion: "Multi folder",
  creator: null,
  licence: null,
  licence_url: null,
  source_url: null,
  detector: "generic-bundle",
  confidence: "high",
  metadata_shape: "one-project",
  description_excerpt: null,
  matches: [
    {
      shape: "split-top-folders",
      rule: "engine:split-top-folders",
      confidence: "high",
      model_count: 3,
      image_count: 0,
      text_count: 0,
      other_count: 0,
      note: SPLIT_NOTE,
      creatable: false,
    },
    {
      shape: "one-project",
      rule: "generic-bundle",
      confidence: "high",
      model_count: 3,
      image_count: 0,
      text_count: 0,
      other_count: 0,
      note: null,
    },
  ],
});

/** One split the server planned. Both halves of the intent ride ONE payload -
 *  `move_list` is the moves and `projects` the creates - because one action
 *  approves both; the remaining review fields are the wire's own, so a fixture
 *  that skipped one would not be the payload the panel reads. */
function makeOperationReview(overrides: Partial<OperationReview> = {}): OperationReview {
  return {
    workflow: "split-and-create",
    target: "Container",
    moves: 3,
    creates: 3,
    adopts: 0,
    deletes: 0,
    members: 27,
    groups: [],
    cover: null,
    excluded: [{ path: "Container/notes.psd", reason: "does not hold a model" }],
    existing_project_id: null,
    existing_project_name: null,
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
    ...overrides,
  };
}

/** A plan the server issued: `plan_id` is the whole submit argument, so a test
 *  that post-fixed it into a step list would not be proving anything. */
function makeOperationPlan(overrides: Partial<OperationPlan> = {}): OperationPlan {
  return {
    plan_id: "plan-1",
    workflow: "split-and-create",
    target: "Container",
    steps: [{ index: 0, op: "move", summary: "hoist 3 folders" }],
    review: makeOperationReview(),
    ...overrides,
  };
}

/** The plan the extract-and-create door is issued from. The project's name is
 *  derived from the archive path the way the server derives its default, so a
 *  fixture reads as the server's own answer rather than a label a test invented. */
function makeExtractPlan(
  target = "import/Moai.zip",
  overrides: Partial<OperationPlan> = {},
): OperationPlan {
  const name = target.split("/").pop()?.replace(/\.zip$/, "") ?? "Archive";
  return {
    plan_id: `plan-extract:${target}`,
    workflow: "extract-and-create",
    target,
    steps: [
      { index: 0, op: "extract", summary: "extract 2 files" },
      { index: 1, op: "move", summary: "file the archive" },
      { index: 2, op: "register", summary: "register 2 files" },
      { index: 3, op: "create-project", summary: "create 1 project" },
    ],
    review: {
      workflow: "extract-and-create",
      target,
      moves: 1,
      creates: 1,
      adopts: 0,
      deletes: 0,
      members: 2,
      groups: [{ name: "", members: 2, models: 1 }],
      cover: { asset_id: null, rel_path: "Moai/moai.stl", reason: "first model" },
      excluded: [],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [
        { source: target, target: `${name}/_source/${name}.zip`, kind: "file", action: "file-archive" },
      ],
      projects: [{ name, root: name, members: 2 }],
    },
    ...overrides,
  };
}

/** The same plan, named after the archive, for a bulk run's per-archive answer. */
function extractPlanFor(target: string): OperationPlan {
  return makeExtractPlan(target);
}

/** One archive's plain `extract` plan: the census the confirm step renders and the
 *  two steps that run it - the write, then the register that writes the rows
 *  in-process. `members` differs per archive, so a confirmation can only be
 *  speaking about the plan it was actually handed. */
function extractOnlyPlanFor(target: string): OperationPlan {
  const members = target === BETA_KEY ? 3 : 2;
  return {
    plan_id: `plan-extract-only:${target}`,
    workflow: "extract",
    target,
    steps: [
      { index: 0, op: "extract", summary: `extract ${members} file(s) from '${target}'` },
      { index: 1, op: "register", summary: `register the ${members} file(s)` },
    ],
    review: {
      workflow: "extract",
      target,
      moves: 0,
      creates: 0,
      adopts: 0,
      deletes: 0,
      members,
      groups: [{ name: "", members, models: 1 }],
      cover: null,
      excluded: [{ path: "__MACOSX/._model.stl", reason: "system metadata" }],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [],
    },
  };
}

/** The plan a `create-project` door is issued from. The plan names the one
 *  project the create will make: its name, root and member count. */
function createPlanFor(target: string, overrides: Partial<OperationPlan> = {}): OperationPlan {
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
      members: 3,
      groups: [],
      cover: null,
      excluded: [],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [{ name: "Moai statue", root: target, members: 3 }],
    },
    ...overrides,
  };
}

/** The plan a create door is issued from, named by the body the door submitted.
 *  The server names the project after `params.name`, so a plan that echoes it
 *  turns the confirm button into an independent readout of that string. */
function createPlanNamed(target: string, params?: Record<string, unknown>): OperationPlan {
  const base = createPlanFor(target);
  const name = typeof params?.name === "string" ? params.name : "";
  return { ...base, review: { ...base.review, projects: [{ name, root: target, members: 3 }] } };
}

/** What one archive's `extract` step reports: the shape the deleted route used to
 *  answer, which is exactly what the door maps onto its `onExtracted`. */
function extractResultFor(target: string): ArchiveExtractResult {
  return {
    path: target,
    destination: target.replace(/\.zip$/, ""),
    files: 2,
    bytes: 2560,
    already_present: false,
    scan_started: false,
  };
}

/** Serves the extract door's two calls for one archive: the submit answers a
 *  queued row and the poll answers the finished one, whose extract step reports
 *  `result`. A test that reaches the confirm step without this would leave the
 *  door waiting on a row nobody wrote. */
function serveExtract(
  target: string,
  result: ArchiveExtractResult = extractResultFor(target),
): void {
  submitOperationMock.mockResolvedValue(
    makeOperation({
      id: `op-extract:${target}`,
      workflow: "extract",
      target,
      status: "queued",
      undo_state: "unavailable",
      steps: [],
    }),
  );
  getOperationMock.mockResolvedValue(
    makeOperation({
      id: `op-extract:${target}`,
      workflow: "extract",
      target,
      status: "done",
      undo_state: "unavailable",
      steps: [
        makeOperationStep({ index: 0, op: "extract", status: "done", result: { ...result } }),
        makeOperationStep({ index: 1, op: "register", status: "done" }),
      ],
    }),
  );
}

/** The archives the plain extract door has asked about, in call order. The
 *  extract-and-create panel plans for the same row, so the filter is by WORKFLOW:
 *  the two doors ask the server two different questions. */
function plannedExtractTargets(): string[] {
  return planOperationMock.mock.calls
    .map(([input]) => input)
    .filter(input => input.workflow === "extract")
    .map(input => input.target);
}

function makeOperationStep(overrides: Partial<OperationStep> = {}): OperationStep {
  return {
    index: 0,
    op: "move",
    status: "done",
    result: null,
    error: null,
    started_at: "2026-01-01T00:00:01Z",
    finished_at: "2026-01-01T00:00:02Z",
    ...overrides,
  };
}

/** The runner's finished record, with its undo still available - so no poll is
 *  armed and the undo control is on offer. */
function makeOperation(overrides: Partial<Operation> = {}): Operation {
  return {
    id: "op-7",
    workflow: "split-and-create",
    target: "Container",
    status: "done",
    submitted_by: "u1",
    created_at: "2026-01-01T00:00:00Z",
    started_at: "2026-01-01T00:00:01Z",
    finished_at: "2026-01-01T00:00:09Z",
    error: null,
    undo_state: "available",
    superseded_by: null,
    steps: [
      makeOperationStep({ index: 0, op: "move" }),
      makeOperationStep({ index: 1, op: "create-project", result: { created: true } }),
      makeOperationStep({ index: 2, op: "create-project", result: { created: true } }),
      makeOperationStep({ index: 3, op: "create-project", result: { created: true } }),
    ],
    ...overrides,
  };
}

/** The verdict of an undo: the operation's new state, plus the projects the
 *  undo itself removed. */
function makeUndone(overrides: Partial<OperationUndo> = {}): OperationUndo {
  return {
    operation_id: "op-7",
    undone: true,
    project_id: null,
    project_name: null,
    moves: 3,
    projects_removed: ["Alpha", "Beta", "Gamma"],
    ...overrides,
  };
}

/** The plan as INFORMATION: the moves and the projects the one action would make.
 *  Nothing inside it is a tab stop - the action is. */
function splitPreview(): HTMLElement {
  return within(detail()).getByRole("group", { name: "Split into projects review" });
}

/** The ONE action, found by its data attribute because its label names the
 *  OUTCOME ("Split into 3 projects") rather than the subsystem. */
function splitActionButton(): HTMLButtonElement {
  const button = detail().querySelector<HTMLButtonElement>("[data-split-action-button]");
  if (!button) throw new Error("no split action");
  return button;
}

function splitUndoButton(): HTMLButtonElement | null {
  return detail().querySelector<HTMLButtonElement>("[data-split-undo]");
}

describe("the split door", () => {
  it("forwards a 401 from the plan read to the shell's sign-out", async () => {
    // Catches a view that mounts the door without the shell's sign-out: the 401
    // would die inside the panel and leave the operator on an expired session,
    // while every other door on this screen signs them out.
    const onUnauthorized = vi.fn();
    planOperationMock.mockRejectedValue(new UnauthorizedError());
    renderView(makeState({ report: makeReport([arrangingRow]) }), true, { onUnauthorized });

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    // The session's news is the shell's; the panel writes no sentence of its own.
    expect(within(detail()).queryByRole("alert")).toBeNull();
  });

  it("plans for a shape the server cannot enact yet, and lists the wire's moves", async () => {
    // Catches a pane that renders nothing for the refused reading: the plan is a
    // READ on mount, and the wire's move array (not a prose rendering of it) is
    // what the operator decides on.
    planOperationMock.mockResolvedValue(makeOperationPlan());
    renderView(makeState({ report: makeReport([arrangingRow]) }));

    await waitFor(() => expect(splitPreview()).toBeTruthy());
    expect(planOperationMock).toHaveBeenCalledWith({
      workflow: "split-and-create",
      target: "Container",
      params: { shape: "split-top-folders" },
    });

    const panel = splitPreview();
    const moves = Array.from(panel.querySelectorAll<HTMLElement>("[data-split-move]"));
    // One list item per WIRE move, each naming its action.
    expect(moves.map(node => node.getAttribute("data-split-action"))).toEqual([
      "hoist",
      "hoist",
      "hoist",
    ]);
    expect(within(moves[0]).getByText('move "Container/Alpha" -> "Alpha"')).toBeTruthy();
    expect(within(moves[2]).getByText('move "Container/Gamma" -> "Gamma"')).toBeTruthy();
    // The projects the same action would create, with the plan's own member count.
    expect(
      Array.from(panel.querySelectorAll("[data-split-project]")).map(node => node.textContent),
    ).toEqual(["Alpha from 9 files", "Beta from 9 files", "Gamma from 9 files"]);
    // The server's refusal of one file, verbatim: the client decided none of this.
    expect(panel.querySelector("[data-split-excluded]")?.textContent).toBe(
      "Container/notes.psd: does not hold a model",
    );
  });

  it("is reachable from a real payload by choosing the refused reading", async () => {
    // The payload the server actually emits: `generic` plus a `creatable: false`
    // `split-top-folders` plus `manual`. Until that reading is chosen the door is
    // not offered - and once it is, the panel must plan for THAT shape.
    planOperationMock.mockResolvedValue(makeOperationPlan({ target: "Multi" }));
    renderView(makeState({ report: makeReport([splitTopFolders]) }));

    // An enactable recommendation means no split is offered, so nothing is read.
    expect(detail().querySelector("[data-split-plan]")).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();

    const importAs = within(detail()).getByRole("radiogroup", { name: "Import as" });
    fireEvent.click(
      within(importAs).getByRole("radio", { name: SHAPE_LABELS["split-top-folders"] }),
    );
    expect(
      (within(importAs).getByRole("radio", { checked: true }) as HTMLInputElement).value,
    ).toBe("split-top-folders");

    await waitFor(() => expect(splitPreview()).toBeTruthy());
    expect(planOperationMock).toHaveBeenCalledWith({
      workflow: "split-and-create",
      target: "Multi",
      params: { shape: "split-top-folders" },
    });
  });

  it("keeps a chosen recommended creatable:false shape checked and plans for it", async () => {
    // Dropping the stored choice for a recommendation made `activeShape` fall back
    // to the first enactable shape, so the radio snapped back to `one-project` and
    // the split door could never open (Mf-jsw5). The recommendation here is the
    // refused reading, which is exactly the row the old rule broke.
    planOperationMock.mockResolvedValue(makeOperationPlan({ target: "Multi" }));
    const state = makeState({ report: makeReport([recommendedRefused]) });
    renderView(state);

    // Nothing is planned before the choice: the pane offers the enactable reading.
    expect(detail().querySelector("[data-split-plan]")).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();

    const importAs = within(detail()).getByRole("radiogroup", { name: "Import as" });
    fireEvent.click(
      within(importAs).getByRole("radio", { name: SHAPE_LABELS["split-top-folders"] }),
    );

    // (a) The radio stays where the operator put it.
    expect(
      (within(importAs).getByRole("radio", { checked: true }) as HTMLInputElement).value,
    ).toBe("split-top-folders");

    // (b) The door behind it opens, for the chosen shape.
    await waitFor(() => expect(splitPreview()).toBeTruthy());
    expect(planOperationMock).toHaveBeenCalledWith({
      workflow: "split-and-create",
      target: "Multi",
      params: { shape: "split-top-folders" },
    });

    // (c) No create was attempted for a shape the server refuses: the door is
    // absent, and the reason stands in its place.
    expect(createDoor()).toBeNull();
    expect(createPlans()).toHaveLength(0);
  });

  it("offers one action labelled with the outcome, not a preview/apply pair", async () => {
    // Catches a door rebuilt as a ladder: the moves are information, so the one
    // thing to press says what it will MAKE.
    planOperationMock.mockResolvedValue(makeOperationPlan());
    renderView(makeState({ report: makeReport([arrangingRow]) }));

    await waitFor(() => expect(splitPreview()).toBeTruthy());
    expect(splitActionButton().textContent).toBe("Split into 3 projects");
    expect(within(detail()).queryByRole("button", { name: "Preview the moves" })).toBeNull();
    expect(within(detail()).queryByRole("button", { name: "Apply this arrangement" })).toBeNull();
  });

  it("submits the served plan id with one idempotency key and narrates the run", async () => {
    // Catches a submit that sends the row key or a second key: the plan id is the
    // whole approval, and one key per intent is what makes a double-click a
    // replay rather than a second split.
    planOperationMock.mockResolvedValue(makeOperationPlan());
    submitOperationMock.mockResolvedValue(makeOperation());
    renderView(makeState({ report: makeReport([arrangingRow]) }));

    await waitFor(() => expect(splitPreview()).toBeTruthy());
    fireEvent.click(splitActionButton());

    await waitFor(() => expect(splitUndoButton()).toBeTruthy());
    const submitted = submitOperationMock.mock.calls[0][0];
    expect(submitted.planId).toBe("plan-1");
    expect(submitted.idempotencyKey).toEqual(expect.any(String));

    // The popup narrates the runner's own steps, in index order.
    const dialog = detail().querySelector<HTMLElement>("[data-split-dialog]");
    if (!dialog) throw new Error("no split dialog");
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(
      Array.from(dialog.querySelectorAll("[data-split-step]")).map(node => node.textContent),
    ).toEqual([
      "moved the folders",
      "created a project",
      "created a project",
      "created a project",
    ]);
    expect(dialog.querySelector("[data-split-result]")?.textContent).toBe("Done: 3 projects");
    // The consumed plan is gone: it named a tree that has just moved.
    expect(detail().querySelector("[data-split-plan]")).toBeNull();
  });

  it("bumps the project list and the folder tree exactly once when the split lands", async () => {
    // The split door is the single completion signal for its own event: the server
    // rewrites `storage_path` and creates `Folder` rows in that one operation, and
    // a second bump would make these counts two.
    planOperationMock.mockResolvedValue(makeOperationPlan());
    submitOperationMock.mockResolvedValue(makeOperation());
    const onProjectsChanged = vi.fn();
    const onFoldersChanged = vi.fn();
    renderView(makeState({ report: makeReport([arrangingRow]) }), true, {
      onProjectsChanged,
      onFoldersChanged,
    });

    await waitFor(() => expect(splitPreview()).toBeTruthy());
    fireEvent.click(splitActionButton());
    await waitFor(() => expect(splitUndoButton()).toBeTruthy());

    expect(onProjectsChanged).toHaveBeenCalledTimes(1);
    expect(onFoldersChanged).toHaveBeenCalledTimes(1);
  });

  it("offers the undo while the run is undoable, and undoes it by the operation id", async () => {
    // Catches an undo driven by the row key or the plan id: the ledger is found by
    // the operation's own id, and a second split has its own.
    planOperationMock.mockResolvedValue(makeOperationPlan());
    submitOperationMock.mockResolvedValue(makeOperation({ undo_state: "available" }));
    undoOperationMock.mockResolvedValue(makeUndone());
    renderView(makeState({ report: makeReport([arrangingRow]) }));

    await waitFor(() => expect(splitPreview()).toBeTruthy());
    fireEvent.click(splitActionButton());
    await waitFor(() => expect(splitUndoButton()).toBeTruthy());

    fireEvent.click(splitUndoButton() as HTMLButtonElement);

    await waitFor(() => expect(undoOperationMock).toHaveBeenCalledWith("op-7"));
    // The answer IS the row's new state, so the button goes without another read:
    // there is nothing left of this split to fold back a second time.
    await waitFor(() => expect(splitUndoButton()).toBeNull());
  });

  it("offers no undo while the server says the run is not undoable", async () => {
    // `undo_state` is the server's answer, never a guess from the status: a run a
    // later operation superseded must not be offered back.
    planOperationMock.mockResolvedValue(makeOperationPlan());
    submitOperationMock.mockResolvedValue(makeOperation({ undo_state: "unavailable" }));
    renderView(makeState({ report: makeReport([arrangingRow]) }));

    await waitFor(() => expect(splitPreview()).toBeTruthy());
    fireEvent.click(splitActionButton());

    await waitFor(() =>
      expect(detail().querySelector("[data-split-result]")?.textContent).toBe("Done: 3 projects"),
    );
    expect(splitUndoButton()).toBeNull();
  });

  it("offers a viewer none of these controls, and asks for no plan", () => {
    // Catches a door left outside the `canContribute` gate: a READ-only role would
    // start a plan request and then be offered a write.
    renderView(makeState({ report: makeReport([arrangingRow]) }), false);

    expect(detail().querySelector("[data-split-plan]")).toBeNull();
    expect(detail().querySelector("[data-split-action-button]")).toBeNull();
    expect(detail().querySelector("[data-split-dialog]")).toBeNull();
    expect(planOperationMock).not.toHaveBeenCalled();
  });

  it("still sends no shape for an untouched row whose recommendation is enactable", async () => {
    // The other half of the Mf-jsw5 fix: storing a refused recommendation must not
    // start storing the ENACTABLE one. A row nobody chose a shape for keeps the
    // original, byte-identical create body - no `shape` key at all.
    const state = makeState({ report: makeReport([autoSplitTopFolders]) });
    renderView(state);

    const importAs = within(detail()).getByRole("radiogroup", { name: "Import as" });
    expect(
      (within(importAs).getByRole("radio", { checked: true }) as HTMLInputElement).value,
    ).toBe("generic");

    const params = await pressCreate();

    expect(createPlans()).toHaveLength(1);
    expect(params.bundle).toMatchObject({ auto: true });
    expect(params.bundle).not.toHaveProperty("shape");
  });
});

describe("BundleReviewView one queue, one write", () => {
  it("keeps a marker-matched created row in the Already projects segment", () => {
    // The app's own marker is the app's record of having made the project, so
    // the row stays where it always was - unlike a row whose FILES matched, which
    // the list shows (Mf-70eq).
    const markerMatched = makeBundle({
      key: "Marker_created",
      title: "Marker created",
      existing_project_id: "7c1d2e3f-4a5b-4c6d-8e7f-9a0b1c2d3e4f",
      existing_project_name: "Marker created",
      existing_project_match: "marker",
      status: "blocked",
      blocked_reason: "unresolved_directory",
      assets_total: 4,
    });
    renderView(makeState({ report: makeReport([markerMatched]) }));

    // The default segment is Awaiting, and the settled row is not in it.
    expect(screen.getByText("No bundles in this segment.")).toBeTruthy();
    expect(listboxOrNull()).toBeNull();

    showSegment("Already projects");

    expect(rowKeys()).toEqual(["Marker_created"]);
    expect(statusCell("Marker_created")).toBeTruthy();
  });

  it("writes nothing except through the operation surface", async () => {
    // The module surface itself: there is no direct-write call left to make.
    const bundles = await import("../../lib/api/bundles");
    expect("createBundles" in bundles).toBe(false);

    const state = makeState({ report: makeReport([moai, cableClip]) });
    renderView(state);

    // Moving the active row posts nothing: a plan is asked for on PRESS.
    fireEvent.click(rowElement(cableClip.key));
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(submitOperationMock).not.toHaveBeenCalled();

    fireEvent.click(rowElement(moai.key));

    submitOperationMock.mockResolvedValue({
      id: "op-create",
      workflow: "create-project",
      target: moai.key,
      status: "done",
      submitted_by: "ada",
      created_at: "2026-01-01T00:00:00Z",
      started_at: null,
      finished_at: "2026-01-01T00:00:01Z",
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
    });

    // The ONE create: a plan on the press, and the review's action is the only
    // thing that submits - and it submits the plan id, nothing else.
    fireEvent.click(createDoor() as HTMLButtonElement);
    await waitFor(() => expect(createPlans()).toHaveLength(1));
    expect(submitOperationMock).not.toHaveBeenCalled();
    fireEvent.click(
      await screen.findByRole("button", { name: "Create 'Moai statue' from 3 files" }),
    );
    await waitFor(() => expect(submitOperationMock).toHaveBeenCalledTimes(1));
    const [submitted] = submitOperationMock.mock.calls[0];
    expect(Object.keys(submitted).sort()).toEqual(["idempotencyKey", "planId"]);

    // The other two writes the queue owns are the hook's own, and they are the
    // hook's: the queue never reaches past it.
    fireEvent.click(within(detail()).getByRole("button", { name: "Dismiss" }));
    expect(state.dismiss).toHaveBeenCalledWith([moai.key], true);
    expect(state.dismiss).toHaveBeenCalledTimes(1);
  });

  it("offers exactly four bulk doors, none of them a create", async () => {
    const state = makeState({ report: makeReport([moai, cableClip, moaiZip]) });
    renderView(state);

    selectAllShown();

    const actions = screen.getByRole("group", { name: "Bundle actions" });
    // Three buttons and the live count, and not one of them makes a project: a
    // create is one row at a time, through the review the server computed.
    expect(within(actions).getAllByRole("button").map(button => button.textContent)).toEqual([
      "Extract selected archives (1)",
      // Both creatable rows already carry a creator and a licence, so neither
      // names a page with a gap to fill.
      "Enrich selected (0 of 3)",
      "Dismiss selected (3)",
      "Clear selection",
    ]);
    expect(within(actions).queryByRole("button", { name: /create/i })).toBeNull();
    expect(within(actions).getByText("3 bundles selected").getAttribute("aria-live")).toBe(
      "polite",
    );

    // The one create door is in the detail pane, and it is a trigger: pressing it
    // is what asks the server for a plan.
    expect(createPlans()).toHaveLength(0);
    fireEvent.click(createDoor() as HTMLButtonElement);
    await waitFor(() => expect(createPlans()).toHaveLength(1));
  });
});

describe("BundleReviewView on a plain-http origin", () => {
  /**
   * Plain-http looks exactly like this: the API is absent, so `typeof
   * crypto.randomUUID === "function"` is false and a bare call throws TypeError.
   * jsdom ships randomUUID, so a test that does not shadow it proves nothing.
   */
  function withoutRandomUUID(): void {
    Object.defineProperty(globalThis.crypto, "randomUUID", {
      configurable: true,
      value: undefined,
    });
  }

  function restoreRandomUUID(): void {
    Reflect.deleteProperty(globalThis.crypto, "randomUUID");
  }

  afterEach(() => {
    restoreRandomUUID();
  });

  it("renders the queue and the extract door where randomUUID is undefined", async () => {
    // The defect this pins: the extract door mounts `useOperationRun`, which
    // mints its key on the first render - so on a plain-http origin the whole
    // Review view threw before it painted and no operation could be submitted.
    withoutRandomUUID();

    renderView(makeState({ report: makeReport([alphaZip]) }));

    // The queue is on screen with its row, and the detail pane is the row's own.
    expect(rowKeys()).toEqual([ALPHA_KEY]);
    expect(within(detail()).getByRole("heading", { name: "Alpha" })).toBeTruthy();

    // The door the mount would have taken with it.
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Extract and create 'Alpha' from 2 files" }),
      ).toBeTruthy(),
    );
  });
});
