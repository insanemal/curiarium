// Shared HTTP plumbing: the status checks (`assertOk`, `readErrorMessage`) and
// the two error types the client matches on - `UnauthorizedError` (a dead
// session) and `ServerBusyError` (an exhausted SQLite write lock, which the API
// answers with 503, not 500). Each has exactly one definition in the client.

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

export type HealthInfo = { ok: boolean; auth_required: boolean };

export async function apiHealth(): Promise<HealthInfo | null> {
  try {
    const res = await fetch(`${apiBase()}/health`, { cache: "no-store" });
    if (!res.ok) return null;
    const data = await res.json();
    return {
      ok: Boolean(data?.ok),
      auth_required: Boolean(data?.auth_required),
    };
  } catch {
    return null;
  }
}
