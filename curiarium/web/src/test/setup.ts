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
