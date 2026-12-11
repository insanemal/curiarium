import { describe, expect, it } from "vitest";

import { ServerBusyError, UnauthorizedError, assertOk, errorMessageFromBody } from "./http";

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
