/**
 * The audit log's action table: ONE source for the label a row shows and the
 * option list its filter offers.
 *
 * Before this table the page printed the raw code and carried a hand-picked
 * 19-code filter, so the most common action on the reference library -
 * `bundle.create`, 126 of 455 rows - could not be named at all. The keys below
 * are every code the API's `audit.ACTIONS` taxonomy can write, plus the codes
 * existing logs still hold from doors that have since been retired: a log is
 * append-only, so its labels have to be too.
 *
 * The table is deliberately not a `Map`: it is also the option list, so its
 * keys are the vocabulary and `Object.keys(...).sort()` is the filter's order.
 *
 * A code that is not here is NOT an error. `auditActionLabel` returns the code
 * itself rather than a guessed sentence - an honest code reads better than an
 * invented meaning, and a blank cell reads as a rendering bug (F23).
 */

/** Code -> the sentence a person reads. Plainly derived from the code's own words. */
export const AUDIT_ACTION_LABELS: Readonly<Record<string, string>> = {
  "archive.extract": "Extracted an archive",
  // Retired door (the archive is now an operation), still present in old logs.
  "archive.project.create": "Created a project from an archive",
  "asset.create": "Created an asset",
  "asset.delete": "Deleted an asset",
  "asset.file.delete": "Deleted a file from an asset",
  "asset.file.rename": "Renamed a file in an asset",
  "asset.file.reorder": "Reordered an asset's files",
  "asset.move": "Moved an asset",
  "asset.prepared_print.delete": "Deleted an asset's prepared print",
  "asset.rename": "Renamed an asset",
  // Retired door (a bundle create is the `create-project` operation now).
  "bundle.create": "Created a project from a bundle",
  "bundle.dismiss": "Dismissed a bundle",
  "bundle.enrich": "Enriched a bundle",
  "destructive.snapshot_missed": "Could not take a snapshot before a destructive change",
  "destructive.snapshot_taken": "Took a snapshot before a destructive change",
  "first_run.setup": "Completed first-run setup",
  "folder.delete": "Deleted a folder",
  "folder.move": "Moved a folder",
  "folder.rename": "Renamed a folder",
  // Retired door (the scan is a `library-scan` operation now).
  "library.scan.start": "Started a library scan",
  "login.oidc.failed": "Failed to sign in with SSO",
  "login.oidc.succeeded": "Signed in with SSO",
  "login.succeeded": "Signed in",
  "mfa.disable": "Turned off MFA",
  "mfa.enrol": "Enrolled in MFA",
  "mfa.enrol.start": "Started enrolling in MFA",
  "mfa.recovery_code.used": "Used an MFA recovery code",
  "mfa.recovery_codes.regenerate": "Generated new MFA recovery codes",
  "mfa.step_up": "Stepped up with MFA",
  "mfa.verify.failed": "Failed an MFA check",
  "mfa.verify.succeeded": "Passed an MFA check",
  "operation.cancel": "Cancelled an operation",
  "operation.done": "An operation finished",
  "operation.failed": "An operation failed",
  "operation.submit": "Submitted an operation",
  "operation.undo": "Undid an operation",
  "project.delete": "Deleted a project",
  "project.rename": "Renamed a project",
  "session.admin_revoke": "Revoked another user's session",
  "session.prune": "Pruned expired sessions",
  "session.refresh_graced": "Refreshed a sign-in during the grace window",
  "session.refresh_replayed": "Replayed a used sign-in token",
  "session.revoke": "Signed out a session",
  "settings.mfa_require_admin.update": "Changed whether admins must use MFA",
  "settings.mount_import.update": "Changed the mount import settings",
  "settings.snapshot_retention.update": "Changed the snapshot retention settings",
  "settings.storage.update": "Changed the storage settings",
  "snapshot.create": "Took a snapshot",
  "snapshot.delete": "Deleted a snapshot",
  "snapshot.prune": "Pruned snapshots",
  "snapshot.restore": "Restored a snapshot",
  "snapshot.schedule.failed": "Snapshot schedule failed",
  "snapshot.schedule.skipped": "Snapshot schedule skipped",
  "trash.purge": "Emptied the trash",
  "user.create": "Created a user",
  "user.delete": "Deleted a user",
  "user.disable": "Disabled a user",
  "user.enable": "Enabled a user",
  "user.password_reset": "Reset a user's password",
  "user.role_change": "Changed a user's role",
};

/** The filter's option list: exactly the table's keys, sorted for scanning. */
export const AUDIT_ACTION_CODES: readonly string[] = Object.keys(AUDIT_ACTION_LABELS).sort();

/** The label for a code; a code the table does not know prints itself. */
export function auditActionLabel(code: string): string {
  // `hasOwnProperty`, not a bare index: `constructor` and `toString` are on
  // every object's prototype, and a code must never resolve to a function.
  if (Object.prototype.hasOwnProperty.call(AUDIT_ACTION_LABELS, code)) {
    return AUDIT_ACTION_LABELS[code];
  }
  return code;
}
