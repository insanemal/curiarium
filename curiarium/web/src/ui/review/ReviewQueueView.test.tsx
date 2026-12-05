// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import ReviewQueueView, { formatClock } from "./ReviewQueueView";
import { describeQueueCount } from "./useReviewCounts";

/** A fixed instant so the clock's format, not the wall time, is under test. */
const FIXED_AT = Date.UTC(2026, 0, 2, 14, 5);

/** `HH:MM` plus whatever 12-hour marker the host locale appends. */
const CLOCK = /^\d{1,2}:\d{2}(?:\s?[ap]m)?$/i;

afterEach(() => {
  cleanup();
});

describe("ReviewQueueView header", () => {
  it("renders the title, the explanation and a dash for an unknown count", () => {
    render(
      <ReviewQueueView title="Bundles to confirm" explanation="Bundles the detector found." count={null} countTitle={describeQueueCount("bundles", null)}>
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(// The count is the h1's `.count` slot, so the accessible name carries it too.
    screen.getByRole("heading", { name: /^Bundles to confirm/ })).toBeTruthy();
    expect(screen.getByText("Bundles the detector found.")).toBeTruthy();

    const count = screen.getByText("\u2013");
    expect(count.getAttribute("title")).toBe("Count unavailable");
  });

  it("renders a known count with its noun in the title", () => {
    render(
      <ReviewQueueView title="Bundles to confirm" explanation="Bundles." count={12} countTitle={describeQueueCount("bundles", 12)}>
        <p>rows</p>
      </ReviewQueueView>,
    );

    const count = screen.getByText("12");
    expect(count.getAttribute("title")).toBe("12 bundles awaiting a decision");
  });

  it("formats the clock as HH:MM", () => {
    expect(formatClock(FIXED_AT)).toMatch(CLOCK);
  });

  it("says it has not refreshed before the first fetch", () => {
    render(
      <ReviewQueueView title="Bundles to confirm" explanation="Bundles." count={0} countTitle={describeQueueCount("bundles", 0)}>
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(screen.getByText("Not refreshed yet")).toBeTruthy();
  });

  it("stamps the last refresh once one succeeded", () => {
    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={0}
        countTitle={describeQueueCount("bundles", 0)}
        lastRefreshedAt={FIXED_AT}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(screen.getByText(/^Last refreshed \d{1,2}:\d{2}(?:\s?[ap]m)?$/i)).toBeTruthy();
  });

  // The missing queue cannot observe when its own list settled: its rows belong
  // to AssetGrid. It states what the last scan knows instead, verbatim.
  it("renders the label verbatim instead of a timestamp", () => {
    render(
      <ReviewQueueView
        title="Missing files"
        explanation="Files an asset points at that are gone."
        count={0}
        countTitle={describeQueueCount("missing", 0)}
        lastRefreshedAt={FIXED_AT}
        lastRefreshedLabel="Flagged set from the last completed scan"
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(screen.getByText("Flagged set from the last completed scan")).toBeTruthy();
    expect(screen.queryByText(/Last refreshed/)).toBeNull();
  });

  it("renders no refreshed line at all for null", () => {
    const { container } = render(
      <ReviewQueueView
        title="Missing files"
        explanation="Files an asset points at that are gone."
        count={0}
        countTitle={describeQueueCount("missing", 0)}
        lastRefreshedAt={FIXED_AT}
        lastRefreshedLabel={null}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(container.querySelector(".review-refreshed")).toBeNull();
    expect(screen.queryByText(/Last refreshed/)).toBeNull();
  });

  it("still shows Not refreshed yet without either prop", () => {
    const { unmount } = render(
      <ReviewQueueView title="Bundles to confirm" explanation="Bundles." count={0} countTitle={describeQueueCount("bundles", 0)}>
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(screen.getByText("Not refreshed yet")).toBeTruthy();
    unmount();

    // An explicit `null` timestamp is the same "nothing fetched yet" state.
    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={0}
        countTitle={describeQueueCount("bundles", 0)}
        lastRefreshedAt={null}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(screen.getByText("Not refreshed yet")).toBeTruthy();
  });
});

describe("ReviewQueueView refresh control", () => {
  it("renders no refresh button for a queue that does not offer one", () => {
    render(
      <ReviewQueueView title="Bundles to confirm" explanation="Bundles." count={1} countTitle={describeQueueCount("bundles", 1)}>
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  });

  it("calls onRefresh once on click", () => {
    const onRefresh = vi.fn();
    render(
      <ReviewQueueView title="Bundles to confirm" explanation="Bundles." count={1} countTitle={describeQueueCount("bundles", 1)} onRefresh={onRefresh}>
        <p>rows</p>
      </ReviewQueueView>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("reads Refreshing… and is disabled while a refresh runs", () => {
    const onRefresh = vi.fn();
    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={1}
        countTitle={describeQueueCount("bundles", 1)}
        onRefresh={onRefresh}
        refreshing
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    const button = screen.getByRole("button", { name: "Refreshing…" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    fireEvent.click(button);
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe("ReviewQueueView actions slot", () => {
  it("renders queue-specific actions inside .page-actions, after the refresh button", () => {
    const { container } = render(
      <ReviewQueueView
        title="Missing files"
        explanation="Files."
        count={1}
        countTitle={describeQueueCount("missing", 1)}
        onRefresh={vi.fn()}
        actions={<button type="button">Scan now</button>}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    const slot = container.querySelector(".page-actions");
    if (!slot) throw new Error("the actions slot is not rendered");
    const buttons = Array.from(slot.querySelectorAll("button"));
    expect(buttons.map(button => button.textContent)).toEqual(["Refresh", "Scan now"]);
  });

  it("renders a .page-actions div for a custom action with no refresh button", () => {
    const { container } = render(
      <ReviewQueueView
        title="Missing files"
        explanation="Files."
        count={1}
        countTitle={describeQueueCount("missing", 1)}
        actions={<span>only this</span>}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    const slot = container.querySelector(".page-actions");
    if (!slot) throw new Error("the actions slot is not rendered");
    expect(slot.textContent).toBe("only this");
    expect(slot.querySelector("button")).toBeNull();
  });

  it("renders no .page-actions div when it has neither a refresh nor actions", () => {
    const { container } = render(
      <ReviewQueueView
        title="Operations"
        explanation="Nothing to refresh."
        count={0}
        countTitle={describeQueueCount("operations", 0)}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(container.querySelector(".page-actions")).toBeNull();
  });
});

describe("ReviewQueueView count pending", () => {
  it("says it is counting instead of an unknown-number dash", () => {
    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={null}
        countSuffix="awaiting"
        countTitle={describeQueueCount("bundles", null)}
        countPending
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    // A walk still running is not-yet-known, which the dash must not say.
    const count = screen.getByText("counting…");
    expect(count.className).toBe("review-queue-count");
    expect(count.getAttribute("title")).toBe("Counting…");
    expect(screen.queryByText("\u2013")).toBeNull();
  });
});

describe("ReviewQueueView body", () => {
  it("renders queue-wide notices and the queue's own rows", () => {
    const { container } = render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={2}
        countTitle={describeQueueCount("bundles", 2)}
        notices={<p className="review-notice">Detection stopped early.</p>}
      >
        <ul>
          <li>bundle row</li>
        </ul>
      </ReviewQueueView>,
    );

    const queue = container.querySelector(".review-queue");
    if (!queue) throw new Error("No review queue region");
    expect(queue.contains(screen.getByText("Detection stopped early."))).toBe(true);
    expect(screen.getByText("bundle row")).toBeTruthy();
  });

  it("hands its own landmark to a caller that has to focus it", () => {
    const rootRef = React.createRef<HTMLElement>();
    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={0}
        countTitle={describeQueueCount("bundles", 0)}
        rootRef={rootRef}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    const queue = screen.getByRole("region", { name: "Bundles to confirm" });
    expect(rootRef.current).toBe(queue);
    // Programmatically focusable, never in the Tab cycle; the section keeps its
    // region role because it already carries the queue's accessible name.
    expect(queue.tabIndex).toBe(-1);
  });

  it("keeps the landmark focusable without a caller-supplied ref", () => {
    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={0}
        countTitle={describeQueueCount("bundles", 0)}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    // The `tabIndex` sits on the shared shell, not behind the prop: a queue that
    // passes no ref is still one landmark, still out of the Tab cycle.
    const regions = screen.getAllByRole("region", { name: "Bundles to confirm" });
    expect(regions.length).toBe(1);
    expect(regions[0].tabIndex).toBe(-1);
  });
});

describe("ReviewQueueView meta and labels", () => {
  it("puts a suffix inside the count pill", () => {
    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={33}
        countSuffix="awaiting"
        countTitle={describeQueueCount("bundles", 33)}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    const count = screen.getByText("33 awaiting");
    expect(count.className).toBe("review-queue-count");
    expect(count.getAttribute("title")).toBe("33 bundles awaiting a decision");
  });

  it("renders the caller's meta line before the refreshed stamp", () => {
    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={1}
        countTitle={describeQueueCount("bundles", 1)}
        lastRefreshedAt={FIXED_AT}
        meta={<span className="review-detected">Detected 13:56</span>}
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    const pageMeta = document.querySelector(".page-meta");
    const children = Array.from(pageMeta?.children ?? []);
    expect(children[0].textContent).toBe("Detected 13:56");
    expect(children[1].className).toBe("review-refreshed");
  });

  it("renames the refresh button and its busy label", () => {
    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={1}
        countTitle={describeQueueCount("bundles", 1)}
        onRefresh={vi.fn()}
        refreshLabel="Detect again"
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(screen.getByRole("button", { name: "Detect again" })).toBeTruthy();
    cleanup();

    render(
      <ReviewQueueView
        title="Bundles to confirm"
        explanation="Bundles."
        count={1}
        countTitle={describeQueueCount("bundles", 1)}
        onRefresh={vi.fn()}
        refreshLabel="Detect again"
        refreshing
      >
        <p>rows</p>
      </ReviewQueueView>,
    );

    expect(screen.getByRole("button", { name: "Detecting…" })).toBeTruthy();
  });
});
