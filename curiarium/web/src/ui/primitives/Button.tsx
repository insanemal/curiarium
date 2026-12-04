import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from "react";

import { cn } from "./cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
export type ButtonSize = "sm" | "default";

type ButtonType = NonNullable<ComponentPropsWithoutRef<"button">["type"]>;

type Base = Omit<
  ComponentPropsWithoutRef<"button">,
  "disabled" | "className" | "type" | "title" | "children"
> & {
  size?: ButtonSize;
  className?: string;
  type?: ButtonType;
  children?: ReactNode;
};

/** Enabled primary: one per view region, and it can always act (§6.1). */
type EnabledPrimaryProps = {
  variant: "primary";
  disabled?: false;
  loading?: boolean;
  reason?: never;
  title?: string;
};

/** Enabled everything else, with or without `loading`. */
type EnabledOtherProps = {
  variant?: Exclude<ButtonVariant, "primary">;
  disabled?: false;
  loading?: boolean;
  reason?: never;
  title?: string;
};

/**
 * Disabled: a `reason` is required, `loading` is impossible, and `primary` is
 * EXCLUDED. Every other disabled control may borrow a secondary look, but a
 * primary that cannot act must not look like the page's outcome at all
 * (§6.1: "Disabled primary buttons are not allowed"), so the type refuses it:
 * `<Button variant="primary" disabled reason="…" />` is a compile error and the
 * author has to choose secondary-with-reason instead.
 */
type DisabledButtonProps = {
  variant?: Exclude<ButtonVariant, "primary">;
  disabled: true;
  /** The tooltip, and required: a control that cannot act must say why. */
  reason: string;
  /** `reason` is the title here; a second one would be dead. */
  title?: never;
  loading?: never;
};

export type ButtonProps = Base & (EnabledPrimaryProps | EnabledOtherProps | DisabledButtonProps);

/**
 * The app's only button. Renders a real `<button>`: `disabled` and `loading`
 * both set the native `disabled` attribute (the suite reads `.disabled` as a DOM
 * property in 116 places), `disabled` carries its reason as the `title` tooltip,
 * and `loading` keeps the label and the width and announces itself with
 * `aria-busy`, because a busy button is not a precondition failure.
 */
export default function Button(props: ButtonProps): ReactElement {
  const {
    variant = "secondary",
    size = "default",
    type = "button",
    className,
    children,
    disabled,
    reason,
    title,
    loading = false,
    ...rest
  } = props;

  return (
    <button
      type={type}
      className={cn("btn", `btn-${variant}`, size === "sm" ? "btn-sm" : null, className)}
      disabled={disabled === true || loading}
      title={reason ?? title}
      aria-busy={loading || undefined}
      {...rest}
    >
      {loading ? <span className="spinner" aria-hidden="true" /> : null}
      {children}
    </button>
  );
}
