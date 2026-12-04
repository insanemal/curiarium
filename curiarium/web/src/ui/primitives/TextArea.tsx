import { useId, type ComponentPropsWithoutRef, type ReactElement } from "react";

import { cn } from "./cn";
import { FieldFrame } from "./Field";

type Props = Omit<ComponentPropsWithoutRef<"textarea">, "className"> & {
  /** The visible label, and the control's accessible name. */
  label: string;
  hint?: string;
  /** Puts the monospace face on the control only, never on the label. */
  mono?: boolean;
  className?: string;
};

/** A labelled multi-line control: the `.field` box, grown, with a bare `<textarea>`. */
export default function TextArea({
  label,
  hint,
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
        <textarea
          id={inputId}
          className={cn(mono ? "font-mono" : null)}
          aria-describedby={hintId}
          {...rest}
        />
      </span>
    </FieldFrame>
  );
}
