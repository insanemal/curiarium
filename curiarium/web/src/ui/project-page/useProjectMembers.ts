import { useCallback, useEffect, useRef, useState } from "react";

import { listProjectAssets, type Asset } from "../../lib/api";

/**
 * The project's member listing: one page, and the page's one reader of it.
 *
 * The hero cover, the edit dialog's image strip, the tag chips, the tree's
 * counts and the Add-files exclusions all read this fetch, so a second reader
 * would be a second list of "the project's files". The grid below owns its own
 * listing (`useAssetList`); this one exists because the page needs the rows
 * themselves, not just a rendered grid.
 *
 * Reset-on-project-change and the stale-answer guard are one thing here rather
 * than two effects, because the two failures they prevent are the same failure:
 * a late answer for a project that is no longer open. `assetsVersion` is App's
 * bump after every membership change, so an adopt or an unlink refetches.
 */
export type ProjectMembers = {
  /** The loaded rows, in the API's deterministic order. */
  members: Asset[];
  /** Re-read the listing, if anything needs to force it. */
  refresh: () => Promise<void>;
};

/** The server caps `limit` at 1000; a project bigger than that reports its own
 *  total through `project.asset_count`, which is why every count here is labelled
 *  "loaded" when it falls short. */
export const MEMBER_PAGE_SIZE = 1000;

export function useProjectMembers(options: {
  projectId: string;
  assetsVersion: number;
  onUnauthorized?: () => void;
  onError: (err: unknown) => void;
}): ProjectMembers {
  const { projectId, assetsVersion, onUnauthorized, onError } = options;
  const [members, setMembers] = useState<Asset[]>([]);

  // Guards against a stale response landing after the project changed.
  const requestRef = useRef(0);
  // The two callbacks are read through refs so a host that hands fresh
  // identities every render does not refetch: the request is keyed on the
  // project and the version alone.
  const errorRef = useRef(onError);
  errorRef.current = onError;
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;

  const refresh = useCallback(async () => {
    const requestId = ++requestRef.current;
    try {
      const res = await listProjectAssets({ projectId, limit: MEMBER_PAGE_SIZE });
      if (requestRef.current !== requestId) return;
      setMembers(res.items);
    } catch (err) {
      if (requestRef.current !== requestId) return;
      errorRef.current(err);
    }
  }, [projectId]);

  // The list resets whenever the project changes, in the SAME effect that reads
  // the new one: an empty-then-filled pair of renders would flash the previous
  // project's files under the new project's name.
  useEffect(() => {
    setMembers([]);
    void refresh();
  }, [refresh, assetsVersion]);

  return { members, refresh };
}

/** The empty answer, for the branches that render before a project is chosen. */
export const NO_MEMBERS: Asset[] = [];

// Keeps the import of `UnauthorizedError` unnecessary here: the page's
// `handleApiError` already owns the 401 translation, and this hook only forwards.
export type { Asset };
