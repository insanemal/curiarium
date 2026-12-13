import type { ReactElement, Ref } from "react";

import type { ApiState } from "../lib/api/http";
import type { Role } from "../lib/auth";
import type { ThemeId } from "../lib/settings";
import AccountControl from "./AccountControl";
import ActiveWorkChip, { showsActiveWork } from "./ActiveWorkChip";
import Wordmark from "./Wordmark";
import type { ActiveWorkState } from "./operations/useActiveWork";
import { resolveQueue } from "./review/queues";

type Props = {
  role: Role | null;
  username: string | null;
  kind: string | null;
  themeId: ThemeId;
  onThemeChange: (id: ThemeId) => void;
  /** `unknown` before `/health` answers; `unreachable` means nothing answered;
   *  `starting` means the API answered 503 and is still booting; `ready`. */
  apiUp: ApiState;
  activeWork: ActiveWorkState;
  narrow: boolean;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  drawerToggleRef?: Ref<HTMLButtonElement>;
  /** Whether sign-in is disabled, so the account control hides Log out. */
  authOff: boolean;
  onLogout: () => void;
};

/**
 * Whether the work cluster has anything to show: the chip mounts when a queue
 * door would open or the chip has a status, so an idle shell with an unknown
 * role gets no empty wrapper and no phantom gap.
 */
function showsWorkCluster(role: Role | null, activeWork: ActiveWorkState): boolean {
  return resolveQueue(role, "operations") === "operations" || showsActiveWork(activeWork);
}

/**
 * The shell's single header landmark. Three controls, in this order: the
 * wordmark on the left, the work chip in the middle (the chip IS the Operations
 * door - one click lands on the queue), and ONE account control on the right.
 *
 * The rule behind that shape: a bar is for STATE and WORK, not for commands.
 * Commands live where their object is, so "Scan library" sits in the Library
 * toolbar beside Add files, where the scope it will walk is visible, and the
 * theme sits behind the account control with the rest of the session surfaces.
 *
 * There is no page header above `<main>` any more - a page carries no banner of
 * its own, so there is exactly one `header` on screen and exactly one `banner`
 * landmark for a screen reader to find.
 *
 * The bar carries no location line: where the operator is is not the bar's to
 * say. A destination renders its own location through `ui/Breadcrumbs.tsx`, so
 * the trail sits with the page it describes and cannot disagree with it.
 *
 * The work chip is a link, not a button: it lands on `/review/operations` (a
 * Review tab - decision 7) in one click, and opens no panel, so there is no
 * second door and no `aria-expanded` anywhere in the bar. The cluster mounts
 * only when the resolved role may see Operations or work is active, using the
 * same `resolveQueue` step the route takes, so an unknown (`null`) role sees no
 * phantom gap.
 *
 * Role gates, stated once: identity, theme, density and Log out are SESSION
 * surfaces - they are not writes, so a viewer keeps them behind the account
 * control. Scan is not here at all; it is a Library-toolbar command and stays
 * contributor-and-above where its object is. Audit is not in the bar either: it
 * is a rail destination, admin-gated there.
 *
 * Log out only calls `onLogout`; the app owns the `ConfirmDialog` it opens. This
 * component must never reach for a native dialog (repo guard:
 * `lib/noNativeDialogs.test.ts`).
 *
 * Narrow widths get the SAME controls in the SAME order: the narrow-only drawer
 * toggle joins on the left. Every control keeps an accessible name at every
 * width - the account trigger says whose account it is, the wordmark link is
 * named "Curiarium", the chip says what it is doing.
 */
export default function StatusBar(props: Props): ReactElement {
  const {
    role,
    username,
    kind,
    themeId,
    onThemeChange,
    apiUp,
    activeWork,
    narrow,
    drawerOpen,
    onToggleDrawer,
    drawerToggleRef,
    authOff,
    onLogout,
  } = props;

  const showWorkCluster = showsWorkCluster(role, activeWork);

  return (
    <header className="topbar">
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
      <Wordmark />
      {apiUp === "unreachable" && <span className="status-bar-api">API unreachable</span>}
      {apiUp === "starting" && <span className="status-bar-api">API starting up</span>}
      <span className="topbar-spacer" aria-hidden="true" />
      {showWorkCluster && (
        <div className="status-bar-work">
          <ActiveWorkChip state={activeWork} />
        </div>
      )}
      <AccountControl
        role={role}
        username={username}
        kind={kind}
        themeId={themeId}
        onThemeChange={onThemeChange}
        authOff={authOff}
        onLogout={onLogout}
      />
    </header>
  );
}
