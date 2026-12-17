import {
  ArrowDown,
  ArrowUp,
  Filter,
  LayoutGrid,
  List,
  X,
  type LucideProps,
} from "lucide-react";
import type { ReactElement } from "react";

import type { ViewMode } from "../asset-grid/useViewMode";
import { PLACEMENT_ACTION_OPEN_LABEL } from "../operations/operationView";
import Chip from "../primitives/Chip";
import IconButton from "../primitives/IconButton";
import { Menu } from "../primitives/Menu";
import SearchField from "../primitives/SearchField";
import Segmented from "../primitives/Segmented";
import Select from "../primitives/Select";
import { bulkMoveLabel } from "../review/placementRows";
import {
  PROJECT_SORT_KEYS,
  PROJECT_SORT_LABELS,
  PROJECTS_SEARCH_ID,
  hasActiveProjectFilters,
  type ProjectFilters,
  type ProjectSort,
  type ProjectSortKey,
} from "./projectsIndex";

type Props = {
  /** The whole filter object, text query included: one source of truth. */
  filters: ProjectFilters;
  onQueryChange: (value: string) => void;
  sort: ProjectSort;
  onSortKey: (key: ProjectSortKey) => void;
  onToggleSortDir: () => void;
  onLicenceChange: (value: string | null) => void;
  onSourceChange: (value: string | null) => void;
  onSystemsChange: (value: string | null) => void;
  licenceOptions: readonly string[];
  sourceOptions: readonly string[];
  systemsOptions: readonly string[];
  onReset: () => void;
  viewMode: ViewMode;
  onViewModeChange: (mode: ViewMode) => void;
  /** Open the library-wide "move projects under their makers" dialog. Absent
   *  when the viewer may not contribute, or when the host mounts no dialog. */
  onPlace?: () => void;
  /** How many shown projects are ticked. 0 or absent keeps the whole-library label. */
  selectedCount?: number;
};

/**
 * `Segmented`'s icon slot is typed narrowly (`aria-hidden?: boolean | "true"`)
 * and a lucide icon accepts the wider `Booleanish`. Adapting here, once, keeps
 * the cast out of the call site - the same idiom `LibraryToolbar` uses.
 */
type SegmentIconProps = { className?: string; "aria-hidden"?: boolean | "true" };

function GridIcon(props: SegmentIconProps) {
  return <LayoutGrid {...(props as LucideProps)} />;
}

function ListIcon(props: SegmentIconProps) {
  return <List {...(props as LucideProps)} />;
}

/** A filter disclosure: one `chip` trigger, one `Chip` per present option. */
function FilterMenu({
  kind,
  value,
  options,
  onChange,
}: {
  kind: "Licence" | "Source" | "Systems";
  value: string | null;
  options: readonly string[];
  onChange: (value: string | null) => void;
}): ReactElement | null {
  if (options.length === 0) return null;
  // The trigger's name carries the choice: "Licence: CC BY-SA" says both what
  // the control filters and what it is filtering by, where "Licence" alone
  // would leave the active value to a colour.
  const label = value === null ? kind : `${kind}: ${value}`;
  return (
    <Menu
      label={label}
      triggerClassName="chip"
      triggerContent={
        <>
          <Filter aria-hidden="true" />
          {value ?? kind}
        </>
      }
    >
      <Chip on={value === null} onClick={() => onChange(null)}>
        All
      </Chip>
      {options.map(option => (
        <Chip key={option} on={value === option} onClick={() => onChange(option)}>
          {option}
        </Chip>
      ))}
    </Menu>
  );
}

/**
 * The index's one sticky row: search, sort, the three provenance facets and the
 * view switch. The count is the page head's, stated once, not repeated here.
 *
 * The sort SELECT and the table's column headers go through the same
 * `{key, dir}` object, so the two controls can never disagree about what the
 * list is ordered by; the direction button flips that same object.
 */
export default function ProjectsToolbar({
  filters,
  onQueryChange,
  sort,
  onSortKey,
  onToggleSortDir,
  onLicenceChange,
  onSourceChange,
  onSystemsChange,
  licenceOptions,
  sourceOptions,
  systemsOptions,
  onReset,
  viewMode,
  onViewModeChange,
  onPlace,
  selectedCount,
}: Props): ReactElement {
  return (
    <div className="sticky-bar" data-projects-toolbar>
      <div className="toolbar">
        <span className="toolbar-search">
          <SearchField
            id={PROJECTS_SEARCH_ID}
            label="Search projects"
            placeholder="Search projects"
            value={filters.query}
            onChange={event => onQueryChange(event.target.value)}
          />
          {filters.query !== "" && (
            <IconButton
              aria-label="Clear project search"
              title="Clear project search"
              onClick={() => onQueryChange("")}
            >
              <X aria-hidden="true" />
            </IconButton>
          )}
        </span>
        <Select
          label="Sort"
          value={sort.key}
          onChange={event => onSortKey(event.target.value as ProjectSortKey)}
        >
          {PROJECT_SORT_KEYS.map(key => (
            <option key={key} value={key}>
              {PROJECT_SORT_LABELS[key]}
            </option>
          ))}
        </Select>
        <IconButton
          variant="secondary"
          aria-label={sort.dir === "asc" ? "Sort descending" : "Sort ascending"}
          title={sort.dir === "asc" ? "Sort descending" : "Sort ascending"}
          onClick={onToggleSortDir}
        >
          {sort.dir === "asc" ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />}
        </IconButton>
        <FilterMenu
          kind="Licence"
          value={filters.licence}
          options={licenceOptions}
          onChange={onLicenceChange}
        />
        <FilterMenu
          kind="Source"
          value={filters.source}
          options={sourceOptions}
          onChange={onSourceChange}
        />
        <FilterMenu
          kind="Systems"
          value={filters.systems}
          options={systemsOptions}
          onChange={onSystemsChange}
        />
        {hasActiveProjectFilters(filters) && (
          <button type="button" className="chip" onClick={onReset}>
            Clear filters
          </button>
        )}
        <span className="grow" />
        {/* The door belongs to the right side with the view switch: it is a
            library-wide verb, not one of the row's filters, and a chip here
            keeps it visibly second to the page's "New project". */}
        {onPlace !== undefined && (
          <button type="button" className="chip" data-projects-place onClick={onPlace}>
            {selectedCount !== undefined && selectedCount > 0
              ? `${bulkMoveLabel(selectedCount)}…`
              : PLACEMENT_ACTION_OPEN_LABEL}
          </button>
        )}
        <Segmented
          aria-label="View"
          value={viewMode}
          onChange={id => onViewModeChange(id as ViewMode)}
          options={[
            { id: "grid", label: "Grid", icon: GridIcon },
            { id: "list", label: "List", icon: ListIcon },
          ]}
        />
      </div>
    </div>
  );
}
