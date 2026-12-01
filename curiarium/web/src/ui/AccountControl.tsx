import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";

import type { Role } from "../lib/auth";
import type { ThemeId } from "../lib/settings";
import ThemePicker from "./ThemePicker";

/** How this session was authenticated, for the identity tooltip; an unknown
 *  `kind` gets no tooltip rather than a guessed one. */
function signedInVia(kind: string | null): string | null {
  switch (kind) {
    case "oidc":
      return "single sign-on";
    case "break-glass":
      return "break-glass admin";
    case "password":
      return "password";
    default:
      return null;
  }
}

type Props = {
  role: Role | null;
  username: string | null;
  kind: string | null;
  themeId: ThemeId;
  onThemeChange: (id: ThemeId) => void;
  onLogout: () => void;
};

/**
 * The bar's ONE account control: a disclosure named after the account, opening a
 * non-modal panel that holds the identity line, the theme picker and Log out.
 *
 * It follows the Add-files control's precedent rather than inventing a menu: the
 * trigger carries `aria-expanded`/`aria-controls`, the panel is a `role="group"`
 * with a label, there is no `aria-modal`, no `role="dialog"` and no focus trap,
 * and opening moves no focus. Escape closes it and returns focus to the trigger;
 * a click outside closes it without stealing focus. Identity, theme and Log out
 * are SESSION surfaces - none is a write - so a viewer keeps all three.
 *
 * Log out only calls `onLogout`: the app owns the `ConfirmDialog` it opens, and
 * this component must never reach for a native dialog (`lib/noNativeDialogs.test.ts`).
 */
export default function AccountControl({
  role,
  username,
  kind,
  themeId,
  onThemeChange,
  onLogout,
}: Props): ReactElement {
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelId = useId();

  // The accessible name always says whose account it is, so a bare chevron can
  // never stand in for an unnamed control.
  const accountLabel = username ? `Account: ${username}` : "Account";
  const howSignedIn = signedInVia(kind);

  // A mousedown outside the wrapper dismisses the panel without moving focus;
  // the wrapper exemption keeps a click on the trigger from closing-then-
  // reopening it.
  useEffect(() => {
    if (!open) return;
    function handleMouseDown(event: MouseEvent): void {
      if (!(event.target instanceof Node)) return;
      if (wrapperRef.current?.contains(event.target)) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", handleMouseDown);
    return () => document.removeEventListener("mousedown", handleMouseDown);
  }, [open]);

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    // Only an open panel consumes Escape: focus may still be on the trigger
    // (opening does not move it), so the handler sits on the wrapper. A closed
    // control lets the key through to whatever owns it.
    if (event.key !== "Escape" || !open) return;
    // The shell's global keys (and the drawer) must not also act on this press.
    event.stopPropagation();
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <div className="status-bar-account" ref={wrapperRef} onKeyDown={handleKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="status-bar-account-trigger"
        aria-expanded={open}
        aria-controls={panelId}
        aria-label={accountLabel}
        onClick={() => setOpen(current => !current)}
      >
        <span aria-hidden="true">{username ?? "Account"}</span>
        <svg
          aria-hidden="true"
          viewBox="0 0 16 16"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="M4 6.5 8 10.5 12 6.5" />
        </svg>
      </button>
      {open && (
        <div
          id={panelId}
          role="group"
          aria-label={accountLabel}
          className="status-bar-account-panel"
        >
          {(username || role) && (
            <div
              className="status-bar-identity"
              title={howSignedIn ? `Signed in via ${howSignedIn}` : undefined}
            >
              <span data-testid="signed-in-username">{username ?? "auth disabled"}</span>
              {role && <span data-testid="signed-in-role">{role}</span>}
            </div>
          )}
          <ThemePicker value={themeId} onChange={onThemeChange} />
          <button type="button" className="status-bar-logout" onClick={onLogout}>
            Log out
          </button>
        </div>
      )}
    </div>
  );
}
