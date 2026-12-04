import type { ReactElement } from "react";

import type { Role } from "../lib/auth";
import type { ThemeId } from "../lib/settings";
import { Menu } from "./primitives/Menu";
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
 * It is the shared `Menu` disclosure: the trigger carries `aria-expanded` and an
 * `aria-controls` naming an id nothing carries while it is closed, the panel is
 * mounted only while it is open, it is a `role="group"` with a label, there is no
 * `aria-modal`, no `role="dialog"` and no focus trap, opening moves no focus,
 * Escape closes it and returns focus to the trigger, and a click outside closes
 * it without stealing focus.
 *
 * It is deliberately a POPOVER and not a roving `role="menu"`: its contents are
 * ordinary controls - a native `<select>` theme picker and a Log out button - so
 * it has two tab stops while open, not one. The card kebab is the other half of
 * the primitive and IS a roving menu; both share the surface, the item model,
 * the keyboard engine and the disclosure rules, and neither is a copy of the
 * other's JSX.
 *
 * Identity, theme and Log out are SESSION surfaces - none is a write - so a
 * viewer keeps all three.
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
  // The accessible name always says whose account it is, so a bare chevron can
  // never stand in for an unnamed control.
  const accountLabel = username ? `Account: ${username}` : "Account";
  const howSignedIn = signedInVia(kind);

  return (
    <Menu
      label={accountLabel}
      className="status-bar-account"
      triggerClassName="status-bar-account-trigger"
      panelClassName="status-bar-account-panel flex flex-col gap-2"
      triggerContent={
        <>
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
        </>
      }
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
    </Menu>
  );
}
