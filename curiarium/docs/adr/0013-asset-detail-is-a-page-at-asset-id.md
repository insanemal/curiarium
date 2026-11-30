# 0013. Asset detail is a page at /asset/:id, not a dialog

**Status:** Accepted

**Accepted:** 2026-11-30

**Implementation:** ticket `Mf-yj5s` (slice 4 of the 6.0 shell overhaul: the
asset detail page).

**Amends:** the consequence in
[ADR 0012](0012-client-routes-for-destinations.md) that reads "A measured
constraint on the next slice: `/assets/` is shadowed". The shadowing is real and
was measured; this record answers it with a prefix rather than with an nginx
change. Every other decision and consequence in ADR 0012 stands, including its
rule that the URL is the only navigation state.

## Context

One asset has been shown in a dialog since before the shell overhaul: a card's
preview control opened `ui/asset-grid/preview.tsx`'s `AssetPreviewModal`, a
`role="dialog"` / `aria-modal="true"` panel that traps Tab itself, with a close
button and four section jumps in the card menu. Three things were wrong with
that, and ADR 0012 named all three when it deferred this slice:

* **A dialog has no address.** "Look at this one" was local state in the grid, so
  it could not be linked, bookmarked, opened in a second tab or survive a
  reload - the same failure ADR 0012 removed from the destinations, left in
  place for the one screen an operator shares most often ("this is the model I
  mean").
* **The address it would have wanted is taken.** ADR 0012 reserved
  `/assets/:id` in its URL map as "Not routed" and recorded why:
  `curiarium/web/nginx.conf`'s `location /assets/` is the built bundle's own
  prefix and answers 404 for anything under it that is not a built file. A page
  registered there would work on a dev server and 404 on every hard refresh.
* **The API could not name one row.** `GET /assets` returns the library as a
  listing and `GET /project/{project_id}/assets` returns one project's, and
  neither filters on an id: `GET /assets`' `q` is matched against name, filename,
  title, notes, creator and collection by
  `routers/asset_helpers.apply_asset_filters` and never against `Asset.id`. The
  per-asset routes that existed took `POST` (`/asset/{asset_id}/tags`,
  `/asset/{asset_id}/meta`) or read a file, so a deep link could reach a file but
  not the row that describes it.

Two constraints shaped the answer:

* **`nginx.conf` is a serialiser-class file in a serialising lane**, and this
  slice is one web page plus one read. Every line added to it is a line that two
  concurrent lanes both want to edit, and it has no fast gate over it - only the
  full container smoke test serves the config through a real nginx.
* **The bundle is the largest byte cost in the app.** It is served
  `Cache-Control: public, max-age=31536000, immutable` under `/assets/`, which is
  what makes a redeploy cheap: a returning operator re-downloads the document
  and nothing else. Any change to where those hashed files live is paid by every
  client, once, on the deploy that lands it.

## Decision

1. **The page is at `/asset/:id`, singular, and nginx does not change.** The
   three facts that make that free, read from `curiarium/web/nginx.conf`:

   * `location /assets/ { try_files $uri =404; add_header Cache-Control
     "public, max-age=31536000, immutable" always; }` is Vite's own output
     prefix (`dist/assets/index-*.js`), not a URL space the app may use.
   * `location / { try_files $uri $uri/ /index.html; add_header Cache-Control
     "no-cache" always; }` already serves the nine paths of ADR 0012's map (its
     two redirect-only spellings, `/` and a bare `/review`, aside), and adds the
     tenth for free.
   * The API is behind `location /api/` (and `/auth/`), so `/asset/<uuid>` matches
     no location of its own, nothing is proxied for it, and it is answered by the
     SPA shell. `lib/route.ts`'s one formatter,
     `assetHref(id) => "/asset/" + encodeURIComponent(id)`, is the only place the
     prefix is spelled.

   The rejected alternative was moving Vite's `build.assetsDir` so the bundle
   could live under `/asset/` and the detail page could keep the plural. Its
   measured cost: (a) every existing client re-downloads the whole bundle,
   because immutable caching is keyed by URL; (b) a second `try_files $uri =404`
   plus `Cache-Control "public, max-age=31536000, immutable"` block would have to
   be added to `nginx.conf`, or the hashed files fall under `location /` and lose
   immutable caching; (c) an in-flight `/assets/index-<old>.js` becomes either a
   404 (keep the old block) or a `200 text/html` from the SPA fallback (delete
   it) - a MIME error where a 404 is the honest answer; (d) two serialiser-class
   files (`nginx.conf`, `vite.config.js`) change with no fast gate over them. The
   singular prefix costs 0 nginx lines, 0 Vite lines and 0 bytes re-downloaded.

2. **The proof has to be a config-and-runtime one, because the dev server lies
   about this route.** A capture of `GET /assets/abc` against the Vite dev server
   answered **200 with the app's own "Not found" page**: Vite serves its SPA
   fallback for any unknown path, so the request never reaches the prefix that
   shadows it in production. The same request through the real `nginx.conf`
   answers **404, outside the app**, because `location /assets/` matches first.
   A jsdom test, and a 200 from the dev server, are therefore not evidence for
   this prefix at all - a broken production path passes both.

   The evidence is two-layered. The runtime half is
   `curiarium/scripts/container-smoke.sh`'s `asset deep link` step, which runs
   inside the full `make verify` and drives the production bundle through the
   repo's own `nginx.conf`: `/asset/<uuid>` must answer the SPA shell
   (`<div id="root"`) with `content-type: text/html` and `cache-control:
   no-cache`, and `/assets/<uuid>` must answer exactly `404`. The config half is
   the host-only guard `curiarium/api/tests/test_web_asset_route_prefix.py`,
   which parses `nginx.conf` (the bundle location still 404s and is still
   immutable, no `location /asset` exists, `location /` still falls back to
   `/index.html` with `no-cache`) and the client's `route.ts` (`assetHref` is the
   singular prefix and no shipped statement builds an `/assets/` href).

3. **The API gains one READ route: `GET /asset/{asset_id}` -> `AssetOut`,
   classified READ, so any authenticated role may use it, viewers included.** Why
   the listings cannot answer it: `GET /assets`' `q` is matched by
   `asset_helpers.apply_asset_filters` against name, filename, title, notes,
   creator and collection and never against `Asset.id`; `GET
   /project/{project_id}/assets` is scoped to one project's members; `GET
   /assets/delete-preview` is aggregate-only. The alternative - paginating
   `GET /assets` (`limit` is `ge=1, le=1000`) until the id appears - costs
   ceil(N/1000) full-row round trips per deep link on a library of N assets. A
   page that opens in one request must not open in N.

   It is a pure `SELECT` on one primary key (`s.get(Asset, asset_id)`), so it
   emits no audit event: `docs/AUDIT.md`'s rule is that every non-`GET` route in
   `permissions.ROUTE_PERMISSIONS` must be covered, and `GET` routes are out of
   scope by construction. An id the library does not hold is a **404, not a
   403**: the route is open to every authenticated role, so 403 would say the
   caller lacked a level rather than that the row is gone. The matrix moved 98 ->
   99 routes and read 35 -> 36, in `permissions.ROUTE_PERMISSIONS`,
   `docs/PERMISSIONS.md` and the four pinned-count tests that moved with them.

4. **The PDF inline cap is 32 MiB.** `curiarium/web/src/lib/documentPreview.ts`
   holds `PDF_INLINE_MAX_BYTES = 32 * 1024 * 1024`, with `MAX_INLINE_TEXT_BYTES`
   (1 000 000) moved beside it from `AssetFilePreview.tsx`, and one predicate,
   `documentPreviewState(file)` over a structural `{filename, mime, size}`, so a
   supporting file and a PDF asset's own file answer the same question the same
   way. Why 32 MiB: the originating ticket's example was a 12 MB Prusa export
   PDF; 32 MiB is above any real manual and far below the size at which a browser
   tab stalls rasterising a PDF; and the existing `IMPORT_MAX_BYTES` is a storage
   budget (512 MiB by default, operator-raisable) - orders of magnitude too large
   to hand to a renderer. Over the cap the UI renders a named download instead of
   an iframe. A PDF gets no thumbnail by design: a blank page-one render is worse
   than an icon.

   The viewer is the browser's own, in an iframe, through the **existing** file
   grant: `?inline=1` is already grantable, because `lib/fileGrants.ts`'s
   `isGrantable` accepts the four file shapes including `/file/{a}/{n}` and the
   query keys `v` and `inline`. So the page gets same origin, a signed URL, no
   third-party script, no PDF.js build, no new file endpoint and no new
   dependency (`pdf` appears nowhere in `curiarium/web/package.json`).

5. **What was deleted: the dialog, and the card's other doors.** `AssetPreviewModal`
   is gone from `ui/asset-grid/preview.tsx`, and with it the modal-only
   `initialSection` prop and the card menu's four section-jump items (`Rename…`,
   `Edit tags…`, `Edit details…`, `Supporting files (N)…`). A card now has one
   door, `Open`, and the card's title is a real `<Link to={assetHref(id)}>`, so
   the detail screen is reachable the way ADR 0012 makes every other screen
   reachable. There is no fragment, no query parameter and no side-channel store:
   the URL is the only navigation state, and `/asset/:id` parses to one `asset`
   route carrying one id. Nothing mounts a detail dialog any more, so this slice
   introduces no new `lib/focusTrap.ts` use - the dialogs it reuses already trap.

6. **The page reuses the grid rather than copying it.** `renderPreviewContent`'s
   `"modal"` variant keeps its historical name (renaming it would touch
   `ModelViewer`/`LightBurnPreview` and their tests for no behaviour change). The
   page's write controls are the grid's own `useAssetActions` over a
   one-element list, so an edit from a deep link runs the code path a grid edit
   runs, and a role with neither `canContribute` nor `canDelete` sees no write
   control and issues no write request. The page treats `/asset/:id` as a page
   **inside the Library destination**: the rail keeps Library marked and the
   page states its own trail through `ui/Breadcrumbs.tsx` (`AssetNav`), which
   is what lets `App`'s route-change focus fallback land on a rail link instead
   of on `<body>`.

## Consequences

* **The URL space now has two asset prefixes and they mean different things.**
  `/asset/<id>` is a page; `/assets/<file>` is a hashed build artifact served
  `immutable` from disk. The confusable pair is guarded in one place each: the
  host-only config test refuses a `location /asset` block and refuses an
  `/assets/` href in `route.ts`, and the smoke step refuses a 200 for
  `/assets/<uuid>`.
* **A deep link to a missing row is a 404 the page can show.** `lib/api/assets.ts`'s
  `getAsset` raises the existing `AssetNotFoundError` for 404 and every other
  status as a plain failure, so "this id is not (or is no longer) a row here" is
  a different message from "the request failed", and `AssetNotFoundError` is now
  named for both of its callers (the delete path and this one).
* **Two asset pages are one destination.** `routeKey` returns the single key
  `asset` for every `/asset/:id`, so jumping from one row to the next does not
  remount the `ErrorBoundary` or the screen - the same rule that keeps the grid's
  search, sort and loaded pages across a folder click in ADR 0012.
* **A link into the page is a full-row read at the server's own level.** A
  viewer's deep link is one `SELECT` and nothing else: no listing, no
  permission-filtered fallback, no audit row. The route's cost does not grow with
  the library, which is the whole point of adding it rather than paginating.
* **The 32 MiB cap is a client decision, not a server one.** The API will sign a
  grant for a larger PDF; the page declines to hand it to the browser's viewer.
  Raising the cap is a one-constant change in `lib/documentPreview.ts` with a
  test pinning the boundary inclusive, and needs no server change.
* **A revert is client-and-one-route.** There is no migration, no stored state
  and no new dependency: reverting restores the dialog, drops one route and one
  `permissions.ROUTE_PERMISSIONS` row, and leaves `nginx.conf`,
  `vite.config.js`, `package.json` and `package-lock.json` untouched.

## Alternatives considered

* **Move Vite's `build.assetsDir` so the bundle could live under `/asset/`.** What
  it buys is the plural prefix for the page. Rejected on the measurement in
  decision 1: every client re-downloads the bundle, `nginx.conf` needs a second
  immutable location, an in-flight `/assets/index-<old>.js` becomes a 404 or a
  `200 text/html`, and two serialiser-class files change with no fast gate over
  them.
* **Keep the dialog and give it an address** (`/library?asset=<id>`, or
  `#asset-<id>`). Rejected because it is a second navigation state beside the
  route: the query spelling has to be parsed, validated and canonicalised by
  hand, and the fragment is already the OIDC handoff's channel (ADR 0012's
  alternative, unchanged). It also keeps a dialog as the only presentation of a
  row, which is what makes a row unshareable in the first place.
* **Find the row by paginating `GET /assets`.** Rejected on arithmetic: ceil(N/1000)
  round trips per deep link, each returning up to 1000 full rows, to end up with
  one - and the id is provably unreachable through `q`, which never matches
  `Asset.id`.
* **Ship PDF.js for inline PDFs.** Rejected: the browser already has a viewer, the
  iframe path needs no dependency, and the cap above is a cheaper answer than a
  renderer that would ship a worker, a wasm or a font payload to every visitor.
* **A dedicated inline file endpoint for PDF assets.** Rejected because
  `?inline=1` is already grantable and already used by the supporting-file
  preview: a second endpoint would duplicate the grant path, add a route to the
  matrix and answer nothing the existing one does not.

## Rollback

Revert the commit. `nginx.conf`, `vite.config.js`, `package.json` and
`package-lock.json` are untouched by this slice, there is no migration and no
stored state; the dialog and its card-menu items come back with the revert, the
detail route disappears from `permissions.ROUTE_PERMISSIONS` and the matrix
returns to 98 routes / 35 read, and a bookmarked `/asset/<id>` still loads the
app - it answers with the shell's `NotFound` page, because the URL map names no
asset route again - rather than with a 404 from the proxy.

## Verification

Every claim above is either read from the source or pinned by a named test. The
runtime capture in decision 2 is the one this slice could not take on a dev
server - which is the point of the smoke step.

* `curiarium/scripts/container-smoke.sh`, step `asset deep link` - through the
  production bundle behind this repo's `nginx.conf`: `GET /asset/<uuid>` answers
  the SPA shell with `content-type: text/html` and `cache-control: no-cache`, and
  `GET /assets/<uuid>` answers exactly `404`.
* `curiarium/api/tests/test_web_asset_route_prefix.py` - the host-only config
  guard: `location /assets/` keeps `try_files $uri =404` and the immutable cache
  header, no `/asset` location exists, `location /` keeps
  `try_files $uri $uri/ /index.html` with `no-cache`, `assetHref` formats
  `/asset/${...}`, and no shipped statement in `route.ts` contains `/assets/`.
* `curiarium/api/tests/test_asset_detail_read.py` - the row a deep link needs,
  the listing measured to be unable to find it by `q`, the 404 for an unknown id,
  a viewer allowed to read one row, and an anonymous request answering 401.
* `curiarium/api/tests/test_permissions_matrix.py` (99 routes; 11 public / 36
  read / 22 contribute / 12 write / 18 admin, with the 98 -> 99 and 35 -> 36
  movement recorded in its docstring), `test_permissions_docs.py`,
  `test_snapshots.py` and `test_extract_and_create.py` - the four pinned-count
  tests that moved with the route, and the OpenAPI `paths.json` fixture that now
  carries `/asset/{asset_id}`.
* `curiarium/web/src/lib/route.test.ts` - `assetHref` round-tripping to
  `{name: "asset", assetId}`, the encoded id surviving the round trip,
  `/assets/<id>` and a bare `/asset` and a two-segment `/asset/a/b` all being
  `notFound`, and two asset pages sharing one `routeKey`.
* `curiarium/web/src/lib/documentPreview.test.ts` - the 32 MiB PDF cap pinned at
  its inclusive boundary, the text cap unchanged at 1 000 000, mime believed over
  extension, images and unknown types answering no cap, and one answer for an
  `AssetFile` and an `Asset`.

## Superseding conditions

This ADR is superseded if any of the following becomes true:

- `nginx.conf` gains a `location` block for the singular prefix, or
  `location /assets/` stops answering 404 for a path that is not a built file;
- the page's address moves under the bundle prefix, or `build.assetsDir` moves so
  that it could;
- a second href builder for the asset page appears, so `route.ts`'s `assetHref`
  is no longer the only place the prefix is spelled;
- the detail read stops being one primary-key `SELECT` - a listing request per
  deep link, or a detail route that writes;
- the PDF inline cap changes without a measurement, or a PDF renderer ships in
  the bundle;
- a detail dialog is reintroduced, or the page's state stops living in the URL.
