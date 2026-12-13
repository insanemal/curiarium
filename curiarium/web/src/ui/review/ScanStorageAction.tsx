// One storage-scan control, one wording, four surfaces: the Library toolbar, the
// missing queue's panel, that queue's empty state and an unresolved detection
// row. The `data-scan-surface` attribute is test-only metadata, not styling.
//
// This row is ONE control and at most one sentence. The review it opens - "What
// will happen", the walk's one step, the reasons files are left out - lives in
// `ScanDialog` now, mounted by the host BESIDE the page head. It used to be
// mounted here, inside the Library head's `.page-actions`: measured, the head went
// 46 -> 226 px with one review node in that width-less flex row, and the owner saw
// the header explode. The counters, the coverage line, the in-flight sentence and
// the raw 429 all left the row for the same reason: a command is not a report.
//
// What is left is the door's state, and the whole-root window is said UP FRONT -
// disabled, with the local time it frees - instead of being discovered as a 429.

import type { ReactElement, Ref } from "react";

import Button from "../primitives/Button";
import type { ScanDoor } from "./useScanDoor";

/** Where a mount lives, so a test can tell the surfaces apart. Test-only
 *  metadata: no styling and no behaviour reads it. There is no `header` surface:
 *  the one library-wide mount is the Library toolbar, beside Add files. */
export type ScanSurface = "library-toolbar" | "panel" | "empty" | "detail";

type Props = {
  /** `contributor` and above: the `library-scan` workflow is CONTRIBUTE, so a
   *  viewer gets no row at all. */
  canContribute: boolean;
  surface: ScanSurface;
  /** The host's one scan door: whether a walk holds this scope, and whether the
   *  whole-root window is spent. */
  door: Pick<ScanDoor, "phase" | "freesAt">;
  /** The host's dialog is open: this row's control is BUSY, not idle, and a press
   *  must not open a second copy of the same plan. */
  open: boolean;
  onOpen: () => void;
  /** The control's weight; omitted, the surface decides (see `surfaceVariant`). */
  variant?: "primary" | "secondary";
  /** The trigger's own node, for the dialog's focus return. `Button` renders no
   *  ref, so it is read off a wrapper - see the span below. */
  buttonRef?: Ref<HTMLButtonElement>;
};

/** The label a surface's control wears while it can act. The Library toolbar is
 *  the library-wide entry point, so it names the library; a detection row walks
 *  its own folder, so it says so; the queue's two surfaces keep the
 *  storage-folder wording. */
function idleLabel(surface: ScanSurface): string {
  switch (surface) {
    case "library-toolbar":
      return "Scan library";
    case "detail":
      return "Scan this folder";
    case "panel":
    case "empty":
      return "Rescan storage folder";
  }
}

/** The enabled look, per surface: the queue panel's scan is a secondary command
 *  beside a header that already states the scan, while the other three surfaces
 *  own their row. A cooldown control is always secondary WITH its reason, because
 *  a disabled primary is not allowed (DESIGN-SYSTEM §6.1). */
function surfaceVariant(
  surface: ScanSurface,
  given: "primary" | "secondary" | undefined,
): "primary" | "secondary" {
  if (given !== undefined) return given;
  return surface === "panel" ? "secondary" : "primary";
}

/**
 * Why the control cannot act, in the operator's own wall clock: the absolute time
 * the window frees, never a countdown - a countdown would be a number this row has
 * to keep re-rendering and would still be wrong the moment it was read.
 *
 * The same sentence is the button's tooltip AND the visible span beside it: a
 * disabled control drops out of the Tab order, so its reason has to be readable
 * text and not only a `title`.
 */
function cooldownReason(freesAt: number): string {
  const at = new Date(freesAt * 1000).toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  return `Whole-library scans are limited to one per 10 minutes; the next one is allowed at ${at}. A folder scan has no cooldown.`;
}

/** A `Ref` may be a callback or an object; both are written the same way here. */
function assignRef(ref: Ref<HTMLButtonElement> | undefined, node: HTMLButtonElement | null): void {
  if (ref === undefined) return;
  if (typeof ref === "function") {
    ref(node);
    return;
  }
  (ref as { current: HTMLButtonElement | null }).current = node;
}

/**
 * The idle control: enabled, so it opens the review.
 *
 * The look is spelled out on each branch because `Button`'s props are a union
 * keyed on `variant`, and a computed `"primary" | "secondary"` is assignable to
 * neither member - the same reason `OperationPanel`'s own trigger branches.
 */
function IdleControl({
  variant,
  label,
  onClick,
}: {
  variant: "primary" | "secondary";
  label: string;
  onClick: () => void;
}): ReactElement {
  if (variant === "primary") {
    return (
      <Button variant="primary" onClick={onClick}>
        {label}
      </Button>
    );
  }
  return (
    <Button variant="secondary" onClick={onClick}>
      {label}
    </Button>
  );
}

export default function ScanStorageAction({
  canContribute,
  surface,
  door,
  open,
  onOpen,
  variant,
  buttonRef,
}: Props): ReactElement | null {
  // Nothing this row can do and nothing it may say: a viewer reads the scan in
  // Review > Missing, not on the command.
  if (!canContribute) return null;

  const label = idleLabel(surface);
  const look = surfaceVariant(surface, variant);
  const cooldown = door.phase === "cooldown" ? door.freesAt : null;
  const reason = cooldown === null ? null : cooldownReason(cooldown);
  // Unique per surface: two mounts of the same row would otherwise point their
  // `aria-describedby` at one another's sentence.
  const reasonId = `${surface}-scan-cooldown`;

  // Four states, in this precedence: running -> dialog open -> cooldown -> idle.
  let control: ReactElement;
  if (door.phase === "running") {
    // Inert and honest about it: the spinner says busy, the word says what. No
    // ellipsis (§6.1: `…` reads as "asks before acting", and this control asks
    // nothing). `loading` makes it disabled AND `aria-busy`, so it is neither a
    // dead control nor a disabled primary.
    control = (
      <Button variant={look} loading>
        Scanning
      </Button>
    );
  } else if (open) {
    // The host's dialog holds the review, so this control is BUSY with the label
    // it will wear again: a second press would be a second plan over one intent.
    control = (
      <Button variant={look} loading>
        {label}
      </Button>
    );
  } else if (cooldown !== null && reason !== null) {
    control = (
      <Button
        variant="secondary"
        disabled
        reason={reason}
        aria-describedby={reasonId}
        data-scan-cooldown={cooldown}
      >
        {label}
      </Button>
    );
  } else {
    control = <IdleControl variant={look} label={label} onClick={onOpen} />;
  }

  return (
    <div className="flex items-center gap-3 flex-wrap" data-scan-surface={surface}>
      {/* `Button` renders no ref, so the node a focus return needs is read off a
          `display: contents` wrapper: no box, no gap, nothing the row can lay out
          differently (the same trick `AddFilesControl` uses). */}
      <span
        className="contents"
        ref={element => {
          assignRef(buttonRef, element?.querySelector("button") ?? null);
        }}
      >
        {control}
      </span>
      {reason !== null && (
        <span id={reasonId} className="text-xs opacity-80">
          {reason}
        </span>
      )}
    </div>
  );
}
