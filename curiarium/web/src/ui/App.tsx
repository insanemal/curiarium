import React from "react";
import AssetGrid from "./asset-grid/AssetGrid";
import Sidebar from "./Sidebar";
import ProjectView from "./ProjectView";
import FolderDrawer from "./FolderDrawer";
import StatusBar from "./StatusBar";
import DestinationNav from "./DestinationNav";
import NotFound from "./NotFound";
import Login from "./Login";
import AuditLog from "./AuditLog";
import Breadcrumbs from "./Breadcrumbs";
import NotPermitted from "./NotPermitted";
import ErrorBoundary from "./ErrorBoundary";
import UploadQueuePanel from "./UploadQueuePanel";
import {
  UnauthorizedError,
  apiHealth,
  getApiBase,
  getAssetCounts,
  listProjects,
  logout,
  refreshToken,
  type AssetCounts,
  type HealthInfo,
  type Project,
} from "../lib/api";
// The 503's sentence comes from the transport that raises it, so the notice and
// the error cannot drift apart. Imported from the domain module, not the barrel:
// the App-level suites replace `../lib/api` with a fixed object (see the note on
// `../lib/api/auth` below). `ApiState` is a type (erased at runtime), and the
// readiness sentence/class are values imported here for the same reason as the
// busy sentence.
import {
  SERVER_BUSY_MESSAGE,
  SERVER_STARTING_MESSAGE,
  ServerStartingError,
  type ApiState,
} from "../lib/api/http";
import { notifyError } from "../lib/toast";
import ConfirmDialog from "./ConfirmDialog";
import Banner from "./primitives/Banner";
import Button from "./primitives/Button";
import {
  clearRefreshToken,
  clearToken,
  readRefreshToken,
  readToken,
  roleAtLeast,
  storeRefreshToken,
  storeToken,
} from "../lib/auth";
import {
  type AppSettings,
  type ThemeId,
  loadSettings,
  resolveTheme,
  saveSettings,
} from "../lib/settings";
import { useSessionRole } from "./useSessionRole";
// Imported from the domain module, not the `../lib/api` barrel: `App.role.test.tsx
// and the other App-level suites replace that barrel with a fixed object, so a
// new named import from it would throw "No export is defined on the mock" in
// files outside this ticket's touch-set. `ui/deferredFileGrants.test.tsx` sets
// the same precedent by importing `../lib/api/grants` directly.
import { OidcExchangeError, exchangeOidcCode } from "../lib/api/auth";
import {
  folderHref,
  libraryHref,
  projectHref,
  projectsHref,
  redirectFor,
  reviewHref,
  routeKey,
  settingsHref,
  type ReviewQueueKey,
} from "../lib/route";
import { currentPath, navigate } from "../lib/navigation";
import { useRoute } from "./useRoute";
import { useActiveWork } from "./operations/useActiveWork";
import AdoptionsReviewView from "./review/AdoptionsReviewView";
import BundleReviewView from "./review/BundleReviewView";
import ImportsReviewView from "./review/ImportsReviewView";
import MissingFilesReviewView from "./review/MissingFilesReviewView";
import PlacementReviewView from "./review/PlacementReviewView";
import TrashQueueView from "./review/TrashQueue";
import VocabularyReviewView from "./review/VocabularyReviewView";
import { useAdoptionQueue } from "./review/useAdoptionQueue";
import { useBundleDetect } from "./review/useBundleDetect";
import { useMountImport } from "./review/useMountImport";
import { useLibraryScan } from "./review/useLibraryScan";
import { usePlacementQueue } from "./review/usePlacementQueue";
import { useReviewCounts } from "./review/useReviewCounts";
import { queueLabel, resolveQueue } from "./review/queues";
import ReviewQueueTabs from "./review/ReviewQueueTabs";
import { useTrash } from "./review/useTrash";
import { useVocabulary } from "./review/useVocabulary";
import OperationsQueue from "./operations/OperationsQueue";
import { useOperationsQueue } from "./operations/useOperationsQueue";
import { useNarrowLayout } from "./useNarrowLayout";

const DEFAULT_REFRESH_SECONDS = 900; // 15 minutes: the access token lifetime

/**
 * How long a busy server gets before the one automatic retry. Short enough to
 * recover from a lock held by a single slow write, long enough not to hammer it.
 */
const BUSY_RETRY_MS = 2_000;

/**
 * How often a starting server is dialled again. At or above the server's own
 * `Retry-After: 2`, so the poll never outruns the readiness gate's advice.
 */
const HEALTH_POLL_MS = 2_500;

/**
 * What a refresh attempt learned. Only `unauthorized` may clear the tokens: a
 * busy or still-starting server (both 503) or a network failure leaves a
 * refresh token that is still unspent and valid.
 */
type RefreshOutcome = "ok" | "unauthorized" | "busy" | "starting";

/** The rail's DOM id: the status bar's toggle points `aria-controls` at it. */
const RAIL_ID = "app-rail";

/**
 * What the settings footer may say about the API. Its three facts are up,
 * unreachable and unknown, so a booting API is claimed as neither: the bar and
 * the main-area banner carry the starting sentence, where a footer line cannot.
 */
function settingsApiFact(state: ApiState): boolean | null {
  if (state === "ready") return true;
  if (state === "unreachable") return false;
  return null;
}

// Settings is not needed to render the library, so it is fetched on demand and
// lands in its own chunk.
const Settings = React.lazy(() => import("./settings/Settings"));

/** Visible stand-in while the lazily loaded Settings chunk is on the wire. */
export function SettingsLoading() {
  return (
    <div className="flex h-full w-full items-center justify-center text-sm text-muted p-6">
      Loading settings…
    </div>
  );
}

// The asset page is lazy for a hard reason, not for bytes alone: its module graph
// reaches `useAssetActions`, which imports the `../lib/api` barrel, and App's own
// suites (`App.test.tsx` and its siblings) replace that barrel with a fixed
// object. A statically imported page would make every one of those suites throw
// "No export is defined on the mock" for a route the test never visits.
const AssetPage = React.lazy(() => import("./asset-page/AssetPage"));

/** Visible stand-in while the lazily loaded asset page chunk is on the wire. */
export function AssetPageLoading() {
  return (
    <div className="flex h-full w-full items-center justify-center text-sm text-muted p-6">
      Loading asset…
    </div>
  );
}

/**
 * The API returns the browser to the web app with the handoff code in the URL
 * fragment (`#sso_code=...`, or `#sso_error=...` on a rejection), never the
 * query string: a fragment is not sent to the server nor written to the API's
 * access log. Read synchronously so the very first render already knows a
 * handoff is in flight.
 */
export function readSsoFragment(): { code: string | null; error: string | null } {
  if (typeof window === "undefined") return { code: null, error: null };
  const hash = window.location.hash.replace(/^#/, "");
  if (!hash) return { code: null, error: null };
  let code: string | null = null;
  let error: string | null = null;
  for (const part of hash.split("&")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const key = part.slice(0, separator);
    if (key !== "sso_code" && key !== "sso_error") continue;
    let value = part.slice(separator + 1);
    try {
      value = decodeURIComponent(value);
    } catch {
      // A malformed escape is not a usable value: keep it raw and let the
      // exchange fail rather than throwing on a hostile URL.
    }
    if (!value) continue;
    if (key === "sso_code") code = value;
    else error = value;
  }
  return { code, error };
}

function hasSsoFragment(): boolean {
  const { code, error } = readSsoFragment();
  return Boolean(code || error);
}

/** Drops the fragment while keeping path and query, without a navigation. */
function clearSsoFragment(): void {
  if (typeof window === "undefined") return;
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
}

/**
 * The FALLBACK landing for a destination that renders no `PageHeader`.
 *
 * The route-change focus contract lives on the page header: its `h1` is marked
 * `data-page-heading` and takes focus once per route. Every destination owns one
 * now - including the two state screens, `NotFound` and `NotPermitted` - so this
 * function is the backstop for a screen that ships no header at all (a new one),
 * where the rail's active link is still the honest place for a keyboard user to
 * restart from.
 *
 * It is reached only when nothing connected holds focus, so a screen that already
 * landed focus on its heading (which happens first: React flushes child effects
 * before parent effects) keeps it.
 */
function focusRailDestination(): void {
  if (typeof document === "undefined") return;
  const link = document.querySelector<HTMLElement>(
    'nav[aria-label="Destinations"] a[aria-current="page"]',
  );
  link?.focus();
}

export default function App() {
  const [token, setToken] = React.useState<string | null>(() => readToken());
  // Generation counter for "assets changed". The grid consumes it to refetch in
  // place; it no longer remounts the grid, so view state (search, sort,
  // selection, loaded pages, scroll) survives uploads and mutations.
  const [assetsVersion, setAssetsVersion] = React.useState(0);
  const [folderVersion, setFolderVersion] = React.useState(0);
  // Counts generation. A move is reconciled locally and never bumps
  // `assetsVersion`, so the grid reports it through `handleAssetsFiled`.
  const [countsVersion, setCountsVersion] = React.useState(0);
  const [counts, setCounts] = React.useState<AssetCounts | null>(null);
  // The project list, fetched when the Projects destination is open. There is no
  // boot seed any more: the URL decides the destination, so nothing has to
  // decide a mode before the first paint (that was `lib/modeBootstrap.ts`). A
  // cold `/projects` deep link therefore shows `ProjectView`'s own loading state
  // for one round trip.
  const [projects, setProjects] = React.useState<Project[] | null>(null);
  // The Projects index's last read failure. Kept beside the rows so the index
  // can say "the list below is the last one we could read" instead of replacing
  // good rows with a failure, and so a cold `/projects` link that failed has an
  // answer other than a loading line that never ends.
  const [projectsError, setProjectsError] = React.useState<string | null>(null);
  // When the rows above were read, in ms epoch. `null` until one successful read.
  const [projectsLoadedAt, setProjectsLoadedAt] = React.useState<number | null>(null);
  // A read is in flight. It is the Retry button's own busy state, so a retry
  // says it is retrying rather than looking like a dead control.
  const [projectsLoading, setProjectsLoading] = React.useState(false);
  // Retry's lever. A dedicated counter keeps a projects retry from refetching
  // the grid and the counts, which is what `handleAssetsChanged` would also do.
  const [projectsVersion, setProjectsVersion] = React.useState(0);
  const [health, setHealth] = React.useState<HealthInfo | null>(null);
  const [tokenTtl, setTokenTtl] = React.useState<number | null>(null);
  // The expiry notice's latch. A ref, not state: a burst of 401s from one
  // render pass reads the guard before React has committed a state update, so
  // state would let every request in the burst announce the same expiry.
  const sessionExpiredAnnounced = React.useRef(false);
  // SSO handoff. `ssoPending` starts true when the URL carries a handoff
  // fragment, so the gate below shows a placeholder instead of the login form
  // while the code is exchanged: the form must never flash.
  const [ssoError, setSsoError] = React.useState<string | null>(null);
  const [ssoPending, setSsoPending] = React.useState<boolean>(() => hasSsoFragment());
  // The handoff code is single-use server-side, so the exchange must run once
  // even though React.StrictMode invokes effects twice.
  const ssoHandled = React.useRef<boolean>(false);
  // The ONE source of truth for where the app is. Everything that used to be
  // `activeView`/`mode`/`folderId`/`unfiled`/`activeQueue`/`openProjectId` state
  // is derived from it (ADR 0012): a destination that the address bar cannot
  // name is a destination a deep link cannot restore.
  const route = useRoute();
  // Narrow-ness is decided once, here, and passed to both consumers (the bar's
  // toggle and the rail): a CSS-only drawer cannot gate `role="dialog"`,
  // `aria-modal` or whether an off-screen rail stays focusable.
  const narrow = useNarrowLayout();
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const [settings, setSettings] = React.useState<AppSettings>(() => loadSettings());
  const [confirmingLogout, setConfirmingLogout] = React.useState(false);
  // Scroll container for the asset grid's virtualization (see useVirtualRows).
  const mainScrollRef = React.useRef<HTMLElement | null>(null);
  // The rail's open state mirrored into a ref for the route-change effect: the
  // value the sheet was RENDERED with decides whether focus returns to the
  // toggle, because the state itself has already been read as "closing".
  const drawerOpenRef = React.useRef(false);
  const drawerToggleRef = React.useRef<HTMLButtonElement | null>(null);
  // Access token value the post-reload refresh was already fired for. The
  // refresh token is single-use server-side, so the one-shot must not fire
  // twice for the same access token (React.StrictMode runs effects twice).
  const reloadRefreshFor = React.useRef<string | null>(null);
  // The one pending retry after the server answered "busy". The ref is the
  // guard: a run of busy answers schedules a single retry, never a loop.
  const busyRetryTimer = React.useRef<number | null>(null);
  // The one pending health poll, scheduled only once a previous answer landed.
  const healthPollTimer = React.useRef<number | null>(null);
  // The readiness gate's own sentence when it is the reason a refresh failed.
  const startingNotice = React.useRef<string>(SERVER_STARTING_MESSAGE);
  const resolvedTheme = React.useMemo(
    () => resolveTheme(settings.theme.selected),
    [settings.theme.selected]
  );
  React.useEffect(() => {
    if (typeof document === "undefined") return;
    const root = document.documentElement;
    const isDark =
      resolvedTheme === "dark" ||
      resolvedTheme === "neon" ||
      resolvedTheme === "purple" ||
      resolvedTheme === "blue";
    root.classList.toggle("dark", isDark);
    root.classList.toggle("theme-neon", resolvedTheme === "neon");
    root.classList.toggle("theme-purple", resolvedTheme === "purple");
    root.classList.toggle("theme-blue", resolvedTheme === "blue");
  }, [resolvedTheme]);
  React.useEffect(() => {
    drawerOpenRef.current = drawerOpen;
  }, [drawerOpen]);
  // One dial, then another only while the server says it is still starting.
  //
  // The chain lives HERE and not inside `apiHealth()` because the App-level
  // suites replace `../lib/api` with a fixed object: a poll hidden in the lib
  // would be mocked away and the shell could never recover without a reload.
  // It is single-flight by construction - the next dial is scheduled only after
  // the previous answer landed, and only one timer is ever pending - and it is
  // GET-only (`apiHealth` reads `/health`), so it can never submit a mutation.
  React.useEffect(() => {
    let live = true;
    const dial = async () => {
      healthPollTimer.current = null;
      const answer = await apiHealth();
      if (!live) return;
      setHealth(answer);
      // Stops once ready: the only reason to dial again is a server that said
      // it is still starting.
      if (answer.state === "starting") {
        healthPollTimer.current = window.setTimeout(() => {
          void dial();
        }, HEALTH_POLL_MS);
      }
    };
    void dial();
    return () => {
      live = false;
      if (healthPollTimer.current !== null) {
        window.clearTimeout(healthPollTimer.current);
        healthPollTimer.current = null;
      }
    };
  }, [settings.network.publicUrl]);
  React.useEffect(() => {
    saveSettings(settings);
  }, [settings]);
  // `unknown` until the first answer; an answer is always one of the other
  // three.
  const apiState: ApiState = health?.state ?? "unknown";
  const authRequired = health?.auth_required ?? true;

  // Stable identity so the SSO effect can depend on it without re-running on
  // every render; it only touches setters and token storage.
  const handleLogin = React.useCallback((tok: string, ttl: number, refresh: string) => {
    storeToken(tok);
    // Never leave a refresh token from a previous sign-in paired with the new
    // access token: store the new one, or drop whatever was stored before.
    if (refresh) {
      storeRefreshToken(refresh);
    } else {
      clearRefreshToken();
    }
    setToken(tok);
    setTokenTtl(ttl);
    // A new sign-in re-arms the notice.
    sessionExpiredAnnounced.current = false;
  }, []);

  const handleUnauthorized = React.useCallback(() => {
    // Read the witness before clearing it: whether a credential was ever held is
    // what separates an expired session from a request that simply carried no
    // token. A fresh browser's shell reads answer 401 with nothing stored, and
    // the sign-in screen is already the answer to that - it is not an expiry.
    const heldCredential = readToken() !== null || readRefreshToken() !== null;
    // Bookkeeping happens either way: the dead credential must not be reused.
    clearToken();
    setToken(null);
    setTokenTtl(null);
    if (!heldCredential) return;
    // One announcement per session: the ref is set before `notifyError` because
    // the next 401 of the same burst reads it before React commits anything.
    if (sessionExpiredAnnounced.current) return;
    sessionExpiredAnnounced.current = true;
    notifyError("Your session has expired. Please sign in again.");
  }, []);

  const identity = useSessionRole({ token, authRequired, onUnauthorized: handleUnauthorized });
  const role = identity.role;

  // Two capabilities, not one: a contributor may upload, import, tag and
  // organise, while destroy/rename/move stays editor-only. Mirrors the
  // API's CONTRIBUTE / WRITE split. `role` is null until `/me` answers and
  // stays null when the API forbids `/me`, so an unknown role has neither: fail
  // closed. The API is still the gate; this only stops a viewer or contributor
  // being shown controls whose requests the server refuses.
  const canContribute = roleAtLeast(role, "contributor");
  const canDelete = roleAtLeast(role, "editor");
  // Read is its own capability because the routes differ:
  // `GET /operations?workflow=mount-import` is require_read, so the Imports
  // running queue is a viewer surface, while a bundle decision is a contribute.
  // Fail closed: `role` null has neither.
  const canRead = roleAtLeast(role, "viewer");
  // `permissions.py` declares `("GET", "/trash"): READ` (line ~278) and
  // `("POST", "/trash/purge"): ADMIN` (line ~373), so reading the queue and
  // emptying it are two capabilities. `canDelete` is deliberately NOT reused:
  // editor/WRITE is one rank below the purge route, and a viewer, contributor or
  // editor must keep the queue without gaining any path to the purge.
  const canPurgeTrash = roleAtLeast(role, "admin");

  // The route, resolved into the props each screen takes. A folder id and the
  // unfiled scope are mutually exclusive by construction: `/library/unfiled`
  // parses to no folder, and the server 400s on the pair.
  const folderId = route.name === "library" && route.scope === "folder" ? route.folderId : null;
  const unfiled = route.name === "library" && route.scope === "unfiled";
  // The Review destination is open. Stated once: every queue read, the missing
  // scan's arm and the tablist's `enabled` gate read this, never the raw URL.
  const reviewOpen = route.name === "review";
  const projectId = route.name === "projects" ? route.projectId : null;
  const settingsSection = route.name === "settings" ? route.section : null;

  // Each queue owns its own data. The four ledger reads include `reviewOpen` and
  // the resolved queue key so a fetch happens per entry, not per app load: the
  // app does not pay a ledger read just to paint a badge, and entering a queue is
  // still exactly one fetch. The bundle walk below is the one exception - it is
  // armed by the destination, because the tab's count IS its report. Every guard
  // and every fetch reads the same derived key, never the URL's raw one: a
  // viewer's `/review/bundles` must neither render the bundle queue nor arm its
  // walk.
  const resolvedQueue = resolveQueue(role, reviewOpen && route.name === "review" ? route.queue : null);
  // The walk is armed by the DESTINATION, not by its Bundles tab: SCREENS §6
  // requires that tab to show a spinner and then a number as soon as Review
  // opens, and `useReviewCounts` reads this hook's one report - there is no
  // second count endpoint. Still never on app load, still never polled, still
  // exactly one walk per activation.
  const bundleReview = useBundleDetect({
    enabled: canContribute && reviewOpen,
    onUnauthorized: handleUnauthorized,
  });
  // The imports queue is armed by READ, not contribute: the newest mount-import
  // row is one `GET /operations?workflow=mount-import` read, and gating it on a
  // write capability would leave a viewer's queue on "Loading the mount import..."
  // forever.
  const importsReview = useMountImport({
    enabled: canRead && reviewOpen && resolvedQueue === "imports",
    onUnauthorized: handleUnauthorized,
  });
  // `GET /trash` sizes every entry with a recursive `os.walk`, so the queue reads
  // once per entry and never on app load: the badge is a dash until the queue is
  // first opened, and nothing polls. `enabled` includes the active queue key so a
  // closed queue issues no read at all.
  const trashReview = useTrash({
    enabled: canRead && reviewOpen && resolvedQueue === "trash",
    onUnauthorized: handleUnauthorized,
  });
  // The operations queue is a READ too, so a viewer reads every workflow's
  // history; only Cancel and Undo are contribute, and the queue hides them. The
  // badge is its own `activeCount`, so the badge is a dash until the queue is
  // opened once. `enabled` names both `reviewOpen` and the resolved key: a fetch
  // happens per entry and never on app load, and a queue the role cannot see
  // arms nothing, because the resolved key - never the raw one - is what arms it.
  const operationsReview = useOperationsQueue({
    enabled: canRead && reviewOpen && resolvedQueue === "operations",
    onUnauthorized: handleUnauthorized,
  });
  // The vocabulary queue is a READ too, armed by its own key and never by app
  // load: the tab's badge is a dash until the queue is opened once.
  const vocabularyReview = useVocabulary({
    enabled: canRead && reviewOpen && resolvedQueue === "vocabulary",
    onUnauthorized: handleUnauthorized,
  });
  // The two appended queues are READ surfaces armed by their own key and never
  // by app load: each badge is an en dash until the queue is opened once, and a
  // change of `assetsVersion` refetches what is on screen.
  const placementReview = usePlacementQueue({
    enabled: canRead && reviewOpen && resolvedQueue === "placement",
    assetsVersion,
    onUnauthorized: handleUnauthorized,
  });
  const adoptionReview = useAdoptionQueue({
    enabled: canRead && reviewOpen && resolvedQueue === "adoptions",
    assetsVersion,
    onUnauthorized: handleUnauthorized,
  });
  // The missing badge costs no extra request: it reads the `/assets/counts`
  // number App already fetches for the sidebar.
  const reviewCounts = useReviewCounts(
    bundleReview,
    importsReview,
    counts,
    trashReview.trash,
    operationsReview.activeCount,
    vocabularyReview.list,
    placementReview.queue?.counts.moves ?? null,
    adoptionReview.queue?.counts.files ?? null,
  );

  // The bundle tab is the only queue whose count comes from an async walk, so it
  // is the one that can be pending: a spinner until the first report answers,
  // then the number. Every other badge is a synchronous derivation.
  const reviewPending = bundleReview.loading && bundleReview.report === null
    ? (["bundles"] as const)
    : [];

  const handleFoldersChanged = React.useCallback(() => {
    setFolderVersion(v => v + 1);
  }, []);

  // The shell's active-work status read. Four narrow `state=` reads, polled fast
  // while a row is active and slowly while settled, plus on window focus and on
  // a tab becoming visible; `refresh` forces a read the moment the shell starts
  // work itself rather than waiting for the next tick.
  const activeWork = useActiveWork({ onUnauthorized: handleUnauthorized });
  // Held in a local so the callbacks below depend on the hook's stable
  // `refresh` rather than on a member expression of a fresh object each render.
  const refreshActiveWork = activeWork.refresh;

  const handleAssetsChanged = React.useCallback(() => {
    setAssetsVersion(n => n + 1);
    // A mutation is exactly the moment the chip's answer can be stale, and the
    // settle cadence is slow (12s) - so a mutation that STARTS a long operation
    // would leave the chip empty for up to an idle interval. `refresh` forces the
    // read past the ambient dedupe.
    refreshActiveWork();
  }, [refreshActiveWork]);

  const handleAssetsFiled = React.useCallback(() => {
    setCountsVersion(v => v + 1);
  }, []);

  // Declared after its callbacks: it registers them for the finish signal, and
  // a hook argument list cannot read a not-yet-initialised `const`. The SHELL
  // owns this single instance: one poller, one announcement and one `adopt`
  // target shared by four contribute-gated mounts. Reading the scan's operation
  // row is READ, so a viewer may read the queue and the status; only the rescan
  // is CONTRIBUTE and every mount hides it below contributor. The entry read
  // happens once per activation - opening the missing queue or the ledger naming
  // a run - never on app load, and the poll loop runs only while a scan is
  // walking. STARTING a scan is the shared operation door, and the shell adopts
  // the row it queues through the active-work chip (`refreshActiveWork`), so
  // there is no client-side arm flag and no second poller.
  //
  // The ledger is the arm: a `library-scan` row that is still moving keeps the
  // one poller alive, so a scan started from the Library toolbar or a detection
  // row is still observed - and still announces its finish - after the operator
  // leaves the missing queue (Mf-9hhd). Nothing client-side is sticky.
  const scanInFlight = activeWork.active.some(operation => operation.workflow === "library-scan");
  const libraryScan = useLibraryScan({
    enabled:
      canRead && ((reviewOpen && resolvedQueue === "missing") || scanInFlight),
    onUnauthorized: handleUnauthorized,
    onAssetsChanged: handleAssetsChanged,
    onFoldersChanged: handleFoldersChanged,
  });

  // What every scan door tells the shell: the row it submitted is news for the
  // active-work chip, and the scan hook re-reads the ledger's newest row so the
  // status line follows the run the operator just started.
  const refreshScan = libraryScan.refresh;
  const handleScanChanged = React.useCallback(() => {
    refreshScan();
    refreshActiveWork();
  }, [refreshScan, refreshActiveWork]);


  // Whole-library counts for the sidebar's rows and the review badges: total,
  // root and flagged-missing. Deliberately unfiltered,
  // and refetched when assets or folders change or a move was reported.
  React.useEffect(() => {
    if (authRequired && !token) return;
    let cancelled = false;
    (async () => {
      try {
        const next = await getAssetCounts();
        if (!cancelled) setCounts(next);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof UnauthorizedError) {
          handleUnauthorized();
          return;
        }
        // A counts failure must not interrupt browsing: the rows simply show
        // no numbers until the next refetch.
        console.error(err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [authRequired, token, assetsVersion, folderVersion, countsVersion, handleUnauthorized]);

  /**
   * `/review` names the destination, not a queue: which queue it opens is a
   * permission question, so the resolved key is written back into the URL with
   * a replace. A role with no visible queue has nothing to write, and renders
   * `NotPermitted` (the API answers 403 anyway; the client is not the boundary).
   */
  React.useEffect(() => {
    if (!reviewOpen) return;
    if (resolvedQueue === null) return;
    if (route.name === "review" && route.queue === resolvedQueue) return;
    navigate(reviewHref(resolvedQueue), { replace: true });
  }, [route, reviewOpen, resolvedQueue]);

  /**
   * A route change closes the narrow sheet. Its own toggle takes focus back ONLY
   * when the control that was activated lives inside the sheet - the row it
   * landed on is now hidden, and the toggle is the visible way back to it.
   *
   * Anything else keeps the focus it was given: in particular a page heading,
   * which the header focuses first (child effects flush before parent effects).
   * The sheet used to claim focus unconditionally, which would now pull the
   * keyboard user off the page they just opened.
   */
  React.useEffect(() => {
    if (drawerOpenRef.current) {
      const active = document.activeElement as HTMLElement | null;
      // Anything still holding focus outside the sheet - in practice the page
      // heading the destination just focused - keeps it. Focus inside the sheet
      // (the row that is now hidden), on `<body>`, or gone with the unmounted row
      // goes back to the sheet's own toggle.
      const keepFocus =
        active !== null &&
        active !== document.body &&
        active.isConnected &&
        active.closest(".library-rail") === null;
      if (!keepFocus) drawerToggleRef.current?.focus();
    }
    setDrawerOpen(false);
  }, [route]);

  /**
   * A route change is a new screen, so it starts at the top - and if the control
   * that was clicked unmounted with the previous destination (a card opening a
   * project, a queue opening its work), the browser dropped focus to `<body>`
   * and a keyboard user would restart at the top of the document.
   *
   * The page header already answered this for every screen that renders one; see
   * `primitives/PageHeader.tsx`. This is the FALLBACK, for a screen that ships no
   * header at all: land on the rail's active destination link, which stays
   * mounted. A control that is still connected kept focus on purpose and is left
   * alone.
   */
  React.useEffect(() => {
    if (mainScrollRef.current) mainScrollRef.current.scrollTop = 0;
    const active = document.activeElement as HTMLElement | null;
    if (active && active !== document.body && active.isConnected) return;
    focusRailDestination();
  }, [route]);

  /** Closing the sheet always hands focus back to the control that opened it. */
  const closeDrawer = React.useCallback(() => {
    setDrawerOpen(false);
    drawerToggleRef.current?.focus();
  }, []);

  const handleToggleDrawer = React.useCallback(() => {
    setDrawerOpen(current => !current);
  }, []);

  const handleSelectFolder = React.useCallback((id: string | null) => {
    // A null id is the All files scope: one destination, two spellings of
    // "no folder selected", and the URL is the only one that survives a reload.
    navigate(id === null ? libraryHref() : folderHref(id));
  }, []);

  const handleOpenProject = React.useCallback((id: string) => {
    navigate(projectHref(id));
  }, []);

  const handleCloseProject = React.useCallback(() => {
    navigate(projectsHref());
  }, []);

  const handleOpenReview = React.useCallback((key: ReviewQueueKey) => {
    navigate(reviewHref(key));
  }, []);

  const handleThemeChange = React.useCallback((id: ThemeId) => {
    setSettings(previous => ({ ...previous, theme: { ...previous.theme, selected: id } }));
  }, []);

  // A website import that created or joined a project lands the user on it: the
  // project's own URL, which is what makes the landing survive a reload.
  //
  // The landing bumps the COUNTS only. The destination it opens reads the project
  // list itself, so bumping `assetsVersion` here as well would refetch the very
  // list the navigation is already fetching - two reads for one arrival.
  const handleProjectImported = React.useCallback((createdProjectId: string) => {
    setCountsVersion(v => v + 1);
    navigate(projectHref(createdProjectId));
  }, []);

  // A project edit (title, cover, ...) returns the fresh row, so the card grid
  // and the sidebar pick it up without a refetch. The cover thumbnail URL is
  // already cache-busted server-side.
  const handleProjectUpdated = React.useCallback((project: Project) => {
    setProjects(list => (list ? list.map(item => (item.id === project.id ? project : item)) : list));
  }, []);

  // The card grid appends the row the server just returned instead of
  // refetching: an appended row keeps the created card focusable immediately,
  // which a refetch cannot promise because it shows what the server had when the
  // request was answered. It can disagree with the server's name ordering until
  // the next refetch (`assetsVersion`), which is accepted.
  //
  // `ProjectPickerDialog`'s own append (Mf-1sfc) is the precedent this copies,
  // and it is only a precedent from here: at the base of this ticket the picker
  // appended to its own private list and said nothing to App, so nothing in the
  // tree did this before. Appending is now the shared half of the contract, and
  // every surface that hands App a created row hands it the server's - never a
  // client-fabricated Project.
  //
  // The id guard is what makes append-plus-append safe. Two doors can report the
  // same project to this one handler (a surface that both appends and bumps, a
  // retry, a double click), and append-then-append is the only way the grid can
  // show the same card twice; a bump is always idempotent, because the refetch
  // replaces the whole array.
  const handleProjectCreated = React.useCallback((project: Project) => {
    setProjects(list => {
      const current = list ?? [];
      if (current.some(item => item.id === project.id)) return list;
      return [...current, project];
    });
  }, []);

  // One handler for all three effects of a delete, so React batches them into a
  // single render: the open project's own URL is left before its row disappears,
  // and the version bump refetches counts.
  const handleProjectDeleted = React.useCallback((id: string) => {
    setProjects(list => (list ? list.filter(project => project.id !== id) : list));
    setAssetsVersion(n => n + 1);
    if (projectId === id) navigate(projectsHref());
  }, [projectId]);

  // The project list is App-owned: the project grid renders from it, and a
  // mutation elsewhere (`assetsVersion`) can change its counts. It is fetched
  // while the Projects destination is open - a cold `/projects` deep link pays
  // one read and shows the view's own loading state meanwhile.
  React.useEffect(() => {
    if (route.name !== "projects") return;
    let cancelled = false;
    setProjectsLoading(true);
    (async () => {
      try {
        const list = await listProjects();
        if (cancelled) return;
        setProjects(list);
        // A landed read retires the failure and stamps when the rows are from.
        setProjectsError(null);
        setProjectsLoadedAt(Date.now());
      } catch (err) {
        if (cancelled) return;
        if (err instanceof UnauthorizedError) {
          handleUnauthorized();
          return;
        }
        console.error(err);
        notifyError("Failed to load projects.");
        setProjectsError(
          err instanceof Error && err.message.trim()
            ? err.message
            : "Could not load the projects.",
        );
      } finally {
        if (!cancelled) setProjectsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // `token` is a dependency: the list is session-scoped, and a sign-in is the
    // event that must make the shell read it again. It used to re-fire by
    // accident, because `handleUnauthorized` changed identity on the expiry
    // state - the callback is stable now, so the session has to be named.
  }, [route.name, assetsVersion, projectsVersion, token, handleUnauthorized]);

  /** Retry the Projects index's read without bumping the grid's data versions. */
  const retryProjects = React.useCallback(() => {
    setProjectsVersion(version => version + 1);
  }, []);

  const handleLogout = () => {
    const refresh = readRefreshToken();
    if (refresh) void logout(refresh);
    clearToken();
    setToken(null);
    setTokenTtl(null);
  };

  const resetSavedProxyUrl = () => {
    setSettings(prev => ({
      ...prev,
      network: {
        ...prev.network,
        publicUrl: "",
      },
    }));
  };

  /**
   * Swap the stored refresh token for a fresh token pair and persist both. The
   * refresh token is single-use server-side, so the rotated one has to replace
   * the old value before the next refresh can happen.
   *
   * Tri-state on purpose: see `handleRefreshOutcome` for why only a 401 may end
   * the session.
   */
  const refreshSession = React.useCallback(async (): Promise<RefreshOutcome> => {
    const refresh = readRefreshToken();
    // "unauthorized" here means the session cannot be recovered - there is no
    // refresh token to spend. Whether that is an *expiry* worth announcing is
    // not decided here: `handleUnauthorized` classifies it by reading the
    // credentials it was handed, which may be none at all.
    if (!refresh) return "unauthorized";
    try {
      const res = await refreshToken(refresh);
      storeToken(res.token);
      if (res.refresh_token) storeRefreshToken(res.refresh_token);
      setToken(res.token);
      setTokenTtl(res.expires_in);
      return "ok";
    } catch (err) {
      if (err instanceof UnauthorizedError) return "unauthorized";
      // A readiness 503 is "not now", not "the database is busy": keep the
      // server's own sentence so the notice says which one this was.
      if (err instanceof ServerStartingError) {
        startingNotice.current = err.message;
        return "starting";
      }
      // Anything else is a reason to try again later, not a reason to sign out:
      // 503 busy (ServerBusyError), any other 5xx, or the network.
      return "busy";
    }
  }, []);

  /**
   * One retry after a busy answer, however many callers ask for it. The retry
   * itself does not schedule another one: a still-busy server leaves the notice
   * up rather than starting a timer loop.
   */
  const scheduleBusyRetry = React.useCallback(() => {
    if (busyRetryTimer.current !== null) return;
    notifyError(SERVER_BUSY_MESSAGE);
    busyRetryTimer.current = window.setTimeout(() => {
      busyRetryTimer.current = null;
      void (async () => {
        if ((await refreshSession()) === "unauthorized") handleUnauthorized();
      })();
    }, BUSY_RETRY_MS);
  }, [refreshSession, handleUnauthorized]);

  /**
   * Why a 503 must NOT clear the tokens: there is no session cookie that could
   * have expired - auth is a Bearer access token plus a single-use refresh
   * token in localStorage - and a server-busy answer is not a 401. The refresh
   * token is still unspent and valid, so clearing it would demand a sign-in for
   * a lock that clears itself. Only `unauthorized` signs the operator out.
   */
  const handleRefreshOutcome = React.useCallback(
    (outcome: RefreshOutcome) => {
      if (outcome === "unauthorized") {
        handleUnauthorized();
        return;
      }
      if (outcome === "starting") {
        // "Not now", in the readiness gate's own words - and no retry armed:
        // the busy timer and its sentence stay the busy path's alone, and the
        // health poll is what notices this gate opening.
        notifyError(startingNotice.current);
        return;
      }
      if (outcome === "busy") {
        scheduleBusyRetry();
      }
    },
    [handleUnauthorized, scheduleBusyRetry]
  );

  // A pending busy retry outlives the effect run that scheduled it, so unmount
  // is where it is cleared.
  React.useEffect(() => {
    return () => {
      if (busyRetryTimer.current !== null) {
        window.clearTimeout(busyRetryTimer.current);
        busyRetryTimer.current = null;
      }
    };
  }, []);

  React.useEffect(() => {
    if (!token) return;
    if (tokenTtl === null && reloadRefreshFor.current !== token && readRefreshToken()) {
      // A reload restores the access token but not its age, so it may already
      // have expired. Trade the refresh token for a live one right away instead
      // of waiting for a timer computed from the fallback TTL. The ref makes
      // this one-shot per access token, so a double-invoked effect cannot spend
      // the same single-use refresh token twice.
      reloadRefreshFor.current = token;
      void (async () => {
        handleRefreshOutcome(await refreshSession());
      })();
      return;
    }
    const ttl = tokenTtl ?? DEFAULT_REFRESH_SECONDS;
    const refreshMs = Math.max(
      5 * 60 * 1000,
      Math.min(ttl * 0.8 * 1000, ttl * 1000 - 5 * 60 * 1000)
    );
    const timer = window.setTimeout(async () => {
      handleRefreshOutcome(await refreshSession());
    }, refreshMs);
    return () => window.clearTimeout(timer);
  }, [token, tokenTtl, refreshSession, handleRefreshOutcome]);

  React.useEffect(() => {
    if (ssoHandled.current) return;
    const { code, error } = readSsoFragment();
    if (!code && !error) return;
    ssoHandled.current = true;
    // Strip the fragment *before* the first await. The handoff code must not
    // survive a reload, a back-navigation or a screenshot, and a re-invoked
    // effect that finds nothing can no longer spend it a second time.
    clearSsoFragment();
    if (error) {
      setSsoError(error);
      setSsoPending(false);
      return;
    }
    if (!code) {
      setSsoPending(false);
      return;
    }
    const handoff = code;
    void (async () => {
      try {
        const res = await exchangeOidcCode(handoff);
        handleLogin(res.token, res.expires_in, res.refresh_token ?? "");
      } catch (err) {
        // The API's message is for the console only: the screen gets a frozen
        // copy value, never server or IdP free text. A 409 is the persistent
        // "no administrator has signed in locally yet" condition, where "please
        // try again" would be actively wrong advice, so it gets its own line.
        console.error(err);
        setSsoError(err instanceof OidcExchangeError && err.status === 409 ? "no_admin_bootstrap" : "exchange_failed");
      } finally {
        setSsoPending(false);
      }
    })();
  }, [handleLogin]);

  /**
   * The URL decides where the operator is, and everything below only moves it.
   *
   * `/` and a non-canonical spelling (`/library/`) are replaced rather than
   * pushed, so Back never walks through a spelling of where you already were.
   *
   * Declared AFTER the SSO effect on purpose: effects run in declaration order,
   * and the handoff arrives as `/#sso_code=...`. A redirect that ran first would
   * replace the address (dropping the fragment) before the exchange could read
   * it, and the single-use code would be spent nowhere. The SSO effect strips
   * the fragment synchronously, then this one canonicalises the path.
   */
  React.useEffect(() => {
    const target = redirectFor(currentPath());
    if (target) navigate(target, { replace: true });
  }, [route]);

  if (authRequired && !token) {
    // A handoff in flight renders a placeholder rather than <Login>, so the
    // local password form never flashes before the exchange lands.
    if (ssoPending) {
      return (
        <div className="min-h-screen flex items-center justify-center">
          <p className="text-sm text-muted">Signing you in...</p>
        </div>
      );
    }
    return (
      <div className="min-h-screen flex items-center justify-center">
        <Login onSuccess={handleLogin} apiUp={apiState} ssoError={ssoError} />
      </div>
    );
  }

  return (
    <div className="h-screen flex flex-col">
      {/* The one header landmark, and App's first child: the brand, the API's
          health while it is down, the work that is happening (the active-work
          chip and the Operations queue door) and ONE account control holding
          the identity, the theme and Log out. It carries no top-level
          destination entry - those live in the rail - and its one
          destination-path link beyond the brand's home is the Operations queue,
          which is a Review tab (decision 7), not a destination - so it is a
          STATUS bar, not a second navigation. Scan is a command, so it lives
          in the Library toolbar with the scope it walks. */}
      <StatusBar
        role={role}
        username={identity.username}
        kind={identity.kind}
        themeId={settings.theme.selected}
        onThemeChange={handleThemeChange}
        apiUp={apiState}
        activeWork={activeWork}
        narrow={narrow}
        drawerOpen={drawerOpen}
        onToggleDrawer={handleToggleDrawer}
        drawerToggleRef={drawerToggleRef}
        authOff={!authRequired}
        onLogout={() => setConfirmingLogout(true)}
      />
      <div className="flex min-h-0 flex-1">
        {/* One stable rail node at every width and every destination; below the
            breakpoint it is the sheet (role=dialog, focus trap, Escape). Its
            first child is the destination list; the folder tree is mounted only
            on `/library*`, where it is a location picker - so `/audit` issues no
            `/folders` read. */}
        <FolderDrawer id={RAIL_ID} narrow={narrow} open={drawerOpen} onClose={closeDrawer}>
          <DestinationNav role={role} route={route} resolvedQueue={resolvedQueue} />
          {route.name === "library" && (
            <Sidebar
              selectedId={folderId}
              unfiled={unfiled}
              totalCount={counts?.total ?? null}
              unfiledCount={counts?.unfiled ?? null}
              onFoldersChanged={handleFoldersChanged}
              foldersVersion={folderVersion}
              onAssetsChanged={handleAssetsChanged}
              onUnauthorized={handleUnauthorized}
              role={role}
            />
          )}
        </FolderDrawer>
        {/* The asset grid's virtualizer compensates row-height changes itself (see useVirtualRows), so native scroll anchoring must not apply a second adjustment. */}
        <main ref={mainScrollRef} className="min-h-0 flex-1 p-4 overflow-auto" style={{ overflowAnchor: "none" }}>
          {apiState === "starting" && (
            <Banner tone="warning" className="mb-3">
              <>starting up: {health?.reason ?? SERVER_STARTING_MESSAGE}</>
            </Banner>
          )}
          {apiState === "unreachable" && (
            <Banner
              tone="danger"
              className="mb-3"
              actions={
                settings.network.publicUrl ? (
                  <Button size="sm" onClick={resetSavedProxyUrl}>
                    Reset saved proxy URL
                  </Button>
                ) : null
              }
            >
              <>API unreachable at {getApiBase()}. Ensure the API container is running and reachable.</>
            </Banner>
          )}
          {/* A rejected lazy chunk throws during render and React unwinds to
              the nearest boundary. Keying by the DESTINATION means leaving it
              and coming back recovers without a reload, and the shell (bar,
              rail, Log out) sits outside the boundary so the screen is never
              blank. */}
          <ErrorBoundary key={routeKey(route)}>
            {route.name === "library" && (
              <>
                {/* Only the current destination's screen is mounted: hidden-but-
                    mounted panes went with the mode, so a round trip through
                    another destination resets this one's filters (per-
                    destination state in the URL is a later slice). */}
                <AssetGrid
                  canContribute={canContribute}
                  canDelete={canDelete}
                  folderId={folderId}
                  unfiled={unfiled}
                  foldersVersion={folderVersion}
                  assetsVersion={assetsVersion}
                  countsVersion={countsVersion}
                  counts={counts}
                  onAssetsFiled={handleAssetsFiled}
                  onFoldersChanged={handleFoldersChanged}
                  onUnauthorized={handleUnauthorized}
                  slicerSettings={settings.slicer}
                  engravingSettings={settings.engraving}
                  previewSettings={settings.previews}
                  theme={resolvedTheme}
                  scrollElementRef={mainScrollRef}
                  onNavigateFolder={handleSelectFolder}
                  onProjectsChanged={handleAssetsChanged}
                  onProjectCreated={handleProjectCreated}
                  libraryScan={libraryScan}
                  onScanChanged={handleScanChanged}
                />
              </>
            )}
            {/* The asset page is a destination of its own: only its screen is
                mounted, and it renders INSIDE the shell so the status bar and
                the rail stay put. `/asset/:id` is a page INSIDE the Library
                destination - `DestinationNav` and `StatusBar` already keep
                Library marked for it. */}
            {route.name === "asset" && (
              <React.Suspense fallback={<AssetPageLoading />}>
                <AssetPage
                  assetId={route.assetId}
                  canContribute={canContribute}
                  canDelete={canDelete}
                  theme={resolvedTheme}
                  onUnauthorized={handleUnauthorized}
                  onAssetsChanged={handleAssetsChanged}
                  onProjectCreated={handleProjectCreated}
                  onProjectsChanged={handleAssetsChanged}
                />
              </React.Suspense>
            )}
            {route.name === "projects" && projectId === null && projectsError !== null && (
              <Banner
                tone="danger"
                role="alert"
                data-projects-error="true"
                actions={
                  <Button variant="secondary" loading={projectsLoading} onClick={retryProjects}>
                    Retry
                  </Button>
                }
              >
                {projectsError}
                {projects !== null && projectsLoadedAt !== null ? (
                  <span className="text-subtle">
                    {" "}The list below is the last one we could read, at{" "}
                    {new Date(projectsLoadedAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                    .
                  </span>
                ) : null}
              </Banner>
            )}
            {/* A failed first read gets the banner INSTEAD of the index body:
                `ProjectView` would otherwise paint its loading line forever,
                because App owns this read and leaves `projects` null. A later
                failure keeps the rows and puts the banner above them. */}
            {route.name === "projects" &&
              !(projectId === null && projectsError !== null && projects === null) && (
              <ProjectView
                canContribute={canContribute}
                canDelete={canDelete}
                projects={projects}
                selectedProjectId={projectId}
                onOpenProject={handleOpenProject}
                onCloseProject={handleCloseProject}
                onProjectCreated={handleProjectCreated}
                onProjectUpdated={handleProjectUpdated}
                onProjectDeleted={handleProjectDeleted}
                onAssetsChanged={handleAssetsChanged}
                onFoldersChanged={handleFoldersChanged}
                assetsVersion={assetsVersion}
                onUnauthorized={handleUnauthorized}
                slicerSettings={settings.slicer}
                engravingSettings={settings.engraving}
                previewSettings={settings.previews}
                theme={resolvedTheme}
                scrollElementRef={mainScrollRef}
              />
            )}
            {route.name === "settings" && (
              <React.Suspense fallback={<SettingsLoading />}>
                <Settings
                  settings={settings}
                  onChange={setSettings}
                  onUnauthorized={handleUnauthorized}
                  role={role}
                  username={identity.username}
                  // Sign-in off is `/health`'s judgement, not this screen's: the
                  // account sections state it instead of calling an API that
                  // answers 503, and the index footer reports it.
                  authRequired={authRequired}
                  // The footer states up / unreachable / unknown, so a starting
                  // API is not claimed as either (the bar and the banner carry
                  // the starting sentence).
                  apiUp={settingsApiFact(apiState)}
                  // The section is the URL. `Settings` asks for the root with a
                  // `replace` when the token is not a section it knows, so a
                  // stale bookmark lands on `/settings` instead of a blank pane.
                  section={settingsSection}
                  onSectionChange={section =>
                    // Opening a section is a step the operator can walk back
                    // through; going back to the root replaces, so the menu does
                    // not pile up one history entry per visit. The unknown-token
                    // case lands here as `null` too, which is why it is a
                    // replace and not a second entry.
                    navigate(settingsHref(section), { replace: section === null })
                  }
                />
              </React.Suspense>
            )}
            {route.name === "review" &&
              (resolvedQueue === null ? (
                // No visible queue for this role: a 403-equivalent screen, never
                // a blank one, and the rail stays to say where you can go.
                <NotPermitted />
              ) : (
                <>
                  <Breadcrumbs
                    items={[{ label: "Review" }, { label: queueLabel(resolvedQueue) }]}
                  />
                  <ReviewQueueTabs
                    activeQueue={resolvedQueue}
                    counts={reviewCounts}
                    onSelect={handleOpenReview}
                    pending={reviewPending}
                    role={role}
                  />
                  {/* One tabpanel for whichever queue the role may actually open:
                      the URL's key is resolved away when the role cannot see it,
                      so the panel and the selected tab always name the same queue
                      - the row reads the resolved key too, because a tablist with
                      no selected tab would leave the panel labelled by an
                      unselected one. */}
                  <div
                    role="tabpanel"
                    id={`review-tabpanel-${resolvedQueue}`}
                    aria-labelledby={`review-tab-${resolvedQueue}`}
                  >
                    {resolvedQueue === "bundles" && (
                      <BundleReviewView
                        state={bundleReview}
                        canContribute={canContribute}
                        scan={libraryScan}
                        canScan={canContribute}
                        onScanChanged={handleScanChanged}
                        onProjectsChanged={handleAssetsChanged}
                        onFoldersChanged={handleFoldersChanged}
                        onProjectImported={handleProjectImported}
                        onUnauthorized={handleUnauthorized}
                        scrollElementRef={mainScrollRef}
                      />
                    )}
                    {resolvedQueue === "imports" && <ImportsReviewView state={importsReview} />}
                    {resolvedQueue === "missing" && (
                      <MissingFilesReviewView
                        state={libraryScan}
                        canContribute={canContribute}
                        canDelete={canDelete}
                        missingCount={counts ? counts.missing : null}
                        assetsVersion={assetsVersion}
                        foldersVersion={folderVersion}
                        onScanChanged={handleScanChanged}
                        onFoldersChanged={handleFoldersChanged}
                        onRefresh={handleAssetsChanged}
                        onAssetsFiled={handleAssetsFiled}
                        onUnauthorized={handleUnauthorized}
                        scrollElementRef={mainScrollRef}
                      />
                    )}
                    {resolvedQueue === "trash" && (
                      <TrashQueueView state={trashReview} canPurge={canPurgeTrash} />
                    )}
                    {resolvedQueue === "vocabulary" && (
                      <VocabularyReviewView
                        state={vocabularyReview}
                        canContribute={canContribute}
                      />
                    )}
                    {resolvedQueue === "operations" && (
                      <OperationsQueue
                        state={operationsReview}
                        // An auth-disabled session answers no `/me`, so it has no
                        // username: "Only mine" then names nobody, and the queue
                        // still reads the shared ledger.
                        me={identity.username ?? ""}
                        canContribute={canContribute}
                        onChanged={handleAssetsChanged}
                        onUnauthorized={handleUnauthorized}
                      />
                    )}
                    {resolvedQueue === "placement" && (
                      <PlacementReviewView
                        state={placementReview}
                        canContribute={canContribute}
                        onChanged={handleAssetsChanged}
                        onUnauthorized={handleUnauthorized}
                        scrollElementRef={mainScrollRef}
                      />
                    )}
                    {resolvedQueue === "adoptions" && (
                      <AdoptionsReviewView
                        state={adoptionReview}
                        canContribute={canContribute}
                        onChanged={handleAssetsChanged}
                        scrollElementRef={mainScrollRef}
                      />
                    )}
                  </div>
                </>
              ))}
            {route.name === "audit" &&
              (roleAtLeast(role, "admin") ? (
                <AuditLog onUnauthorized={handleUnauthorized} />
              ) : (
                // The API answers 403; this is the screen that says so, with the
                // rail still present. Not a blank page, and not a redirect: the
                // address stays where the operator put it.
                <NotPermitted />
              ))}
            {route.name === "notFound" && <NotFound pathname={route.pathname} />}
          </ErrorBoundary>
        </main>
        {/* App's conditional children are only ever APPENDED after <main> in
            this array. React reconciles an unkeyed children array by index, so a
            child inserted before <main> (a scrim between the rail and it) takes
            a slot in front of it and remounts <main>. `useVirtualRows` now
            observes element scrolls through a `document` capture listener and
            reads the ref fresh, so it survives a late-attached or replaced
            scroller; a remount is still a real loss, because it throws away the
            grid's search, selection and loaded pages. */}
        {narrow && drawerOpen && <div className="folder-drawer-scrim" aria-hidden="true" />}
      </div>
      {confirmingLogout && (
        <ConfirmDialog
          title="Log out?"
          body="Are you sure you want to log out?"
          confirmLabel="Log out"
          onConfirm={() => {
            handleLogout();
            setConfirmingLogout(false);
          }}
          onCancel={() => setConfirmingLogout(false)}
        />
      )}
      {/* Fixed-position sibling of the layout: it never affects App's layout.
          Gated too: its only action is a retry of an upload, which is a
          contribute. A demotion below contributor while an upload is still
          running would otherwise leave a visible button whose click is refused
          with a raw 403. */}
      {canContribute && (
        <UploadQueuePanel onUploaded={handleAssetsChanged} onUnauthorized={handleUnauthorized} />
      )}
    </div>
  );
}
