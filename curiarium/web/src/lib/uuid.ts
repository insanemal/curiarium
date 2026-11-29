/**
 * Mint one idempotency key: `crypto.randomUUID` where the browser has it, and a
 * hand-built v4 UUID where it does not. `randomUUID` is secure-context-only, so
 * a LAN deployment served over plain http (not `localhost`) has no such method
 * at all, while `crypto.getRandomValues` carries no such restriction - the same
 * split `lib/clipboard` bridges for the async clipboard API. The fallback
 * hand-builds the v4 shape (version nibble 4, RFC 4122 variant) so the string
 * is exactly what `randomUUID` would have returned and the server's key
 * handling never learns which path minted it.
 */
export function newIdempotencyKey(): string {
  // The `typeof` is taken in place on `crypto`: a detached `const mint =
  // crypto.randomUUID; mint()` throws `Illegal invocation` in Chrome even where
  // the method exists.
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8] & 0x3f) | 0x80; // RFC 4122 variant
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
  const groups = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ];
  return groups.join("-");
}
