import { useEffect, useMemo, useRef, useState } from "react";

// The drift read comes from the domain module, not the `../lib/api` barrel:
// several suites mock the barrel as a fixed object, so a new named import from
// it would come back `undefined` there (`useBundleDetect.ts` documents the same
// rule).
import { getProjectBundleDrift, type ProjectBundleDrift } from "../../lib/api/projects";
// `idleDrift` and `treeOf` are the one builders of the pre-answer state and the
// one decision about whether the wire carries structure worth rendering.
import { idleDrift, treeOf, type ProjectGroupTree } from "../../lib/projectGroups";

/**
 * How many parts the project's folder holds that the project does not, and which
 * folders they are in.
 *
 * Two things this hook deliberately does NOT do:
 *
 * - it does not toast a failed read. The drift is a prompt, not an error the
 *   operator can act on: the project is still usable, and the answer to a failed
 *   read is the en dash, which says "the client cannot tell" without inventing a
 *   zero. A read that fails leaves the state at `unknown`.
 * - it does not reset on an `assetsVersion` bump. A bump is a REFETCH of the
 *   same question, so the previous answer - and the adopt control the banner
 *   hosts, with its run's undo - stays on screen until the new answer arrives.
 *   Only a change of identity (project or marker) clears back to idle.
 */
export type ProjectDrift = {
  drift: ProjectBundleDrift;
  /** The served tree, or null when the server could not measure it. */
  tree: ProjectGroupTree | null;
};

export function useProjectDrift(options: {
  projectId: string;
  /** Whether the project carries a `_bundle` marker; false means no request. */
  hasMarker: boolean;
  assetsVersion: number;
}): ProjectDrift {
  const { projectId, hasMarker, assetsVersion } = options;

  const [drift, setDrift] = useState<ProjectBundleDrift>(() => idleDrift(hasMarker));

  // Which project (and marker) the current answer belongs to.
  const identityRef = useRef<string | null>(null);

  useEffect(() => {
    const identity = `${projectId}\u0000${String(hasMarker)}`;
    if (identityRef.current !== identity) {
      identityRef.current = identity;
      setDrift(idleDrift(hasMarker));
    }
    if (!hasMarker) return;
    let cancelled = false;
    void (async () => {
      try {
        const answer = await getProjectBundleDrift(projectId);
        // A late answer for a project that is no longer open says nothing.
        if (cancelled) return;
        setDrift(answer);
      } catch {
        if (cancelled) return;
        setDrift(idleDrift(hasMarker));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [projectId, hasMarker, assetsVersion]);

  const tree = useMemo(() => treeOf(drift), [drift]);
  return { drift, tree };
}
