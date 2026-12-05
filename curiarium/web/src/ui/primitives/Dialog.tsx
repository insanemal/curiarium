import {
  useRef,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type MutableRefObject,
  type ReactElement,
  type ReactNode,
} from "react";

import { DRAWER_TABBABLE_SELECTOR, wrapTab } from "../../lib/focusTrap";
import { cn } from "./cn";

export type DialogSize = "s" | "m" | "l";

/**
 * Spelled out, never `dialog-${size}`: Tailwind's scanner is not involved here
 * (these are `@layer components` classes in `index.css`, not utilities), but a
 * lookup keeps the three sizes in one readable place - the same reason `Panel`
 * inlines its gap table.
 */
const SIZE_CLASS: Record<DialogSize, string> = {
  s: "dialog-s",
  m: "dialog-m",
  l: "dialog-l",
};

export type DialogProps = {
  /**
   * The id of the element that names the dialog. A visible heading is always
   * better than an `aria-label`: it is what every caller has, and
   * `aria-labelledby` keeps the name the user can read.
   */
  labelledBy: string;
  size?: DialogSize;
  /** The head block; the caller owns its heading and its close control. */
  head?: ReactNode;
  children: ReactNode;
  /**
   * Replaces the body's padding/colour for a body that paints its own surface -
   * the file preview's scroll well is the one caller that needs it.
   */
  bodyClassName?: string;
  /** The foot block: the caller's own buttons, in the caller's own order. */
  foot?: ReactNode;
  /**
   * Closes the dialog. Escape calls it, and so does a scrim click when
   * `closeOnScrim` is set - nothing else. A caller that must refuse a cancel
   * while a request is in flight passes `busy`.
   */
  onClose: () => void;
  /**
   * A request is in flight. Escape is still CONSUMED (so it cannot reach the
   * page behind the dialog) but ignored, which is the behaviour the four
   * dialogs that already owned Escape shipped.
   */
  busy?: boolean;
  /**
   * Close on a click whose target is the scrim itself. Off by default: a
   * confirmation must never be dismissed by a stray click, and the callers that
   * want it (the file preview lightbox) say so.
   */
  closeOnScrim?: boolean;
  /**
   * What Tab cycles through. The default is the app-wide drawer ring; a dialog
   * whose contents a browser would not stop on (a roving `[role="option"]` row,
   * a `[role="listbox"]`) passes its own narrower one.
   */
  tabbableSelector?: string;
  /**
   * Opt in to re-homing focus that sits on an unlisted element INSIDE the
   * dialog (a `tabindex="-1"` progress paragraph, a roving row). See
   * `lib/focusTrap.ts`: without it, a browser Tabs out of an `aria-modal`
   * surface.
   */
  wrapFromUnlistedFocus?: boolean;
  /**
   * The dialog's own root element, for a caller that needs a focus HOME when
   * every control is disabled or gone (an in-flight import, an empty batch).
   * The element is `tabindex="-1"`, so it is a legal `focus()` target and never
   * a Tab stop.
   */
  rootRef?: MutableRefObject<HTMLDivElement | null>;
};

/**
 * The app's one modal surface: a scrim, a card, an optional head, a body and an
 * optional foot.
 *
 * It owns exactly the three things every modal repeated by hand:
 *
 * 1. **The scrim and the card.** `.scrim` + `.dialog` in `index.css`, ported
 *    token-for-token from the design mockup: `--mv-scrim`, radius 10,
 *    `--mv-surface-2`, `--mv-border-strong`, `--mv-shadow-pop` and NO blur.
 *    Every modal used to paste the same overlay utility string; that string no
 *    longer exists anywhere (`lib/noRawOverlay.test.ts`). The open itself is
 *    §7 row 4 and lives entirely in the stylesheet - the scrim fades and the
 *    card settles from 98% over 220ms - so every modal opens the same way
 *    without a single caller asking for it.
 * 2. **Escape.** `preventDefault` + `stopPropagation`, because the drawer, the
 *    project landing and the app shell all listen for the key further out and a
 *    modal must not close two surfaces on one press. Consumed-but-ignored while
 *    `busy`: an in-flight request must not be abandoned from under itself.
 * 3. **Tab.** `lib/focusTrap`'s one ring, so a modal can never let Tab walk out
 *    into the page behind it.
 *
 * Everything else - the heading text, the initial focus, which buttons exist and
 * when they are disabled - stays with the caller, because that is the dialog's
 * SUBJECT and no two dialogs share one.
 *
 * The scrim is `tabindex="-1"` and carries the key handler: a click on the
 * backdrop lands focus on the nearest focusable ancestor, which must be a node
 * this handler can hear, or the Escape that usually follows would go nowhere.
 *
 * `role="dialog"` and never `role="alertdialog"`: none of the eleven modals is
 * an alert - no time limit, no required acknowledgement - and an alert dialog
 * announces its whole body.
 */
export default function Dialog({
  labelledBy,
  size = "m",
  head,
  children,
  bodyClassName,
  foot,
  onClose,
  busy = false,
  closeOnScrim = false,
  tabbableSelector = DRAWER_TABBABLE_SELECTOR,
  wrapFromUnlistedFocus = false,
  rootRef,
}: DialogProps): ReactElement {
  const localRootRef = useRef<HTMLDivElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);

  /** The card: the Tab ring's root, and the caller's focus home when it asks. */
  const dialogNode = (): HTMLDivElement | null => rootRef?.current ?? localRootRef.current;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape") {
      // A nested surface (a menu with focus in the dialog, a picker inside it)
      // that already consumed the key owns it: one press closes ONE surface.
      if (event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      if (busy) return;
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const root = dialogNode();
    if (!root) {
      // Nowhere to wrap to: keep the key inside the dialog rather than letting a
      // browser walk into the page behind it.
      event.preventDefault();
      return;
    }
    wrapTab(root, tabbableSelector, event, { wrapFromUnlistedFocus });
  };

  const handleScrimClick = (event: ReactMouseEvent<HTMLDivElement>): void => {
    // The target check, not a stopPropagation on the card: a click that started
    // inside the card and bubbled here must not close anything.
    if (event.target !== scrimRef.current) return;
    onClose();
  };

  return (
    <div
      ref={scrimRef}
      className="scrim"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      onClick={closeOnScrim ? handleScrimClick : undefined}
    >
      <div
        ref={node => {
          localRootRef.current = node;
          if (rootRef) rootRef.current = node;
        }}
        className={cn("dialog", SIZE_CLASS[size])}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        tabIndex={-1}
      >
        {head !== undefined && <div className="dialog-head">{head}</div>}
        {/* No children, no body box: an empty one would add padding under the
            head for a caller whose dialog is a question and two buttons. */}
        {children !== null && children !== undefined && (
          <div className={cn("dialog-body", bodyClassName)}>{children}</div>
        )}
        {foot !== undefined && <div className="dialog-foot">{foot}</div>}
      </div>
    </div>
  );
}
