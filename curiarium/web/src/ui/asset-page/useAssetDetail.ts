import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

// Domain modules, never the `../../lib/api` barrel: App's own suites replace
// that barrel with a fixed object, and a named import the mock lacks throws
// "No export is defined on the mock" in files outside this ticket's touch-set.
// The barrel's `getAsset` export stays for the rest of the app.
import { AssetNotFoundError, getAsset, type Asset } from "../../lib/api/assets";
import { UnauthorizedError } from "../../lib/api/http";

export type AssetDetailState = {
  /** `[]` while loading or for a row the API does not have; `[row]` once read. */
  items: Asset[];
  setItems: Dispatch<SetStateAction<Asset[]>>;
  asset: Asset | null;
  loading: boolean;
  /** The API said 404 (`AssetNotFoundError`), which is a page state of its own. */
  notFound: boolean;
  /** Any other failure, worded for the page's retryable error surface. */
  error: string | null;
  /** One more `GET /asset/{id}`, for after an extract changed the row. */
  reload: () => Promise<void>;
};

type Options = {
  /** The shell owns the signed-out screen; this hook only reports the news. */
  onUnauthorized?: () => void;
};

const FALLBACK_ERROR = "Could not load this asset.";

/**
 * The asset page's one read: `GET /asset/{id}` for the row a `/asset/<id>`
 * deep link names.
 *
 * The row is held as a ONE-ELEMENT LIST, not as a single object, because
 * `useAssetActions` is fed `items`/`setItems` exactly as the grid feeds it. That
 * is what makes every write the page offers - rename, tags, details, folder,
 * supporting files, prepared print - run the grid's own optimistic-reconcile
 * code path rather than a copy of it that has to be kept in step. A page is a
 * result set of one row, and `asset` is derived from it so a write through
 * `setItems` repaints the facts panel.
 *
 * The read is keyed to the id (and to an explicit `reload()`), never to a timer:
 * an asset page is a snapshot of one row, and a library that changes elsewhere
 * is announced by App's version counters, not by this hook polling.
 */
export function useAssetDetail(id: string, { onUnauthorized }: Options): AssetDetailState {
  const [items, setItems] = useState<Asset[]>([]);
  // Starts true: the first paint of a deep link must be the loading line, never
  // an empty page that looks like a row with no facts.
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The row, derived from the list - never a second copy of it.
  const asset = items[0] ?? null;

  // The id whose read has settled. `reload` reads it to decide whether the page
  // already paints a row: a reload must NOT flicker `loading` back on, because
  // the row staying put is the whole reason to re-read after an extract.
  const settledId = useRef<string | null>(null);
  // The id this render is about, read again INSIDE the async body after the
  // await. An `id` change makes an in-flight answer stale, and a stale answer
  // must never set state.
  const currentId = useRef(id);
  currentId.current = id;
  // Same idea for unmount. An effect (not a bare `useRef(true)`) so React 18
  // StrictMode's development remount re-arms it instead of leaving the page
  // permanently "unmounted".
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // The caller may pass a fresh callback identity every render; the read must
  // not restart, nor re-run, because of it.
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  const load = useCallback(async (targetId: string, keepPainted: boolean): Promise<void> => {
    // A reload leaves the painted row alone: `loading` is only raised by a read
    // that has nothing to show yet.
    if (!keepPainted) setLoading(true);
    try {
      const row = await getAsset(targetId);
      if (!mounted.current || currentId.current !== targetId) return;
      settledId.current = targetId;
      setItems([row]);
      setNotFound(false);
      setError(null);
    } catch (err) {
      if (!mounted.current || currentId.current !== targetId) return;
      if (err instanceof UnauthorizedError) {
        // No rollback and no error surface: the shell replaces the screen.
        unauthorizedRef.current?.();
        return;
      }
      if (err instanceof AssetNotFoundError) {
        // Not an error: an id the library does not hold is a page state, and
        // `NotFound` is the screen for it (the rail and the bar stay, because
        // App renders them outside every screen).
        setNotFound(true);
        setItems([]);
        return;
      }
      setError(err instanceof Error && err.message.trim() ? err.message : FALLBACK_ERROR);
    } finally {
      if (mounted.current && currentId.current === targetId) setLoading(false);
    }
  }, []);

  // One read per id. `walked` is the guard, the same idiom `useAssetList` uses
  // for its pile key: React.StrictMode invokes this effect twice for one mount,
  // and the second invocation must not be a second GET of the same row. A
  // reload deliberately does NOT go through here - it calls `load` directly, so
  // the guard never blocks it.
  const walked = useRef<string | null>(null);
  useEffect(() => {
    if (walked.current === id) return;
    walked.current = id;
    void load(id, settledId.current === id);
  }, [id, load]);

  const reload = useCallback(
    () => load(id, settledId.current === id),
    [id, load],
  );

  return { items, setItems, asset, loading, notFound, error, reload };
}
