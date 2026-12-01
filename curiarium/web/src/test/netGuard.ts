/**
 * The web test environment has no network (Mf-icte).
 *
 * `make verify-fast` runs this suite on the host, where the operator's own app
 * is normally listening on :8000 - the very address `apiBase()` falls back to.
 * A suite that forgot to mock a read therefore did not fail: it read the
 * DEVELOPER'S LIVE LIBRARY. Measured before this guard existed, eight files
 * leaked 51 requests across three call sites, and two of those files were green
 * only because the leaked read happened to fail. In-container the port is dead,
 * so CI never saw any of it.
 *
 * The guard closes the hole at the transport instead of at each mistake: every
 * `fetch` that would leave the process is REFUSED and RECORDED, so a new leak
 * fails the test that caused it with a sentence naming the method, the URL and
 * the remedy. Denying the whole scheme rather than localhost:8000 is deliberate
 * - `apiBase()` derives from `settings.network.publicUrl`, which any role can
 * point anywhere, so a host-shaped allow-list is both spoofable and no defence
 * against the next leak.
 *
 * The rejection alone is not enough to fail a test: `lib/api/http.ts`'s
 * `apiHealth` catches to answer `null` ("cannot tell whether the API is up")
 * and `lib/fileGrants.ts`'s `flushPending` catches so a failed mint can never
 * reject a render path. Both are right, and both swallow this guard. So every
 * refusal is also written to a list that `src/test/setup.ts` drains in
 * `afterEach` and throws on: the rejection makes the leak visible where it
 * happens, the drain makes it FATAL even where it is swallowed.
 *
 * No `node:` import and no `process`: this file is type-checked under
 * `types: ["vite/client"]` with no `@types/node`, and it runs under jsdom. The
 * test file's path comes from `expect.getState()`.
 */

import { expect } from "vitest";

/** Stable, greppable prefix. Both the refusal and the afterEach report start
 *  with it, so `grep -F` over a CI log finds every escaped request. */
export const NETWORK_GUARD_PREFIX = "[Mf-icte] the web test environment has no network";

/** Schemes that never leave the process. Everything else is refused: `http:`
 *  and `https:` are the leaks, and a scheme-less URL resolves against the
 *  document, which is the same leak spelled shorter. */
const LOCAL_SCHEMES = new Set(["data", "blob", "file", "about"]);

const REMEDY =
  'Mock the module that performs the read (vi.mock("../lib/api/operations", ...)), ' +
  'or stub the transport for this suite with vi.stubGlobal("fetch", ...).';

export type NetworkViolation = {
  /** The URL as the caller asked for it. */
  url: string;
  /** Upper-cased; "GET" when the caller did not say. */
  method: string;
  /** The file that made the request, or "(unknown test file)" outside a test. */
  testPath: string;
  /** Where in that file it was made. */
  stack: string;
};

let violations: NetworkViolation[] = [];
let installed = false;

function schemeOf(url: string): string | null {
  const match = /^([a-z][a-z0-9+.-]*):/i.exec(url.trim());
  return match === null ? null : match[1].toLowerCase();
}

/** True for every URL that would leave the process. */
function isNetworkUrl(url: string): boolean {
  const scheme = schemeOf(url);
  if (scheme === null) return true;
  return !LOCAL_SCHEMES.has(scheme);
}

/** `fetch` accepts a string, a `URL` or a `Request`. `Request` is read by
 *  shape rather than `instanceof` so a realm boundary cannot blind the guard,
 *  and `URL` falls through to `String()`, which is its href. */
function describeRequest(
  input: unknown,
  init: { method?: string } | undefined,
): { url: string; method: string } {
  const record =
    input !== null && typeof input === "object"
      ? (input as { url?: unknown; method?: unknown })
      : null;

  let url = String(input);
  if (typeof input === "string") url = input;
  else if (typeof record?.url === "string") url = record.url;

  let method = "GET";
  if (typeof record?.method === "string") method = record.method;
  if (typeof init?.method === "string") method = init.method;

  return { url, method: method.toUpperCase() };
}

function recordViolation(url: string, method: string): NetworkViolation {
  const violation: NetworkViolation = {
    url,
    method,
    testPath: expect.getState().testPath ?? "(unknown test file)",
    stack: new Error("network guard").stack?.split("\n").slice(2, 5).join("\n") ?? "",
  };
  violations = [...violations, violation];
  return violation;
}

/** The refusal a caller sees, and one entry of the report `afterEach` throws.
 *  One sentence per fact - method, URL, file, remedy - so a red line is readable
 *  without opening the log. */
function describeNetworkViolation(violation: NetworkViolation): string {
  return [
    `${NETWORK_GUARD_PREFIX}: ${violation.method} ${violation.url}`,
    `  test: ${violation.testPath}`,
    `  fix:  ${REMEDY}`,
  ].join("\n");
}

/** Every violation recorded since the last drain, as one fatal report. */
export function describeNetworkViolations(recorded: NetworkViolation[]): string {
  const requests = recorded.length === 1 ? "1 request" : `${recorded.length} requests`;
  const lines = [`${NETWORK_GUARD_PREFIX}: ${requests} escaped this test file`, ""];
  for (const violation of recorded) {
    lines.push(describeNetworkViolation(violation), "");
  }
  return lines.join("\n").trimEnd();
}

/** Drains the list. Returns what was recorded since the last call, which is
 *  what lets the guard's own test consume its deliberate refusal instead of
 *  leaving it for `afterEach` to charge to it. */
export function takeNetworkViolations(): NetworkViolation[] {
  const drained = violations;
  violations = [];
  return drained;
}

/** True once `installNetworkGuard()` has run, even while a suite shadows the
 *  wrapper with its own `vi.stubGlobal("fetch", ...)` - the guard is still
 *  installed, its transport is simply being answered one layer up. */
export function isNetworkGuardInstalled(): boolean {
  return installed;
}

/**
 * Refuses and records every request that would leave the process. Idempotent:
 * `setupFiles` is the only intended caller, and a second call must not wrap the
 * wrapper.
 *
 * `XMLHttpRequest` is only wrapped when its prototype exists, and it is READ,
 * never denied: `open` is synchronous, so there is nothing to reject, and
 * throwing there would change a suite's control flow instead of reporting it.
 * The `afterEach` drain is what makes a recorded XHR fatal. The wrapper holds no
 * constructor reference, so `src/lib/api.uploadAsset.test.ts` - which replaces
 * `globalThis.XMLHttpRequest` wholesale - keeps working untouched.
 */
export function installNetworkGuard(): void {
  if (installed) return;
  installed = true;

  const originalFetch = globalThis.fetch;
  globalThis.fetch = function guardedFetch(input: unknown, init?: { method?: string }) {
    const { url, method } = describeRequest(input, init);
    if (!isNetworkUrl(url)) {
      return originalFetch.call(globalThis, input as RequestInfo, init as RequestInit);
    }
    const violation = recordViolation(url, method);
    return Promise.reject(new Error(describeNetworkViolation(violation)));
  } as typeof globalThis.fetch;

  if (typeof XMLHttpRequest === "undefined") return;
  const proto = XMLHttpRequest.prototype;
  const originalOpen = proto.open;
  proto.open = function guardedOpen(
    this: XMLHttpRequest,
    method: string,
    url: string | URL,
    ...rest: unknown[]
  ) {
    const resolved = typeof url === "string" ? url : String(url);
    if (isNetworkUrl(resolved)) recordViolation(resolved, method.toUpperCase());
    return (
      originalOpen as (...args: unknown[]) => void
    ).call(this, method, url, ...rest);
  } as typeof proto.open;
}
