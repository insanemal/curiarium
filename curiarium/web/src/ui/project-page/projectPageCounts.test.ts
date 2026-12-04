import { describe, expect, it } from "vitest";

import type { OperationGroup, OperationPlan, OperationReview } from "../../lib/api/operations";
import type { ProjectGroupNode } from "../../lib/api/projects";
import { attributeMembers, type ProjectGroupTree } from "../../lib/projectGroups";
import { actionLabel } from "../operations/operationView";
import {
  groupLabelsOf,
  loadedOf,
  nodeCounts,
  OUTSIDE_GROUP,
  pendingOf,
  pendingRowsOf,
  projectPageNumbers,
  subtreeCounts,
  TOP_LEVEL_GROUP,
} from "./projectPageCounts";

/**
 * The Stagetop fixture, with the numbers the screen has to agree on.
 *
 * These are the real project's numbers, from the live library and the mockup
 * (`mockups/shots/04-project-stagetop.png`):
 *
 * - 60 files are in the project, in two top-level groups: Wave One 45
 *   (Accessories 5, Core 3, Legs 5, PlayTiles 23 with five children, Rails 9) and
 *   Wave 1.5 15;
 * - 171 files are under `import/Stagetop` and not in the project: eight named
 *   groups plus twelve loose files at the folder's root;
 * - so the folder measures 231 files: 60 in the project and 171 waiting.
 *
 * Every assertion below is an EQUALITY between two readers of those numbers, and
 * that is the point: before this module the header said 60 (files), the drift
 * panel said 150 (models), the plan said 171 (files) and the button said "in 8
 * groups" against a plan with 9 group entries (CRITIQUE F1, F2, F3).
 */
const ROOT = "import/Stagetop";

/** A node whose path is set explicitly, children included. */
function at(path: string, name: string, children: ProjectGroupNode[] = []): ProjectGroupNode {
  return {
    name,
    path,
    models: 0,
    members: membersOf(children),
    foreign: false,
    separable: false,
    truncated: false,
    children,
  };
}

function membersOf(nodes: readonly ProjectGroupNode[]): number {
  return nodes.reduce((total, child) => total + child.members, 0);
}

/** Wave One with its five children, and Wave 1.5: 60 files, 2 top-level groups. */
const STAGETOP_GROUPS: ProjectGroupNode[] = [
  at("StageTop Wave One - Personal Use", "StageTop Wave One - Personal Use", [
    at("StageTop Wave One - Personal Use/Accessories", "Accessories"),
    at("StageTop Wave One - Personal Use/Core", "Core"),
    at("StageTop Wave One - Personal Use/Legs", "Legs"),
    at("StageTop Wave One - Personal Use/PlayTiles", "PlayTiles", [
      at("StageTop Wave One - Personal Use/PlayTiles/1x1", "1x1"),
      at("StageTop Wave One - Personal Use/PlayTiles/2x2", "2x2"),
      at("StageTop Wave One - Personal Use/PlayTiles/4x4", "4x4"),
      at("StageTop Wave One - Personal Use/PlayTiles/Blank", "Blank"),
      at("StageTop Wave One - Personal Use/PlayTiles/Accessory", "Accessory"),
    ]),
    at("StageTop Wave One - Personal Use/Rails", "Rails"),
  ]),
  at("Wave 1.5", "Wave 1.5"),
];

const STAGETOP_TREE: ProjectGroupTree = {
  root: ROOT,
  groups: STAGETOP_GROUPS,
  root_members: 0,
  truncated: false,
};

/** Own-member counts per declared node path, exactly as the attribution reports. */
const OWN: Record<string, number> = {
  "StageTop Wave One - Personal Use": 0,
  "StageTop Wave One - Personal Use/Accessories": 5,
  "StageTop Wave One - Personal Use/Core": 3,
  "StageTop Wave One - Personal Use/Legs": 5,
  "StageTop Wave One - Personal Use/PlayTiles": 0,
  "StageTop Wave One - Personal Use/PlayTiles/1x1": 4,
  "StageTop Wave One - Personal Use/PlayTiles/2x2": 4,
  "StageTop Wave One - Personal Use/PlayTiles/4x4": 3,
  "StageTop Wave One - Personal Use/PlayTiles/Blank": 8,
  "StageTop Wave One - Personal Use/PlayTiles/Accessory": 4,
  "StageTop Wave One - Personal Use/Rails": 9,
  "Wave 1.5": 15,
};

/** One member per file: a storage path under the folder is the whole input. */
function members(): { id: string; storage_path: string }[] {
  const rows: { id: string; storage_path: string }[] = [];
  let index = 0;
  for (const [path, count] of Object.entries(OWN)) {
    for (let n = 0; n < count; n += 1) {
      index += 1;
      rows.push({ id: `asset-${index}`, storage_path: `${ROOT}/${path}/part-${n}.stl` });
    }
  }
  return rows;
}

/**
 * The adopt plan's review: 171 files, eight named groups, twelve loose.
 *
 * `groups` is the server's census - keyed by the bundle-relative first path
 * segment, with `""` for the files at the folder's root - so it holds NINE
 * entries for eight groups. Counting `groups.length` as the group count is the
 * exact mistake CRITIQUE F1 records.
 */
const PLAN_GROUPS: OperationGroup[] = [
  { name: "Community Wave", members: 20, models: 20 },
  { name: "PRUSA USERS ONLY", members: 9, models: 9 },
  { name: "StageTop 2 Ready Pack", members: 4, models: 4 },
  { name: "StageTop Wave One - Personal Use", members: 11, models: 11 },
  { name: "Wave 2", members: 20, models: 20 },
  { name: "Wave 3", members: 32, models: 32 },
  { name: "Wave 3.5", members: 32, models: 32 },
  { name: "Wave 4", members: 31, models: 31 },
  { name: "", members: 12, models: 12 },
];

function review(overrides: Partial<OperationReview> = {}): OperationReview {
  return {
    workflow: "adopt",
    target: "98c6c51f-0f8d-4fc9-917d-470b010f411d",
    moves: 0,
    creates: 0,
    adopts: 171,
    deletes: 0,
    members: 171,
    groups: PLAN_GROUPS,
    by_role: { model: 171, image: 0, text: 0, archive: 0, other: 0 },
    cover: null,
    excluded: [],
    existing_project_id: "98c6c51f-0f8d-4fc9-917d-470b010f411d",
    existing_project_name: "Stagetop",
    move_list: [],
    projects: [],
    ...overrides,
  };
}

function plan(overrides: Partial<OperationReview> = {}): OperationPlan {
  return {
    plan_id: "plan-stagetop",
    workflow: "adopt",
    target: "98c6c51f-0f8d-4fc9-917d-470b010f411d",
    steps: [
      { index: 0, op: "adopt", summary: "add 171 file(s) to project 'Stagetop'" },
      { index: 1, op: "refresh-groups", summary: "refresh the project's 9 group(s) from the folder" },
      { index: 2, op: "verify-members", summary: "verify 171 member file(s) landed in the project" },
    ],
    review: review(overrides),
  };
}

describe("the reconciliation", () => {
  const rows = members();
  const attribution = attributeMembers(STAGETOP_TREE, rows);
  const numbers = projectPageNumbers({
    projectAssetCount: 60,
    attribution,
    tree: STAGETOP_TREE,
    plan: plan(),
  });

  it("reads the fixture as the server and the mockup state it", () => {
    expect(rows).toHaveLength(60);
    expect(STAGETOP_TREE.groups).toHaveLength(2);
    expect(numbers.groups).toBe(2);
    expect(plan().review.members).toBe(171);
    expect(plan().review.groups).toHaveLength(9);
  });

  it("the header's file count is the attribution's three buckets, and nothing else", () => {
    // AC-1: header.files === project.asset_count === sum(byNode) + root + outside
    expect(numbers.files).toBe(60);
    expect(numbers.inNodes).toBe(60);
    expect(numbers.root).toBe(0);
    expect(numbers.outside).toBe(0);
    expect(numbers.inNodes + numbers.root + numbers.outside).toBe(numbers.files);
    // ... and the sum the tree renders is the same 60: 45 + 15.
    const subtrees = subtreeCounts(STAGETOP_GROUPS, nodeCounts(attribution).own);
    expect(subtrees.get("StageTop Wave One - Personal Use")).toBe(45);
    expect(subtrees.get("Wave 1.5")).toBe(15);
    const topLevel = STAGETOP_TREE.groups.reduce(
      (total, group) => total + (subtrees.get(group.path) ?? 0),
      0,
    );
    expect(topLevel + numbers.root + numbers.outside).toBe(numbers.files);
  });

  it("the plan's file count is its own partition, and the loose bucket is not a group", () => {
    // AC-1: pending.files === review.members === sum(review.groups[].members)
    const sum = plan().review.groups.reduce((total, group) => total + group.members, 0);
    expect(numbers.pending).toBe(171);
    expect(numbers.pending).toBe(plan().review.members);
    expect(sum).toBe(plan().review.members);
    // Eight groups, not nine: `""` is the loose bucket.
    expect(numbers.pendingGroups).toBe(8);
    expect(numbers.pendingGroups).toBe(plan().review.groups.filter(g => g.name !== "").length);
    expect(numbers.pendingGroups! + 1).toBe(plan().review.groups.length);
    expect(numbers.pendingLoose).toBe(12);
    // The partition closes on FILES: the named groups' members plus the loose
    // bucket. `pendingGroups` is a count of groups, so it must never be added to
    // a count of files.
    const namedFileSum = PLAN_GROUPS.filter(group => group.name !== "").reduce(
      (total, group) => total + group.members,
      0,
    );
    expect(namedFileSum + numbers.pendingLoose!).toBe(numbers.pending!);
    expect(numbers.pendingGroups).not.toBe(numbers.pending);
  });

  it("the tree's pending rows sum to the plan's total, loose last", () => {
    const pendingRows = pendingRowsOf(PLAN_GROUPS);
    expect(pendingRows.map(row => row.name)).toEqual([
      "Community Wave",
      "PRUSA USERS ONLY",
      "StageTop 2 Ready Pack",
      "StageTop Wave One - Personal Use",
      "Wave 2",
      "Wave 3",
      "Wave 3.5",
      "Wave 4",
      "Loose files",
    ]);
    expect(pendingRows.reduce((total, row) => total + row.members, 0)).toBe(numbers.pending);
    expect(pendingRows.filter(row => row.loose).map(row => row.members)).toEqual([12]);
    // The `+n` labels the tree draws, as strings, are the plan's numbers.
    expect(pendingRows.map(row => `+${row.members}`)).toEqual([
      "+20",
      "+9",
      "+4",
      "+11",
      "+20",
      "+32",
      "+32",
      "+31",
      "+12",
    ]);
  });

  it("the Add N files label states the same two numbers as the banner", () => {
    // AC-1: the label's file count is `pending.files` and its group count is
    // `pending.groups`. One shared function draws the button, so this is the only
    // place the two spellings could drift.
    const label = actionLabel("adopt", plan().review);
    expect(label).toBe("Add 171 files in 8 groups");
    const match = /^Add (\d+) files in (\d+) groups?$/.exec(label);
    expect(match).not.toBeNull();
    expect(Number(match![1])).toBe(numbers.pending);
    expect(Number(match![2])).toBe(numbers.pendingGroups);
  });

  it("the folder's measured total is what the project holds under it plus what is pending", () => {
    // AC-1: folder === in-folder + pending. 231 is the count of files under
    // `import/Stagetop` on the live library.
    expect(numbers.inFolder).toBe(60);
    expect(numbers.folder).toBe(231);
    expect(numbers.folder).toBe(numbers.inFolder + numbers.pending!);
  });

  it("a fully loaded project says nothing about being partial", () => {
    expect(loadedOf(numbers.loaded, numbers.files)).toBeNull();
    expect(loadedOf(40, 60)).toBe("40 of 60 loaded");
  });
});

describe("the buckets a project count must not lose", () => {
  /** A folder with one declared group, one file at its root and one member from
   *  elsewhere in the library. */
  const groups = [at("Pack", "Pack")];
  const tree: ProjectGroupTree = { root: ROOT, groups, root_members: 1, truncated: false };
  const rows = [
    { id: "in-group", storage_path: `${ROOT}/Pack/part.stl` },
    { id: "at-root", storage_path: `${ROOT}/loose.stl` },
    { id: "elsewhere", storage_path: "import/Other/part.stl" },
  ];

  it("counts every loaded member exactly once", () => {
    const attribution = attributeMembers(tree, rows);
    const numbers = projectPageNumbers({
      projectAssetCount: 3,
      attribution,
      tree,
      plan: null,
    });
    expect(numbers.inNodes).toBe(1);
    expect(numbers.root).toBe(1);
    expect(numbers.outside).toBe(1);
    expect(numbers.inNodes + numbers.root + numbers.outside).toBe(numbers.files);
    expect(numbers.loaded).toBe(3);
    // Nothing was planned, so every pending number is unknown - not zero.
    expect(numbers.pending).toBeNull();
    expect(numbers.pendingGroups).toBeNull();
    expect(numbers.pendingLoose).toBeNull();
    expect(numbers.folder).toBeNull();
  });

  it("labels the Group cell with the node, `Top level` or `Not in this folder`", () => {
    const labels = groupLabelsOf(groups, attributeMembers(tree, rows));
    expect(labels.get("in-group")).toBe("Pack");
    expect(labels.get("at-root")).toBe(TOP_LEVEL_GROUP);
    expect(labels.get("at-root")).toBe("Top level");
    expect(labels.get("elsewhere")).toBe(OUTSIDE_GROUP);
    expect(labels.get("elsewhere")).toBe("Not in this folder");
  });
});

describe("pendingOf", () => {
  it("is null without a plan, so an unknown count renders as a dash and never a zero", () => {
    expect(pendingOf(null)).toBeNull();
    expect(pendingOf(undefined)).toBeNull();
  });

  it("counts named groups and names the loose bucket separately", () => {
    expect(pendingOf(plan())).toEqual({ files: 171, groups: 8, loose: 12 });
  });

  it("reads a plan with no loose bucket as groups.length, not groups.length - 1", () => {
    // `_group_of` only emits `""` when the folder HAS files at its root, so a
    // folder whose parts all sit in named folders has no loose entry. Counting
    // `groups.length - 1` would then lose a group.
    const noLoose = plan({
      groups: PLAN_GROUPS.filter(group => group.name !== ""),
      members: 159,
    });
    expect(pendingOf(noLoose)).toEqual({ files: 159, groups: 8, loose: 0 });
    expect(actionLabel("adopt", noLoose.review)).toBe("Add 159 files in 8 groups");
  });

  it("keeps a group with nothing pending out of the tree's rows", () => {
    // F3: the tree used to print "Community Wave 0" beside a banner offering
    // twenty of its files. A `+0` row is no row at all.
    const rows = pendingRowsOf([
      { name: "Full", members: 0, models: 0 },
      { name: "Half", members: 4, models: 4 },
      { name: "", members: 0, models: 0 },
    ]);
    expect(rows.map(row => row.name)).toEqual(["Half"]);
    expect(rows.some(row => row.members === 0)).toBe(false);
  });
});

describe("subtreeCounts", () => {
  it("rolls children up, so a collapsed row is honest about what is inside it", () => {
    const attribution = attributeMembers(STAGETOP_TREE, members());
    const subtrees = subtreeCounts(STAGETOP_GROUPS, nodeCounts(attribution).own);
    expect(subtrees.get("StageTop Wave One - Personal Use/PlayTiles")).toBe(23);
    expect(subtrees.get("StageTop Wave One - Personal Use/PlayTiles/1x1")).toBe(4);
    // The wire's own `node.members` is the engine's on-disk count, not this
    // project's; the tree must never read it for a count.
    expect(subtrees.get("StageTop Wave One - Personal Use/Accessories")).toBe(5);
  });
});
