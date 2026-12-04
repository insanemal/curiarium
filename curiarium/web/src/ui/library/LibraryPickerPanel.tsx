import { Search } from "lucide-react";
import { useCallback, useRef, useState, type ReactElement } from "react";

import { listAssets, type Asset } from "../../lib/api";
import { typeLabelFor } from "../../lib/assetKinds";
import Button from "../primitives/Button";

type Props = {
  /** The project a pick joins; its members are shown ticked and disabled. */
  projectId: string;
  /** Every id already on the project, so it cannot be added twice. */
  memberIds: ReadonlySet<string>;
  /** The current selection. Controlled, because the dialog's footer labels its
   *  own submit button from it. */
  selected: readonly string[];
  onSelectedChange: (ids: string[]) => void;
  onUnauthorized?: () => void;
  /** A pick is being written, so the list stops taking new ticks. */
  busy?: boolean;
};

const PAGE_SIZE = 100;

/**
 * The library, as a tick list, for adding existing files to a project.
 *
 * Extracted from the deleted `ProjectLanding.tsx` so the ONE Add files dialog can
 * offer "From the library…" as a fifth source. It is deliberately a picker and
 * not a second listing: it reads `GET /assets` one page at a time, marks the
 * project's existing members as already-there, and reports the tick set up - it
 * owns no submit and no dialog.
 *
 * The library has no infinite scroll here on purpose: a modal that fetches while
 * the operator scrolls makes "Load more" ambiguous with "search". One explicit
 * control, one page at a time.
 */
export default function LibraryPickerPanel({
  projectId,
  memberIds,
  selected,
  onSelectedChange,
  onUnauthorized,
  busy = false,
}: Props): ReactElement {
  const [query, setQuery] = useState("");
  const [items, setItems] = useState<Asset[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [nextOffset, setNextOffset] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Read through refs so the page loaders keep stable identities: a fresh
  // callback every render would re-issue the first page.
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  const projectRef = useRef(projectId);
  projectRef.current = projectId;

  const load = useCallback(async (q: string, offset: number, append: boolean) => {
    const res = await listAssets({ q: q || undefined, limit: PAGE_SIZE, offset });
    setItems(previous => (append ? [...previous, ...res.items] : res.items));
    setHasMore(res.hasMore);
    setNextOffset(res.nextOffset ?? null);
  }, []);

  const search = async (event?: { preventDefault: () => void }) => {
    event?.preventDefault();
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      await load(query, 0, false);
    } catch (err) {
      if (isUnauthorized(err)) {
        unauthorizedRef.current?.();
        return;
      }
      setError(err instanceof Error ? err.message : "Library search failed.");
    } finally {
      setLoading(false);
    }
  };

  const loadMore = async () => {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    try {
      await load(query, nextOffset ?? items.length, true);
    } catch (err) {
      if (isUnauthorized(err)) {
        unauthorizedRef.current?.();
        return;
      }
      setError(err instanceof Error ? err.message : "Failed to load more files.");
    } finally {
      setLoadingMore(false);
    }
  };

  const toggle = (id: string) => {
    onSelectedChange(
      selected.includes(id) ? selected.filter(entry => entry !== id) : [...selected, id],
    );
  };

  return (
    <div className="flex min-h-0 flex-col gap-2" data-library-picker>
      <form className="flex gap-2" onSubmit={event => void search(event)}>
        <input
          type="search"
          aria-label="Search the library"
          placeholder="Search the library…"
          className="field"
          value={query}
          autoFocus
          onChange={event => setQuery(event.target.value)}
        />
        <Button variant="secondary" type="submit" loading={loading}>
          <Search aria-hidden="true" />
          Search
        </Button>
      </form>

      {error !== null && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {items.length === 0 ? (
          <p className="py-4 text-muted">
            {loading ? "Loading…" : "No files found. Search the library to pick files."}
          </p>
        ) : (
          <ul className="flex flex-col" data-library-picker-list>
            {items.map(asset => {
              const inProject = memberIds.has(asset.id);
              const checked = inProject || selected.includes(asset.id);
              return (
                <li key={asset.id}>
                  <label className="flex min-w-0 cursor-pointer items-center gap-3 rounded-md px-2 py-2 hover:bg-panel-soft">
                    <input
                      type="checkbox"
                      className="check h-4 w-4 shrink-0"
                      checked={checked}
                      disabled={inProject || busy}
                      aria-label={
                        inProject ? `${asset.name} (already in project)` : `Select ${asset.name}`
                      }
                      onChange={() => toggle(asset.id)}
                    />
                    <span className="min-w-0 flex-1 truncate">{asset.name}</span>
                    <span className="shrink-0 text-xs text-muted">{typeLabelFor(asset)}</span>
                    {inProject && (
                      <span className="shrink-0 rounded-full border border-panel-strong px-2 py-0.5 text-2xs font-medium text-muted">
                        In project
                      </span>
                    )}
                  </label>
                </li>
              );
            })}
          </ul>
        )}
        {hasMore && (
          <div className="py-2">
            <Button variant="secondary" onClick={() => void loadMore()} loading={loadingMore}>
              Load more
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function isUnauthorized(err: unknown): boolean {
  return err instanceof Error && err.name === "UnauthorizedError";
}
