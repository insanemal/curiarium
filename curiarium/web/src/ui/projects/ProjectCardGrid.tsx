import { Layers3 } from "lucide-react";
import type { ReactElement } from "react";

import { fileUrl, type Project } from "../../lib/api";
import { sourceChipLabel } from "../../lib/provenance";
import { useFileGrants } from "../../lib/useFileGrants";
import LicenceChip from "../LicenceChip";
import { PreviewThumb } from "../PreviewThumb";
import { NO_PROJECT_SYSTEMS, projectSystems, projectSystemsLabel } from "./projectsIndex";

/** The card's own pill: the source host as plain text (no link inside a button). */
const SOURCE_CHIP =
  "inline-flex min-w-0 items-center rounded-full border border-panel-strong bg-panel-soft px-2.5 py-0.5 text-xs font-medium text-muted";

/** The system chip's pill: the same grammar as the source pill, one per name. */
const SYSTEM_CHIP =
  "inline-flex min-w-0 items-center rounded-full border border-panel-strong bg-panel-soft px-2.5 py-0.5 text-xs text-muted";

/**
 * A project's cover, at the size the caller's box dictates: the signed thumbnail
 * when one exists, otherwise the `Layers3` placeholder in the same box.
 *
 * The cover helper is shared by both views (`ProjectCardGrid` and
 * `ProjectsTable`), so a project looks the same card and row. `iconClassName`
 * is the placeholder icon's own size: the same glyph has to fill the card's 4:3
 * cover frame (the `--mv-project-cover-aspect` box) and the 28px row thumb
 * without being clipped by either.
 */
export function ProjectCover({
  project,
  className,
  iconClassName = "h-7 w-7",
}: {
  project: Project;
  className: string;
  iconClassName?: string;
}): ReactElement {
  const placeholder = noCover(className, iconClassName);
  if (project.cover_thumb_url) {
    return (
      <PreviewThumb
        src={fileUrl(project.cover_thumb_url)}
        alt=""
        className={className}
        fallback={placeholder}
      />
    );
  }
  return placeholder;
}

function noCover(className: string, iconClassName: string): ReactElement {
  return (
    <span className={`${className} flex items-center justify-center bg-panel-strong opacity-60`}>
      <Layers3 className={iconClassName} aria-hidden="true" />
    </span>
  );
}

type Props = {
  projects: readonly Project[];
  onOpenProject: (id: string) => void;
};

/**
 * The project card grid, split out so its grant keeper is mounted exactly while
 * the grid is on screen: one silent `useFileGrants` over every cover thumb,
 * because each card paints an `<img src>` that must not repaint on a re-mint
 * (ADR 0005 decision 10). Opening a project unmounts the grid, so a landing
 * never mints another project's cover.
 *
 * No description line: a bundle import writes one boilerplate sentence into
 * every project's `description`, and a card that prints it says nothing about
 * the project while pushing the useful facts off the card.
 */
export default function ProjectCardGrid({ projects, onOpenProject }: Props): ReactElement {
  useFileGrants(projects.map(project => project.cover_thumb_url));
  return (
    <div
      className="grid gap-4"
      style={{ gridTemplateColumns: "repeat(auto-fill, minmax(260px, 1fr))" }}
    >
      {projects.map(project => {
        const systems = projectSystems(project);
        return (
          <button
            key={project.id}
            type="button"
            data-project-card={project.id}
            aria-label={`Open project ${project.name}`}
            onClick={() => onOpenProject(project.id)}
            className="flex flex-col overflow-hidden rounded-lg border border-panel bg-panel-soft text-left transition-colors hover:bg-panel-strong"
          >
            <ProjectCover project={project} className="project-card-cover w-full object-cover" />
            <span className="flex min-w-0 flex-col gap-1 p-3">
              <span className="truncate font-medium">{project.name}</span>
              <span className="text-xs opacity-70">
                {project.asset_count} file{project.asset_count === 1 ? "" : "s"}
              </span>
              {project.creator && (
                <span className="text-xs text-muted">By {project.creator}</span>
              )}
              {/* Provenance row: text only, because the whole card is one
                  button and an anchor inside it would be invalid HTML. */}
              <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
                <LicenceChip licence={project.licence} licenceUrl={project.licence_url} />
                {project.source_url && (
                  <span data-source-chip="true" title={project.source_url} className={SOURCE_CHIP}>
                    <span className="truncate">{sourceChipLabel(project.source_url)}</span>
                  </span>
                )}
                {/* One chip per system, in the stored order, or the en dash
                    when the project holds none - never an empty gap, never
                    "0". Text and spans only, for the reason above. */}
                <span
                  data-systems-chip="true"
                  title={projectSystemsLabel(project)}
                  className="flex min-w-0 flex-wrap items-center gap-1.5"
                >
                  {systems.length === 0 ? (
                    <span className="text-subtle">{NO_PROJECT_SYSTEMS}</span>
                  ) : (
                    systems.map(system => (
                      <span key={system} className={SYSTEM_CHIP}>
                        {system}
                      </span>
                    ))
                  )}
                </span>
              </span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
