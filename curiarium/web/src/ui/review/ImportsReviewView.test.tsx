// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { MountImportStatus } from "../../lib/api/settings";
import ImportsReviewView from "./ImportsReviewView";
import type { MountImportState } from "./useMountImport";
import { describeQueueCount } from "./useReviewCounts";

function makeStatus(overrides: Partial<MountImportStatus> = {}): MountImportStatus {
  return {
    status: "done",
    running: false,
    outcome: "registered",
    mode: "copy",
    root: "/mnt/models",
    reason: null,
    error: null,
    started_at: 1_700_000_000,
    finished_at: 1_700_000_042,
    registered: 4,
    known: 2,
    ignored: 1,
    failed: 0,
    rejected: 0,
    discovered: 7,
    skipped: 3,
    errors: [],
    ...overrides,
  };
}

const running = makeStatus({
  status: "running",
  running: true,
  outcome: null,
  finished_at: null,
  registered: 2,
  known: 1,
  ignored: 0,
  failed: 1,
  discovered: 4,
  skipped: 1,
});

/** The full state shape, so a test states only what it is about. */
function makeState(overrides: Partial<MountImportState> = {}): MountImportState {
  return {
    status: null,
    loading: false,
    refreshing: false,
    loaded: true,
    error: null,
    lastRefreshedAt: null,
    refresh: vi.fn(),
    ...overrides,
  };
}

function renderView(state: MountImportState) {
  return render(<ImportsReviewView state={state} />);
}

function headerCount(): HTMLElement {
  const element = document.querySelector(".review-queue-count");
  if (!element) throw new Error("No queue count in the header");
  return element as HTMLElement;
}

afterEach(() => {
  cleanup();
});

describe("ImportsReviewView running state (AC-1)", () => {
  it("says the counters arrive later, and counts one, while a walk holds the queue", () => {
    renderView(makeState({ status: running }));

    expect(// The count sits inside the h1 (the design's `.count` slot), so the heading's
    // accessible name carries it: match the title, not the whole string.
    screen.getByRole("heading", { name: /^Imports running/ })).toBeTruthy();
    expect(screen.getByText("Import in progress")).toBeTruthy();
    // The ledger writes a walk's totals with its result, so there is nothing to
    // count while it runs and the panel says so instead of printing zeros.
    expect(screen.getByText(/The totals are recorded when the import finishes/i)).toBeTruthy();
    expect(screen.queryByText(/discovered/)).toBeNull();

    expect(headerCount().textContent).toBe("1");
    expect(headerCount().getAttribute("title")).toBe(describeQueueCount("imports", 1));
  });
});

describe("ImportsReviewView idle state (AC-3)", () => {
  it("shows the idle line and the last finished walk in the same render", () => {
    renderView(
      makeState({
        status: makeStatus({ status: "failed", outcome: null, reason: "Permission denied" }),
      }),
    );

    expect(screen.getByText("No import is running")).toBeTruthy();
    expect(screen.getByText("Failed")).toBeTruthy();
    expect(screen.getByText(/Started .* · finished .* · 42s/)).toBeTruthy();
    expect(screen.getByText("Permission denied")).toBeTruthy();
    expect(headerCount().textContent).toBe("0");
  });

  it("says a never-ran queue in one line, with no panel and no heading", () => {
    const { container } = renderView(makeState({ status: null, loading: false, error: null }));

    // One line, and no card around it: a panel of prose for a state with no
    // data is the box the design forbids (F12).
    expect(container.querySelector(".review-panel")).toBeNull();
    expect(screen.queryByRole("heading", { name: /mount import/i })).toBeNull();
    expect(
      screen.getByText(
        "No mounted import has run yet. When one does, its progress and totals appear here.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Latest walk")).toBeNull();
  });
});

describe("ImportsReviewView folder panel", () => {
  it("never mounts a local-folder upload control", () => {
    renderView(makeState({ status: running }));

    // The local-folder upload moved into the Library's one Add files dialog.
    expect(screen.queryByText("Local folder scan")).toBeNull();
    // The walk itself is a read surface: every role still gets it.
    expect(screen.getByText("Import in progress")).toBeTruthy();
  });
});

describe("ImportsReviewView refresh failure notice", () => {
  it("keeps the last walk visible under the refresh-failure notice", () => {
    const { container } = renderView(
      makeState({ status: makeStatus(), error: "The mount import status is unavailable." }),
    );

    const notice = container.querySelector(".review-notice");
    if (!notice) throw new Error("No refresh-failure notice");
    expect(notice.textContent).toContain("Refresh failed");
    expect(notice.textContent).toContain("The mount import status is unavailable.");
    // A failed refresh must never erase the record the operator was reading.
    expect(screen.getByText("Succeeded")).toBeTruthy();
  });

  it("shows no notice for a clean state", () => {
    const { container } = renderView(makeState({ status: makeStatus() }));

    expect(container.querySelector(".review-notice")).toBeNull();
  });
});

describe("ImportsReviewView header wording (AC-9)", () => {
  it.each<[string, Partial<MountImportState>, number | null]>([
    ["unknown", { loaded: false }, null],
    ["idle", { status: makeStatus() }, 0],
    ["running", { status: running }, 1],
  ])("words the %s count exactly as the nav does", (_label, overrides, expected) => {
    renderView(makeState(overrides));

    expect(headerCount().getAttribute("title")).toBe(
      describeQueueCount("imports", expected),
    );
  });
});

describe("ImportsReviewView refresh control", () => {
  it("calls the state's refresh once", () => {
    const state = makeState({ status: makeStatus() });
    renderView(state);

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));

    expect(state.refresh).toHaveBeenCalledTimes(1);
  });

  it("reads Refreshing… and is disabled while the operator's refresh runs", () => {
    const state = makeState({ status: makeStatus(), refreshing: true });
    renderView(state);

    const button = screen.getByRole("button", { name: "Refreshing…" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);

    fireEvent.click(button);
    expect(state.refresh).not.toHaveBeenCalled();
  });
});
