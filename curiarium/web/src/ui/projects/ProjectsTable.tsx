import type { MouseEvent, ReactElement, TableHTMLAttributes } from "react";

import type { Project } from "../../lib/api";
import { formatBytes, formatDate } from "../../lib/format";
import { useFileGrants } from "../../lib/useFileGrants";
import VirtualTable, { type VirtualTableColumn } from "../asset-grid/VirtualTable";
import Checkbox from "../primitives/Checkbox";
import type { VirtualRowsResult } from "../useVirtualRows";
import { ProjectCover } from "./ProjectCardGrid";
import {
  NO_PROJECT_SYSTEMS,
  UNKNOWN_PROJECT_LICENCE,
  projectLicenceLabel,
  projectSourceLabel,
  projectSystems,
  projectSystemsLabel,
  type ProjectSort,
  type ProjectSortKey,
} from "./projectsIndex";

type Props = {
  /** Virtualization result from the index, in `list` mode; its refs attach verbatim. */
  virtual: VirtualRowsResult;
  /** The rows to paint: one project per row, already sliced to the window. */
  rows: readonly Project[];
  sort: ProjectSort;
  onSortKey: (key: ProjectSortKey) => void;
  onOpenProject: (id: string) => void;
  /** The ticked project ids. Absent reads as nothing ticked. */
  selected?: ReadonlySet<string>;
  /** Ticks one row. Absent means the table offers no tick at all. */
  onToggleSelect?: (id: string) => void;
  /** The ids the host OFFERS a tick for. Absent means every row is on offer. */
  selectable?: ReadonlySet<string>;
};

/**
 * The index's columns, in the order the row's cells appear.
 *
 * `Licence`, `Systems` and `Source` are not sortable: they are facts to scan,
 * not questions ("which licence is newest?" is not a question anyone asks), and
 * every extra sortable column is another header button competing with Name.
 *
 * `col-creator`, `col-source`, `col-systems` and `col-licence` are the
 * narrow-width hooks: the stylesheet drops those columns before the page has to
 * scroll, so the class has to sit on the header AND the cell or the two disagree
 * about which column went. `col-systems` has no rule in the stylesheet yet, so
 * the column currently keeps its width at every size - the class is the hook a
 * later CSS change uses.
 */
const COLUMNS: readonly VirtualTableColumn[] = [
  { key: "name", label: "Name", sortKey: "name" },
  { key: "files", label: "Files", className: "num fit", sortKey: "files" },
  { key: "size", label: "Size", className: "num fit", sortKey: "size" },
  { key: "creator", label: "Creator", className: "col-creator" },
  { key: "licence", label: "Licence", className: "fit col-licence" },
  { key: "systems", label: "Systems", className: "col-systems" },
  { key: "source", label: "Source", className: "col-source" },
  { key: "updated", label: "Updated", className: "fit", sortKey: "updated" },
];

/** Was the click on a control inside the row? Then that control owns it. */
function onAControl(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("button, a, input, select, textarea") !== null
  );
}

/**
 * The Projects index as a list: the shared `VirtualTable` shell wearing the
 * project row grammar (`.table` / `.namecell` / `.rowthumb`), the same grammar
 * the Library's files use.
 *
 * The whole row opens the project - that is what a table of rows means - and the
 * name cell IS the row's one real `<button>`, thumb included, so the keyboard and
 * assistive tech have ONE named control per row even though the pointer has the
 * whole line. The cover is inside that control rather than beside it: a thumb
 * that opened nothing would be a second, unnamed thing to click.
 *
 * The cover helper is shared with the card grid: `ProjectCover` paints the
 * thumbnail or the `Layers3` placeholder, and one `useFileGrants` here keeps
 * every painted cover signed for as long as the table is mounted.
 */
export default function ProjectsTable({
  virtual,
  rows,
  sort,
  onSortKey,
  onOpenProject,
  selected,
  onToggleSelect,
  selectable,
}: Props): ReactElement {
  useFileGrants(rows.map(project => project.cover_thumb_url));

  // Aliased to a `const` so the tick's handler keeps the narrowing below inside
  // its closure.
  const toggleRow = onToggleSelect;

  const openFromRow = (event: MouseEvent<HTMLTableRowElement>, id: string) => {
    if (onAControl(event.target)) return;
    onOpenProject(id);
  };

  const tableProps = { "data-projects-table": true } as TableHTMLAttributes<HTMLTableElement>;

  return (
    <VirtualTable
      virtual={virtual}
      rows={rows}
      rowKey={project => project.id}
      columns={COLUMNS}
      sort={{ key: sort.key, dir: sort.dir, onSort: key => onSortKey(key as ProjectSortKey) }}
      tableProps={tableProps}
      renderRow={(project, rowIndex, rowRef) => {
        const licence = projectLicenceLabel(project);
        const source = projectSourceLabel(project);
        const systems = projectSystems(project);
        const systemsLabel = projectSystemsLabel(project);
        const updated = formatDate(project.updated_at);
        const size = formatBytes(project.total_size);
        // Narrow widths drop Creator, Licence and Source, so each row carries its
        // own values: the tooltip repeats what the cells print, fallbacks
        // included, so it can never contradict a cell still on screen.
        const title = [
          project.name,
          `${project.asset_count} files`,
          size,
          project.creator ?? "–",
          licence,
          systemsLabel,
          source ?? "–",
          updated || "–",
        ].join(" · ");
        return (
          <tr
            ref={rowRef}
            data-row-index={rowIndex}
            data-project-row={project.id}
            title={title}
            onClick={event => openFromRow(event, project.id)}
          >
            <td>
              {/* The tick sits INSIDE the Name cell as a SIBLING of the name
                  control: no new column, and the row's one named control stays
                  the name button. */}
              {toggleRow !== undefined &&
                (selectable === undefined || selectable.has(project.id)) && (
                  <Checkbox
                    ariaLabel={`Select ${project.name}`}
                    checked={selected?.has(project.id) ?? false}
                    onChange={() => toggleRow(project.id)}
                    data-project-select={project.id}
                  />
                )}
              <button
                type="button"
                className="namecell"
                data-project-card={project.id}
                aria-label={`Open project ${project.name}`}
                title={project.name}
                onClick={() => onOpenProject(project.id)}
              >
                <span className="rowthumb" aria-hidden="true">
                  <ProjectCover
                    project={project}
                    className="h-full w-full object-cover"
                    iconClassName="h-4 w-4"
                  />
                </span>
                <span className="n">{project.name}</span>
              </button>
            </td>
            <td className="num fit">{project.asset_count}</td>
            <td className="num fit">{size}</td>
            <td className="col-creator">{project.creator ?? <span className="text-subtle">–</span>}</td>
            <td className="fit col-licence">
              {licence === UNKNOWN_PROJECT_LICENCE ? (
                <span className="text-subtle">{UNKNOWN_PROJECT_LICENCE}</span>
              ) : (
                <span className="tag">{licence}</span>
              )}
            </td>
            <td className="col-systems">
              {systems.length === 0 ? (
                <span className="text-subtle">{NO_PROJECT_SYSTEMS}</span>
              ) : (
                systems.map(system => (
                  <span key={system} className="tag">
                    {system}
                  </span>
                ))
              )}
            </td>
            <td className="col-source">{source ?? <span className="text-subtle">–</span>}</td>
            <td className="fit num">{updated || "–"}</td>
          </tr>
        );
      }}
    />
  );
}
