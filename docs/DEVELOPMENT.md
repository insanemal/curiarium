# Curiarium Development Verification

## Prerequisites

- Docker with Docker Compose.
- GNU Make.
- `curl` for the container health check.

Host Python, Node, and Go installations are optional because the source-owned
verification targets use versioned container toolchains. Release image digests
are recorded later at the release-candidate gate.

Python direct dependencies are declared in `requirements.txt` and
`requirements-dev.txt`. The successful Python 3.12/Linux environments are frozen
in `requirements.lock` and `requirements-dev.lock`; Docker and CI install the lock
files.

## Complete verification

From the repository root:

```bash
make verify
```

This performs:

0. Ruff (API) and ESLint (web) gates; `make verify-lint` runs them alone.
1. API migration tests under Python 3.12.
2. Web TypeScript checking, Vitest tests, and the production Vite build under
   Node 24 LTS (`node:24-alpine`, npm 11, image digest
   `node@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85`).
3. Bridge tests and compilation under Go 1.21.13.
4. Validation of the local, canonical production, historical alias, and smoke
   Compose configurations.
5. A clean container smoke test with temporary named volumes, HTTP health checks,
   non-root runtime assertions, schema-version verification, and log canaries:
   `/api/health?token=<canary>&sig=<canary>` is requested through the live web
   proxy, then the `api` service is stopped and the same query shape is sent
   again so the proxy's own error path answers. The run fails if either canary,
   `?token=` or `?sig=` appears in any container's log, so a signed file grant
   cannot survive in a request line the gate accepts.

The smoke test picks a free host-port lane, so a single run still lands on the
historical `18000` (API) and `15173` (web) whenever those are free. Lanes are
10 ports apart:

| Lane | API port | Web port |
| ---- | -------- | -------- |
| 0    | 18000    | 15173    |
| 1    | 18010    | 15183    |
| 2    | 18020    | 15193    |

`MV_LANE=1 make verify-smoke` pins a lane and fails fast if that lane is
already claimed by another run or either of its ports is busy. With `MV_LANE`
unset the script scans lanes 0-2 in order and takes the first that is both
unclaimed and has two free ports. A lane is claimed atomically with a lock
directory under `/tmp/curiarium-smoke-lanes/` (POSIX `mkdir` is atomic), not
merely probed: `compose up --build` needs minutes before it binds the ports, so
a probe alone would let two simultaneous runs pick the same lane. A run killed
hard leaves a stale lock, and the next run checks the recorded pid and takes
over automatically. The documented port overrides still win and disable both
scanning and locking:

```bash
CURIARIUM_SMOKE_API_PORT=28000 \
CURIARIUM_SMOKE_WEB_PORT=25173 \
make verify-smoke
```

The smoke project is removed with its named volumes and its images on success,
failure, or interruption. It does not use `curiarium/data` and does not open
`api/curiarium.db`.

## Parallel-safe verification

Two verification runs may share one host and one Docker daemon. Every mutable
thing a run creates is namespaced by `MV_RUN_ID`:

- the API test database and storage root, under
  `/tmp/curiarium-tests/<run id>/`;
- the four image tags (the repository names are unchanged, only the `:` tag is
  per run);
- the smoke Compose project name, and therefore its container names and named
  volumes;
- the smoke host ports, selected per lane as described above.

The default run id is the pid of the `make` process plus the worktree directory
name, sanitised to `[a-z0-9_-]`. Set `MV_RUN_ID` yourself to join a named lane,
for example `MV_RUN_ID=Mf-ly4o make verify`; values are lowercased and
sanitised, so that id becomes `mf-ly4o`. `make verify-fast` runs pytest on the
host and inherits the id, so a lane's database, storage and images share one
name. The `verify-api` container derives its own id from its pid instead: a
container has a private `/tmp`, so it has nothing to share with another run. The
smoke project is named `curiarium-gate0-smoke-<run id>`, so two runs never
share container names or named volumes.

A plain `make verify` is otherwise unchanged: same targets, same commands, and
it still lands on `18000`/`15173` whenever those are free. Each run removes the
images it built (the make targets remove theirs after use, and the smoke project
is torn down with `--rmi local`), so per-run tags do not accumulate.

A run killed hard (SIGKILL before the interpreter exits) can leave
`/tmp/curiarium-tests/<run id>/` behind. That directory is safe to delete and
belongs to no other run. It can also leave lane locks under
`/tmp/curiarium-smoke-lanes/`; those are reclaimed from their recorded pid
automatically, but `rm -rf /tmp/curiarium-smoke-lanes/*` clears them if a
stale lock ever blocks a run.

A run never deletes a database it did not create, so pointing `DB_URL` and
`FILE_STORAGE` at fixed paths keeps that data for investigation after the run
finishes.

## Fast gate for individual tickets

```bash
make verify-fast
```

Runs ruff + pytest (API), eslint + tsc + vitest (web, no production build) and
`go test ./...` (bridge) on the host toolchains in about a minute. It needs a
repo-local `.venv` (created with `uv venv --python 3.12 .venv`, then
`uv pip install -r requirements.lock -r requirements-dev.lock ruff` from
`curiarium/api/`) and `npm ci` once in `curiarium/web/`. The web toolchain
(vite 8, vitest 5) needs Node ≥ 22.12 on the host, so a host on an older Node
has to fall back to `make verify`, which runs the same steps in the containers. Use it per ticket,
then `make verify` exactly once per batch, on integrated main before the CI
dispatch. There are no per-ticket, per-merge or per-fix-forward full gates: a
ticket touching migrations, Dockerfiles, nginx, compose manifests or locks is
covered by that single end-of-batch gate, provided the batch ends green.

## Focused verification

```bash
make verify-api
make verify-web
make verify-bridge
make verify-compose
make verify-smoke
```

CI invokes these same targets. A local workaround that CI does not execute is not
release evidence.

### The web suite has no network (Mf-icte)

One key makes the suite hermetic: `test.setupFiles: ["./src/test/setup.ts"]` in
`web/vite.config.js`, which installs `src/test/netGuard.ts` for both the host fast gate
(`npm run test:run`) and the in-image gate (`npm run verify`). `installNetworkGuard()`
replaces `globalThis.fetch` with a wrapper that refuses every request that would leave
the process (`http:`, `https:`, any scheme-less relative URL) and passes `data:`,
`blob:`, `file:` and `about:` through. It also wraps `XMLHttpRequest.prototype.open`
where it exists, recording the same violation without throwing: `open` is synchronous,
so throwing there would change a suite's control flow instead of reporting it.

Deny-all rather than a `localhost:8000` allow-list, because `apiBase()` derives from
`settings.network.publicUrl`, which any role can point anywhere: a host-shaped
allow-list is spoofable and would not stop the next leak. The message is stable and
greppable:

```
[Mf-icte] the web test environment has no network: GET http://localhost:8000/operations/op-scan
  test: /…/curiarium/web/src/ui/App.missing.test.tsx
  fix:  Mock the module that performs the read (vi.mock("../lib/api/operations", ...)), or stub the transport for this suite with vi.stubGlobal("fetch", ...).
```

The rejection alone is not enough: `lib/api/http.ts`'s `apiHealth` catches to answer
`null` ("cannot tell whether the API is up") and `lib/fileGrants.ts`'s `flushPending`
catches so a failed mint never rejects a render path — both correct, both swallowing the
guard. So every refusal is also recorded, and `src/test/setup.ts` drains the list in
`afterEach` and throws: the rejection makes a leak visible where it happens, the drain
makes it fatal even where it is swallowed, and `afterEach` — not `afterAll` — charges it
to the test that made it. Reintroduce the `flushPending` mint and the file is RED;
delete that throw and the same file is GREEN.

Order matters too: `setupFiles` runs before the test module's imports, because
`vi.stubGlobal("fetch", …)` remembers what it found as the "original" and
`vi.unstubAllGlobals()` restores exactly that, so the guard has to be installed first.
It uses no `node:` import and no `process` (tsconfig is `types: ["vite/client"]`); the
test path comes from `expect.getState().testPath`.

Two escapes are sanctioned: `vi.mock` the domain module that performs the read
(`../lib/api/operations`, `../lib/api`, …), preferred where a suite asserts behaviour,
or `vi.stubGlobal("fetch", …)` where it asserts the URL or transport itself, with
`vi.unstubAllGlobals()` in `afterEach` restoring the guard. Suites that only need *no
mint* use `configureGrantMinter(async () => {})` with `resetFileGrants()`.

A grant mint is the one read that is not finished when the test body returns:
`primeGrants` queues the path and `flushPending` sends it from a microtask, and it
swallows the failure by design. A file-level `vi.stubGlobal("fetch", …)` therefore
only answers the turns of the event loop the test controls: `vi.unstubAllGlobals()`
restores the guard synchronously, so a flush that has not run yet is sent to the
guard instead of the stub. That is not hypothetical — it is the one in-container
failure the guard caught after it landed: `POST http://localhost:8000/file-grants`
charged to `src/ui/asset-grid/AssetFilePreview.test.tsx` › "a PDF over the inline cap
offers the download", 1 whole-suite in-image run in 6 at `d8e49d59`, green on the
host. Two rules follow.

1. Prefer the module seam over the transport: `resetFileGrants()` and
   `configureGrantMinter(async () => {})` in `beforeEach` issue no request at all. The
   flush still runs — but it has no transport to reach, so nothing it does can outlive
   the test. This is what `MarkdownEditor.test.tsx` and
   `asset-grid/AssetFilePreview.test.tsx` do.
2. A suite that does stub the transport must drop the queue BEFORE the unstub:
   `configureGrantMinter(null)`, `resetFileGrants()`, then `vi.unstubAllGlobals()`. A
   queue dropped there is never sent; a queue left standing is sent to the guard and
   charged to the test that queued it.

`src/test/setup.ts` cannot enforce rule 2 for a suite: a file's `afterEach` runs
before the setup file's (after-hooks are LIFO), so the harness never sees the queue in
time. It must not try either — disabling the minter or emptying the grant cache for
every file would open every grant gate in the suite (`useFileGrants` answers `true`
with no transport) and change cross-test state for 210 files, which hides the class of
bug instead of closing it. The rule is pinned where it can be: `src/test/netGuard.test.ts`
› "the window between a queued grant mint and the unstub" stages the escape and shows
the reset closing it.

Installing the guard reddened 8 of 209 files and 41 tests, and no other file moved:

| File | Requests | The read it was making |
| --- | ---: | --- |
| `src/ui/App.scanAction.test.tsx` | 2 | `getOperation("op-scan")` |
| `src/ui/App.missing.test.tsx` | 2 | `getOperation("op-scan")` |
| `src/ui/archive/ArchiveExtractDialog.test.tsx` | 15 | `listOperations({workflow,target,limit:20})` |
| `src/ui/Settings.test.tsx` | 14 | `listOperations({workflow,target,limit:20})` |
| `src/ui/ProjectLanding.test.tsx` | 9 | `listOperations({workflow,target,limit:20})` |
| `src/ui/AssetGrid.extract.test.tsx` | 4 | `listOperations({workflow,target,limit:20})` |
| `src/ui/asset-grid/AssetFilePreview.test.tsx` | 4 | `POST /file-grants` |
| `src/ui/project-editor/MarkdownEditor.test.tsx` | 1 | `POST /file-grants` |

That is 51 requests from three call sites, counted two ways that agree on the total: the
per-file column above from running each file alone, the split below from one whole-suite
run against the logging listener (so a file's column and its targets need not add up
exactly — the poll's timing differs between the two runs). `getOperation("<id>")` at
`src/ui/operations/useOperationRun.ts:231` — the 250 ms poll, the call on 231 and its
`.catch` on 233 — produced `GET /operations/op-scan`.
`listOperations({workflow, target, limit: 20})` at
`src/ui/operations/OperationPanel.tsx:242` (`useInFlightOperation`, one read on mount)
produced `GET /operations?workflow=<wf>&target=<t>&limit=20` for
`extract&target=Moai.zip` (17), `regenerate-thumbs&target=` (14), `adopt&target=p1` (8),
`extract&target=Buddha.zip` (2) and `adopt&target=p2` (1), the `regenerate-thumbs` ones
via `settings/StorageSection.tsx` → `review/RegenerateThumbsAction.tsx`.
`mintFileGrants` at `src/lib/api/grants.ts:20` produced `POST /file-grants` through
`src/lib/fileGrants.ts`'s `flushPending`.

11 of the 13 suites that mount the shell were already clean — 12 `App.*` files plus
`main.test.tsx`, of which only `App.missing.test.tsx` and `App.scanAction.test.tsx`
leaked: chunkError, drawer, imports, keyboard, reachability, review, role, routes,
trash, `App.test.tsx` and `main.test.tsx`. Two of the 8 were green only because the
escaped read *failed*:
in `App.missing.test.tsx` › "refetches the grid and the counts once when a rescan
finishes" the assertion is two reads of `getLibraryScanStatus`, a live in-flight row
keeps the shell's poll alive, the count becomes 3 — and it was green only because the
leaked `GET /operations/op-scan` threw. In `archive/ArchiveExtractDialog.test.tsx` ›
"walks a batch one archive at a time and reports them in order" the assertion is
`reported[1]` is `Buddha.zip`, a live row for `Moai.zip` blocks the first archive's door
and the batch reports `Moai, Moai` — green only because the leaked
`GET /operations?workflow=extract&target=Moai.zip&limit=20` threw instead of answering
a row.
Both now answer through a mock — "nothing is walking for this door" — which is the state
each test meant to describe.

That is why the guard earns its place. With the operator's app listening on `:8000` the
pre-fix suite was RED (3 tests over 2 files against a 401-returning API, 50 escaped
requests) and post-fix it is GREEN with an empty listener log; with the port free the
pre-fix suite happened to be green while still making 51 requests to nothing.
In-container it was always green, so CI never saw it.

`src/test/netGuard.test.ts` is the guard's own evidence: a deliberate unmocked
`fetch("http://127.0.0.1:9/health")` is refused with that message, a `vi.stubGlobal`
stub records nothing, a `data:` URL records nothing, an XHR `open` to http records, a
swallowed rejection is still recorded, and a `?raw` read of `vite.config.js` pins the
`setupFiles` wiring, so deleting the wiring fails even though the implementation test
would still pass.

### Snapshots against a real filesystem

`tests/test_snapshots_integration.py` is the only evidence that a snapshot is a
real copy-on-write view, so it is manual: it is skipped unless
`SNAPSHOT_INTEGRATION=1`, and it `pytest.skip`s a root that is not an explicit
scratch directory (it refuses nothing and fails nothing: a bad root is a skip
with the reason). `SNAPSHOT_INTEGRATION_ROOT` must be an existing directory whose
name starts with `curiarium-snapshot-scratch-`, at least three path components
deep, and neither the library root nor an ancestor nor a descendant of it.

```bash
cd curiarium/api
scratch=$(mktemp -d "$HOME/curiarium-snapshot-scratch-XXXXXX")
SNAPSHOT_INTEGRATION=1 SNAPSHOT_INTEGRATION_ROOT="$scratch" \
  python -m pytest -q tests/test_snapshots_integration.py
```

CI never sets either variable, and neither one belongs in `.env.example` or a
compose manifest. Only the manifest half is guarded: a forwarded key that nothing
reads fails `tests/test_deploy_manifest_env.py`. An extra `.env.example` key
fails nothing, so that half is documentation discipline, not a gate.

### The virtual grid's scroll container (no browser harness)

jsdom does not scroll, so the scroll-container contract is the one part of the
grid that unit tests can only model: `useVirtualRows` listens for `scroll` on
`document` in the capture phase (element scroll events do not bubble) and reads
`<main>` fresh on every compute, so a late-attached or replaced scroller still
drives the window. The browser is the truth for Mf-d8vc and CI has none, so
that pass is manual after touching the grid.

Open the app at 1000x800, Files mode, a library with 47 assets (three columns,
so 16 rows), then paste this into the devtools console:

```js
const main = document.querySelector("main");
const rows = () => [...document.querySelectorAll("[data-row-index]")].map(el => +el.dataset.rowIndex);
({ scrollHeight: main.scrollHeight, clientHeight: main.clientHeight, scrollTop: main.scrollTop });
({ first: rows()[0], last: rows().at(-1), cards: document.querySelectorAll("[data-asset-id]").length });
main.scrollTop = main.scrollHeight;
await new Promise(r => requestAnimationFrame(r));
({ scrollTop: main.scrollTop, first: rows()[0], last: rows().at(-1) });
document.querySelectorAll("[data-asset-id]").at(-1)?.click();
```

Expected before scrolling: `clientHeight` about 745, `scrollTop` 0, the first
`data-row-index` 0 and the last in single digits - a window, never all 16 rows.
`scrollHeight` is 16 rows tall (16 x the measured row height plus 15 gaps; the
estimate is 344 per row until the cards are measured, so the number lands
anywhere from ~2.2k to ~5.7k and is not itself the assertion). After the scroll:
`scrollTop` equals `scrollHeight - clientHeight`, the first rendered index is
well above 0 (the last rows, near 15), the last rendered index is 15 and the
47th asset's card is in the DOM. The click opens that asset's card/menu without
an error. If the last report still says `first: 0` and there is no 47th card,
the listener is dead again.

### The asset detail page (a client route, proven outside jsdom)

`/asset/<id>` is a client route: it is `index.html` plus a pathname, so no test
in jsdom can say whether a deployed Curiarium answers it. The Vite dev server is
no evidence either, and this is the part worth remembering: it serves its SPA
fallback for **any** unknown path, so `/assets/<id>` answers 200 there with the
app's own `NotFound` page, while the real `web/nginx.conf` matches
`location /assets/ { try_files $uri =404; }` first and answers 404 outside the
app. A page URL that drifted into the plural prefix would therefore pass a green
dev run and 404 on every hard refresh in production.

Two layers prove the route instead, and both run in `make verify`:

- `curiarium/scripts/container-smoke.sh`'s "asset deep link" step, in
  `make verify-smoke`: the production bundle behind this repo's `nginx.conf`
  must answer `/asset/<a fixed uuid>` with `text/html`, `Cache-Control:
  no-cache` and the SPA shell in the body, and `/assets/<the same uuid>` with
  exactly 404. The page needs no API call to be served, so the step depends on
  no seeded row.
- `curiarium/api/tests/test_web_asset_route_prefix.py`, a host-only config
  guard (the API image builds from `curiarium/api`, so it skips itself there):
  it parses `web/nginx.conf` and fails if `location /assets/` loses
  `try_files $uri =404` or its immutable cache header, if `location /` loses
  its `/index.html` fallback or its `no-cache` header, or if any `/asset/`
  location appears; it also parses `web/src/lib/route.ts` and fails if
  `assetHref` stops formatting the singular prefix or an href is built under
  `/assets/`.

## Going back from a page that has a trail

`web/src/lib/navigation.ts` records where a navigation came from IN the entry it
pushed: `navigate(to)` stores the path it left under `mvFrom` in
`history.state`, and a replace keeps the entry's own state, because a replace
rewrites where the entry points and not where it was entered from.
`goBack(fallback)` is then one function: it calls `window.history.back()` only
when the entry on screen carries an origin different from the current path, and
`navigate(fallback)` otherwise. Per-entry state rather than a module stack is
what survives a reload and stays in step with the browser's own Forward/Back; a
stack would claim history the browser does not have. The traversal is
asynchronous - `popstate` arrives a tick later - so a test observes Back only
after a `waitFor`, and the page unmounts through the ordinary route change.

`web/src/ui/Breadcrumbs.tsx` is the one trail renderer: every destination builds
a `Crumb[]` and renders it through that component, so the markup, the `/`
separators and the classes exist once. The final crumb is the page and is never
a link, and the status bar carries no location.

## Build warnings in the web bundle

`npm run build` in `curiarium/web` is expected to emit exactly the warnings below,
nothing else. Anything else is new and needs a disposition before it ships.

| Warning | Disposition |
| --- | --- |
| `[baseline-browser-mapping] The data in this module is over two months old.` | Informational. Comes from a dev dependency used by the Browserslist toolchain; no application code is shipped from it. Update with `npm i baseline-browser-mapping@latest -D` when it gets noisy. |
| `Browserslist: browsers data (caniuse-lite) is 12 months old.` | Dev-time staleness notice from Browserslist; not shipped. The fix is `npx update-browserslist-db@latest`. |
| `[MODULE_LEVEL_DIRECTIVE] The semantics of the module level directive "use client" in "node_modules/lucide-react/dist/esm/context.mjs" may not be preserved when bundling.` and the same warning for `Icon.mjs`. | Accepted. A `"use client"` directive is meaningless in an ESM browser build; the only consumer is the Vite client bundle, which has no server/client boundary. Rolldown reports this with a code frame; Rollup printed the same condition as `Module level directives cause errors when bundled`. |
| `Module "path" has been externalized for browser compatibility, imported by ".../node_modules/occt-import-js/dist/occt-import-js.js"` (and the same for `crypto`). | Filtered by `build.rolldownOptions.onwarn` in `curiarium/web/vite.config.js`. `occt-import-js` ships an emscripten bundle that contains Node-only code paths for `path`/`crypto`; only its WASM entry point is used, and it runs inside a worker, so the externalized browser stubs are never touched at runtime. The filter matches only these two messages from that one importer and forwards every other warning to Vite's default handler. Under Rolldown the emitting plugin is identified by `warning.plugin` (`rolldown:vite-resolve`) and the `[plugin ...]` prefix is no longer part of `warning.message`, which the filter tolerates. |
| The Rolldown chunk-size warning for `assets/index-*.js`. | Known and accepted, and **not** caused by this toolchain: it fired under Vite 5 too. Measured after the Vite 8 upgrade (Mf-qj7j): entry `index-*.js` 628.03 kB, with `jsx-runtime-*.js` (26.28 kB) and `rolldown-runtime-*.js` (0.72 kB) split out alongside it; under Vite 5 the same entry was 670.57 kB. `build.chunkSizeWarningLimit` stays at 600 kB, so the warning keeps firing until the entry is actually split. To bring it back under the limit, split the entry rather than raising the limit. |

Three.js and the settings page are not in the entry chunk. `preview.tsx`
reaches the viewer and the snapshot renderer through `React.lazy(() => import(...))`,
and `App.tsx` does the same for `./settings/Settings`, so they build into their own
chunks (`ModelViewer-*.js`, `Settings-*.js`) and are fetched only when a 3D asset or
the Settings view is first rendered. Those chunks are deliberately **not**
`modulepreload`-ed: a preloaded split chunk still costs the same network transfer on
first load, so preloading it would only buy parse time while making every visitor pay
for three.js again. `dist/index.html` therefore carries no
`<link rel="modulepreload">` at all — if one appears, something started eagerly
importing the split modules again.

A rejected split chunk no longer blanks the page. `src/ui/ErrorBoundary.tsx` is
mounted inside `<main>` in `App.tsx` around the routed views (keyed by the active
view, so switching views recovers) and reused compactly around the two 3D
previews in `preview.tsx`, so a failed `ModelViewer-*.js` replaces one preview
cell or modal rather than the whole library view. A rejected lazy `import()`
renders a recoverable screen with "Reload app" instead of an empty shell; a
rejected lazy loader stays rejected for the page's lifetime, so the chunk path
offers no retry, while an ordinary render failure also offers "Try again".
"Reload app" goes through `src/lib/reload.ts`, whose `?reload=<now>`
parameter makes the document URL a fresh cache key: nginx serves `index.html` with
`no-cache` and the hashed `/assets/*` files with `immutable`, so the fresh
document names the current chunk graph. That cache-buster guarantees a fresh
document request; it cannot invalidate old hashed chunks (harmless — nothing
references them any more), and no client-side action helps if the server itself
still serves a stale `index.html`.

## Write transactions and filesystem I/O

- Never hold a write transaction across filesystem I/O. Commit at the boundary,
  before the stat, the zip central directory, the archive open or the document
  harvest, and never after it. The Curator pass (`api/curator_pass.py`) does this
  in `_Pass._checkpoint`, one call per I/O site, and it is the model.
- Wrap a writer that can be locked in `db_retry.retry(profile, unit)` around the
  WHOLE unit of work, not around a bare `commit()`: a failed commit has already
  discarded its rows, so a retried bare commit persists nothing and reports
  success. Two profiles exist - `REQUEST` (2 attempts, 0.25 s) and `BACKGROUND`
  (7 attempts, 3.15 s) - and `db_retry.sleep` is a module attribute so tests
  replace it and never wait. An exhausted budget is a `503` with
  `Retry-After: 2`, never a 500. `db_retry.is_locked` is deliberately narrow: an
  `OperationalError` carrying a locked marker and nothing else, so a
  `RuntimeError("database is locked")` is a bug that must stay a 500.

## Schema migration rules

- Add the next immutable `Migration` entry in `api/migrations.py`.
- Never rename or reuse an applied version.
- Add fresh, prior-version, repeated-run, failure, and restore-oriented tests as
  applicable.
- Do not test against or commit a user's runtime database.
- A new migration must record its version AND its name - the boot guard refuses a
  drift between the two - and every object it creates must be `IF NOT EXISTS`, so
  a re-apply is harmless. Its test must not pin the newest version to a literal;
  `MIGRATIONS[-1].version` is the form the neighbouring tests use.
- Migration 019 is an append through `_add_column`, so a re-apply is a no-op at the
  column layer as well as the ledger's, and the container smoke DERIVES the
  expected number from `migrations.py`
  (`sed -n 's/^ *Migration(\([0-9][0-9]*\),.*/\1/p'`, which now prints 19), so no
  second literal was edited for this release.
- Migration 024 follows that append-only precedent with two `_add_column` calls on
  `operation` (`acknowledged_at` and `acknowledged_by`, both `TEXT NULL`), the same
  way migration 023 appended its four impact stamps: a 6.34.0/v23 database upgrades
  in place on first boot, and a re-apply is a no-op at the column layer too. There
  is no down-migration - restore from the pre-upgrade backup. The acknowledgement is
  a FACT about the row, never a rewrite of it: a failed operation's `error`,
  `finished_at` and its steps' `result_json` are untouched, and pruning keeps its
  existing 200-row / 30-day window. The container smoke's `sed` derivation above
  now prints 24, so no second literal was edited for this release either.
- A release that changes schema must document its supported source versions and
  matched database/storage restore procedure.
