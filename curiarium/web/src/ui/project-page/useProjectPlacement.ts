import React from "react";

// Imported from the domain modules, not the `../../lib/api` barrel: `App`'s
// tests replace that barrel with a fixed object, so a new named import from it
// would throw "No export is defined on the mock" (`useTrash` sets the same
// precedent).
import { UnauthorizedError } from "../../lib/api/http";
import { getPlacementQueue, type PlacementRow } from "../../lib/api/projects";

/** What the per-project placement door owes its header. */
export type ProjectPlacement = {
  /** The row placement answered for THIS project's folder, or null when there
   *  is nothing to do about it (already in place, never measured, refused for
   *  another reason) or the read has not landed. */
  row: PlacementRow | null;
  /** The library's effective import-area folder name, for the row's own label. */
  importArea: string;
  loading: boolean;
  error: string | null;
};

type Options = {
  projectId: string;
  /** Armed only for a contributor on a project that carries a `_bundle` marker. */
  enabled: boolean;
  /** Bumped by the shell whenever assets change, to re-read the one row. */
  assetsVersion: number;
  onUnauthorized?: () => void;
};

/** The read's own fallback, matching the API's sentence for `GET /projects/placement`. */
const READ_FALLBACK = "Failed to read the projects to move";

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

/**
 * The placement answer for ONE project's folder.
 *
 * The read answers from the cached placement answers alone - no pass, no scan -
 * so nothing polls and no timer is armed: the door reads once per activation
 * and re-reads only when the project or the shell's `assetsVersion` changes
 * (the page's own refresh signal after a move completes).
 *
 * The failures worth documenting:
 * - A 401 is not a read failure: `onUnauthorized` fires and no sentence is set,
 *   because the session handler decides what the operator sees next.
 * - Any other failure sets `error` and leaves `row` null: a read that failed
 *   must never leave a stale door on screen claiming a move is possible.
 */
export function useProjectPlacement({
  projectId,
  enabled,
  assetsVersion,
  onUnauthorized,
}: Options): ProjectPlacement {
  const [row, setRow] = React.useState<PlacementRow | null>(null);
  const [importArea, setImportArea] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  // Newest read wins: a slow read for the previous project or the pre-change
  // cache must never repaint over the answer the header is now waiting for.
  const seq = React.useRef(0);
  // One read per activation. React.StrictMode invokes the activation effect
  // twice in development; a second read would be a real double request.
  const armed = React.useRef(false);
  // The read the header last asked for: the project and the assets generation
  // together. Equal means nothing new is wanted.
  const readKey = `${projectId}\u0000${assetsVersion}`;
  const lastReadKey = React.useRef(readKey);

  const load = React.useCallback(async () => {
    if (!enabled) return;
    const id = ++seq.current;
    setLoading(true);
    try {
      const answer = await getPlacementQueue(projectId);
      if (id !== seq.current) return;
      setRow(answer.rows[0] ?? null);
      setImportArea(answer.import_area);
      setError(null);
    } catch (err) {
      if (id !== seq.current) return;
      // No stale door: a failed read answers no row.
      setRow(null);
      setImportArea("");
      if (err instanceof UnauthorizedError) {
        onUnauthorized?.();
        return;
      }
      setError(errorText(err, READ_FALLBACK));
    } finally {
      if (id === seq.current) setLoading(false);
    }
  }, [enabled, projectId, onUnauthorized]);

  React.useEffect(() => {
    if (!enabled) {
      // Leaving the armed state resets the activation guard, so re-entry reads,
      // and clears any row the header was showing.
      armed.current = false;
      lastReadKey.current = readKey;
      seq.current += 1;
      setRow(null);
      setImportArea("");
      setError(null);
      setLoading(false);
      return;
    }
    if (armed.current && lastReadKey.current === readKey) return;
    armed.current = true;
    lastReadKey.current = readKey;
    void load();
  }, [enabled, readKey, load]);

  return { row, importArea, loading, error };
}
