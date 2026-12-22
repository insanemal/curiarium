# ADR 0012: Destinations are URLs, parsed by a hand-rolled router

**Status:** Accepted

**Accepted:** 2026-11-29

**Implementation:** ticket `Mf-ice3` (slice 1 of the 6.0 shell overhaul: real
destinations with URLs, one status bar, and the global controls out of page
headers).

**Supersedes:** the "there is no router and no URL or history model" clause of
[ADR 0011](0011-review-is-a-destination-for-work-queues.md) decision 1, and its
deferred-router alternative. Every queue decision in ADR 0011 still stands - see
that record's 2026-11-29 amendment.

**Amended (Mf-2f6f):** 2026-11-30 - ticket `Mf-2f6f` corrects decision 5's link
inventory and its "where you are" premise, and records that the status bar's
third link is a queue entry, not a destination entry. Three links now live in
the bar, not two: the brand mark home to `/library`, the active-work chip, and a
new Operations queue entry. The third is a QUEUE entry and not a destination
entry - it points at `/review/operations`, which is a Review tab; Operations is
not promoted to a rail destination, so the position already in decision 1's URL
map (`operations` is one of the `/review/:queue` keys) and IA decision 7 ("keep
Operations under Review for now") both stand. A single queue entry is not "a
destination list", so this record is NOT superseded by its superseding condition
about the bar gaining one.
The entry renders a link and no rows and no count, so `ReviewQueueTabs` remains
the only count vocabulary; it is gated by `resolveQueue(role, "operations")` -
the same resolve step the route uses - so an unknown (`null`) role sees no entry
rather than a link to a `NotPermitted` page. Two further clauses of decision 5
are corrected here, as ticket `Mf-2ntk` already invalidated them in the code:
(a) "At most two links live in it" - now three, as above; and (b) "where you
are, ... The destination text is plain text, not a link" - the bar carries no
location line and no destination text at all any more (`Mf-2ntk` removed it; a
destination renders its own `ui/Breadcrumbs.tsx` trail), so neither the "plain
text, not a link" clause nor its "where you are" premise describes the bar.
Decision 5's body text is left as written, as in ADR 0011.

## Context

The shell had five destinations and no way to name one. `App.tsx` switched
`library | settings | audit | review` with local state (`ui/views.ts`, plus a
`ReviewQueueKey` and a folder id held beside it) on top of a Files/Projects
`mode` (`lib/mode.ts`, seeded at boot by `lib/modeBootstrap.ts`). The address bar
never changed, so:

* **A destination could not be linked, bookmarked or reloaded.** A deep link
  always landed on whatever the boot seed chose, and the operator's place in a
  folder, a project or a review queue was gone after a refresh.
* **Back walked out of the app.** The browser's own history was the whole
  session's, so Back after two in-app switches left Curiarium entirely.
* **There were two headers.** `ui/WorkspaceHeader.tsx` carried mode, Review,
  Settings, Audit and the identity; `App.tsx` then rendered a page header above
  `<main>` carrying the logo, Scan, UploadBar, "Back to files/projects" and Log
  out. A screen-level global action sat in the wrong level, and which of the two
  headers said where you were depended on which one had been edited last.
* **The state and the chrome could disagree.** The visible destination was a
  `useState` value, and settings' `section`, the open project and the review
  queue were three more, so "where am I" was four values that had to be kept in
  step by hand.

The 6.0 information architecture (`.plans/archive/plans-before-2026-12-23/ui-overhaul/IA-PROPOSAL.md` and
`.plans/archive/plans-before-2026-12-23/ui-overhaul/DECISIONS.md`) answers it directly: *"Use client
routes/history (`/library`, `/library/folders/:id`, `/assets/:id`, `/projects`,
`/projects/:id`, `/review/:queue`, `/settings/:section`, `/audit`) so
Back/Forward and links follow the visible destination"*. This slice lands that
for the five destinations that exist, and deliberately not for `/assets/:id`
(see Consequences).

Three constraints shaped the answer:

* **No routing dependency is installed.** Neither `react-router-dom` nor any
  other router is in `package.json` or `package-lock.json`, so either way was a
  fresh install, and the lock pair is a pair of generated files that a
  serialising lane would have had to own.
* **The app is served from the root.** `curiarium/web/nginx.conf` answers the SPA
  with `location / { try_files $uri $uri/ /index.html; }`, so there is no
  `basename` to configure and a pathname is the whole question - with one
  measured exception, `/assets/`, which is the build's own prefix (see
  Consequences).
* **The fragment is already spoken for.** The OIDC handoff arrives as
  `/#sso_code=...` and is stripped before any routing decision, so a fragment
  based router would have had to share the fragment grammar with an
  authentication handoff.

## Decision

1. **A destination is a URL.** The map is exactly: `/` replaces to `/library`;
   `/library` (all files), `/library/unfiled` and `/library/folders/:id`;
   `/projects` and `/projects/:id`; `/review/:queue` for the queues `bundles`,
   `imports`, `missing`, `trash` and `operations`; `/settings` and
   `/settings/:section`; and `/audit`. Anything else renders `NotFound` inside
   the shell. `/assets/:id` is deliberately not routed in this slice, and never
   can be: that prefix is the built bundle's. Slice 4 (`Mf-yj5s`) adds the
   asset detail page at the singular `/asset/:id` instead - see decision 1 of
   [ADR 0013](0013-asset-detail-is-a-page-at-asset-id.md).

2. **The URL map is a pure module with no DOM in it.**
   `curiarium/web/src/lib/route.ts` holds one `Route` union, one
   `parseRoute(pathname)`, `routeKey` (the `ErrorBoundary` key), `redirectFor`
   (the canonical spelling, or `null`), one `*Href()` formatter per destination
   and the `ReviewQueueKey` set as data.
   No `window`, no history, no React: it can be and is tested as a table. Two
   fallbacks are deliberate and documented in the module: an unrecognised
   `/review/<token>` parses to "the role's first visible queue" rather than
   `notFound`, because which queues a session may open is a permission question
   the URL cannot answer; and a Settings section token is carried verbatim and
   unvalidated, because the section set lives with the lazily loaded Settings
   screen, which rewrites an unknown token back to `/settings`.

3. **History is a tiny module-level store.** `lib/navigation.ts` owns `navigate`
   (push, or replace for a redirect), `subscribeToLocation`, `currentPath` and
   `isPlainLeftClick`; `ui/useRoute.ts` reads it through `useSyncExternalStore`.
   There is no effect and nothing to clean up, so `React.StrictMode`'s
   double-invoked effects cannot double-read history. A `pushState` fires no
   event at all, so `navigate` notifies its subscribers synchronously and
   `popstate` notifies them when it arrives - asynchronously, as it does in every
   browser and in jsdom.

4. **`ui/Link.tsx` is a real `<a href>`.** The destination is inspectable,
   copyable, openable in a new tab and reachable by every assistive technology
   that understands links; only a plain primary-button click with no modifier is
   intercepted. Modified and middle clicks, a `target`, and a caller's own
   `onClick` that called `preventDefault` all keep the browser's behaviour.

5. **One header landmark, and it carries no destination list.**
   `ui/StatusBar.tsx` renders the single `<header class="status-bar">`: the brand
   mark, where you are, the API status, the library scan state, a six-option
   theme `<select>`, the identity, the active-work chip and Log out. The
   destination text is plain text, not a link: a second link to where you
   already are is a second tab stop for nothing. At most two links live in it,
   and neither is a destination entry: the brand mark home to `/library`, and
   the active-work chip's link to the operations queue (`/review/operations`),
   which is a status that points at where the work is actioned. The destinations
   themselves are the rail's `<nav aria-label="Destinations">`
   (`ui/DestinationNav.tsx`), which is present at every destination and every
   width and marks exactly one link `aria-current="page"`. The folder tree
   (`Sidebar`, landmark `Main`) is mounted only on `/library*`, where it is a
   location picker. `ui/WorkspaceHeader.tsx`, `ui/WorkspaceUtilities.tsx`,
   `ui/ModeSwitch.tsx`, `ui/ThemeToggle.tsx`, `ui/views.ts`, `lib/mode.ts` and
   `lib/modeBootstrap.ts` are deleted with their tests.

   **Amended (Mf-ifmn, 2026-12-01).** The bar is now three parts: the brand on
   the left, the work that is happening in the middle (the active-work chip and
   the Operations queue door), and ONE account control on the right that opens a
   non-modal panel (`role="group"`, the Add-files disclosure's precedent - not a
   dialog, no `aria-modal`, no focus trap) holding the identity line, the theme
   `<select>` and Log out. The rule behind the shape is that a bar is for state
   and work, not for commands: a command lives where its object is, so the
   library scan left the bar for the Library toolbar beside Add files
   (`surface="library-toolbar"`, where the scope it walks is visible), and the
   theme moved behind the account control with the other session surfaces. What
   still holds: the bar carries no location line - a destination renders its own
   trail (`ui/Breadcrumbs.tsx`) - and its one path beyond the brand's home is
   still the Operations queue, which is a Review tab, not a destination.

   **Amended (Mf-ciwr, 2026-12-11).** The active-work chip IS the Operations
   door. It was a button that opened a non-modal `fixed` panel whose first row
   was the link to `/review/operations`, so reaching the queue from the chip cost
   two clicks and a dismissal; the owner reported it as counter-intuitive. The
   chip is now a `Link` to `reviewHref("operations")` with no disclosure, no
   `aria-expanded`/`aria-controls`, no panel id and no panel CSS; its visible text
   remains its accessible name, it remains read-only (no Cancel, no Undo, no ETA,
   no finished-work narration) and it still renders nothing on a failed read.
   Decision 5's link inventory is unchanged in shape - the brand's home and the
   chip's queue entry are still the two, and `Mf-2f6f`'s "queue entry, not a
   destination entry" reading still holds - but the second is now ONE link rather
   than a disclosure holding a link, so the bar is back to two links.

6. **Canonical spellings replace; unknown paths are a page.** `/` and a
   non-canonical spelling (`/library/`, `/library//`) are rewritten with
   `replace`, so a redirect never costs a Back press; a path the map does not
   name is a `NotFound` page inside the shell - not a blank screen, not a silent
   fallback to a neighbouring destination, and not a browser-level 404.

7. **The URL is the only navigation state.** `App.tsx` derives the folder id, the
   unfiled scope, the open project, the Settings section and `reviewOpen` from
   `useRoute()` and nothing else. Two addresses are canonicalised once the role is
   known: `/review` is resolved to the role's first visible queue and rewritten
   with `replace`, and an unknown `/settings/:token` is rewritten back to
   `/settings` the same way. `App.tsx` keeps state for data, confirmations and the
   narrow drawer, never for "where am I".

**Why hand-rolled and not `react-router-dom`.** The comparison was measured, not
assumed. At the base sha `ef2be94f`, `react-router-dom@7.18.7`'s comparable
surface - the same five destinations, two-segment paths, links and one history
consumer - bundles to 46,106 B minified / 15,973 B gzip under the repo's own
rolldown 1.2.16, against 4,276 B minified / 1,750 B gzip for the hand-rolled
equivalent: 9.1x the gzip, or 3.8% of the then-current 416,403 B production JS
bundle. Those numbers are the ones recorded by the approved plan
(`.plans/archive/plans-before-2026-12-23/batch-69/Mf-ice3.json`) at that base sha. Five smaller facts pointed the
same way:

* **Neither package was installed**, so either route was a fresh install. The
  hand-rolled router is a change that edits no `package.json` and no
  `package-lock.json`; both files are untouched by this ticket.
* **`react-router-dom@7.18.7` pins the core `react-router` at 7.18.7**, while
  `react-router`'s published `latest` is 8.5.3 - so adopting it in this slice
  would buy a major version already behind the line the ecosystem is on.
* **The features the dependency exists for are unused.** Nested/layout routes, a
  data-router with loaders and actions, deferred data and route-level error
  elements are not what a five-destination, two-segment table needs: every screen
  already owns its hooks and its fetch policy, and this slice mounts exactly one
  of them.
* **nginx serves the app from the root**, so there is no `basename` to configure
  and no route below `/assets/` can be added for free.
* **The node lock pair is a serialiser file in a serialising lane.** Keeping it
  out of a web-source change leaves two large generated files that nothing else
  in this slice would have touched.

**The URL map.**

| Address | What it renders |
|---|---|
| `/` | A `replace` to `/library`; never a destination of its own |
| `/library` | The asset grid over every file, with the folder tree |
| `/library/unfiled` | The same grid, scoped to the unfiled pile; carries no folder id |
| `/library/folders/:id` | The same grid, scoped to one folder, id decoded |
| `/projects` | The project grid, no project open |
| `/projects/:id` | The project landing for that id |
| `/review/:queue` | Review on `bundles`, `imports`, `missing`, `trash` or `operations` |
| `/review` | A `replace` to the role's first visible queue; `NotPermitted` if none |
| `/settings` | The Settings root menu |
| `/settings/:section` | The named section; an unknown token is a `replace` to `/settings` |
| `/audit` | `AuditLog` at admin and above, `NotPermitted` below it (API: 403) |
| anything else | `NotFound`, inside the shell, naming the pathname it was given |
| `/assets/:id` | **Not routed.** Reserved for slice 4 - see Consequences |

## Consequences

* **We own the browser contract now.** `popstate` is pinned as
  push/replace-and-notify in `lib/navigation.ts`'s terms by `ui/Router.test.tsx`
  ("re-renders a mounted consumer on popstate, both back and forward", and the
  store contract that a `pushState` which bypassed `navigate` is not observed
  until the next `popstate`) and end to end by `ui/App.routes.test.tsx` ("takes
  Back and Forward through the destinations visited"). The URL map itself,
  including the round trip from every formatter back to the route it formats, is
  pinned by `lib/route.test.ts`.
* **Focus is ours too.** A route change returns focus to the rail's current
  destination link when the control that was activated unmounted with the
  previous destination (the browser would otherwise drop focus to `<body>` and
  restart a keyboard user at the top of the document), and leaves it alone when
  the control is still connected. Pinned by `ui/App.review.test.tsx` and
  `ui/App.drawer.test.tsx`; the narrow sheet's own focus return is pinned by
  `ui/App.keyboard.test.tsx`, which also pins one tab stop per rail destination
  and `aria-current` following activation.
* **Scroll is ours, and unpinned.** `App.tsx` resets `<main>`'s `scrollTop` on
  every route change, so a new screen starts at the top. No test asserts that
  line: a regression there is a scroll position rather than a state bug, and it
  is one effect, read in the same place as the focus fallback.
* **Only the current destination's screen is mounted.** The hidden-but-mounted
  Files/Projects panes went with the mode, so a round trip through another
  destination resets the screen's local state - search, sort, filter, selection,
  loaded pages. That is a decision, not a surprise: `ui/App.routes.test.tsx`
  pins it ("resets the destination's state on a round trip, by design").
  Per-destination display state in the URL is a later slice, and landing it
  supersedes that consequence rather than this record.
* **`ErrorBoundary` is keyed per destination, not per URL** (`routeKey(route)`).
  Moving inside a destination - `/library` to `/library/folders/12`,
  `/settings/theme` to `/settings/users` - does not remount its screen, which is
  what keeps the grid's search, sort, selection and loaded pages across a folder
  click. Leaving the destination and coming back does remount it, which is how a
  rejected lazy chunk (Settings is a `React.lazy` chunk) is recovered without a
  reload - pinned by `ui/App.chunkError.test.tsx` ("recovers the shell by leaving
  the dead destination through the rail"); the shell - bar, rail, Log out - sits
  outside the boundary, so the screen is never blank.
* **A permission answer never costs a Back press.** `/review` and an unknown
  `/settings/:token` are resolved by the app and rewritten with `replace`; a role
  with no visible queue gets `NotPermitted` at whatever `/review...` address it
  asked for, and the API still answers 403. The client is a display of the
  server's decision, not the boundary.
* **The SSO handoff must be read before the address is canonicalised.** The
  redirect effect is declared after the SSO effect on purpose: the handoff
  arrives as `/#sso_code=...`, and a redirect that ran first would replace the
  address (dropping the fragment) before the single-use code could be spent.
* **A measured constraint on the next slice: `/assets/` is shadowed.**
  `curiarium/web/nginx.conf` has `location /assets/ { try_files $uri =404; }`,
  which is the built bundle's own prefix (`dist/assets/index-*.js`), so
  `GET /assets/abc` answers 404 through the real config - while the Vite dev
  server answers 200 with the app's own `NotFound` page, because it serves its
  SPA fallback for any unknown path. The shadowing is real and measured. The
  client therefore puts the asset-detail page at the **singular** prefix,
  `/asset/:id`, which no location names and `location /` answers with
  `index.html`; [ADR 0013](0013-asset-detail-is-a-page-at-asset-id.md) records
  that measurement and the cost of the alternative (moving the Vite build's
  `assetsDir`). Nothing in `nginx.conf` changes, in that slice or this one, and
  the map above gains its one new entry at `/asset/:id`.
* **A revert is client-only.** There is no migration, no stored state and no new
  dependency to unwind: reverting restores the mode switch, the workspace header
  and the page header, and the destinations become paths nginx still answers
  with `index.html` - so a bookmarked `/audit` loads the app at its default view
  rather than 404ing, which is the honest cost of having no router again.

## Alternatives considered

* **`react-router-dom`.** Rejected on the measurement above: 9.1x the gzip for a
  five-destination table, a core package one major behind `latest`, and layout,
  data-loader and route-error features this shell does not use - on a fresh
  install in a lane that would then own `package.json` and `package-lock.json`.
* **Hash routing (`#/library`).** Rejected because the fragment is already the
  OIDC handoff's channel: the app reads `#sso_code=...` synchronously on the
  first render and strips it before routing, so a hash route model would have had
  to share one grammar with an authentication handoff. A hash path is also
  invisible to the server, which is what makes the nginx SPA fallback, the
  reverse-proxy documentation and a 404 for a real typo all meaningless.
* **A nested layout-route tree** (a shell layout route with child routes). What it
  buys is nested outlets, per-level loaders and per-level error boundaries.
  Rejected: there is exactly one layout, its children are mutually exclusive by
  construction, every screen already owns its own fetch policy, and the one
  boundary the shell needs is already keyed per destination.
* **Keeping state-only navigation and mirroring it into a shadow URL** (the
  tempting middle: `useState` for the destination, `history.replaceState` to make
  the bar look right). Rejected because the two sources of truth can disagree,
  which is precisely the failure this slice removes: a mirror cannot restore a
  screen on a deep link, and Back would have to be reverse-engineered from it.
  One source of truth, and it is the address bar.

## Rollback

Revert the commit. Nothing server-side changes: no dependency, no lock file, no
migration, no `nginx.conf`, no stored state. The deleted components
(`ui/WorkspaceHeader.tsx`, `ui/WorkspaceUtilities.tsx`, `ui/ModeSwitch.tsx`,
`ui/ThemeToggle.tsx`, `ui/views.ts`, `lib/mode.ts`, `lib/modeBootstrap.ts`) and
their tests come back with the revert, and the shell returns to local view state
with two headers. Deep links survive as `index.html` (nginx's SPA fallback), so
an operator's bookmark loads the app rather than a 404 - at its default view,
because nothing reads the pathname any more.

## Verification

Every claim above is either read from the source or pinned by a named test; no
runtime capture is claimed for this slice, because the visual pass against the
test library could not be taken (the mount was unreadable).

* `lib/route.test.ts` - the whole URL map (`/`, `/library`, `/library/unfiled`,
  `/library/folders/:id`, `/projects`, `/projects/:id`, `/review/:queue`, the
  bare `/review`, an unknown queue token, `/settings`, `/settings/:section`,
  `/audit`, an unknown path), every href round-tripping back to the route it
  formats, a malformed escape kept raw instead of throwing, exactly five review
  queue keys, `routeKey` being one key per destination and `notFound` per
  pathname, and `redirectFor` sending `/` home and canonicalising `/library//`.
* `ui/Router.test.tsx` - `navigate` pushing, replacing, and doing nothing on the
  path already shown; `useRoute` re-rendering synchronously on `navigate` and on
  `popstate` in both directions; a bypassing `pushState` not observed until the
  next `popstate`; the root redirect applied as a replace; `Link` rendering a
  real `href`, taking a plain left click and leaving modified and middle clicks
  to the browser; a caller's `onClick` running first.
* `ui/App.routes.test.tsx` - a deep link per destination, bare `/review` resolved
  and rewritten, `/audit`, only the current destination's screen mounted (and no
  `/folders` read outside `/library*`), Back and Forward through the destinations
  visited, `/` landing on `/library` without a history entry, an unknown address
  as a page inside the shell, the SSO handoff exchanged on `/` and only then
  landing on `/library`, and the round-trip reset.
* `ui/App.keyboard.test.tsx` - one tab stop per rail destination in reading
  order, the folder tree's roving row, `aria-current` following activation with
  never two, every bar control reachable with the theme `<select>` operable, and
  the narrow sheet opening from its toggle and closing with Escape with focus
  returned.
* `ui/DestinationNav.test.tsx`, `ui/StatusBar.test.tsx`, `ui/NotFound.test.tsx`
  and `ui/App.role.test.tsx` - the rail's five destinations as real links in IA
  order, exactly one `aria-current="page"` following the route, the per-role
  gates (Library alone for an unknown role, no Audit below admin, Review only
  when a queue resolved) and no count badge on Review; the bar as the one header
  landmark with its contents in DOM order and no destination text at all
  (`Mf-2ntk` removed the location line, so the test asserts its absence);
  `NotFound` naming the pathname verbatim, offering one way back and
  inventing no suggestions; and a viewer's or contributor's `/audit` deep link
  rendering `NotPermitted` inside the shell while an admin's renders `AuditLog`.

## Superseding conditions

This ADR is superseded if any of the following becomes true:

- a routing dependency is added, or the URL map stops living in one pure module
  with one formatter per destination;
- the status bar gains a destination list, or a second `header`/`banner` landmark
  is rendered above `<main>` - there is one header, and it carries status;
- the rail stops being present at every destination and width, or the folder tree
  is mounted outside `/library*`;
- a path the map does not name silently falls back to a real destination instead
  of rendering `NotFound`, or a non-canonical spelling pushes a history entry
  instead of replacing one;
- `ErrorBoundary` is keyed per URL instead of per destination, so moving inside a
  destination remounts its screen;
- the queue a role may not open stops being resolved away, so a viewer's
  `/review/bundles` renders the bundle queue instead of being replaced by
  `/review/imports` (`ui/App.review.test.tsx`, "gives a viewer no bundle tab and
  never walks the library"), or a role whose queues are all invisible stops
  getting `NotPermitted` at the `/review...` address it asked for;
- `/assets/:id` is registered before `nginx.conf` stops shadowing `/assets/` with
  the build's own prefix;
- per-destination display state (search, sort, selection, an open preview) is
  persisted in the URL, which supersedes the round-trip-reset consequence
  specifically and leaves the rest of this record standing.
