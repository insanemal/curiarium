import type { MouseEvent, ReactElement, TableHTMLAttributes } from "react";

import type { Project } from "../../lib/api";
import { formatBytes, formatDate } from "../../lib/format";
import { useFileGrants } from "../../lib/useFileGrants";
import VirtualTable, { type VirtualTableColumn } from "../asset-grid/VirtualTable";
import type { VirtualRowsResult } from "../useVirtualRows";
import { ProjectCover } from "./ProjectCardGrid";
import {
  UNKNOWN_PROJECT_LICENCE,
  projectLicenceLabel,
  projectSourceLabel,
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
};

/**
 * The index's columns, in the order the row's cells appear.
 *
 * `Licence` and `Source` are not sortable: they are facts to scan, not questions
 * ("which licence is newest?" is not a question anyone asks), and every extra
 * sortable column is another header button competing with Name.
 */
const COLUMNS: readonly VirtualTableColumn[] = [
  { key: "name", label: "Name", sortKey: "name" },
  { key: "files", label: "Files", className: "num fit", sortKey: "files" },
  { key: "size", label: "Size", className: "num fit", sortKey: "size" },
  { key: "creator", label: "Creator" },
  { key: "licence", label: "Licence", className: "fit" },
  { key: "source", label: "Source" },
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
}: Props): ReactElement {
  useFileGrants(rows.map(project => project.cover_thumb_url));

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
        const updated = formatDate(project.updated_at);
        return (
          <tr
            ref={rowRef}
            data-row-index={rowIndex}
            data-project-row={project.id}
            onClick={event => openFromRow(event, project.id)}
          >
            <td>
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
            <td className="num fit">{formatBytes(project.total_size)}</td>
            <td>{project.creator ?? <span className="text-subtle">–</span>}</td>
            <td className="fit">
              {licence === UNKNOWN_PROJECT_LICENCE ? (
                <span className="text-subtle">{UNKNOWN_PROJECT_LICENCE}</span>
              ) : (
                <span className="tag">{licence}</span>
              )}
            </td>
            <td>{source ?? <span className="text-subtle">–</span>}</td>
            <td className="fit num">{updated || "–"}</td>
          </tr>
        );
      }}
    />
  );
}
