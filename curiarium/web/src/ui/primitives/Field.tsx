import { useId, type ComponentPropsWithoutRef, type ReactElement, type ReactNode } from "react";

import { cn } from "./cn";

type FrameProps = {
  label: string;
  hint?: string;
  className?: string;
  hintId?: string;
  children: ReactNode;
};

/**
 * The label-and-hint chrome every text control shares.
 *
 * The `<label>` wraps the `.field` box so the accessible name is exactly the
 * label text (byte-identical to the `<label><span>text</span><input/></label>`
 * sites this replaces) and clicking the label focuses the control. The hint sits
 * OUTSIDE the `<label>`, wired only through `aria-describedby`, because text
 * inside a label becomes part of the accessible name.
 */
export function FieldFrame({ label, hint, className, hintId, children }: FrameProps): ReactElement {
  return (
    <>
      <label className={cn("field-label", className)}>
        <span className="label">{label}</span>
        {children}
      </label>
      {hint && hintId ? (
        <p className="hint" id={hintId}>
          {hint}
        </p>
      ) : null}
    </>
  );
}

type Props = Omit<ComponentPropsWithoutRef<"input">, "className"> & {
  /** The visible label, and the control's accessible name. */
  label: string;
  /** Helper text below the control, referenced by `aria-describedby`. */
  hint?: string;
  /**
   * Puts the monospace face on the CONTROL only. The label keeps the UI face, so
   * a path or a template reads as code without the name above it looking like it.
   */
  mono?: boolean;
  className?: string;
};

/** A labelled single-line text control: the `.field` box with a bare `<input>`. */
export default function Field({
  label,
  hint,
  mono = false,
  className,
  id,
  ...rest
}: Props): ReactElement {
  // React's own id generator: the hint has to point at something stable, and a
  // module-level counter would collide across two copies of the app.
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;

  return (
    <FieldFrame label={label} hint={hint} className={className} hintId={hintId}>
      <span className="field">
        <input
          id={inputId}
          className={cn(mono ? "font-mono" : null)}
          aria-describedby={hintId}
          {...rest}
        />
      </span>
    </FieldFrame>
  );
}
