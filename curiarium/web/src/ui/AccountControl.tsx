import type { ReactElement } from "react";

import type { Role } from "../lib/auth";
import { setDensity, useDensityMode, type Density } from "../lib/density";
import type { ThemeId } from "../lib/settings";
import { Menu } from "./primitives/Menu";
import Button from "./primitives/Button";
import SectionLabel from "./primitives/SectionLabel";
import Segmented from "./primitives/Segmented";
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

const DENSITY_OPTIONS = [
  { id: "comfortable", label: "Comfortable" },
  { id: "compact", label: "Compact" },
] as const;

type Props = {
  role: Role | null;
  username: string | null;
  kind: string | null;
  themeId: ThemeId;
  onThemeChange: (id: ThemeId) => void;
  /** Whether sign-in is disabled, which hides Log out and says so on the trigger. */
  authOff: boolean;
  onLogout: () => void;
};

/**
 * The bar's ONE account control: a disclosure named after the account, opening a
 * non-modal panel that holds the identity line, the theme radio list, density
 * and Log out.
 *
 * It is the shared `Menu` disclosure: the trigger carries `aria-expanded` and an
 * `aria-controls` naming an id nothing carries while it is closed, the panel is
 * mounted only while it is open, it is a `role="group"` with a label, there is no
 * `aria-modal`, no `role="dialog"` and no focus trap, opening moves no focus,
 * Escape closes it and returns focus to the trigger, and a click outside closes
 * it without stealing focus.
 *
 * It is deliberately a POPOVER and not a roving `role="menu"`: its contents are
 * ordinary controls - a theme radio group (one stop, the checked row), a density
 * segmented control (one stop, the selected option) and Log out - so it has
 * four tab stops while open, not one.
 *
 * Identity, theme, density and Log out are SESSION surfaces - none is a write -
 * so a viewer keeps all of them. Log out is hidden when sign-in is off, because
 * there is nothing to sign out of.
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
  authOff,
  onLogout,
}: Props): ReactElement {
  // The accessible name always says whose account it is, so a bare avatar can
  // never stand in for an unnamed control.
  const accountLabel = username ? `Account: ${username}` : "Account";
  const howSignedIn = signedInVia(kind);
  const initial = (username ?? "Account").slice(0, 1).toUpperCase();
  const density = useDensityMode();

  return (
    <Menu
      label={accountLabel}
      className="status-bar-account"
      triggerClassName="account-btn"
      panelClassName="status-bar-account-panel flex flex-col gap-2"
      // `.status-bar-account-panel` hangs from `inset-block-start: calc(100% +
      // 0.25rem)`, so the box opens DOWNWARD and its entry animation slides down
      // from the trigger (§7 row 2).
      side="below"
      triggerContent={
        <>
          <span className="avatar" aria-hidden="true">
            {initial}
          </span>
          <span aria-hidden="true">{username ?? "Account"}</span>
          {authOff ? (
            <span className="auth-off" aria-hidden="true">
              · sign-in off
            </span>
          ) : null}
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
      <SectionLabel>Theme</SectionLabel>
      <ThemePicker value={themeId} onChange={onThemeChange} />
      <SectionLabel>Density</SectionLabel>
      <Segmented
        aria-label="Density"
        value={density}
        // The control's only options are the two `Density` values above, so the
        // segmented string id is one of them by construction.
        onChange={id => setDensity(id as Density)}
        options={DENSITY_OPTIONS}
      />
      {!authOff && (
        <Button variant="ghost" onClick={onLogout}>
          Log out
        </Button>
      )}
    </Menu>
  );
}
