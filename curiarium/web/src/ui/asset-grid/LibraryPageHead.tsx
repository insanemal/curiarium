import type { ReactElement } from "react";

import { reviewHref } from "../../lib/route";
import Link from "../Link";
import AddFilesControl from "../library/AddFilesControl";
import Count from "../primitives/Count";
import PageHeader from "../primitives/PageHeader";
import ScanStorageAction, { hasScanSurface } from "../review/ScanStorageAction";
import type { LibraryScanState } from "../review/useLibraryScan";
import type { Uploader } from "../useUpload";
import type { FilesScope } from "../filesScope";

type Props = {
  /** The scope on screen: its label is the `h1` and its note is the meta line. */
  scope: FilesScope;
  /**
   * The library-wide total from `GET /assets/counts`, the SAME number the rail's
   * "All files" row states. `null` while it is unknown, which renders an en dash
   * rather than a zero: an unloaded count is not a library of nothing.
   */
  total: number | null;
  /** The count the last scan could not find, or `null` when it is not known. */
  missing: number | null;
  /** Direct subfolders of the open folder; 0 in every other scope. */
  subfolderCount: number;
  canContribute: boolean;
  /** The shell's single scan read, when the Library route has one. */
  libraryScan?: LibraryScanState;
  onScanChanged?: () => void;
  onUnauthorized?: () => void;
  destination: { folderId: string | null; label: string };
  uploader: Uploader;
  onUploaded: () => void;
};

/**
 * The Library's title row: the scope's `h1` and its count, one line of facts
 * about the scope, and the scope's own two commands.
 *
 * The `h1` count and the rail's "All files" count are the same payload value
 * (`counts.total`, passed down from `App`), so the page and the navigation can
 * never disagree about how large the library is - which they did when the header
 * was absent and the rail was the only place a total appeared.
 *
 * The commands are the design's: `Scan library` (secondary) and `Add files`
 * (primary, split into the picker and a menu of the other three sources). They
 * sit here rather than in the sticky toolbar because they act on the scope, not
 * on the current filter, and a sticky row holding both would follow the operator
 * down the page with two buttons they long since decided about.
 *
 * This row states the COMMANDS only. The scan's own counters and coverage
 * sentences are the Operations queue's news alone now, and the popup a finished
 * run once left behind here is gone with the chip's disclosure (Mf-ciwr): the
 * shell's chip states that a run is happening without narrating it. Printed here
 * as well they were three tenants in one slot with no room to wrap, and the head
 * overflowed. The cost is recorded rather than hidden: a VIEWER now loses the
 * last-scan read line on this row, and keeps it in Review > Missing.
 */
export default function LibraryPageHead({
  scope,
  total,
  missing,
  subfolderCount,
  canContribute,
  libraryScan,
  onScanChanged,
  onUnauthorized,
  destination,
  uploader,
  onUploaded,
}: Props): ReactElement {
  const facts: ReactElement[] = [
    <span key="scope" data-scope-note>
      {scope.note}
    </span>,
  ];

  if (scope.kind === "folder") {
    facts.push(
      <span key="subfolders">
        <Count
          value={subfolderCount}
          noun="subfolders"
          reason="The folder list has not loaded"
        />{" "}
        subfolders
      </span>,
    );
  }

  if (missing !== null) {
    facts.push(
      // The missing count is a door, not a fact: it is the number the operator
      // is most likely to want to act on, and Review > Missing is where they act.
      <Link
        key="missing"
        to={reviewHref("missing")}
        className="text-danger"
        title="Files the last scan could not find on disk"
      >
        <Count value={missing} noun="missing files" reason="No scan has reported yet" /> missing
      </Link>,
    );
  }

  // The status flag is part of the gate: `showStatus={false}` below leaves a
  // viewer with a read and no error nothing to say, so mounting the surface
  // anyway would be an empty wrapper around a ScanStorageAction that returns null.
  const showScan =
    libraryScan !== undefined && hasScanSurface(libraryScan, canContribute, false);

  return (
    <PageHeader
      title={scope.label}
      count={
        <Count
          value={total}
          noun="files"
          reason="The library count has not loaded"
        />
      }
      meta={facts}
      actions={
        <>
          {showScan && libraryScan && (
            <ScanStorageAction
              state={libraryScan}
              canContribute={canContribute}
              surface="library-toolbar"
              showStatus={false}
              inlineDone={false}
              onChanged={onScanChanged}
              onUnauthorized={onUnauthorized}
            />
          )}
          <AddFilesControl
            canContribute={canContribute}
            destination={destination}
            uploader={uploader}
            onUploaded={onUploaded}
            onUnauthorized={onUnauthorized}
          />
        </>
      }
    />
  );
}
