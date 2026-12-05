import { describe, expect, it } from "vitest";

import {
  AUDIT_ACTION_CODES,
  AUDIT_ACTION_LABELS,
  auditActionLabel,
} from "./auditActions";

/**
 * The vocabulary the API could emit when this table was written, copied from
 * the ticket: every code the audit taxonomy declared, plus the codes existing
 * logs still hold from retired doors. It is spelled out here rather than derived
 * from the table, because a guard that reads its own subject proves nothing.
 */
const VOCABULARY = [
  "archive.extract",
  "archive.project.create",
  "asset.create",
  "asset.delete",
  "asset.file.delete",
  "asset.file.rename",
  "asset.file.reorder",
  "asset.move",
  "asset.prepared_print.delete",
  "asset.rename",
  "bundle.dismiss",
  "bundle.enrich",
  "destructive.snapshot_missed",
  "destructive.snapshot_taken",
  "folder.delete",
  "folder.move",
  "folder.rename",
  "library.scan.start",
  "login.oidc.failed",
  "login.oidc.succeeded",
  "login.succeeded",
  "mfa.disable",
  "mfa.enrol",
  "mfa.enrol.start",
  "mfa.recovery_code.used",
  "mfa.recovery_codes.regenerate",
  "mfa.step_up",
  "mfa.verify.failed",
  "mfa.verify.succeeded",
  "operation.cancel",
  "operation.done",
  "operation.failed",
  "operation.submit",
  "operation.undo",
  "project.delete",
  "project.rename",
  "session.admin_revoke",
  "session.prune",
  "session.refresh_graced",
  "session.refresh_replayed",
  "session.revoke",
  "settings.mfa_require_admin.update",
  "settings.mount_import.update",
  "settings.snapshot_retention.update",
  "settings.storage.update",
  "snapshot.create",
  "snapshot.delete",
  "snapshot.prune",
  "snapshot.restore",
  "snapshot.schedule.failed",
  "snapshot.schedule.skipped",
  "trash.purge",
  "user.create",
  "user.delete",
  "user.disable",
  "user.enable",
  "user.password_reset",
  "user.role_change",
  "bundle.create",
  "first_run.setup",
];

describe("auditActionLabel", () => {
  it("gives every code in the vocabulary a label or names the code itself", () => {
    // Catches the hole this table was built to close: a code the page cannot
    // name renders blank, and a blank cell reads as a rendering bug (F23).
    for (const code of VOCABULARY) {
      expect(auditActionLabel(code).trim(), code).not.toBe("");
    }
  });

  it("prints an unknown code verbatim rather than guessing at it", () => {
    // Catches a fuzzy fallback ("Unknown", a prettified code): the operator
    // needs the exact string to filter on, and a guess is worse than a fact.
    expect(auditActionLabel("widget.frobnicate")).toBe("widget.frobnicate");
    expect(auditActionLabel("asset.create2")).toBe("asset.create2");
    expect(auditActionLabel("")).toBe("");
  });

  it("never resolves a prototype member into the cell", () => {
    // A bare `LABELS[code]` lookup would return Object.prototype's functions for
    // these, and React would drop them: the cell would be blank, not named.
    for (const code of ["constructor", "toString", "hasOwnProperty", "__proto__"]) {
      expect(auditActionLabel(code)).toBe(code);
    }
  });

  it("labels every code in the vocabulary, not a subset of it", () => {
    // The old filter knew 19 codes and the page could name only those; a code
    // that falls through to itself is a hole in the completeness this table
    // exists to close.
    const missing = VOCABULARY.filter(
      code => !Object.prototype.hasOwnProperty.call(AUDIT_ACTION_LABELS, code)
    );
    expect(missing).toEqual([]);
  });

  it("uses a sentence, not the code, as each label", () => {
    // The point of the table: a label exists AND differs from the code. A cell
    // printed raw, or a prettified code, is what this catches.
    for (const [code, label] of Object.entries(AUDIT_ACTION_LABELS)) {
      expect(label.trim(), code).not.toBe("");
      expect(label, code).not.toBe(code);
      expect(label, code).not.toMatch(/^[a-z0-9_]+\.[a-z0-9_.]+$/);
    }
  });
});

describe("AUDIT_ACTION_CODES", () => {
  it("is exactly the table's keys, sorted", () => {
    const keys = Object.keys(AUDIT_ACTION_LABELS);
    expect([...AUDIT_ACTION_CODES]).toEqual([...keys].sort());
  });

  it("can name the most common action on the reference library", () => {
    // 126 of 455 rows are `bundle.create`; the old 19-code list could not name
    // it, so an admin could not filter to it at all.
    expect(AUDIT_ACTION_CODES).toContain("bundle.create");
  });

  it("offers only codes the table can label", () => {
    // The list and the table are one fact: an option the table cannot name would
    // be a filter for something the row would then print raw.
    for (const code of AUDIT_ACTION_CODES) {
      expect(AUDIT_ACTION_LABELS[code], code).toBeTruthy();
    }
  });
});
