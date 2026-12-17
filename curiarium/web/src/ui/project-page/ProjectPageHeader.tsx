import { Download, FolderInput, Layers3, MoreHorizontal, Plus } from "lucide-react";
import { useState, type ReactElement } from "react";

import type { Project } from "../../lib/api";
import type { PlacementRow } from "../../lib/api/projects";
import { formatBytes, formatDate } from "../../lib/format";
import { sourceHostLabel } from "../../lib/provenance";
import { projectsHref } from "../../lib/route";
import Button from "../primitives/Button";
import { Menu } from "../primitives/Menu";
import PageHeader from "../primitives/PageHeader";
import LicenceChip from "../LicenceChip";
import Link from "../Link";
import { PreviewThumb } from "../PreviewThumb";
import PlaceDialog from "../projects/PlaceDialog";
import { NO_PROJECT_SYSTEMS, projectSystems, projectSystemsLabel } from "../projects/projectsIndex";
import { confirmMakerLabel, moveLabel } from "../review/placementRows";

type Props = {
  project: Project;
  /** The cover's file rel, or null when nothing on the project can paint one. */
  coverRel: string | null;
  canContribute: boolean;
  canDelete: boolean;
  /** The ZIP is being prepared; the action says so instead of firing twice. */
  downloadingZip: boolean;
  onDownloadZip: () => void;
  onAddFiles: () => void;
  /** Opens the one edit surface, focused on the field the operator asked for. */
  onEdit: (focus: "name" | "description") => void;
  onDelete: () => void;
  /** The enrichment door is offered only when it would render anything. */
  showEnrich: boolean;
  onEnrich: () => void;
  /** The slicer action, when settings enable it and a model is on the project. */
  slicerLabel: string | null;
  onOpenInSlicer: () => void;
  /** The one way back off the page; its accessible name never changes. */
  onBack: () => void;
  /** The placement answer for THIS project's folder. Absent/null = no door: the
   *  project is already in place, has no evidence, or the read has not landed. */
  placementRow?: PlacementRow | null;
  /** The library's effective import-area folder name, used by the row's label. */
  placementImportArea?: string;
  /** Refresh signal for a queued move this header opened (forwarded to the dialog). */
  onPlaceChanged?: () => void;
};

/**
 * The project page's one header: the trail, the cover, the object title, a meta
 * line that states each fact ONCE, and the page's commands.
 *
 * What it replaces is why it exists. The old header painted a 440x330 cover box,
 * a separate `By ...` line, a hero licence chip AND a Details card that repeated
 * the same licence and source (CRITIQUE F18); on a two-file project that stack
 * pushed the files off a 1440x900 screen. Here the cover is 56px, the licence
 * appears once as a chip in the meta line, the source appears once, and the files
 * start immediately below.
 *
 * It is `PageHeader` with its slots filled and not a second header: the trail,
 * the `h1` and the focus contract (the heading takes focus on a route change,
 * never the Back control - F16) all stay in the one primitive. The cover is the
 * `leading` slot, which is the only addition the primitive needed.
 *
 * The Back button keeps the accessible name "Back to projects" while reading
 * "← All projects": the visible words are the mockup's, the name is what a
 * screen reader and every existing assertion already say.
 */
export default function ProjectPageHeader({
  project,
  coverRel,
  canContribute,
  canDelete,
  downloadingZip,
  onDownloadZip,
  onAddFiles,
  onEdit,
  onDelete,
  showEnrich,
  onEnrich,
  slicerLabel,
  onOpenInSlicer,
  onBack,
  placementRow = null,
  placementImportArea = "",
  onPlaceChanged,
}: Props): ReactElement {
  const sourceLabel = project.source_url ? sourceHostLabel(project.source_url) : null;
  const systems = projectSystems(project);
  const files = `${project.asset_count} file${project.asset_count === 1 ? "" : "s"}`;
  // The placement door is shown ONLY when placement would actually move this
  // project: the row the read answered for this folder, refused for nothing.
  const movableRow =
    canContribute && placementRow !== null && placementRow.blocked === null ? placementRow : null;
  const blockedBy = canContribute && placementRow !== null ? placementRow.blocked : null;
  const [placing, setPlacing] = useState(false);

  return (
    <div data-project-header>
      <PageHeader
        className="is-object"
        crumbs={[{ label: "Projects", to: projectsHref() }, { label: project.name }]}
        back={
          <button
            type="button"
            onClick={onBack}
            aria-label="Back to projects"
            className="text-xs text-muted hover:text-foreground"
          >
            ← All projects
          </button>
        }
        leading={
          <span className="rowthumb page-cover" aria-hidden={coverRel === null ? true : undefined}>
            {coverRel !== null ? (
              // `alt` names the project: the cover is its face, and the granter
              // that keeps this `<img src>` warm (the page's `useFileGrants`) is
              // keyed on this exact rel.
              <PreviewThumb
                src={coverRel}
                alt={`${project.name} cover`}
                className="h-full w-full object-cover"
                fallback={<Layers3 className="h-5 w-5" aria-hidden="true" />}
              />
            ) : (
              <Layers3 className="h-5 w-5" aria-hidden="true" />
            )}
          </span>
        }
        title={project.name}
        titleSize="object"
        meta={
          <>
            <span className="num" data-project-file-count>
              {files}
            </span>
            <span className="sep" aria-hidden="true">
              ·
            </span>
            <span className="num">{formatBytes(project.total_size)}</span>
            <span className="sep" aria-hidden="true">
              ·
            </span>
            <span>{project.origin === "imported" ? "Imported" : "Own creation"}</span>
            <span className="sep" aria-hidden="true">
              ·
            </span>
            {/* The licence is stated exactly once on this page, and an
                unrecorded one says so rather than being implied by an absent
                chip. Not `linkable`: the edit dialog is where the URL is read and
                edited, and a link squeezed into a meta line competes with the
                commands on the same row. */}
            <LicenceChip licence={project.licence} licenceUrl={project.licence_url} />
            <span className="sep" aria-hidden="true">
              ·
            </span>
            {/* The systems are stated READ-ONLY here, exactly as an editor sees
                them in the dialog: what the project is compatible with is a fact
                of the project, and a viewer must be able to read it. Editing
                lives in the one dialog, so nothing here widens `onEdit`. */}
            <span
              data-project-systems="true"
              title={projectSystemsLabel(project)}
              className="flex flex-wrap items-center gap-1.5"
            >
              {systems.length === 0 ? (
                <span className="muted">{NO_PROJECT_SYSTEMS}</span>
              ) : (
                systems.map(system => (
                  <span key={system} className="tag">
                    {system}
                  </span>
                ))
              )}
            </span>
            <span className="sep" aria-hidden="true">
              ·
            </span>
            {project.source_url ? (
              <a
                href={project.source_url}
                target="_blank"
                rel="noopener noreferrer"
                className="link"
                title={project.source_url}
              >
                {sourceLabel ? `View original on ${sourceLabel}` : "View original"}
              </a>
            ) : (
              <span className="muted">No source</span>
            )}
            <span className="sep" aria-hidden="true">
              ·
            </span>
            <span>Updated {formatDate(project.updated_at)}</span>
            {canContribute && !project.description?.trim() && (
              <>
                <span className="sep" aria-hidden="true">
                  ·
                </span>
                <button type="button" className="link" onClick={() => onEdit("description")}>
                  Add description
                </button>
              </>
            )}
          </>
        }
        actions={
          <>
            {project.asset_count === 0 ? (
              <Button
                variant="secondary"
                onClick={onDownloadZip}
                disabled
                reason="This project has no files to download."
              >
                <Download aria-hidden="true" />
                Download ZIP
              </Button>
            ) : (
              <Button variant="secondary" onClick={onDownloadZip} loading={downloadingZip}>
                <Download aria-hidden="true" />
                {downloadingZip ? "Preparing…" : "Download ZIP"}
              </Button>
            )}
            {canContribute && (
              <Button variant="secondary" onClick={onAddFiles}>
                <Plus aria-hidden="true" />
                Add files
              </Button>
            )}
            {movableRow !== null && (
              <Button variant="secondary" data-project-place onClick={() => setPlacing(true)}>
                <FolderInput aria-hidden="true" />
                {moveLabel(movableRow, placementImportArea)}
              </Button>
            )}
            {blockedBy !== null && (
              <Link to={blockedBy.href} data-project-confirm-maker>
                {confirmMakerLabel(blockedBy.maker)}
              </Link>
            )}
            <Menu
              label="Project actions: edit details, fill in from source, delete"
              triggerClassName="btn btn-secondary"
              triggerContent={<MoreHorizontal aria-hidden="true" />}
            >
              {canContribute && (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={() => onEdit("name")}
                >
                  Edit details…
                </button>
              )}
              {slicerLabel !== null && (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  onClick={onOpenInSlicer}
                >
                  Open in {slicerLabel}
                </button>
              )}
              {showEnrich && (
                <button type="button" role="menuitem" className="menu-item" onClick={onEnrich}>
                  Fill in from source…
                </button>
              )}
              {canDelete && (
                <button
                  type="button"
                  role="menuitem"
                  className="menu-item danger"
                  onClick={onDelete}
                >
                  Delete…
                </button>
              )}
            </Menu>
          </>
        }
      />
      {placing && movableRow !== null && (
        <PlaceDialog
          target=""
          paths={[movableRow.path]}
          canContribute={canContribute}
          onChanged={onPlaceChanged}
          onClose={() => setPlacing(false)}
        />
      )}
    </div>
  );
}
