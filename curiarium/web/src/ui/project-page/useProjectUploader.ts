import { useCallback, useMemo, useRef } from "react";

import { useAttachToProject, type ProjectAttacher } from "../project-attach/useAttachToProject";
import type { Uploader, UploadOutcome } from "../useUpload";

/**
 * The project page's upload door, shaped as the `Uploader` that `AddFilesDialog`
 * consumes.
 *
 * A project is not a folder, so its attach flow is the project's own
 * (`useAttachToProject`): upload the bytes into the library root, then add the
 * resulting assets to the project as members. That flow already owns the zip
 * prompt, the per-file failure report and the toast, so it must not be
 * re-implemented behind a second uploader - this adapter hands the dialog the
 * three things it reads (`upload`, `busy`, `modal`) and nothing else.
 *
 * The one subtlety is the refetch. The attacher reports its own completion
 * (`onAttached`) and `AddFilesDialog` calls `onUploaded` after a batch, so a
 * single attach would bump the page twice. `notify` collapses both into one
 * bump per settle, which matters because each bump is an App-level refetch of
 * the project list.
 */
export type ProjectUploader = {
  uploader: Uploader;
  /** The raw attacher: the Files pane's drag-and-drop target reads it too. */
  attacher: ProjectAttacher;
  /** One refetch per settle, however many doors reported it. */
  notify: () => void;
};

export function useProjectUploader(options: {
  projectId: string;
  projectName: string;
  /** App's bump after a membership change. */
  onChanged: () => void;
  onUnauthorized?: () => void;
}): ProjectUploader {
  const { projectId, projectName, onChanged, onUnauthorized } = options;

  const changedRef = useRef(onChanged);
  changedRef.current = onChanged;

  // Set while a `notify` of the current settle is already in flight. Cleared on
  // the next microtask, which is after every synchronous reporter of the same
  // attach has run.
  const announcedRef = useRef(false);
  const notify = useCallback(() => {
    if (announcedRef.current) return;
    announcedRef.current = true;
    queueMicrotask(() => {
      announcedRef.current = false;
    });
    changedRef.current();
  }, []);

  const attacher = useAttachToProject({
    projectId,
    projectName,
    onAttached: notify,
    onUnauthorized,
  });

  const uploader = useMemo<Uploader>(
    () => ({
      // The dialog's staged batch goes straight to the attacher: it owns the zip
      // handling, so a zip staged here is prompted for entries exactly as one
      // dropped on the pane is.
      upload: async (entries): Promise<UploadOutcome> => {
        await attacher.attach(entries);
        // The attacher already toasts its own outcome; the count is for the
        // dialog's footer, and a cancelled upload reports itself.
        return {
          uploaded: entries.length,
          failed: [],
          failedEntries: [],
          cancelled: 0,
        };
      },
      // The attacher's zip prompt is opened by the attacher itself, so this door
      // never asks for one; the dialog only calls it from the Library.
      promptZip: async () => {},
      // The prompt modal belongs to the attacher and is mounted by the page, not
      // by the dialog: One modal per page, and the pane's drop target needs it.
      modal: null,
      busy: attacher.busy,
    }),
    [attacher],
  );

  return { uploader, attacher, notify };
}
