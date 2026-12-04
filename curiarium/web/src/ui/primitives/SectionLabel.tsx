import type { ReactElement, ReactNode } from "react";

import { cn } from "./cn";

type Props = {
  children: ReactNode;
  className?: string;
};

/**
 * The small muted label above a group of fields, on a badge's shoulder or in a
 * table's header cell.
 *
 * It renders a bare `<span>` and nothing else: there is no `as` prop and no
 * second copy of the look, because every call site already owns the element with
 * the semantics (`<th>`, `<label>`, `<h2>`) and simply NESTS the span inside it.
 * Replacing the element instead would change heading levels and landmark
 * structure, which no styling ticket may do.
 *
 * The old spelling carried `uppercase`, so the DOM text was already sentence
 * case and no text assertion moves when it goes: DESIGN-SYSTEM §3 is explicit
 * that "there are no uppercase headings".
 */
export default function SectionLabel({ children, className }: Props): ReactElement {
  return <span className={cn("section-label", className)}>{children}</span>;
}
