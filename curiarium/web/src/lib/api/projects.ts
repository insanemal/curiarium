// Projects and their asset membership.

import { authHeaders } from "../auth";
import type { BatchFailure, ListAssetsResult } from "./assets";
import { apiBase } from "./baseUrl";
import { primeListGrants } from "./grantPriming";
import { UnauthorizedError, assertOk, readErrorMessage } from "./http";

/** A collection of assets from any folder. Read-only here: creation is Mf-1sfc. */
export type Project = {
  id: string;
  name: string;
  description: string | null;
  creator: string | null;
  source_url: string | null;
  licence: string | null;
  licence_url: string | null;
  origin: string;
  cover_asset_id: string | null;
  cover_thumb_url: string | null;
  asset_count: number;
  /** The catalogue systems this project's contents are COMPATIBLE with, in the
   *  order the operator stated them and in the spelling the server stored.
   *
   *  MULTI-VALUED, and three facts that look alike must not be merged here: this
   *  is not the maker (`creator` — WHO the files are from, and the folder they
   *  live under) and it is not a tag (the operator's own free-form shorthand).
   *  One system can carry two makers (DragonLock tiles are compatible whichever
   *  set printed them), which is exactly why "what it plugs into" cannot be a
   *  column on the maker. The server canonicalises on write, so a value read
   *  here is already its vocabulary spelling; the client never re-canonicalises
   *  a response. */
  systems: string[];
  /** Free-form per-project metadata as returned by the API (untrusted). */
  metadata_json: Record<string, unknown>;
  /** Sum of the member assets' sizes in bytes. */
  total_size: number;
  created_at: string;
  updated_at: string;
};

/** Partial project edit; an explicit `null` clears a nullable field. */
export type ProjectPatch = {
  name?: string;
  description?: string | null;
  cover_asset_id?: string | null;
  creator?: string | null;
  source_url?: string | null;
  licence?: string | null;
  licence_url?: string | null;
  /** The whole system set, replacing what is stored. Deliberately never
   *  `null`: for a list, `[]` IS the clear, and an absent key is what leaves the
   *  stored set alone server-side — so the client omits the field rather than
   *  sending a null it does not mean. */
  systems?: string[];
};

/**
 * New-project payload for `createProject`. The server's `ProjectIn` is
 * `extra="forbid"`, so only these fields may be sent; `origin` defaults to
 * "own" server-side.
 */
export type ProjectCreate = {
  name: string;
  description?: string | null;
  cover_asset_id?: string | null;
  creator?: string | null;
  source_url?: string | null;
  licence?: string | null;
  licence_url?: string | null;
  origin?: "own" | "imported";
  /** The initial system set; the server canonicalises it on write. */
  systems?: string[];
};

export type ProjectMembersResult = {
  added: string[];
  skipped: string[];
  failed: BatchFailure[];
};

export type ProjectRemovalResult = {
  removed: string[];
  skipped: string[];
  failed: BatchFailure[];
};

export async function listProjects(): Promise<Project[]> {
  const res = await fetch(`${apiBase()}/projects`, { headers: authHeaders() });
  assertOk(res, "Failed to list projects");
  const projects = await res.json();
  await primeListGrants(projects);
  return projects;
}

/** Creates a project. The route answers 201, which `res.ok` already covers. */
export async function createProject(payload: ProjectCreate): Promise<Project> {
  const res = await fetch(`${apiBase()}/projects`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(payload),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Project creation failed"));
  }
  return res.json();
}

export async function listProjectAssets(params: {
  projectId: string;
  q?: string;
  tags?: string[];
  /** Exact creator, case-insensitive; blank is ignored by the server. */
  creator?: string;
  sort?: "name" | "size" | "creator";
  order?: "asc" | "desc";
  limit?: number;
  offset?: number;
}): Promise<ListAssetsResult> {
  const qs = new URLSearchParams();
  if (params.q) qs.set("q", params.q);
  if (params.tags && params.tags.length) qs.set("tags", params.tags.join(","));
  if (params.creator) qs.set("creator", params.creator);
  if (params.sort) qs.set("sort", params.sort);
  if (params.order) qs.set("order", params.order);
  if (typeof params.limit === "number") qs.set("limit", String(params.limit));
  if (typeof params.offset === "number") qs.set("offset", String(params.offset));
  const res = await fetch(
    `${apiBase()}/project/${encodeURIComponent(params.projectId)}/assets?${qs.toString()}`,
    { headers: authHeaders() },
  );
  assertOk(res, "Failed to list project assets");
  const items = await res.json();
  await primeListGrants(items);
  const hasMore = (res.headers.get("X-Has-More") || "").toLowerCase() === "true";
  const nextOffsetRaw = res.headers.get("X-Next-Offset");
  const nextOffset = nextOffsetRaw ? Number(nextOffsetRaw) : undefined;
  return { items, hasMore, nextOffset };
}

export async function updateProject(id: string, patch: ProjectPatch): Promise<Project> {
  const res = await fetch(`${apiBase()}/project/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(patch),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Project update failed"));
  }
  return res.json();
}

export async function deleteProject(id: string): Promise<void> {
  const res = await fetch(`${apiBase()}/project/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: authHeaders(),
  });
  assertOk(res, "Delete project failed");
}

/** Adds assets to a project; per-asset results are reported, not thrown. */
export async function addProjectAssets(
  projectId: string,
  assetIds: string[],
): Promise<ProjectMembersResult> {
  const res = await fetch(`${apiBase()}/project/${encodeURIComponent(projectId)}/assets`, {
    method: "POST",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ asset_ids: assetIds }),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Adding assets to the project failed"));
  }
  return res.json();
}

/**
 * Removes assets from a project. This DELETE deliberately carries a JSON body,
 * so it has to be sent explicitly (the assets themselves are never deleted).
 */
export async function removeProjectAssets(
  projectId: string,
  assetIds: string[],
): Promise<ProjectRemovalResult> {
  const res = await fetch(`${apiBase()}/project/${encodeURIComponent(projectId)}/assets`, {
    method: "DELETE",
    headers: authHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ asset_ids: assetIds }),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, "Removing assets from the project failed"));
  }
  return res.json();
}

/** One node of the detection engine's group tree, as the server serves it.
 *  `path` is walk-root-relative, `models` the engine's on-disk subtree count,
 *  `members` THIS project's held model count for the node. */
export type ProjectGroupNode = {
  name: string;
  path: string;
  models: number;
  members: number;
  foreign: boolean;
  separable: boolean;
  truncated: boolean;
  children: ProjectGroupNode[];
};

/** What the server says about a bundle folder that may have grown since its
 *  project was created. `state` is the server's word for which of the three
 *  cases this is; `count` is null unless `state` is "known", and
 *  `count === asset_ids.length` whenever it is - the number and the action
 *  cannot disagree.
 *
 *  `root`/`groups` are the detection engine's group tree. It is measured on
 *  READ, never backfilled into the marker, so it is empty unless
 *  `state === "known"` - the same walk that answers "how many parts are new"
 *  answers "which folders are they in". */
export type ProjectBundleDrift = {
  state: string; // known | unknown | not_applicable
  count: number | null;
  asset_ids: string[];
  /** The folder the served tree hangs off; null when nothing could be walked. */
  root: string | null;
  groups: ProjectGroupNode[];
  /** Members held directly at the walk root rather than in a named group. */
  root_members: number;
  /** The walk hit its budget, so `groups` describes only part of the folder. */
  truncated: boolean;
};

/**
 * Reads the drift for one project. Deliberately a per-project route rather than
 * a field on `GET /projects`: that list is one statement for many projects and
 * App refetches it on every assets change, while this question is only asked
 * when one project is open and only when it carries a `_bundle` marker.
 */
export async function getProjectBundleDrift(projectId: string): Promise<ProjectBundleDrift> {
  const res = await fetch(
    `${apiBase()}/project/${encodeURIComponent(projectId)}/bundle-drift`,
    { headers: authHeaders() },
  );
  assertOk(res, "Failed to read the project's bundle drift");
  return res.json();
}

/** Why a row placement would move is refused: a maker nobody has confirmed yet.
 *  `maker` is the unconfirmed name the refusal names and `href` is the queue the
 *  operator confirms it in, so the row's own action and the planner's refusal
 *  point at the same place. */
export type PlacementBlocker = { maker: string; href: string };

/** One cached folder the Projects-to-move queue offers. `proposed` is the
 *  destination placement proposes and `rule` the rule that named it - either is
 *  `null` when the cached answer named neither (`PlacementRowOut` declares both
 *  optional and defaults them to `None`), so a row quotes a destination only
 *  when it has one; `maker` is the name the row was read as (if any) and
 *  `blocked` the refusal when an unconfirmed maker is the only thing standing in
 *  the way. `project_id` is the project whose tree covers the row, or `null`
 *  when no project owns it, and `import_area` says whether the row sits strictly
 *  inside the library's configured import area. */
export type PlacementRow = {
  path: string;
  name: string;
  project_id: string | null;
  proposed: string | null;
  maker: string | null;
  rule: string | null;
  import_area: boolean;
  blocked: PlacementBlocker | null;
};

/** What the Projects-to-move queue counted beside its rows. `moves` is the rows a
 *  relocate plan would actually move and `blocked` the rows only an unconfirmed
 *  maker stands in front of; every other bucket says why a row is NOT a queue
 *  row, and a `never_measured` above zero is what lets the client say "run a pass"
 *  instead of "nothing to move". */
export type PlacementCounts = {
  moves: number;
  blocked: number;
  decided: number;
  in_place: number;
  never_measured: number;
  not_candidate: number;
  unreadable: number;
};

/** The Projects-to-move queue: the rows, the counts beside them, and the
 *  `import_area` folder every row's own flag was decided against. */
export type PlacementQueue = {
  rows: PlacementRow[];
  counts: PlacementCounts;
  import_area: string;
};

/** One project whose adopt plan would add files. `root` is the storage-relative
 *  folder the project's marker names, `count` is exactly what the adopt plan
 *  answers as `review.members`, and `sample` is the first three of those files'
 *  storage paths. */
export type AdoptionRow = {
  project_id: string;
  name: string;
  root: string;
  count: number;
  sample: string[];
};

/** What the Files-not-in-their-project queue counted: `projects` is `len(rows)`
 *  and `files` the sum of every row's `count`; `unreadable` is the projects whose
 *  marker names no walkable folder, a census that cannot be measured rather than
 *  a zero. */
export type AdoptionCounts = { projects: number; files: number; unreadable: number };

/** The Files-not-in-their-project queue: one row per project whose adopt plan
 *  would add files, with the plan's own count. */
export type AdoptionQueue = { rows: AdoptionRow[]; counts: AdoptionCounts };

/**
 * Reads the Projects-to-move queue: what placement would MOVE, from the cached
 * answers alone - no pass and no walk. `projectId` narrows the read to that
 * project's walk root; a project whose marker names no walkable folder answers an
 * empty queue. The move a row opens is a relocate plan, never anything this read
 * does. READ on the server, so a viewer reads it.
 */
export async function getPlacementQueue(projectId?: string): Promise<PlacementQueue> {
  const query = projectId ? `?project=${encodeURIComponent(projectId)}` : "";
  const res = await fetch(`${apiBase()}/projects/placement${query}`, { headers: authHeaders() });
  assertOk(res, "Failed to read the projects to move");
  return res.json();
}

/**
 * Reads the Files-not-in-their-project queue: each project's adopt census, the
 * count an adopt plan would add. One read for the whole library, and no file
 * opened, probed or stat'ed. READ on the server, so a viewer reads it while the
 * adopt itself stays CONTRIBUTE.
 */
export async function getAdoptionQueue(): Promise<AdoptionQueue> {
  const res = await fetch(`${apiBase()}/projects/adoptions`, { headers: authHeaders() });
  assertOk(res, "Failed to read the files waiting to be adopted");
  return res.json();
}
