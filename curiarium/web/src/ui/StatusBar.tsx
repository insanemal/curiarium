import type { ReactElement, Ref } from "react";

import type { Role } from "../lib/auth";
import { logoForTheme } from "../lib/brand";
import { reviewHref } from "../lib/route";
import type { ResolvedTheme, ThemeId } from "../lib/settings";
import AccountControl from "./AccountControl";
import ActiveWorkChip, { showsActiveWork } from "./ActiveWorkChip";
import Link from "./Link";
import type { ActiveWorkState } from "./operations/useActiveWork";
import { resolveQueue } from "./review/queues";

type Props = {
  role: Role | null;
  username: string | null;
  kind: string | null;
  themeId: ThemeId;
  resolvedTheme: ResolvedTheme;
  onThemeChange: (id: ThemeId) => void;
  /** `null` until `/health` answers; `false` renders "API unreachable". */
  apiUp: boolean | null;
  activeWork: ActiveWorkState;
  workOpen: boolean;
  onToggleWork: () => void;
  narrow: boolean;
  drawerOpen: boolean;
  onToggleDrawer: () => void;
  drawerToggleRef?: Ref<HTMLButtonElement>;
  onLogout: () => void;
};

/**
 * Whether the middle of the bar has anything to show: the work cluster mounts
 * only when a queue door would open or the chip has a status, so an idle shell
 * with an unknown role gets no empty wrapper and no phantom gap.
 */
function showsWorkCluster(role: Role | null, activeWork: ActiveWorkState): boolean {
  return resolveQueue(role, "operations") === "operations" || showsActiveWork(activeWork);
}

/**
 * The shell's single header landmark. Three parts, in this order: the brand on
 * the left, the work that is happening in the middle (the active-work chip and
 * the Operations door), and ONE account control on the right.
 *
 * The rule behind that shape: a bar is for STATE and WORK, not for commands.
 * Commands live where their object is, so "Scan library" sits in the Library
 * toolbar beside Add files, where the scope it will walk is visible, and the
 * theme sits behind the account control with the rest of the session surfaces.
 * Each of the nine controls this bar used to carry was defensible alone; a row
 * of nine was not.
 *
 * There is no page header above `<main>` any more - a page carries no banner of
 * its own, so there is exactly one `header` on screen and exactly one `banner`
 * landmark for a screen reader to find.
 *
 * The bar carries no location line: where the operator is is not the bar's to
 * say. A destination renders its own location through `ui/Breadcrumbs.tsx`, so
 * the trail sits with the page it describes and cannot disagree with it.
 *
 * The bar carries ONE path besides the brand's home: the Operations queue
 * entry, and it is not a destination entry. `/review/operations` is a Review tab
 * (`.plans/ui-overhaul/DECISIONS.md` decision 7 keeps Operations under Review),
 * so the bar gives the queue a reachable door from any destination without
 * promoting it. The entry renders a link and no queue of its own - no rows, no
 * count - so `ReviewQueueTabs` stays the only count vocabulary. Its gate is
 * `resolveQueue`, the same step the route takes, so an unknown (`null`) role -
 * fail-closed - sees no entry rather than a link to a `NotPermitted` page.
 *
 * Role gates, stated once: identity, theme and Log out are SESSION surfaces -
 * they are not writes, so a viewer keeps all three behind the account control.
 * Scan is not here at all; it is a Library-toolbar command and stays
 * contributor-and-above where its object is. Audit is not in the bar either: it
 * is a rail destination, admin-gated there.
 *
 * Log out only calls `onLogout`; the app owns the `ConfirmDialog` it opens. This
 * component must never reach for a native dialog (repo guard:
 * `lib/noNativeDialogs.test.ts`).
 *
 * Narrow widths get the SAME controls in the SAME order, wrapped rather than
 * collapsed: a `...` disclosure died with the old header, and hiding status
 * behind one is how a bar starts lying about what it shows. Every control keeps
 * an accessible name at every width - the account trigger says whose account it
 * is, the brand link is named "Curiarium", the drawer toggle keeps its text.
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
    activeWork,
    workOpen,
    onToggleWork,
    narrow,
    drawerOpen,
    onToggleDrawer,
    drawerToggleRef,
    onLogout,
  } = props;

  // The bar's one queue entry is gated by the SAME resolve step the route takes,
  // so a role with no visible queue gets no entry at all rather than a link to a
  // `NotPermitted` page.
  const canOpenOperations = resolveQueue(role, "operations") === "operations";
  const showWorkCluster = showsWorkCluster(role, activeWork);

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
      {showWorkCluster && (
        <div className="status-bar-work">
          <ActiveWorkChip state={activeWork} open={workOpen} onToggle={onToggleWork} />
          {canOpenOperations && (
            <Link
              to={reviewHref("operations")}
              aria-label="Operations queue"
              className="status-bar-operations"
            >
              Operations
            </Link>
          )}
        </div>
      )}
      <AccountControl
        role={role}
        username={username}
        kind={kind}
        themeId={themeId}
        onThemeChange={onThemeChange}
        onLogout={onLogout}
      />
    </header>
  );
}
