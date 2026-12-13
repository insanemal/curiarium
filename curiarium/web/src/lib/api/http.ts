// Shared HTTP plumbing: the status checks (`assertOk`, `readErrorMessage`) and
// the error types the client matches on - `UnauthorizedError` (a dead session),
// `ServerBusyError` (an exhausted SQLite write lock) and `ServerStartingError`
// (the readiness gate, still booting). The last two are both 503s and mean
// different things, so each has exactly one definition in the client.

import { apiBase } from "./baseUrl";

export class UnauthorizedError extends Error {
  constructor(message = "Unauthorized") {
    super(message);
    this.name = "UnauthorizedError";
  }
}

/** The sentence shown for a busy server, so the session layer and the toast
 * copy cannot drift apart. */
export const SERVER_BUSY_MESSAGE = "The server is busy right now. Please try again in a moment.";

/** The readiness gate's own header, carrying the state the body states as
 *  `state`. */
export const API_STATE_HEADER = "X-API-State";
/** The readiness gate's own header, carrying the sentence the body states as
 *  `detail`. */
export const API_REASON_HEADER = "X-API-Reason";

/** Shown only when the reason header is absent (a stripped proxy) - the
 *  server's own sentence wins whenever it arrives. */
export const SERVER_STARTING_MESSAGE = "The server is starting up. Please try again in a moment.";

/**
 * A 503: the server's database is busy holding a write lock. Transient and
 * retryable, and emphatically NOT a 401 - the caller's session is still valid.
 */
export class ServerBusyError extends Error {
  constructor(message = SERVER_BUSY_MESSAGE) {
    super(message);
    this.name = "ServerBusyError";
  }
}

/** A 503 from the readiness gate: the API is listening but not ready yet.
 *  "Not now", not "the database is busy" and not a 401. Its own class, so the
 *  busy path's message and retry are never borrowed to say something else. */
export class ServerStartingError extends Error {
  constructor(message = SERVER_STARTING_MESSAGE) {
    super(message);
    this.name = "ServerStartingError";
  }
}

/** The exact 403 message `assertOk` throws, so callers can match it once. */
export const FORBIDDEN_MESSAGE = "Your role does not allow this action.";

export function assertOk(res: Response, message: string) {
  if (res.status === 401) {
    throw new UnauthorizedError();
  }
  if (res.status === 403) {
    throw new Error(FORBIDDEN_MESSAGE);
  }
  if (res.status === 503) {
    // Two different 503s share the status, so the dedicated readiness header is
    // what tells them apart - never `Retry-After`, which the busy path sends
    // too. `assertOk` is synchronous and cannot read a body, which is exactly
    // why the server mirrors its state and its sentence into these headers.
    if (res.headers.get(API_STATE_HEADER) === "starting") {
      throw new ServerStartingError(res.headers.get(API_REASON_HEADER) ?? SERVER_STARTING_MESSAGE);
    }
    throw new ServerBusyError();
  }
  if (!res.ok) {
    throw new Error(message);
  }
}

/** Parses an error body: JSON `detail` wins, otherwise the raw text (nginx HTML).
 *  A `detail` that is an OBJECT may carry a `reason` string - the superseded-undo
 *  refusal is a dict detail (`{reason, superseded_by, undo_state}`), and showing
 *  the operator raw JSON would hide the one sentence the server wrote. */
export function errorMessageFromBody(body: string, fallback: string): string {
  const trimmed = body.trim();
  if (!trimmed) return fallback;
  try {
    const data = JSON.parse(trimmed);
    if (typeof data?.detail === "string" && data.detail.trim()) {
      return data.detail.trim();
    }
    if (data?.detail !== null && typeof data?.detail === "object") {
      const reason = data.detail.reason;
      if (typeof reason === "string" && reason.trim()) {
        return reason.trim();
      }
    }
  } catch {
    // ignore JSON parse errors
  }
  return trimmed;
}

export async function readErrorMessage(res: Response, fallback: string) {
  try {
    return errorMessageFromBody(await res.text(), fallback);
  } catch {
    return fallback;
  }
}

/** The three states the shell distinguishes, plus "unknown" before the first
 *  answer. */
export type ApiState = "unknown" | "unreachable" | "starting" | "ready";

export type HealthInfo = {
  /** The server's own flag, kept for parity with the body; `state` is what the
   *  shell branches on, because every failure states which one it is. */
  ok: boolean;
  /** Never "unknown": an answer is an answer. */
  state: "ready" | "starting" | "unreachable";
  /** The server's own sentence when it is not ready; null otherwise. */
  reason: string | null;
  auth_required: boolean;
};

/** `/health`, with the two failures kept apart: `unreachable` means no usable answer
 *  (nothing is listening, or the answer was neither the ready 200 nor the not-ready
 *  503), `starting` means the API answered 503 because it is still booting.
 *  `auth_required` is fail-closed (true) whenever the answer carried no auth fact - a
 *  starting body does not. */
export async function apiHealth(): Promise<HealthInfo> {
  let res: Response;
  try {
    res = await fetch(`${apiBase()}/health`, { cache: "no-store" });
  } catch {
    // No answer at all: nothing is listening. NOT the same fact as a 503.
    return { ok: false, state: "unreachable", reason: null, auth_required: true };
  }
  if (res.status === 503) {
    const reason = await readErrorMessage(res, SERVER_STARTING_MESSAGE);
    return { ok: false, state: "starting", reason, auth_required: true };
  }
  if (!res.ok) return { ok: false, state: "unreachable", reason: null, auth_required: true };
  const data = await res.json();
  return {
    ok: Boolean(data?.ok),
    state: "ready",
    reason: null,
    auth_required: Boolean(data?.auth_required),
  };
}
