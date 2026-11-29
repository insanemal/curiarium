// @vitest-environment jsdom
//
// `startLibraryScan` is an operations call now: the server deleted the scan
// routes, so one call plans the `library-scan` workflow and submits that plan.
// The assertions below are on the WIRE - the plan body and the submit body -
// because the idempotency key is only ever visible there.
import { afterEach, describe, expect, it, vi } from "vitest";
import { startLibraryScan } from "./api/settings";
import type { Operation, OperationPlan } from "./api/operations";

type MockResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
  headers: Headers;
};

type MockFetch = ReturnType<typeof vi.fn<(input: string, init?: RequestInit) => Promise<MockResponse>>>;

/** A v4 UUID: version nibble 4, RFC 4122 variant, lowercase hex. */
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The plan the server issues for a whole-library scan: only `plan_id` is read. */
const plan: OperationPlan = {
  plan_id: "plan-scan.1",
  workflow: "library-scan",
  target: "",
  steps: [{ index: 0, op: "library-scan", summary: "Walk the library" }],
  review: {
    workflow: "library-scan",
    target: "",
    moves: 0,
    creates: 0,
    adopts: 0,
    deletes: 0,
    members: 0,
    groups: [],
    cover: null,
    excluded: [],
    existing_project_id: null,
    existing_project_name: null,
    move_list: [],
    projects: [],
  },
};

/** One queued `library-scan` row: the 202 the submit answers. */
const scanRun: Operation = {
  id: "op-scan",
  workflow: "library-scan",
  target: "",
  status: "queued",
  submitted_by: "operator",
  created_at: "2026-11-26T00:00:00Z",
  started_at: null,
  finished_at: null,
  error: null,
  undo_state: "none",
  superseded_by: null,
  steps: [
    {
      index: 0,
      op: "library-scan",
      status: "pending",
      result: null,
      error: null,
      started_at: null,
      finished_at: null,
    },
  ],
};

function respond(payload: unknown): MockResponse {
  return {
    ok: true,
    status: 200,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
    headers: new Headers(),
  };
}

/** The two calls `startLibraryScan` makes, each answered by the endpoint it names. */
function installFetch(): MockFetch {
  const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<MockResponse>>(
    async input => {
      const url = String(input);
      if (url.endsWith("/operations/plan")) return respond(plan);
      return respond(scanRun);
    },
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function bodyOf(call: [string, RequestInit?]): Record<string, unknown> {
  const init = call[1];
  if (typeof init?.body !== "string") throw new Error("expected a JSON request body");
  return JSON.parse(init.body) as Record<string, unknown>;
}

function urlOf(call: [string, RequestInit?]): string {
  // The origin is a runtime setting, so only the path is comparable across tests.
  return new URL(String(call[0]), "http://localhost").pathname;
}

function callsTo(fetchMock: MockFetch, suffix: string): [string, RequestInit?][] {
  return fetchMock.mock.calls.filter(call => urlOf(call) === suffix);
}

/**
 * Plain-http looks exactly like this: the API is absent, so `typeof
 * crypto.randomUUID === "function"` is false and a bare call throws TypeError.
 * jsdom ships randomUUID, so a test that does not shadow it proves nothing.
 */
function withoutRandomUUID(): void {
  Object.defineProperty(globalThis.crypto, "randomUUID", {
    configurable: true,
    value: undefined,
  });
}

function restoreRandomUUID(): void {
  Reflect.deleteProperty(globalThis.crypto, "randomUUID");
}

afterEach(() => {
  restoreRandomUUID();
  vi.unstubAllGlobals();
});

describe("startLibraryScan on a plain-http origin", () => {
  it("plans the library-scan workflow and submits a v4 idempotency key", async () => {
    withoutRandomUUID();
    const fetchMock = installFetch();

    await startLibraryScan("");

    expect(bodyOf(callsTo(fetchMock, "/operations/plan")[0])).toEqual({
      workflow: "library-scan",
      target: "",
      params: {},
    });
    const submit = bodyOf(callsTo(fetchMock, "/operations")[0]);
    expect(submit.plan_id).toBe("plan-scan.1");
    expect(submit.idempotency_key).toMatch(V4);
  });
});
