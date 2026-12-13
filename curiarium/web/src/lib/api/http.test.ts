import { afterEach, describe, expect, it, vi } from "vitest";

import {
  API_REASON_HEADER,
  API_STATE_HEADER,
  SERVER_BUSY_MESSAGE,
  SERVER_STARTING_MESSAGE,
  ServerBusyError,
  ServerStartingError,
  UnauthorizedError,
  apiHealth,
  assertOk,
  errorMessageFromBody,
} from "./http";

/** The readiness gate's 503: the state and the sentence are mirrored into
 *  headers because `assertOk` is synchronous and cannot read the body. */
const STARTING_SENTENCE = "The API is starting up: the database is not ready yet.";

function startingResponse(sentence = STARTING_SENTENCE): Response {
  return new Response(JSON.stringify({ detail: sentence, state: "starting" }), {
    status: 503,
    headers: {
      [API_STATE_HEADER]: "starting",
      [API_REASON_HEADER]: sentence,
      "Retry-After": "2",
    },
  });
}

describe("assertOk", () => {
  it("maps 503 to ServerBusyError and 401 to UnauthorizedError", () => {
    // AC-12: an exhausted SQLite write lock is a 503 the caller may retry, and
    // it has its own class so the session layer never mistakes it for a 401.
    expect(() => assertOk(new Response("busy", { status: 503 }), "Failed")).toThrow(ServerBusyError);
    expect(() => assertOk(new Response("gone", { status: 401 }), "Failed")).toThrow(UnauthorizedError);

    const ok = new Response("ok", { status: 200 });
    expect(() => assertOk(ok, "Failed")).not.toThrow(ServerBusyError);
    expect(() => assertOk(ok, "Failed")).not.toThrow(UnauthorizedError);
    expect(() => assertOk(ok, "Failed")).not.toThrow();
  });

  it("keeps a 403 as the frozen permission sentence, not either session class", () => {
    const forbidden = () => assertOk(new Response("no", { status: 403 }), "Failed");
    expect(forbidden).toThrow("Your role does not allow this action.");
    expect(forbidden).not.toThrow(UnauthorizedError);
    expect(forbidden).not.toThrow(ServerBusyError);
    expect(forbidden).not.toThrow(ServerStartingError);
  });

  it("tells the readiness 503 apart from the busy one by its own header", () => {
    // The gate is "not now" and the busy lock is "not now" too, but they are
    // different facts with different sentences. A starting 503 shown with the
    // busy copy would tell the operator the database is locked when it is
    // merely still booting - and `Retry-After` cannot be the discriminator,
    // because the busy path sends it as well.
    expect(() => assertOk(startingResponse(), "Failed")).toThrow(ServerStartingError);
    expect(() => assertOk(startingResponse(), "Failed")).toThrow(STARTING_SENTENCE);
    expect(() => assertOk(startingResponse(), "Failed")).not.toThrow(SERVER_BUSY_MESSAGE);

    // The busy 503 is untouched: same class, same exact sentence.
    expect(() => assertOk(new Response("busy", { status: 503 }), "Failed")).toThrow(
      ServerBusyError,
    );
    expect(() => assertOk(new Response("busy", { status: 503 }), "Failed")).toThrow(
      SERVER_BUSY_MESSAGE,
    );
  });

  it("falls back to its own sentence when the reason header was stripped", () => {
    // A proxy may strip custom headers; a `starting` state with no sentence must
    // still say something true rather than render an empty line.
    const stripped = new Response("", {
      status: 503,
      headers: { [API_STATE_HEADER]: "starting" },
    });
    expect(() => assertOk(stripped, "Failed")).toThrow(SERVER_STARTING_MESSAGE);
  });

  it("keeps a 500 as the caller's message and a starting 503 as the server's", () => {
    // 500 = "we made a mistake", 503 = "not now". A 500 has no sentence of its
    // own to show, so the caller's own message wins; a starting 503 brings the
    // server's sentence and must not be replaced by it.
    expect(() => assertOk(new Response("boom", { status: 500 }), "Failed to save")).toThrow(
      "Failed to save",
    );
    expect(() => assertOk(startingResponse(), "Failed to save")).toThrow(STARTING_SENTENCE);
    expect(() => assertOk(startingResponse(), "Failed to save")).not.toThrow("Failed to save");
  });
});

describe("errorMessageFromBody", () => {
  it("reads a dict detail's `reason` as the sentence to show", () => {
    // The superseded-undo refusal is a dict detail; showing the operator raw
    // JSON would hide the one sentence the server wrote.
    const body = JSON.stringify({
      detail: {
        reason: "a later operation (op-7) changed the same paths after this one",
        superseded_by: "op-7",
        undo_state: "superseded",
      },
    });
    expect(errorMessageFromBody(body, "Failed to undo the operation")).toBe(
      "a later operation (op-7) changed the same paths after this one",
    );
  });

  it("leaves a dict detail with no `reason` as the raw body", () => {
    const body = JSON.stringify({ detail: { superseded_by: "op-7", undo_state: "superseded" } });
    expect(errorMessageFromBody(body, "fallback")).toBe(body);
  });

  it("reads a string detail, trimmed", () => {
    expect(errorMessageFromBody(JSON.stringify({ detail: "  refused  " }), "fallback")).toBe(
      "refused",
    );
  });

  it("returns the fallback for an empty body", () => {
    expect(errorMessageFromBody("   ", "the fallback")).toBe("the fallback");
  });
});

describe("apiHealth", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("says `unreachable` when nothing answered at all", async () => {
    // The bug this pins: both failures used to collapse to `null`, so the shell
    // could not tell "nothing is listening" from "the API is listening but not
    // ready". A rejected fetch is the first of those, and only the first.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("Failed to fetch");
      }),
    );

    await expect(apiHealth()).resolves.toEqual({
      ok: false,
      state: "unreachable",
      reason: null,
      auth_required: true,
    });
  });

  it("says `starting`, with the server's own sentence, when /health answers 503", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => startingResponse()));

    const health = await apiHealth();

    expect(health.state).toBe("starting");
    expect(health.reason, "the body's `detail` is the sentence shown").toBe(STARTING_SENTENCE);
    expect(health.ok).toBe(false);
    // The starting body carries no auth fact, so the answer is fail-closed.
    expect(health.auth_required).toBe(true);
  });

  it("says `ready` when /health answers 200", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, auth_required: false }), { status: 200 }),
      ),
    );

    await expect(apiHealth()).resolves.toEqual({
      ok: true,
      state: "ready",
      reason: null,
      auth_required: false,
    });
  });

  it("dials /health with no method, so the shell's poll can only ever read", async () => {
    // Pins the GET-only fact at the lib level: the readiness poll issues no
    // mutation, because `apiHealth` sends no `method` at all and reads one path.
    const fetchMock = vi.fn(
      async () => new Response(JSON.stringify({ ok: true, auth_required: true }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await apiHealth();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit | undefined];
    expect(String(url)).toMatch(/\/health$/);
    expect(init).not.toHaveProperty("method");
  });
});
