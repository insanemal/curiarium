import Panel from "./primitives/Panel";

/** Mirrors the notice AuditLog shows for a 403, so both read the same. */
const FORBIDDEN_NOTICE = "Administrator access required.";

/**
 * The clean stand-in for a page this account may not open. The API is still
 * the gate; this only replaces a raw 403 with an honest explanation.
 */
export default function NotPermitted() {
  return (
    <Panel>
      <div className="text-lg font-semibold">Not permitted</div>
      <p className="text-sm text-muted">{FORBIDDEN_NOTICE}</p>
    </Panel>
  );
}
