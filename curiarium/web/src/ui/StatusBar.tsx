import type { ReactElement, Ref } from "react";

import type { Role } from "../lib/auth";
import { logoForTheme } from "../lib/brand";
import type { ResolvedTheme, ThemeId } from "../lib/settings";
import ActiveWorkChip from "./ActiveWorkChip";
import Link from "./Link";
import type { ActiveWorkState } from "./operations/useActiveWork";
import ScanStorageAction from "./review/ScanStorageAction";
import type { LibraryScanState } from "./review/useLibraryScan";
import ThemePicker from "./ThemePicker";

type Props = {
  role: Role | null;
  username: string | null;
  kind: string | null;
  themeId: ThemeId;
  resolvedTheme: ResolvedTheme;
  onThemeChange: (id: ThemeId) => void;
  /** `null` until `/health` answers; `false` renders "API unreachable". */
  apiUp: boolean | null;
  libraryScan: LibraryScanState;
  canContribute: boolean;
  /** The shell's one change signal, so a submitted scan is adopted by the
   *  active-work chip instead of a second poller. */
  onScanChanged?: () => void;
  onUnauthorized?: () => void;
  activeWork: ActiveWorkState;
  workOpen: boolean;
  onToggleWork: () => void;
  narrow: boolean;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  drawerToggleRef?: Ref<HTMLButtonElement>;
  onLogout: () => void;
};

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

/**
 * The shell's single header landmark: status, identity and the chrome the rail
 * does not carry. There is no page header above `<main>` any more - a page
 * carries no banner of its own, so there is exactly one `header` on screen and
 * exactly one `banner` landmark for a screen reader to find.
 *
 * In DOM order: (the narrow drawer toggle,) the brand mark, the API warning,
 * the scan action, the theme picker, the identity block, the active-work chip
 * and Log out.
 *
 * The bar is ONLY global controls: where the operator is is not the bar's to
 * say. A destination renders its own location through `ui/Breadcrumbs.tsx`, so
 * the trail sits with the page it describes and cannot disagree with it.
 *
 * Role gates, stated once: `Scan library` is contributor-and-above (the
 * `library-scan` workflow is CONTRIBUTE), while identity, theme and Log out are
 * SESSION surfaces - they are not writes, so a viewer keeps all three. Audit is
 * not in the bar: it is a rail destination, admin-gated there.
 *
 * Log out only calls `onLogout`; the app owns the `ConfirmDialog` it opens. This
 * component must never reach for a native dialog (repo guard:
 * `lib/noNativeDialogs.test.ts`).
 *
 * Narrow widths get the SAME controls in the SAME order, wrapped rather than
 * collapsed: a `...` disclosure died with the old header, and hiding status
 * behind one is how a bar starts lying about what it shows. Every control keeps
 * an accessible name at every width - the theme `<select>` has its `aria-label`,
 * the brand link is named "Curiarium", Log out keeps its text.
 */
export default function StatusBar(props: Props): ReactElement {
  const {
    role,
    username,
    kind,
    themeId,
    resolvedTheme,
    onThemeChange,
    apiUp,
    libraryScan,
    canContribute,
    onScanChanged,
    onUnauthorized,
    activeWork,
    workOpen,
    onToggleWork,
    narrow,
    drawerOpen,
    onToggleDrawer,
    drawerToggleRef,
    onLogout,
  } = props;

  const howSignedIn = signedInVia(kind);

  return (
    <header className="status-bar">
      {narrow && (
        <button
          type="button"
          className="workspace-drawer-toggle"
          ref={drawerToggleRef}
          aria-expanded={drawerOpen}
          aria-controls="app-rail"
          onClick={onToggleDrawer}
        >
          <span>Destinations</span>
        </button>
      )}
      <Link to="/library" aria-label="Curiarium" className="status-bar-brand">
        <img src={logoForTheme(resolvedTheme)} alt="" className="h-8 w-auto" />
      </Link>
      {apiUp === false && <span className="status-bar-api">API unreachable</span>}
      <ScanStorageAction
        state={libraryScan}
        canContribute={canContribute}
        surface="status-bar"
        onChanged={onScanChanged}
        onUnauthorized={onUnauthorized}
      />
      <ThemePicker value={themeId} onChange={onThemeChange} />
      {(username || role) && (
        <div
          className="status-bar-identity"
          title={howSignedIn ? `Signed in via ${howSignedIn}` : undefined}
        >
          <span data-testid="signed-in-username">{username ?? "auth disabled"}</span>
          {role && <span data-testid="signed-in-role">{role}</span>}
        </div>
      )}
      <ActiveWorkChip state={activeWork} open={workOpen} onToggle={onToggleWork} />
      <button type="button" className="status-bar-logout" onClick={onLogout}>
        Log out
      </button>
    </header>
  );
}
