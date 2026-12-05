/**
 * What an audit row's `detail_json` says, in the two voices §11 asks for: a
 * one-line summary of the key facts ("count 2") and the whole object, pretty
 * printed, for the row's expanded state.
 *
 * `detail` is a SMALL object by contract (`{"count": 10}`,
 * `{"client_ip": "...", "kind": "break-glass"}`), so the summary does not need a
 * budget: it prints every key, in the order the API sent them (the server writes
 * them sorted), and lets the cell's ellipsis and `title` handle a long one.
 *
 * An absent or empty detail is the caller's answer to give - the Audit log
 * renders its en dash for it (F23) - so these functions return "" rather than a
 * dash, and the caller never has to tell "no detail" from "the word 'none'".
 */

/** Scalars print as `key value`; a non-scalar as `key` plus its JSON or a count. */
function fact(key: string, value: unknown): string {
  if (value === null) return `${key} null`;
  if (Array.isArray(value)) {
    const count = value.length;
    return `${key} ${count} ${count === 1 ? "item" : "items"}`;
  }
  if (typeof value === "object") {
    try {
      return `${key} ${JSON.stringify(value)}`;
    } catch {
      // A detail the browser cannot serialise (it cannot happen for parsed JSON,
      // but the type is `unknown`) still names its key rather than dropping it.
      return key;
    }
  }
  return `${key} ${String(value)}`;
}

/** The key facts as one line, joined by " · "; "" when there is no detail. */
export function detailFacts(detail: Record<string, unknown> | null | undefined): string {
  if (!detail) return "";
  return Object.entries(detail)
    .map(([key, value]) => fact(key, value))
    .join(" · ");
}

/** The whole detail, pretty printed for the expanded row; "" when there is none. */
export function detailJson(detail: Record<string, unknown> | null | undefined): string {
  if (!detail) return "";
  try {
    return JSON.stringify(detail, null, 2);
  } catch {
    return "";
  }
}
