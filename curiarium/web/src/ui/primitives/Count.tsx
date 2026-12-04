import type { ReactElement } from "react";

import { cn } from "./cn";
import { formatCount } from "./unknown";

type CountBase = {
  value: number | null | undefined;
  /** What is being counted ("files", "bundles"): a count always names it (§3). */
  noun: string;
  /** Why the number can be unknown, e.g. "The library has not been scanned". */
  reason: string;
  className?: string;
};

/** A plain count: it is a number, or it is an en dash explaining itself in `title`. */
type PlainCount = CountBase & { attention?: false; predicate?: never };

/**
 * A count that wants you to look at it. `predicate` is REQUIRED here, the same
 * compile-time-union trick as 2a's `disabledWithReason()`: an attention pill is
 * a number plus the sentence it counts ("33 bundles awaiting a decision"), so it
 * cannot appear without that sentence.
 */
type AttentionCount = CountBase & { attention: true; predicate: string };

export type CountProps = PlainCount | AttentionCount;

/**
 * The number beside a tab, a filter or a fact row.
 *
 * An unknown value renders an en dash and carries the `reason` as its `title`,
 * never `0` (zero is a fact) and never blank (a blank cell reads as a bug). The
 * `noun` is required and reaches `aria-label`, so a screen reading "4" alone
 * still says what the four are.
 */
export default function Count({
  value,
  noun,
  reason,
  attention = false,
  predicate,
  className,
}: CountProps): ReactElement {
  const shown = formatCount(value);
  // "Unknown" is exactly what `formatCount` renders for a missing number, so the
  // dash lives in `unknown.ts` only and this file cannot disagree with it.
  const unknown = shown === formatCount(null);
  const title = attention ? predicate : unknown ? reason : undefined;

  return (
    <span
      className={cn("count num", attention && "is-attn", className)}
      title={title}
      aria-label={`${shown} ${noun}`}
    >
      {shown}
    </span>
  );
}
