import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { createProject, UnauthorizedError, type Project } from "../lib/api";
import type {
  EngravingSettings,
  PreviewSettings,
  ResolvedTheme,
  SlicerSettings,
} from "../lib/settings";
import { notifyError } from "../lib/toast";
import NotFound from "./NotFound";
import ProjectPage from "./project-page/ProjectPage";
import ProjectsIndex, { useProjectsIndexState } from "./projects/ProjectsIndex";
import { PROJECTS_SEARCH_ID } from "./projects/projectsIndex";

type Props = {
  /**
   * Contribute and delete capabilities of the current role, required, not
   * defaulted: the compiler is what keeps the gating airtight.
   */
  canContribute: boolean;
  canDelete: boolean;
  /** `null` while the project list is loading. */
  projects: Project[] | null;
  selectedProjectId: string | null;
  onOpenProject: (id: string) => void;
  onCloseProject: () => void;
  /** App appends the created row to its list; see App.handleProjectCreated. */
  onProjectCreated: (project: Project) => void;
  onProjectUpdated: (project: Project) => void;
  onProjectDeleted: (id: string) => void;
  onAssetsChanged: () => void;
  /** App's `handleFoldersChanged`, forwarded to `ProjectLanding`, where nothing
   *  bumps the tree any more: the drift notice keeps one action, "Add them", and
   *  it attaches members through `POST /project/{id}/assets`, which creates no
   *  `Folder` rows and rewrites no `storage_path`. Optional because a host with
   *  no sidebar tree has nothing to bump. */
  onFoldersChanged?: () => void;
  assetsVersion: number;
  onUnauthorized?: () => void;
  slicerSettings?: SlicerSettings;
  engravingSettings?: EngravingSettings;
  previewSettings?: PreviewSettings;
  theme: ResolvedTheme;
  /** Scroll container the project's member grid lives in (the app's `<main>`). */
  scrollElementRef?: RefObject<HTMLElement | null>;
};

/**
 * Projects pane: the project index (search plus a contribute-gated inline
 * create) and the project landing page once a project is opened. Focus follows
 * the drill-down: opening focuses Back, closing returns focus to the card that
 * was opened (or to the search box when a live filter hides that card), and a
 * create/delete/missing-id outcome lands on a card or on the notice, never on
 * `<body>`.
 *
 * An open id the list does not carry is TWO different events, and they must not
 * share an answer:
 *
 * - an id some list HAS carried and no longer does is a project that vanished
 *   while it was open (deleted here or in another tab), so the pane closes back
 *   to the index with "That project no longer exists.";
 * - an id NO list has ever carried is a cold deep link to something that never
 *   existed, so the pane renders `NotFound` inside this wrapper - the rail, the
 *   status bar and `activeRoute` are the app shell's and stay exactly as they
 *   were - and it neither closes the project nor claims it once existed.
 */
export default function ProjectView({
  canContribute,
  canDelete,
  projects,
  selectedProjectId,
  onOpenProject,
  onCloseProject,
  onProjectCreated,
  onProjectUpdated,
  onProjectDeleted,
  onAssetsChanged,
  onFoldersChanged,
  assetsVersion,
  onUnauthorized,
  slicerSettings,
  engravingSettings,
  previewSettings,
  theme,
  scrollElementRef,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const noticeRef = useRef<HTMLParagraphElement | null>(null);
  const previousSelectedId = useRef<string | null>(null);
  const pendingFocusId = useRef<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Every id a non-null list has carried. Accumulated during render because the
  // answer is needed in the SAME render the list arrives: a cold deep link must
  // never paint the index first. The write is a union of what props said, so it
  // is idempotent - a re-render or an abandoned one cannot change what "was
  // listed" means.
  const seenIds = useRef<Set<string>>(new Set());
  if (projects !== null) {
    for (const project of projects) seenIds.current.add(project.id);
  }

  /** The card for `id`, found the one way every focus path looks it up. */
  const cardFor = useCallback((id: string): HTMLElement | null => {
    const cards = containerRef.current?.querySelectorAll<HTMLElement>("[data-project-card]");
    return Array.from(cards ?? []).find(element => element.dataset.projectCard === id) ?? null;
  }, []);

  // Open → the page's own heading (the `PageHeader` row focuses it, and the
  // project's title sits in `ProjectLanding`'s cover header); close → the card
  // that was open, or the search box when a live filter hides it. A created or
  // deleted card is handled by the effects below, which own their own landing
  // target.
  useEffect(() => {
    const previous = previousSelectedId.current;
    previousSelectedId.current = selectedProjectId;
    if (selectedProjectId) return;
    if (!previous) return;
    const card = cardFor(previous);
    if (card) {
      card.focus();
      return;
    }
    // No card: a live filter can hide the very project that was closed, and the
    // search box is the control that hides it. Land there, never on <body>.
    // Deliberately not a notice: Back and Escape clear the notice so an ordinary
    // close is not announced, and the only honest sentence ("the filter is
    // hiding it") belongs to the search box, whose clear button is one keystroke
    // away. The input is mounted here because this is the branch rendered once
    // `selectedProjectId` is null, and App never returns `projects` to null after
    // the first load, so `Loading projects…` is unreachable from a close.
    document.getElementById(PROJECTS_SEARCH_ID)?.focus();
  }, [selectedProjectId, cardFor]);

  // A project that WAS listed and has vanished (deleted here or elsewhere)
  // cannot stay open: the detail view would be a dead end. The list owns the
  // truth, so close back to it. An id no list ever carried is not this event -
  // it is a cold deep link, and the render below answers it with `NotFound`
  // rather than closing a project that never existed.
  useEffect(() => {
    if (!selectedProjectId || projects === null) return;
    if (projects.some(project => project.id === selectedProjectId)) return;
    if (!seenIds.current.has(selectedProjectId)) return;
    // Not a dead pane: land on the index with a notice a screen reader announces.
    setNotice("That project no longer exists.");
    onCloseProject();
  }, [projects, selectedProjectId, onCloseProject]);

  // A created card arrives one render after the list grows, so the id waits in
  // a ref; the open-project effect above never reads or clears it.
  useEffect(() => {
    const id = pendingFocusId.current;
    if (!id || selectedProjectId) return;
    const card = cardFor(id);
    if (!card) return;
    pendingFocusId.current = null;
    card.focus();
  }, [projects, selectedProjectId, cardFor]);

  // Delete and a vanished id both unmount everything that held focus, so the
  // notice is the only reachable target; `tabIndex={-1}` is what makes it
  // focusable, and focusing it puts the screen reader on the announcement.
  useEffect(() => {
    if (!notice) return;
    noticeRef.current?.focus();
  }, [notice]);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!selectedProjectId || event.key !== "Escape") return;
    // A child that already handled Escape (e.g. a closing modal) keeps it.
    if (event.defaultPrevented) return;
    // An open dialog owns Escape: closing the project under it would strand
    // the dialog's state on the project list.
    if ((event.target as Element).closest?.('[role="dialog"]')) return;
    event.preventDefault();
    // A deliberate close is not an outcome: no notice survives it.
    setNotice(null);
    onCloseProject();
  };

  /**
   * Runs the index's create. It resolves true only when the row landed in the
   * App's list, which is what lets the form close and the index reset its
   * filters; a failure keeps the typed name so a retry is one click.
   */
  const handleCreateProject = useCallback(
    async (name: string): Promise<boolean> => {
      try {
        const project = await createProject({ name });
        onProjectCreated(project);
        pendingFocusId.current = project.id; // focus the new row one render later
        setNotice(null);
        return true;
      } catch (err) {
        if (err instanceof UnauthorizedError) {
          // An expired session is not the operator's mistake: no toast.
          onUnauthorized?.();
          return false;
        }
        notifyError(err instanceof Error ? err.message : "Could not create the project.");
        return false;
      }
    },
    [onProjectCreated, onUnauthorized],
  );

  // The index's state lives HERE, not in the index: opening a project unmounts
  // the index, and a search the operator typed must survive the drill-down. The
  // hook is called with every other hook, above the branches that return.
  const index = useProjectsIndexState({ onCreateProject: handleCreateProject });

  // App closes the project in the same commit that drops the row, so the
  // landing - and whatever held focus inside it - is gone: the notice is the
  // only landing target left.
  const handleDelete = (id: string) => {
    const name = projects?.find(project => project.id === id)?.name;
    setNotice(name ? `Deleted project “${name}”.` : "Deleted the project.");
    onProjectDeleted(id);
  };

  // Opening a project deliberately clears an earlier outcome's notice.
  const handleOpenCard = (id: string) => {
    setNotice(null);
    onOpenProject(id);
  };

  const handleBack = () => {
    setNotice(null);
    onCloseProject();
  };

  if (projects === null) {
    return <p className="text-sm opacity-70">Loading projects…</p>;
  }

  const selectedProject = selectedProjectId
    ? projects.find(project => project.id === selectedProjectId) ?? null
    : null;

  if (selectedProject) {
    // The selected project's chrome - the trail, the Back control, the `h1`, the
    // meta line and the commands - belongs to `ProjectPage`, which owns the one
    // `PageHeader` for this screen. This pane keeps only what is NOT the page's:
    // the boundary (Escape closes the selection, a dialog inside keeps it) and
    // the focus return to the card that was opened.
    return (
      <div ref={containerRef} className="flex flex-col gap-4" onKeyDown={handleKeyDown}>
        <ProjectPage
          canContribute={canContribute}
          canDelete={canDelete}
          project={selectedProject}
          assetsVersion={assetsVersion}
          onProjectUpdated={onProjectUpdated}
          onProjectDeleted={handleDelete}
          onAssetsChanged={onAssetsChanged}
          onFoldersChanged={onFoldersChanged}
          onClose={handleBack}
          onUnauthorized={onUnauthorized}
          slicerSettings={slicerSettings}
          engravingSettings={engravingSettings}
          previewSettings={previewSettings}
          theme={theme}
          scrollElementRef={scrollElementRef}
        />
      </div>
    );
  }

  // The id is absent from a list that HAS arrived, and no list ever carried it:
  // a cold deep link to a project that never existed. Inside this wrapper - the
  // app shell is rendered outside every screen - the pane says so, exactly as
  // `AssetPage` does for an unknown asset id. No close, no notice, no index, and
  // deliberately no Escape handler: there is no open project to close.
  if (selectedProjectId !== null && !seenIds.current.has(selectedProjectId)) {
    return (
      <div ref={containerRef} className="flex flex-col gap-4">
        <NotFound pathname={`/projects/${encodeURIComponent(selectedProjectId)}`} />
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex flex-col gap-4" onKeyDown={handleKeyDown}>
      {notice && (
        <p
          ref={noticeRef}
          role="status"
          tabIndex={-1}
          className="rounded-md border border-panel-strong bg-panel-soft px-3 py-2 text-sm"
        >
          {notice}
        </p>
      )}
      <ProjectsIndex
        index={index}
        projects={projects}
        canContribute={canContribute}
        scrollElementRef={scrollElementRef}
        onOpenProject={handleOpenCard}
      />
    </div>
  );
}
