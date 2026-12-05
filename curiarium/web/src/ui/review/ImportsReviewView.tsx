import MountImportPanel from "./MountImportPanel";
import ReviewQueueView from "./ReviewQueueView";
import type { MountImportState } from "./useMountImport";
import { describeQueueCount, importsBadgeCount } from "./useReviewCounts";

type Props = {
  state: MountImportState;
};

/**
 * The Imports running queue. The walk state is App-owned (the sidebar badge reads
 * it too).
 *
 * The queue itself is read: the walk is one
 * `GET /operations?workflow=mount-import` read, `read` like the rest of the
 * ledger, so every role sees it. The local-folder upload it used to carry lives
 * in the Library's one Add files dialog now.
 */
export default function ImportsReviewView({ state }: Props) {
  const count = importsBadgeCount(state);

  return (
    <ReviewQueueView
      title="Imports running"
      explanation="The newest mounted-import operation in the operations ledger. The queue refreshes itself until the walk finishes, and the totals land when the walk does."
      count={count}
      countTitle={describeQueueCount("imports", count)}
      lastRefreshedAt={state.lastRefreshedAt}
      onRefresh={() => void state.refresh()}
      refreshing={state.refreshing}
      notices={
        state.error && state.status ? (
          <p className="review-notice">
            {state.error} Refresh failed; the record below is the last one we could read.
          </p>
        ) : undefined
      }
    >
      <MountImportPanel state={state} />
    </ReviewQueueView>
  );
}
