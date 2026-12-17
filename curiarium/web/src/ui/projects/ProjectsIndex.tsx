import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type FormEvent,
  type ReactElement,
  type RefObject,
} from "react";
import { Filter, Package, Plus } from "lucide-react";

import type { Project } from "../../lib/api";
import { useViewMode, type ViewMode } from "../asset-grid/useViewMode";
import Button from "../primitives/Button";
import Empty from "../primitives/Empty";
import Field from "../primitives/Field";
import PageHeader from "../primitives/PageHeader";
import { useVirtualRows } from "../useVirtualRows";
import PlaceDialog, { placeTargetFor } from "./PlaceDialog";
import ProjectCardGrid from "./ProjectCardGrid";
import ProjectsTable from "./ProjectsTable";
import ProjectsToolbar from "./ProjectsToolbar";
import {
  DEFAULT_PROJECT_SORT,
  NO_PROJECT_FILTERS,
  PROJECTS_NAME_INPUT_ID,
  filterProjects,
  licenceFilterOptions,
  nextProjectSort,
  projectCountLabel,
  projectEmptyTitle,
  projectHiddenCountLabel,
  sortProjects,
  sourceFilterOptions,
  systemFilterOptions,
  type ProjectFilters,
  type ProjectSort,
  type ProjectSortKey,
} from "./projectsIndex";

/**
 * Everything the index remembers between renders: what is being searched and
 * filtered, how the list is ordered, which view is showing, and the inline
 * create form's own little state machine.
 *
 * It is a separate hook because of WHERE it must live: the index is unmounted
 * while a project is open, so state owned by the index would silently discard
 * the operator's search on every drill-down and hand them the whole list back on
 * Back. `ProjectView` never unmounts, so the state lives there and the index
 * below stays a pure description of it.
 */
export type ProjectsIndexState = {
  viewMode: ViewMode;
  setViewMode: (mode: ViewMode) => void;
  /** The one filter object: the text query is a field of it, not a sibling. */
  filters: ProjectFilters;
  setQuery: (value: string) => void;
  setLicence: (value: string | null) => void;
  setSource: (value: string | null) => void;
  setSystems: (value: string | null) => void;
  resetFilters: () => void;
  sort: ProjectSort;
  setSortKey: (key: ProjectSortKey) => void;
  toggleSortDir: () => void;
  creating: boolean;
  newName: string;
  submitting: boolean;
  startCreate: () => void;
  cancelCreate: () => void;
  setNewName: (value: string) => void;
  submitCreate: (event: FormEvent<HTMLFormElement>) => Promise<void>;
};

/**
 * The index's state, owned by whoever outlives the index (see
 * `ProjectsIndexState`).
 *
 * `useViewMode("grid")` is called here rather than in the component for the same
 * reason: the view preference is the session's, and the drill-down must not
 * reset it either.
 */
export function useProjectsIndexState({
  onCreateProject,
}: {
  /** Runs the create; resolves true when the row reached the list. */
  onCreateProject: (name: string) => Promise<boolean>;
}): ProjectsIndexState {
  const [viewMode, setViewMode] = useViewMode("grid");
  const [filters, setFilters] = useState<ProjectFilters>(NO_PROJECT_FILTERS);
  const [sort, setSort] = useState<ProjectSort>(DEFAULT_PROJECT_SORT);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const resetFilters = useCallback(() => setFilters(NO_PROJECT_FILTERS), []);
  const setQuery = useCallback(
    (value: string) => setFilters(current => ({ ...current, query: value })),
    [],
  );
  const setLicence = useCallback(
    (value: string | null) => setFilters(current => ({ ...current, licence: value })),
    [],
  );
  const setSource = useCallback(
    (value: string | null) => setFilters(current => ({ ...current, source: value })),
    [],
  );
  const setSystems = useCallback(
    (value: string | null) => setFilters(current => ({ ...current, systems: value })),
    [],
  );

  const setSortKey = useCallback(
    (key: ProjectSortKey) => setSort(current => nextProjectSort(current, key)),
    [],
  );
  const toggleSortDir = useCallback(
    () => setSort(current => nextProjectSort(current, current.key)),
    [],
  );

  const startCreate = useCallback(() => setCreating(true), []);
  const cancelCreate = useCallback(() => {
    setCreating(false);
    setNewName("");
  }, []);

  const submitCreate = useCallback(
    async (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const name = newName.trim();
      if (!name || submitting) return;
      setSubmitting(true);
      try {
        const ok = await onCreateProject(name);
        if (ok) {
          // The row can only be painted and focused if no filter hides it: the
          // create's whole outcome is "it is here now".
          setNewName("");
          setCreating(false);
          setFilters(NO_PROJECT_FILTERS);
        }
      } finally {
        setSubmitting(false);
      }
    },
    [newName, submitting, onCreateProject],
  );

  return {
    viewMode,
    setViewMode,
    filters,
    setQuery,
    setLicence,
    setSource,
    setSystems,
    resetFilters,
    sort,
    setSortKey,
    toggleSortDir,
    creating,
    newName,
    submitting,
    startCreate,
    cancelCreate,
    setNewName,
    submitCreate,
  };
}

type Props = {
  index: ProjectsIndexState;
  projects: readonly Project[];
  canContribute: boolean;
  /** Scroll container the list is virtualised against (the app's `<main>`). */
  scrollElementRef?: RefObject<HTMLElement | null>;
  onOpenProject: (id: string) => void;
  /** Fires when the queued move completes (forwarded to the move door). */
  onChanged?: () => void;
};

/**
 * The inline create form, in place of the page's primary action.
 *
 * The submit control is written twice on purpose: `Button`'s type refuses a
 * disabled PRIMARY (a primary that cannot act must not look like the page's
 * outcome), so an incomplete form states the reason on a secondary, and a
 * complete one submits. Both are the same control to the operator.
 */
function CreateProjectForm({
  newName,
  submitting,
  onNameChange,
  onCancel,
  onSubmit,
}: {
  newName: string;
  submitting: boolean;
  onNameChange: (value: string) => void;
  onCancel: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void>;
}): ReactElement {
  const incomplete = submitting || newName.trim() === "";
  return (
    <form
      aria-label="New project"
      onSubmit={onSubmit}
      onKeyDown={event => {
        if (event.key !== "Escape") return;
        // Cancel in place, without a request: the form owns Escape.
        event.preventDefault();
        onCancel();
      }}
      className="flex flex-wrap items-center gap-2"
    >
      <Field
        id={PROJECTS_NAME_INPUT_ID}
        label="Project name"
        value={newName}
        onChange={event => onNameChange(event.target.value)}
      />
      {incomplete ? (
        <Button variant="secondary" type="submit" disabled reason="A project needs a name.">
          Create project
        </Button>
      ) : (
        <Button variant="secondary" type="submit">
          Create project
        </Button>
      )}
      <Button variant="secondary" type="button" onClick={onCancel}>
        Cancel
      </Button>
    </form>
  );
}

/**
 * The Projects index: the page head, the sticky toolbar and the list or the card
 * grid, painted from the state its owner hands it.
 *
 * The GRID is the first view - a cover is what tells you which project it is,
 * and the grid is the scan - while the table is one keystroke away through the
 * toolbar's view switch. The choice is the session's, shared with the Library
 * (`useViewMode`).
 *
 * Filter options come from ALL projects rather than the filtered set: an option
 * that vanished the moment it was chosen would strand the operator inside a
 * filter they cannot widen from the control that applied it.
 */
export default function ProjectsIndex({
  index,
  projects,
  canContribute,
  scrollElementRef,
  onOpenProject,
  onChanged,
}: Props): ReactElement {
  const {
    viewMode,
    filters,
    sort,
    creating,
    newName,
    submitting,
    setNewName,
    submitCreate,
    cancelCreate,
    startCreate,
    resetFilters,
  } = index;

  const visible = useMemo(() => filterProjects(projects, filters), [projects, filters]);
  const ordered = useMemo(() => sortProjects(visible, sort), [visible, sort]);
  const licenceOptions = useMemo(() => licenceFilterOptions(projects), [projects]);
  const sourceOptions = useMemo(() => sourceFilterOptions(projects), [projects]);
  const systemsOptions = useMemo(() => systemFilterOptions(projects), [projects]);
  const countLabel = projectCountLabel(ordered.length, projects.length, filters);

  // The library-wide move door is a dialog over the list, not a mode of it:
  // the list keeps its search, its sort and its window while the plan is read.
  const [placing, setPlacing] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(new Set());

  // The folder each SHOWN project would move under, in the order the list paints
  // them. A project whose marker names no folder cannot be moved by path, so it
  // is never offered a tick and can never reach `params.paths`.
  const shownRoots = useMemo(() => {
    const roots: { id: string; path: string }[] = [];
    for (const project of ordered) {
      const path = placeTargetFor(project);
      if (path !== null) roots.push({ id: project.id, path });
    }
    return roots;
  }, [ordered]);
  const selectableIds = useMemo(() => new Set(shownRoots.map(root => root.id)), [shownRoots]);

  // The PRUNED selection: a tick the list no longer shows, or no longer offers,
  // is dropped rather than sent. A ticked project the plan finds in place is NOT
  // filtered out here - the plan answers it as a stay and the dialog shows it.
  const pickedRoots = useMemo(
    () => shownRoots.filter(root => selectedIds.has(root.id)),
    [shownRoots, selectedIds],
  );
  // Two projects can share one walk root, so the same folder can be ticked twice:
  // the plan takes `params.paths`, and one folder named twice is one move.
  const pickedPaths = useMemo(() => {
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const root of pickedRoots) {
      if (seen.has(root.path)) continue;
      seen.add(root.path);
      paths.push(root.path);
    }
    return paths;
  }, [pickedRoots]);
  const pickedIds = useMemo(() => new Set(pickedRoots.map(root => root.id)), [pickedRoots]);

  const toggleSelected = useCallback((id: string) => {
    setSelectedIds(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  // The virtualiser is a hook, so it is called unconditionally and the window is
  // applied to the ordered list; the grid branch simply ignores both.
  const virtual = useVirtualRows({ scrollElementRef, items: ordered, cols: 1, mode: "list" });
  /**
   * `useVirtualRows` publishes its first window through `setRange`, so the first
   * commit renders while the range is still empty (`startRow` 0, `endRow` -1)
   * and React never paints it. That commit must still hold the rows: the focus
   * return to a just-closed project's row is a passive effect, and a row that is
   * not in the DOM cannot take focus - with an empty first commit the pane
   * would land on the search box instead of the row the operator came back to.
   * A project list is bounded (dozens, not thousands), so painting it whole for
   * one never-painted commit costs nothing anyone sees.
   */
  const rows = useMemo(
    () =>
      virtual.endRow < virtual.startRow
        ? [...ordered]
        : ordered.slice(virtual.startRow, virtual.endRow + 1),
    [ordered, virtual.startRow, virtual.endRow],
  );

  // The create form opens in place; focus follows it in. `Field` does not
  // forward a ref, so the field is found by its stable id.
  useEffect(() => {
    if (creating) document.getElementById(PROJECTS_NAME_INPUT_ID)?.focus();
  }, [creating]);

  const createForm = (
    <CreateProjectForm
      newName={newName}
      submitting={submitting}
      onNameChange={setNewName}
      onCancel={cancelCreate}
      onSubmit={submitCreate}
    />
  );
  const newProjectButton = (
    <Button variant="primary" onClick={startCreate}>
      <Plus aria-hidden="true" />
      New project
    </Button>
  );
  const actions = canContribute ? (creating ? createForm : newProjectButton) : undefined;

  return (
    <>
      <PageHeader title="Projects" count={countLabel} actions={actions} />
      <ProjectsToolbar
        filters={filters}
        onQueryChange={index.setQuery}
        sort={sort}
        onSortKey={index.setSortKey}
        onToggleSortDir={index.toggleSortDir}
        onLicenceChange={index.setLicence}
        onSourceChange={index.setSource}
        onSystemsChange={index.setSystems}
        licenceOptions={licenceOptions}
        sourceOptions={sourceOptions}
        systemsOptions={systemsOptions}
        onReset={resetFilters}
        viewMode={viewMode}
        onViewModeChange={index.setViewMode}
        onPlace={canContribute ? () => setPlacing(true) : undefined}
        selectedCount={pickedRoots.length}
      />
      {placing && canContribute && (
        <div data-projects-place-dialog>
          <PlaceDialog
            target=""
            paths={pickedPaths.length > 0 ? pickedPaths : undefined}
            canContribute={canContribute}
            onChanged={onChanged}
            onClose={() => setPlacing(false)}
          />
        </div>
      )}
      {projects.length === 0 ? (
        <Empty icon={Package} title="No projects yet.">
          <p>Projects are collections of files from any folder.</p>
        </Empty>
      ) : ordered.length === 0 ? (
        <Empty
          icon={Filter}
          title={projectEmptyTitle(filters)}
          action={
            <Button variant="secondary" onClick={resetFilters}>
              Clear filters
            </Button>
          }
        >
          <p>{projectHiddenCountLabel(ordered.length, projects.length)}</p>
        </Empty>
      ) : viewMode === "grid" ? (
        <ProjectCardGrid
          projects={ordered}
          onOpenProject={onOpenProject}
          selected={pickedIds}
          onToggleSelect={canContribute ? toggleSelected : undefined}
          selectable={selectableIds}
        />
      ) : (
        <ProjectsTable
          virtual={virtual}
          rows={rows}
          sort={sort}
          onSortKey={index.setSortKey}
          onOpenProject={onOpenProject}
          selected={pickedIds}
          onToggleSelect={canContribute ? toggleSelected : undefined}
          selectable={selectableIds}
        />
      )}
    </>
  );
}
