export function formatBytes(bytes: number): string {
  if (!bytes && bytes !== 0) return "";
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let idx = 0;
  while (size >= 1024 && idx < units.length - 1) {
    size /= 1024;
    idx++;
  }
  return `${size.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

/**
 * The same size, exact: `(5,423,279 bytes)` beside the rounded form. A fixed
 * `en-US` formatter, not the host locale, so a screenshot and a test read the
 * same digits on every machine.
 */
export function formatBytesExact(bytes: number): string {
  if (!bytes && bytes !== 0) return "";
  return `${new Intl.NumberFormat("en-US").format(bytes)} bytes`;
}

/**
 * Short human date for project/asset timestamps ("Jan 2, 2026"). Returns ""
 * for empty or unparseable input rather than rendering "Invalid Date".
 */
export function formatDate(iso: string): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}
