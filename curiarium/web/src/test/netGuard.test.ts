// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

import { configureGrantMinter, primeGrants, resetFileGrants } from "../lib/fileGrants";

import viteConfigSource from "../../vite.config.js?raw";

import {
  NETWORK_GUARD_PREFIX,
  isNetworkGuardInstalled,
  takeNetworkViolations,
} from "./netGuard";

/**
 * The guard's own evidence (Mf-icte).
 *
 * Every case here is a deliberate one: a request that must be refused, a
 * request that must pass, and a pin on the setup file being wired - because the
 * configuration is the half that can be deleted silently. Each case drains the
 * list it produced so the file's own `afterEach` in `src/test/setup.ts` has
 * nothing to charge it for: a test OF the guard may not be an example of the
 * leak it exists to catch.
 */

/** jsdom has no `Response`, and the guard never inspects the answer. */
function okAnswer(): Response {
  return { ok: true, status: 200, json: async () => ({}), text: async () => "" } as unknown as Response;
}

describe("the web test environment's network guard", () => {
  it("is installed by the setup file", () => {
    expect(isNetworkGuardInstalled()).toBe(true);
  });

  it("refuses an unmocked request with a sentence naming the method, the URL, the file and the remedy", async () => {
    // The port is the discard port: if the guard ever let this through, the
    // request would fail anyway - which is exactly the accident this test exists
    // to make impossible to mistake for a passing read.
    const attempt = fetch("http://127.0.0.1:9/health");
    await expect(attempt).rejects.toThrow(NETWORK_GUARD_PREFIX);

    const violations = takeNetworkViolations();
    expect(violations).toHaveLength(1);
    expect(violations[0].url).toBe("http://127.0.0.1:9/health");
    expect(violations[0].method).toBe("GET");
    // `expect.getState().testPath` is the only route to it: tsconfig has no
    // `@types/node`, so `__filename` and `process` are not available here.
    expect(violations[0].testPath).toContain("netGuard.test.ts");

    await expect(attempt).rejects.toThrow(/GET http:\/\/127\.0\.0\.1:9\/health/);
    await expect(attempt).rejects.toThrow(/vi\.stubGlobal\("fetch"/);
  });

  it("records the method the caller asked for, not always GET", async () => {
    void fetch("http://127.0.0.1:9/file-grants", { method: "POST" }).catch(() => {});
    // The refusal is a rejected promise, so the record lands synchronously;
    // awaiting the catch above keeps the drain below from racing it.
    await Promise.resolve();

    const violations = takeNetworkViolations();
    expect(violations.map(violation => violation.method)).toEqual(["POST"]);
  });

  it("lets a suite's own stub answer, and records nothing", async () => {
    const stub = vi.fn(async () => okAnswer());
    vi.stubGlobal("fetch", stub);
    try {
      await expect(fetch("http://127.0.0.1:8000/health")).resolves.toBeTruthy();
      expect(stub).toHaveBeenCalledTimes(1);
      expect(takeNetworkViolations()).toEqual([]);
    } finally {
      // Restores the guard, which `stubGlobal` found installed.
      vi.unstubAllGlobals();
    }
    expect(isNetworkGuardInstalled()).toBe(true);
  });

  it("records the refusal even when the caller swallows it", async () => {
    // `lib/api/http.ts`'s `apiHealth` answers `null` from a `catch` and
    // `lib/fileGrants.ts`'s `flushPending` swallows a failed mint, both on
    // purpose. The rejection alone would therefore leave such a test GREEN - it
    // is the record, drained by `src/test/setup.ts`'s `afterEach`, that makes it
    // red. This is that half, stated as a test.
    await fetch("http://127.0.0.1:9/health").catch(() => null);

    expect(takeNetworkViolations()).toHaveLength(1);
  });

  it("passes a non-network scheme through untouched", async () => {
    // `data:` never leaves the process, so it is not a leak and must not be
    // refused: a suite previewing an inline document uses it.
    const answer = await fetch("data:text/plain,hello");
    expect(answer.ok).toBe(true);
    expect(takeNetworkViolations()).toEqual([]);
  });

  it("records an XMLHttpRequest opened against http, without changing its behaviour", () => {
    const request = new XMLHttpRequest();
    // The guard records rather than throws here: `open` is synchronous, so
    // there is nothing to reject, and the `afterEach` drain turns it fatal.
    expect(() => request.open("GET", "http://127.0.0.1:9/operations")).not.toThrow();

    const violations = takeNetworkViolations();
    expect(violations).toHaveLength(1);
    expect(violations[0].method).toBe("GET");
    expect(violations[0].url).toBe("http://127.0.0.1:9/operations");
  });

  it("stays wired: vite.config.js still installs the setup file", () => {
    // The implementation test above passes even if nobody calls it. This pin is
    // what makes deleting the wiring fail: one setup file, for every suite, is
    // the difference between a hermetic run and reading the host's library.
    expect(viteConfigSource).toContain('setupFiles: ["./src/test/setup.ts"]');
  });
});

/**
 * A second belt: the guard must still be the transport at the end of this file.
 * `vi.stubGlobal`/`unstubAllGlobals` above must leave it installed, or every
 * suite after this one in the same worker would be back on the network.
 */
describe("the guard survives a suite that stubs the transport", () => {
  it("is still installed after the stub is removed", () => {
    expect(isNetworkGuardInstalled()).toBe(true);
    expect(takeNetworkViolations()).toEqual([]);
  });
});

/**
 * The window between a queued grant mint and the unstub.
 *
 * This is the one escape the guard caught AFTER it shipped, and it is why a
 * file-level `vi.stubGlobal("fetch", …)` is not a hermetic answer for a grant
 * mint: `primeGrants` queues the path and `flushPending` sends it from a
 * microtask, so the flush can run after `vi.unstubAllGlobals()` has already put
 * the guard back - and `flushPending` swallows the failure, so only the drain in
 * `src/test/setup.ts` can report it. The first case is that escape, deliberately
 * staged; the second is the rule that closes it.
 */
describe("the window between a queued grant mint and the unstub", () => {
  const REL = "/asset/a1/files/sf1";

  afterEach(() => {
    configureGrantMinter(null);
    resetFileGrants();
  });

  it("escapes to the guard when the transport is restored before the queue is dropped", async () => {
    const stub = vi.fn(async () => okAnswer());
    vi.stubGlobal("fetch", stub);
    configureGrantMinter(async function mintThroughFetch(): Promise<void> {
      await fetch("http://127.0.0.1:9/file-grants", { method: "POST" });
    });

    void primeGrants([REL]); // queues the path and schedules the flush microtask
    vi.unstubAllGlobals(); // teardown, before that microtask has run
    await settle();

    // Not one request reached the stub: the answer this suite installed was gone
    // by the time the flush ran, so the guard is what it hit instead.
    expect(stub).not.toHaveBeenCalled();
    expect(takeNetworkViolations().map(violation => `${violation.method} ${violation.url}`)).toEqual(
      ["POST http://127.0.0.1:9/file-grants"],
    );
  });

  it("sends nothing when the queue is dropped before the transport is restored", async () => {
    const stub = vi.fn(async () => okAnswer());
    vi.stubGlobal("fetch", stub);
    const minted = vi.fn(async function mintThroughFetch(): Promise<void> {
      await fetch("http://127.0.0.1:9/file-grants", { method: "POST" });
    });
    configureGrantMinter(minted);

    void primeGrants([REL]);
    // The rule, in one line: the queue dies with the test's transport.
    resetFileGrants();
    vi.unstubAllGlobals();
    await settle();

    expect(minted).not.toHaveBeenCalled();
    expect(stub).not.toHaveBeenCalled();
    expect(takeNetworkViolations()).toEqual([]);
  });
});

/** Lets the queued `flushPending` microtask and its awaits run. */
async function settle(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0));
  await Promise.resolve();
}
