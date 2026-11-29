import { describe, expect, it } from "vitest";

import type { ProjectBundleDrift, ProjectGroupNode } from "./api/projects";
import {
  attributeMembers,
  idleDrift,
  treeOf,
  usesGroupTree,
  type ProjectGroupTree,
} from "./projectGroups";

const ROOT = "/library/Stagetop";

/** One engine node, everything defaulted so a case states only what it means. */
function node(
  seed: { name: string; path: string; members?: number; children?: ProjectGroupNode[] },
): ProjectGroupNode {
  return {
    name: seed.name,
    path: seed.path,
    models: seed.members ?? 0,
    members: seed.members ?? 0,
    foreign: false,
    separable: false,
    truncated: false,
    children: seed.children ?? [],
  };
}

/** The Stagetop shape: one wave with two children, plus a second wave. */
function stagetopGroups(): ProjectGroupNode[] {
  return [
    node({
      name: "Wave One",
      path: "Wave One",
      children: [
        node({ name: "Core", path: "Wave One/Core", members: 2 }),
        node({ name: "Accessories", path: "Wave One/Accessories", members: 1 }),
      ],
    }),
    node({ name: "Wave Two", path: "Wave Two", members: 1 }),
  ];
}

function drift(overrides: Partial<ProjectBundleDrift> = {}): ProjectBundleDrift {
  return {
    state: "known",
    count: null,
    asset_ids: [],
    root: ROOT,
    groups: stagetopGroups(),
    root_members: 0,
    truncated: false,
    ...overrides,
  };
}

/** The tree for the fixture, or a loud failure when a case lost it. */
function treeOrThrow(value: ProjectGroupTree | null): ProjectGroupTree {
  if (value === null) throw new Error("expected a tree");
  return value;
}

/** A member row: only the two fields the attribution reads. */
function member(id: string, storagePath: string | null): { id: string; storage_path: string | null } {
  return { id, storage_path: storagePath };
}

describe("usesGroupTree", () => {
  it("one top-level group is flat, two are a tree", () => {
    const oneGroup: ProjectGroupTree = {
      root: ROOT,
      groups: [node({ name: "Solo", path: "Solo" })],
      root_members: 0,
      truncated: false,
    };
    expect(usesGroupTree(null)).toBe(false);
    expect(usesGroupTree(oneGroup)).toBe(false);
    expect(usesGroupTree({ ...oneGroup, groups: stagetopGroups() })).toBe(true);
  });
});

describe("treeOf", () => {
  it("answers the served tree for a known state with a root and groups", () => {
    const tree = treeOrThrow(treeOf(drift({ root_members: 3, truncated: true })));
    expect(tree.root).toBe(ROOT);
    expect(tree.groups).toHaveLength(2);
    expect(tree.root_members).toBe(3);
    expect(tree.truncated).toBe(true);
  });

  it("is null for every state the server could not measure", () => {
    // `unknown` is a vanished folder or a zip identity, `not_applicable` is no
    // marker at all, and a state from a newer server is not one this page can
    // read: none of the three may be guessed at as a hierarchy.
    for (const state of ["unknown", "not_applicable", "grew"]) {
      expect(treeOf(drift({ state }))).toBeNull();
    }
  });

  it("is null without a root, or with an empty group list", () => {
    expect(treeOf(drift({ root: null }))).toBeNull();
    expect(treeOf(drift({ root: "   " }))).toBeNull();
    expect(treeOf(drift({ groups: [] }))).toBeNull();
  });
});

describe("idleDrift", () => {
  it("is unknown with a marker, not_applicable without one, and carries an empty tree", () => {
    const withMarker = idleDrift(true);
    expect(withMarker.state).toBe("unknown");
    expect(withMarker.count).toBeNull();
    expect(treeOf(withMarker)).toBeNull();

    const withoutMarker = idleDrift(false);
    expect(withoutMarker.state).toBe("not_applicable");
    expect(withoutMarker.root).toBeNull();
    expect(withoutMarker.groups).toEqual([]);
    expect(withoutMarker.root_members).toBe(0);
    expect(withoutMarker.truncated).toBe(false);
  });
});

describe("attributeMembers", () => {
  it("a member under no declared group climbs to its nearest declared ancestor", () => {
    const tree = treeOrThrow(treeOf(drift()));
    const attribution = attributeMembers(tree, [
      // Core declares a node, so a directory below it climbs to Core.
      member("deep", `${ROOT}/Wave One/Core/extras/bolt.stl`),
      // `Wave One` declares a node but `Wave One/Decals` does not: Decals climbs.
      member("climb", `${ROOT}/Wave One/Decals/decal.stl`),
    ]);

    expect(attribution.byNode.get("Wave One/Core")?.map(row => row.id)).toEqual(["deep"]);
    expect(attribution.byNode.get("Wave One")?.map(row => row.id)).toEqual(["climb"]);
    expect(attribution.root).toEqual([]);
    expect(attribution.outside).toEqual([]);
  });

  it("a member at the walk root is reported as a root member", () => {
    const tree = treeOrThrow(treeOf(drift()));
    const attribution = attributeMembers(tree, [
      member("loose", `${ROOT}/loose.stl`),
      // A directory the tree no longer carries has no declared ancestor at all,
      // so the walk root is the last ancestor standing.
      member("stray", `${ROOT}/Undeclared/stray.stl`),
    ]);

    expect(attribution.root.map(row => row.id)).toEqual(["loose", "stray"]);
    expect(attribution.outside).toEqual([]);
    for (const bucket of attribution.byNode.values()) expect(bucket).toEqual([]);
  });

  it("a member outside the walk root is named, not dropped", () => {
    const tree = treeOrThrow(treeOf(drift()));
    const attribution = attributeMembers(tree, [
      // Membership is independent of location: a member held from another
      // folder is still a member, and the page names it rather than losing it.
      member("elsewhere", "/library/Elsewhere/part.stl"),
      // No usable storage path (an import with no bytes yet) is named too.
      member("nowhere", null),
      member("blank", "  "),
    ]);

    expect(attribution.outside.map(row => row.id)).toEqual(["elsewhere", "nowhere", "blank"]);
    expect(attribution.root).toEqual([]);
    for (const bucket of attribution.byNode.values()) expect(bucket).toEqual([]);
  });

  it("every declared node carries an entry, even an empty one", () => {
    const tree = treeOrThrow(treeOf(drift()));
    const attribution = attributeMembers(tree, [member("one", `${ROOT}/Wave Two/part.stl`)]);

    expect([...attribution.byNode.keys()].sort()).toEqual([
      "Wave One",
      "Wave One/Accessories",
      "Wave One/Core",
      "Wave Two",
    ]);
    expect(attribution.byNode.get("Wave One/Accessories")).toEqual([]);
  });

  it("every loaded member is in exactly one bucket", () => {
    const tree = treeOrThrow(treeOf(drift()));
    const members = [
      member("a", `${ROOT}/Wave One/Core/part.stl`),
      member("b", `${ROOT}/Wave One/Core/part-two.stl`),
      member("c", `${ROOT}/Wave One/Accessories/part.stl`),
      member("d", `${ROOT}/Wave Two/part.stl`),
      member("e", `${ROOT}/root-part.stl`),
      member("f", "/library/Elsewhere/part.stl"),
      member("g", null),
    ];
    const attribution = attributeMembers(tree, members);

    const placed = [
      ...[...attribution.byNode.values()].flat(),
      ...attribution.root,
      ...attribution.outside,
    ];
    const byNodeSum = [...attribution.byNode.values()].reduce(
      (sum, bucket) => sum + bucket.length,
      0,
    );
    expect(placed).toHaveLength(members.length);
    expect(new Set(placed.map(row => row.id)).size).toBe(members.length);
    expect(byNodeSum + attribution.root.length + attribution.outside.length).toBe(members.length);
    expect(attribution.total).toBe(members.length);
  });
});

// The detection engine's shared tree fixture, written by the backend's own test
// so the two sides cannot drift about which member belongs to which node. Read
// through a raw GLOB rather than a static import: the web image's build context
// is `curiarium/web`, so `../../../api/...` does not exist in-container and a
// static import would break the transform - which takes this whole file down
// instead of skipping one cross-tree pin (AGENTS.md guardrail 3). An eager glob
// that matches nothing yields an empty map, so this pin runs on the host and
// skips in the image. Still no `node:fs`.
const FIXTURES = import.meta.glob("../../../api/tests/fixtures/project_groups/*.json", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** One row of the fixture's listing; the flags are optional on purpose. */
type FixtureRow = {
  id: string;
  storage_path?: string | null;
  /** Present on fixtures that mix non-members into the row list. */
  member?: boolean;
  is_member?: boolean;
  is_model?: boolean;
};

type SharedTreeFixture = {
  root: string;
  root_members: number;
  truncated?: boolean;
  groups: ProjectGroupNode[];
  members: FixtureRow[];
};

/** The shared fixture, or null when the repo tree is not visible to this build. */
function sharedFixture(): SharedTreeFixture | null {
  const raw = FIXTURES["../../../api/tests/fixtures/project_groups/tree.json"];
  if (raw === undefined) return null;
  return JSON.parse(raw) as SharedTreeFixture;
}

const fixture = sharedFixture();

/** A row the page actually receives: a held model member, not a neighbour. */
function isMemberRow(row: FixtureRow): boolean {
  if (row.member === false || row.is_member === false) return false;
  if (row.is_model === false) return false;
  return true;
}

function fixtureOrThrow(): SharedTreeFixture {
  if (fixture === null) throw new Error("the shared project_groups fixture is absent");
  return fixture;
}

describe("the shared backend fixture", () => {
  it.skipIf(fixture === null)("the same fixture rolls its owned members up to the served subtree counts", () => {
    const shared = fixtureOrThrow();
    const tree = treeOrThrow(
      treeOf({
        state: "known",
        count: null,
        asset_ids: [],
        root: shared.root,
        groups: shared.groups,
        root_members: shared.root_members,
        truncated: shared.truncated ?? false,
      }),
    );
    const rows = shared.members.filter(isMemberRow).map(row => ({
      id: row.id,
      storage_path: row.storage_path ?? null,
    }));
    const attribution = attributeMembers(tree, rows);

    // The served `members` is a SUBTREE count: each node's own bucket plus every
    // descendant's, so the two sides cannot disagree node for node while the
    // attribution stays own-directory (the deepest declared ancestor).
    function ownCards(declaredNode: ProjectGroupNode): number {
      return attribution.byNode.get(declaredNode.path)?.length ?? -1;
    }
    function subtreeCards(nodes: readonly ProjectGroupNode[]): number {
      return nodes.reduce((sum, child) => sum + ownCards(child) + subtreeCards(child.children), 0);
    }
    function expectSubtreeCounts(nodes: readonly ProjectGroupNode[]): void {
      for (const declaredNode of nodes) {
        expect(ownCards(declaredNode) + subtreeCards(declaredNode.children)).toBe(
          declaredNode.members,
        );
        expectSubtreeCounts(declaredNode.children);
      }
    }
    expect(shared.groups.length).toBeGreaterThan(0);
    expectSubtreeCounts(shared.groups);

    // AC-2's identity, over the TOP level only: the top-level subtree counts plus
    // the root's own bucket are every held model under the walk root.
    const prefix = `${shared.root.replace(/\/+$/, "")}/`;
    const heldUnderRoot = rows.filter(
      row => typeof row.storage_path === "string" && row.storage_path.startsWith(prefix),
    );
    const topLevelCount = shared.groups.reduce((sum, node) => sum + node.members, 0);
    expect(topLevelCount + shared.root_members).toBe(heldUnderRoot.length);

    expect(attribution.root).toHaveLength(shared.root_members);

    // Everything else the listing holds is held from outside the walk root, and
    // the outside bucket names exactly those rows.
    const expectedOutside = rows.filter(
      row => typeof row.storage_path !== "string" || !row.storage_path.startsWith(prefix),
    );
    expect(attribution.outside.map(row => row.id)).toEqual(expectedOutside.map(row => row.id));
    expect(attribution.outside).toHaveLength(1);
    expect(attribution.total).toBe(rows.length);
  });
});
