// The ONE place a bundle create payload is shaped. Pure and React-free, so the
// wire body is unit-testable without mounting a door, and no second door can
// send a field this module does not build.
//
// A create is one `create-project` operation now: the door posts
// `{ workflow: "create-project", target: <row key>, params: bundleCreateParams(...) }`
// and the server issues the plan. Nothing here reads state, so a payload built
// from the same row and the same operator choices is byte-identical every time.

import type { BundleDetectItem } from "../../lib/api/bundles";
import { SHAPE_COMPOUND, activeShape, importMatches, importShapes, isEnactable } from "./bundleRows";

/** The cover a create asks for: the engine's own choice is the ABSENCE of the
 *  field, so `{ mode: "none" }` is a deliberate "no cover" and not the same
 *  request. */
export type BundleCreateCover = { mode: "asset" | "none"; asset_id?: string | null };

/** The body of one create, as the operation's `params.bundle` carries it. Every
 *  field is optional because an untouched row omits it: a request that never
 *  mentioned `shape` is what lets the server's recommendation stand. */
export type BundleCreatePayload = {
  shape?: string;
  exclude_groups?: string[];
  cover?: BundleCreateCover;
  metadata?: Record<string, string | null>;
  /** The catalogue systems accepted for this row. It is the create item's OWN
   *  key, NEVER a `metadata` key: the server refuses an unknown metadata key and
   *  honours this field only at the top level, so putting it in `metadata` would
   *  both be dropped and fail the write. Omitted when nothing was accepted, so
   *  the server writes nothing. */
  systems?: string[];
  auto?: true;
  name_only?: true;
};

/** The whole `create-project` params object. */
export type BundleCreateParams = {
  name: string;
  bundle: BundleCreatePayload;
};

/** What the operator did on the row. Every field is optional: an untouched row
 *  asks for nothing and gets the server's own answers. */
export type BundleCreateOptions = {
  /** The typed name, already the operator's; blank means "use the suggestion". */
  name?: string | null;
  /** The row's chosen shape, or undefined when the recommendation stands. */
  shape?: string | null;
  /** Group names the operator took out of a compound project. */
  excludeGroups?: readonly string[];
  cover?: BundleCreateCover | null;
  metadata?: Record<string, string | null> | null;
  /** The systems the operator accepted, in the order they were accepted. An
   *  empty or absent list writes nothing: the key is omitted entirely rather
   *  than sent as `[]`, which the server would read as "this project holds no
   *  systems" - a claim an untouched row never makes. */
  systems?: readonly string[] | null;
  /** The one-step AUTO ask, high confidence only. */
  auto?: boolean;
  /** Write the project without a source URL (the name-only door). */
  nameOnly?: boolean;
};

/**
 * The name a create asks for: the operator's when they typed one, otherwise the
 * server's suggestion. One rule, so two doors cannot name the same row
 * differently.
 */
export function bundleCreateName(row: BundleDetectItem, typed?: string | null): string {
  const value = (typed ?? "").trim();
  return value || row.name_suggestion;
}

/** Whether a chosen shape may go on the wire. The server answers
 *  `needs-arrange` and writes nothing for a shape it cannot enact, and the plain
 *  recommendation is omitted so the body stays byte-identical, so only an
 *  enactable override is ever sent. */
function sendableShape(row: BundleDetectItem, chosen: string | null | undefined): string | null {
  if (chosen === null || chosen === undefined) return null;
  // `activeShape` answers with the recommendation when a refetch stopped
  // offering the stored choice, which is why the stored value is compared
  // against it rather than trusted.
  const shape = activeShape(row, chosen);
  if (shape !== chosen) return null;
  // The recommendation is never sent, even when the operator explicitly picked
  // it: omitting it leaves the body byte-identical to the untouched one.
  if (shape === importShapes(row)[0]) return null;
  const match = importMatches(row).find(entry => entry.shape === shape);
  if (match === undefined || !isEnactable(match)) return null;
  return shape;
}

/**
 * One row's create params, with only the fields the operator actually decided.
 *
 * An absent field is not a zero-valued field: omitting `shape` lets the server
 * recommend, omitting `exclude_groups` keeps every group, and omitting `cover`
 * keeps the engine's choice. A blank name falls back to the server's suggestion.
 */
export function bundleCreateParams(
  row: BundleDetectItem,
  options: BundleCreateOptions = {},
): BundleCreateParams {
  const bundle: BundleCreatePayload = {};

  // The shape the create will actually be run as: an override when one is
  // sendable, otherwise the server's own recommendation.
  const activeShapeName = activeShape(row, options.shape ?? undefined);
  const shape = sendableShape(row, options.shape);
  if (shape !== null) bundle.shape = shape;

  const excluded = options.excludeGroups ?? [];
  // Only a compound create has groups to leave out: a manual import takes the
  // whole folder, so it must never carry an exclusion. The test is the shape the
  // create runs AS, so an untouched row on the recommended compound shape still
  // carries the groups the operator unchecked.
  if (activeShapeName === SHAPE_COMPOUND && excluded.length > 0) {
    bundle.exclude_groups = [...excluded];
  }

  if (options.cover) bundle.cover = options.cover;
  if (options.metadata) bundle.metadata = { ...options.metadata };
  // The create item's own key, never inside `metadata` (see
  // `BundleCreatePayload.systems`).
  const systems = options.systems ?? [];
  if (systems.length > 0) bundle.systems = [...systems];
  if (options.auto) bundle.auto = true;
  if (options.nameOnly) bundle.name_only = true;

  return { name: bundleCreateName(row, options.name), bundle };
}
