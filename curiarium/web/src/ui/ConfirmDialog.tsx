import type { ReactElement, ReactNode } from "react";

import Dialog from "./primitives/Dialog";

/**
 * A deferred confirmation: the grid stores one of these and renders a single
 * `<ConfirmDialog>` for it, so cards never own dialog state of their own.
 * `body` may be a node when the caller needs more than one paragraph.
 */
export type ConfirmRequest = {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  run: () => void | Promise<void>;
};

type Props = {
  title: string;
  body?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  /**
   * Refuses the confirm button without hiding it, for a destructive action that
   * is not allowed right now. Focus moves to Cancel in that case: leaving it on
   * a disabled button would drop the keyboard user out of the dialog.
   */
  confirmDisabled?: boolean;
  /** Shows what the busy state is doing; defaults to "Working...". */
  busyLabel?: string;
  onConfirm: () => void;
  onCancel: () => void;
};

export default function ConfirmDialog({
  title,
  body,
  confirmLabel = "Confirm",
  cancelLabel = "Cancel",
  danger = false,
  busy = false,
  confirmDisabled = false,
  busyLabel = "Working...",
  onConfirm,
  onCancel,
}: Props): ReactElement {
  // The one destructive button that is not the `Button` primitive: 2a's type
  // forbids a disabled `primary` (`DisabledButtonProps.variant` excludes it),
  // and this control is `disabled={busy || confirmDisabled}` with `danger`
  // false by default - so splitting it into two arms would restyle a dialog
  // state that already moves focus to Cancel.
  const confirmClasses = danger
    ? "bg-danger-solid text-danger-contrast"
    : "bg-accent hover:bg-accent-strong";

  // A caller passes text for the common one-line body and a node when the body
  // is a run of paragraphs; wrapping a node in a `<p>` would nest paragraphs.
  const bodyIsText = typeof body === "string" || typeof body === "number";

  return (
    <Dialog
      labelledBy="confirm-dialog-title"
      busy={busy}
      onClose={onCancel}
      head={
        <h2 id="confirm-dialog-title">{title}</h2>
      }
      bodyClassName="text-sm"
      foot={
        <>
          <button
            type="button"
            className="px-3 py-2 rounded-md border border-panel-strong text-sm disabled:opacity-60"
            onClick={onCancel}
            disabled={busy}
            // 6.7: a destructive confirmation opens on the SAFE button, so a
            // stray Enter cannot confirm it. A refused confirm also lands here,
            // because a disabled button cannot hold focus.
            autoFocus={confirmDisabled || danger}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`px-3 py-2 rounded-md text-sm disabled:opacity-60 ${confirmClasses}`}
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
            autoFocus={!confirmDisabled && !danger}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </>
      }
    >
      {body !== undefined && (bodyIsText ? <p>{body}</p> : body)}
    </Dialog>
  );
}
