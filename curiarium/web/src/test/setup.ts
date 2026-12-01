/**
 * The one setup file for the whole web suite (Mf-icte).
 *
 * It does two things and nothing else: it installs the network guard before any
 * test module is imported, and it makes a recorded violation FATAL.
 *
 * The order matters. `vi.stubGlobal("fetch", ...)` remembers whatever it found
 * as the "original", and `vi.unstubAllGlobals()` restores exactly that - so the
 * guard has to be in place first or a suite's own stub would be restored in
 * place of it. `setupFiles` runs before the test file's imports for this reason,
 * never lazily.
 *
 * The `afterEach` drain is the half that matters. `lib/api/http.ts`'s
 * `apiHealth` answers `null` from its `catch` and `lib/fileGrants.ts`'s
 * `flushPending` swallows a failed mint so a render path can never reject: both
 * are correct, and both would turn a leaked request into a quieter test rather
 * than a red one. Draining here is what turns it back into a failure, and it is
 * `afterEach` rather than `afterAll` on purpose - the violation is charged to
 * the test that made it, with that test's name on the line.
 *
 * One thing this file cannot do for a suite is order its teardown. A grant mint
 * is queued by a render and flushed from a microtask, so it can outlive the test
 * that queued it; a suite's `afterEach` runs before this file's (Vitest's
 * after-hooks are LIFO) and `vi.unstubAllGlobals()` restores this guard
 * synchronously, so there is no seam here between the two. A suite that stubs the
 * transport must therefore drop the queue first - `configureGrantMinter(null)`
 * and `resetFileGrants()` BEFORE `vi.unstubAllGlobals()` - or the deferred flush
 * is sent to this guard and charged to the test that queued it. Better still, a
 * suite that needs no transport answers the minter at its own seam
 * (`configureGrantMinter(async () => {})`): the flush still runs, but it has no
 * transport to reach, so the order of the teardown stops mattering.
 *
 * Making it structural here instead - disabling the minter or emptying the grant
 * cache for every file - would open every grant gate in the suite
 * (`useFileGrants` answers `true` with no transport) and change cross-test state
 * for 210 files: that is hiding the class of bug, not closing it. The rule is
 * therefore documented and pinned by an executable example in
 * `src/test/netGuard.test.ts`.
 */

import { afterEach, beforeEach } from "vitest";

import { describeNetworkViolations, installNetworkGuard, takeNetworkViolations } from "./netGuard";

installNetworkGuard();

beforeEach(() => {
  // A violation recorded after a test's last await belongs to that test; one
  // recorded after `afterEach` already drained it belongs to the next. Clearing
  // here is what makes the second case surface at all instead of vanishing.
  takeNetworkViolations();
});

afterEach(() => {
  const violations = takeNetworkViolations();
  if (violations.length > 0) throw new Error(describeNetworkViolations(violations));
});
