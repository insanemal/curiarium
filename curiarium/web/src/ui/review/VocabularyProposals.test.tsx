// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { VocabularyProposal } from "../../lib/api/vocabulary";
import VocabularyProposals from "./VocabularyProposals";

type MockResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
  headers: Headers;
};

function respond(payload: unknown, init: { ok?: boolean; status?: number } = {}): MockResponse {
  const body = JSON.stringify(payload);
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => payload,
    text: async () => body,
    headers: new Headers(),
  };
}

function makePair(overrides: Partial<VocabularyProposal> = {}): VocabularyProposal {
  return {
    kind: "maker",
    ids: [4, 9],
    names: ["Moth Studio", "MOTH Studios"],
    keys: ["moth studio", "moth studios"],
    witnesses: [6, 3],
    score: 0.9833,
    prefix: false,
    extra_tokens: [],
    both_witnessed_disjoint: false,
    would_move: 2,
    would_move_rows: 5,
    // A measured, current pair: the default every other test reads, so only the
    // tests about the measurement states have to say anything about them.
    would_move_as_of: "2026-01-02T03:04:05Z",
    would_move_stale: false,
    why: "Moth Studio and MOTH Studios are spelled almost the same and share moth.",
    ...overrides,
  };
}

type MockFetch = ReturnType<typeof vi.fn<(input: string, init?: RequestInit) => Promise<MockResponse>>>;

/**
 * The two routes this panel uses, answered by path. The decision's answer can be
 * held open, which is the only way a test can observe the busy lock.
 */
function installFetch(
  pairs: VocabularyProposal[],
  decision: () => Promise<MockResponse> = async () => respond({ batch: "batch-1", changed: [] }),
): MockFetch {
  const mock = vi.fn<(input: string, init?: RequestInit) => Promise<MockResponse>>(async input => {
    if (input.endsWith("/curator/vocabulary/proposals")) {
      return respond({ revision: "r1", pairs });
    }
    if (input.endsWith("/curator/vocabulary/decision")) {
      return decision();
    }
    return respond({ detail: "unexpected route" }, { ok: false, status: 404 });
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

/** Every POST the panel made, with its body parsed. */
function posts(mock: MockFetch): unknown[] {
  return mock.mock.calls
    .filter(([, init]) => init?.method === "POST")
    .map(([, init]) => JSON.parse(String(init?.body ?? "null")));
}

function getCount(mock: MockFetch): number {
  return mock.mock.calls.filter(([, init]) => (init?.method ?? "GET") === "GET").length;
}

function renderPanel(
  pairs: VocabularyProposal[] = [makePair()],
  canContribute = true,
  decision?: () => Promise<MockResponse>,
): { fetchMock: MockFetch } {
  const fetchMock = installFetch(pairs, decision);
  render(<VocabularyProposals enabled canContribute={canContribute} />);
  return { fetchMock };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("VocabularyProposals", () => {
  it("shows both spellings, both counts and what a merge would move", async () => {
    const pair = makePair();
    renderPanel([pair]);

    expect(await screen.findByText("Moth Studio")).toBeTruthy();
    expect(screen.getByText("MOTH Studios")).toBeTruthy();
    expect(screen.getByText("6 rows carry this name")).toBeTruthy();
    expect(screen.getByText("3 rows carry this name")).toBeTruthy();
    expect(screen.getByText(pair.why)).toBeTruthy();
    // 5 catalogue rows proposed, 2 files moved: two different facts, and the
    // sentence must not call the file count a row count.
    expect(
      screen.getByText("Confirming both would propose 5 rows and move 2 files."),
    ).toBeTruthy();
  });

  it("shows the measured numbers alone while the measurement is current", async () => {
    renderPanel([makePair()]);

    expect(
      await screen.findByText("Confirming both would propose 5 rows and move 2 files."),
    ).toBeTruthy();
    expect(screen.queryByText(/Last measured/)).toBeNull();
  });

  it("prints the numbers and the date together when the measurement has moved on", async () => {
    const asOf = "2026-01-02T03:04:05Z";
    renderPanel([makePair({ would_move_as_of: asOf, would_move_stale: true })]);

    expect(
      await screen.findByText(
        `Confirming both would propose 5 rows and move 2 files. Last measured ${new Date(asOf).toLocaleString()}; it is not current any more.`,
      ),
    ).toBeTruthy();
  });

  it("does not call an unmeasured 0 / 0 nothing, because that zero is unknown", async () => {
    renderPanel([
      makePair({
        would_move: 0,
        would_move_rows: 0,
        would_move_as_of: null,
        would_move_stale: true,
      }),
    ]);

    expect(
      await screen.findByText("Not measured yet: the next suggestion run measures these names."),
    ).toBeTruthy();
    expect(screen.queryByText("Confirming both would change nothing.")).toBeNull();
  });

  it("keeps the last stored sum out of the sentence when nothing was ever measured", async () => {
    renderPanel([
      makePair({
        would_move: 2,
        would_move_rows: 5,
        would_move_as_of: null,
        would_move_stale: true,
      }),
    ]);

    expect(
      await screen.findByText("Not measured yet: the next suggestion run measures these names."),
    ).toBeTruthy();
    expect(
      screen.queryByText("Confirming both would propose 5 rows and move 2 files."),
    ).toBeNull();
  });

  it("tells the queue when a decision landed, so the rows beneath re-read", async () => {
    const fetchMock = installFetch([makePair()]);
    const onDecided = vi.fn();
    render(<VocabularyProposals enabled canContribute onDecided={onDecided} />);

    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));

    // An Accept merges two rows INTO one, so the table underneath is stale unless
    // the queue is told; the panel's own re-read would leave it showing both.
    await waitFor(() => expect(onDecided).toHaveBeenCalledTimes(1));
    expect(posts(fetchMock)).toHaveLength(1);
  });

  it("accepts a pair by merging its two rows under the first spelling", async () => {
    const { fetchMock } = renderPanel([makePair()]);

    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));

    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));
    expect(posts(fetchMock)[0]).toEqual({
      action: "merge",
      kind: "maker",
      ids: [4, 9],
      canonical_name: "Moth Studio",
    });
    // The answer is a fresh read, so the question the operator settled is gone
    // from the panel rather than lingering as a stale copy.
    await waitFor(() => expect(getCount(fetchMock)).toBe(2));
  });

  it("refuses a pair by posting both spellings, so it is not asked again", async () => {
    const { fetchMock } = renderPanel([makePair()]);

    fireEvent.click(await screen.findByRole("button", { name: "Never" }));

    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));
    expect(posts(fetchMock)[0]).toEqual({
      action: "reject_pair",
      kind: "maker",
      names: ["Moth Studio", "MOTH Studios"],
    });
    await waitFor(() => expect(getCount(fetchMock)).toBe(2));
  });

  it("says each spelling has its own folders when both sides stand on their own witnesses", async () => {
    renderPanel([makePair({ both_witnessed_disjoint: true })]);

    expect(
      await screen.findByText("Each spelling has its own folders behind it, so this one needs your call."),
    ).toBeTruthy();
  });

  it("does not claim two witness sets for a pair that shares them", async () => {
    renderPanel([makePair()]);

    await screen.findByText("Moth Studio");
    expect(
      screen.queryByText("Each spelling has its own folders behind it, so this one needs your call."),
    ).toBeNull();
  });

  it("gives a viewer the questions and no controls", async () => {
    renderPanel([makePair()], false);

    expect(await screen.findByText("Moth Studio")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Never" })).toBeNull();
  });

  it("says so, in one sentence, when there is no pair waiting", async () => {
    renderPanel([]);

    expect(
      await screen.findByText("No two names look like the same name right now."),
    ).toBeTruthy();
  });

  it("locks both answers while one is in flight", async () => {
    let release: (value: MockResponse) => void = () => {};
    const held = new Promise<MockResponse>(resolve => {
      release = resolve;
    });
    renderPanel([makePair()], true, () => held);

    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));

    const accept = (await screen.findByRole("button", { name: "Accept" })) as HTMLButtonElement;
    const never = screen.getByRole("button", { name: "Never" }) as HTMLButtonElement;
    await waitFor(() => expect(accept.disabled).toBe(true));
    expect(never.disabled).toBe(true);
    expect(accept.getAttribute("title")).toContain("Another decision is in progress");

    release(respond({ batch: "batch-1", changed: [] }));
    await waitFor(() => expect(accept.disabled).toBe(false));
  });

  it("renders nothing at all while it is not on screen, and reads nothing", () => {
    const fetchMock = installFetch([makePair()]);
    const { container } = render(<VocabularyProposals enabled={false} canContribute />);

    expect(container.innerHTML).toBe("");
    expect(getCount(fetchMock)).toBe(0);
  });
});
