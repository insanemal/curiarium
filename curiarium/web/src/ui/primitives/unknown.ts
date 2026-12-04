/** DESIGN-SYSTEM §3's one unknown-value rule, in one place. */

/**
 * A string fact that may not be known: the trimmed value, or the words "Not
 * set". Never an empty string and never a blank box.
 *
 * Three older spellings for this same state retired here (F23) - one said the
 * value was never captured, one said a note was absent, and one was a bare
 * hyphen - and each made a reader wonder whether the app had failed or the
 * asset simply had no value. They are not quoted here on purpose: a comment
 * that spells a retired string makes every later `git grep` for it lie.
 */
export function formatUnknown(value: string | null | undefined): string {
  const trimmed = value?.trim();
  return trimmed ? trimmed : "Not set";
}

/**
 * A count that may not be known: the number, or an en dash.
 *
 * An unknown count is never `0` - zero is a fact, and saying it when the number
 * was simply not loaded is a lie - and never blank, because a blank cell reads
 * as a rendering bug. The dash is the one spelling, and it travels with a
 * `title` that says why (that half lives in `<Count>`).
 */
export function formatCount(value: number | null | undefined): string {
  return typeof value === "number" && Number.isFinite(value) ? String(value) : "\u2013";
}
