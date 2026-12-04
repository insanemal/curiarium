import { Search } from "lucide-react";
import { useId, type ComponentPropsWithoutRef, type ReactElement } from "react";

import { cn } from "./cn";
import { FieldFrame } from "./Field";

type Props = Omit<ComponentPropsWithoutRef<"input">, "className"> & {
  /** The visible label, and the control's accessible name. */
  label: string;
  hint?: string;
  /** What the search covers ("Search 60 files"), not how it works. */
  placeholder?: string;
  /** A trailing keyboard hint, e.g. `/` for the page search. */
  kbdHint?: string;
  /** Puts the monospace face on the control only, never on the label. */
  mono?: boolean;
  className?: string;
};

/** A labelled search box: the `.field` box with a leading icon and a scope placeholder. */
export default function SearchField({
  label,
  hint,
  placeholder,
  kbdHint,
  mono = false,
  className,
  id,
  ...rest
}: Props): ReactElement {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;

  return (
    <FieldFrame label={label} hint={hint} className={className} hintId={hintId}>
      <span className="field">
        <Search className="h-3.5 w-3.5" aria-hidden="true" />
        {/* `searchbox` is the role a search field should carry, and the
            placeholder only ever sets the scope of the search. */}
        <input
          id={inputId}
          type="search"
          role="searchbox"
          className={cn(mono ? "font-mono" : null)}
          placeholder={placeholder}
          aria-describedby={hintId}
          {...rest}
        />
        {kbdHint ? <kbd className="kbd">{kbdHint}</kbd> : null}
      </span>
    </FieldFrame>
  );
}
