import {
  FilePlus2,
  FileWarning,
  FolderInput,
  FolderUp,
  ListChecks,
  PackageSearch,
  Tags,
  Trash2,
  type LucideIcon,
} from "lucide-react";

import { roleAtLeast, type Role } from "../../lib/auth";
// The queue key set is part of the URL map (`/review/:queue`), so the type lives
// with the router and this module reads it from there: one definition, and a key
// that has no route cannot be added here.
import type { ReviewQueueKey } from "../../lib/route";

/** One row of the Review group: which queue, what it is called, who may see it. */
export type ReviewQueue = {
  key: ReviewQueueKey;
  label: string;
  minRole: Role;
  icon: LucideIcon;
};

/**
 * One row per queue; later slices add their queue here rather than to the JSX.
 * `minRole` is per row because the queues' own routes differ: creating or
 * dismissing a bundle is CONTRIBUTE, while `GET /operations?workflow=mount-import`
 * is READ - a viewer already reads the ledger, so the queue must not delete a
 * proven read surface. `GET /assets?missing=true` and the `library-scan`
 * operation row are READ too, so a viewer reads the missing queue; only the
 * rescan it offers is a CONTRIBUTE. A role below a row's threshold simply does
 * not see that row.
 *
 * Trash follows the same split: `GET /trash` is require_read, so a viewer reads
 * the queue, while `POST /trash/purge` is require_admin - so the queue hides its
 * Empty trash control below admin rather than disabling it.
 *
 * Operations is the same split once more: `GET /operations` is READ, so a viewer
 * reads every workflow's history; only Cancel and Undo are CONTRIBUTE, and the
 * queue hides those two from a viewer rather than disabling them.
 *
 * Makers & Systems follows it: the vocabulary GETs are READ, so a viewer reads
 * the queue, while every decision and settings save is CONTRIBUTE/ADMIN and the
 * queue hides its controls below contributor.
 *
 * Both appended queues are the same split once more: `GET /projects/placement`
 * and `GET /projects/adoptions` are READ, so a viewer reads the queue while
 * every move and every add is CONTRIBUTE-or-hidden inside it. Their rows were
 * appended LAST so no role's fallback default moved. The placement rows say
 * move/moved and never "file"; the adoption queue keeps `file` as a NOUN, which
 * is why its label names the files themselves.
 */
export const QUEUES: readonly ReviewQueue[] = [
  { key: "bundles", label: "Bundles to confirm", minRole: "contributor", icon: PackageSearch },
  { key: "imports", label: "Imports running", minRole: "viewer", icon: FolderUp },
  { key: "missing", label: "Missing files", minRole: "viewer", icon: FileWarning },
  { key: "trash", label: "Trash", minRole: "viewer", icon: Trash2 },
  { key: "operations", label: "Operations", minRole: "viewer", icon: ListChecks },
  { key: "vocabulary", label: "Makers & Systems", minRole: "viewer", icon: Tags },
  { key: "placement", label: "Projects to move", minRole: "viewer", icon: FolderInput },
  { key: "adoptions", label: "Files not in their project", minRole: "viewer", icon: FilePlus2 },
];

/**
 * The rows this role may see, in table order. An unknown (`null`) role is below
 * every threshold, so it sees nothing - the same fail-closed rule as the
 * capabilities in `App.tsx`.
 */
export function visibleQueues(role: Role | null | undefined): ReviewQueue[] {
  return QUEUES.filter(queue => roleAtLeast(role ?? null, queue.minRole));
}

/**
 * Which queue a destination actually opens. The stored key can belong to a role
 * the session no longer holds (a demotion, or `bundles` stored while `role` is
 * still `null`), so the key is resolved against the visible rows before anything
 * renders or fetches: an invisible key falls back to the first visible row, and
 * a role with no visible row resolves to `null` - no Review destination at all.
 */
export function resolveQueue(
  role: Role | null | undefined,
  key: ReviewQueueKey | null | undefined,
): ReviewQueueKey | null {
  const visible = visibleQueues(role);
  if (!visible.length) return null;
  if (key != null && visible.some(queue => queue.key === key)) return key;
  return visible[0].key;
}

/** The row's own label, for the surfaces that name a queue outside the tablist
 *  (the status bar's destination text). A token with no row reads verbatim
 *  rather than disappearing. */
export function queueLabel(key: ReviewQueueKey): string {
  return QUEUES.find(queue => queue.key === key)?.label ?? key;
}
