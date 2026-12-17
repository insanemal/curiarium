import React from "react";

// Imported from the domain module, not the `../../lib/api` barrel: `App`'s
// tests replace that barrel with a fixed object, so a new named import from it
// would throw "No export is defined on the mock" (`useTrash` sets the same
// precedent).
import { UnauthorizedError } from "../../lib/api/http";
import { getPlacementQueue, type PlacementQueue } from "../../lib/api/projects";

/** What the Projects-to-move queue owes its view. */
export type PlacementQueueState = {
  queue: PlacementQueue | null;
  /** The first read of this activation is still pending. */
  loading: boolean;
  /** A read in flight while the queue is already on screen; the rows stay until it lands. */
  refreshing: boolean;
  /** The last read's failure sentence. A 401 sets no sentence of its own. */
  error: string | null;
  lastRefreshedAt: number | null;
  refresh: () => Promise<void>;
};

type Props = {
  /** Whether the queue is on screen. Nothing is read while it is not. */
  enabled: boolean;
  /** Bumped by the shell whenever assets change, to refetch what is on screen. */
  assetsVersion?: number;
  /** Narrows the read to one project's tree; a change reads again. */
  projectId?: string;
  onUnauthorized?: () => void;
};

/** The read's own fallback, matching the API's sentence for `GET /projects/placement`. */
const READ_FALLBACK = "Failed to read the projects to move";

function errorText(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}

/**
 * The Projects-to-move queue's one state owner.
 *
 * The read answers from the cached placement answers alone - no pass, no scan -
 * so nothing polls and no timer is armed on app load: the queue reads once per
 * activation and refetches only when it is armed again, when the operator asks
 * (`refresh`, used by Refresh and "Try again"), or when the shell's
 * `assetsVersion` says what is on screen went stale.
 *
 * The failures worth documenting:
 * - A 401 is not a read failure: `onUnauthorized` fires and no sentence is set,
 *   because the session handler decides what the operator sees next.
 * - Any other failure keeps the last good `queue` and sets `error`, so the rows
 *   stay on screen behind the stale notice instead of blanking the queue.
 *
 * No `loaded` flag: a successful read always yields a `PlacementQueue`, so
 * `queue === null` already means "no successful read yet".
 */
export function usePlacementQueue({
  enabled,
  assetsVersion = 0,
  projectId,
  onUnauthorized,
}: Props): PlacementQueueState {
  const [queue, setQueue] = React.useState<PlacementQueue | null>(null);
  const [refreshing, setRefreshing] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [lastRefreshedAt, setLastRefreshedAt] = React.useState<number | null>(null);
  // Newest read wins: a slow read for the previous project or the pre-change
  // cache must never repaint over the answer the screen is now waiting for.
  const seq = React.useRef(0);
  // One read per activation. React.StrictMode invokes the activation effect
  // twice in development; a second read would be a real double request.
  const armed = React.useRef(false);
  // The read the screen last asked for: the project and the assets generation
  // together. Equal means nothing new is wanted.
  const readKey = `${projectId ?? ""}\u0000${assetsVersion}`;
  const lastReadKey = React.useRef(readKey);

  /**
   * `background` means "not the operator's Refresh": the activation read passes
   * true so the button does not flicker busy before the first paint.
   */
  const load = React.useCallback(
    async (background: boolean) => {
      // The screen owns this hook, so a closed queue reads nothing.
      if (!enabled) return;
      const id = ++seq.current;
      if (!background) setRefreshing(true);
      try {
        const answer = await getPlacementQueue(projectId);
        if (id !== seq.current) return;
        setQueue(answer);
        setError(null);
        setLastRefreshedAt(Date.now());
      } catch (err) {
        if (id !== seq.current) return;
        if (err instanceof UnauthorizedError) {
          // A revoked session is not a read failure: let the shell sign out.
          onUnauthorized?.();
          return;
        }
        // The rows stay; the notice says they are the last ones we could read.
        setError(errorText(err, READ_FALLBACK));
      } finally {
        if (id === seq.current && !background) setRefreshing(false);
      }
    },
    [enabled, projectId, onUnauthorized],
  );

  /** The operator's Refresh (and Try again): shows its own in-flight state. */
  const refresh = React.useCallback(() => load(false), [load]);

  React.useEffect(() => {
    if (!enabled) {
      // Leaving the queue resets only the activation guard, so re-entry reads.
      armed.current = false;
      lastReadKey.current = readKey;
      return;
    }
    if (armed.current && lastReadKey.current === readKey) return;
    // The activation read is covered by `loading`; a change of project or
    // assets is a read the operator is waiting on, so it shows in `refreshing`.
    const activation = !armed.current;
    armed.current = true;
    lastReadKey.current = readKey;
    void load(activation);
  }, [enabled, readKey, load]);

  return {
    queue,
    // Before a successful read there is nothing to show, so report the pending
    // state rather than flashing the empty sentence. A failed first read clears
    // it for the retryable error instead. A 401 leaves it true - no sentence is
    // set on purpose and the shell is signing the operator out.
    loading: enabled && queue === null && error === null,
    refreshing,
    error,
    lastRefreshedAt,
    refresh,
  };
}
