<p align="center">
  <img width="520" alt="Curiarium" src="docs/brand/curiarium-lockup.png" />
</p>

<p align="center">
  <em>A self-hosted vault for 3D print files, models and the references that go with them.</em>
</p>

<p align="center">
  <img alt="status" src="https://img.shields.io/badge/status-pre--release-orange" />
  <img alt="version" src="https://img.shields.io/badge/version-6.41.0-blue" />
  <img alt="licence" src="https://img.shields.io/badge/licence-MIT-green" />
  <img alt="images" src="https://img.shields.io/badge/images-ghcr.io%2Finsanemal-2496ed" />
</p>

---

Curiarium is built as a place, and a place is staffed. A Registrar notices what is on
the shelf and what has gone missing. A Porter brings things in without moving them. An
Archivist keeps a restorable copy before anything is destroyed, a Conservator makes the
previews, and an Auditor writes everything down. And **The Curator** reads the shelf,
works out which files belong together, and asks before it changes a thing — so a folder
of odd names becomes a library you can search.

It is a private home for a 3D-printing library, built for one household — a few people
sharing a printer or two — rather than for publishing.

![The library grid in the default purple theme: a sidebar with the five destinations and a folder tree of maker drops, and a main area showing all 82 files as cards — rendered images and in-browser STL previews, each with name, kind and size.](docs/images/ui/library-grid.png)

The grid above is the library's front door: every file in every folder, with the folder
tree beside it. Every screenshot on this page is a throwaway instance over an
invented fixture library — the makers, models and renders were made up for it. Looking
for one particular document? Every one is listed in the
[documentation map](#documentation-map).

## What it does

### The shelf is the disk

A folder in Curiarium *is* a directory under the storage root. Create, rename, move or
delete one in the browser and the filesystem follows; `rsync` files into the storage root
and **Scan library** registers them where they already sit. Nothing disappears quietly: a
file removed behind the app's back is flagged *missing* with a date rather than dropped,
and a delete moves bytes to a trash before anything is purged.

### Projects hold what belongs together

A project is a named collection of files from anywhere in the library, and a file can sit
in none, one or many of them. Its page carries a rendered markdown description, a licence
and source, and the files themselves, grouped the way the download was laid out. The
project below came in as one folder with three subfolders; the tree on the left is those
groups, and the table lists every file with the group it belongs to.

![The project page for "Grimhollow Forge - The Sunken Abbey": a header with cover, file count, size, licence chip and the Download ZIP, Add files and "Move this project under its maker…" buttons; a group tree of Abbey Tower, Ruined Arch and The Drowned Choir with two files each; and a table of the seven files with group, extension and size, the seventh a PDF print guide at the top level.](docs/images/ui/project-page-group-tree.png)

### Look before you print

STL, OBJ, STEP/STP and 3MF open in an interactive 3D view in the browser; LightBurn
projects show their layers; 3MF and attached print files report printer, material,
nozzle and estimated time. **Open in slicer** hands the file to the slicer on your own
machine through a small helper you install there.

![The asset page for "Gear 36T", a 68.1 KB STL: a 3D view of the gear in the theme's purple, Open in slicer and Download buttons, and a details panel listing name, kind, size, folder, path, provenance, and a licence & source section with nothing recorded.](docs/images/ui/asset-page-model-viewer.png)

### Getting things in and out

Drag and drop files or whole folders into a bounded upload queue; import from MakerWorld,
Printables and Thingiverse links (public pages only); point at a mounted directory and
copy or reference it; open a ZIP and keep only what you want; download a selection, a
folder or a project as a ZIP with an `ATTRIBUTION.txt` naming source, creator and licence.

<details>
<summary><strong>Every feature, in detail</strong></summary>

**Library and storage**

| | |
|---|---|
| **Folders are directories** | A folder *is* a directory under the storage root. Create, rename, move and delete in the UI and the filesystem follows; `DELETE` moves the subtree to trash, never unlinks blind. |
| **Scan for files you copied in** | `rsync`/`cp` files into the storage root and press **Scan library** (the same scan is **Rescan storage folder** in **Review → Missing files**); they are registered where they already sit — no import dance, no re-templating. That queue is also where files flagged *missing* are listed. |
| **Nothing disappears quietly** | A file removed behind the app's back is flagged *missing* (with a date) rather than vanishing from the library. Reference imports whose source is gone are flagged too, never deleted. |
| **Storage template** | New files land in a configurable layout (`{folder}/{filename}` by default), so a file lands directly in its folder's directory. `{model}` remains available for the upstream one-directory-per-model layout. This affects new writes only — existing files are never re-arranged except by an approved operation. |

**Organisation**

| | |
|---|---|
| **Folders, tags, notes** | Tree folders, free-form tags, per-asset notes, sorting and search. |
| **Projects** | A named collection of arbitrary assets from anywhere in the library. An asset can be in none, one or many. Project pages carry a rendered markdown description, a cover, licence/provenance and the files underneath, in the groups the engine found. |
| **Bulk operations** | Select many, then tag, move, delete or download as one request with per-item failure reporting. |
| **Library and Projects** | Two destinations, each with a grid and a list view. |

**Preview and inspection**

| | |
|---|---|
| **3D previews** | STL, OBJ, STEP/STP and 3MF render in the browser; STEP runs in a session-long worker with abort, so a heavy file cannot freeze the library. |
| **Up-axis** | Previews are normalised to Y-up: STL, 3MF and STEP/STP are read as Z-up (3MF mandates it by spec), OBJ keeps its own Y-up convention. That is a documented default, not a promise — SolidWorks/Inventor-authored STL and STEP (Y-up) and 3ds Max OBJ (Z-up) will show lying on their side. A preview persisted by an older build keeps its old orientation until it is re-rendered. |
| **Browser-rendered model previews** | Model cards render in the browser through a bounded, single-flight queue as they approach the viewport (or on demand, or never — your choice). Image thumbnails are made on the server. A browser-rendered preview is also saved back to the server as the asset's thumbnail, so a later session loads the stored thumbnail instead of rendering the model again. |
| **LightBurn** | `.lbrn`/`.lbrn2` previews with layer colours and per-layer toggles, parsed off the main thread with a size guard. |
| **Prepared-print summaries** | Printer, material, nozzle and estimated time read out of 3MF or an attached print file. |
| **Supporting files** | Attach PDFs, notes, whatever, per model — renamable, reorderable, previewable, included in ZIPs, with size and count limits. |

**Getting files in and out**

| | |
|---|---|
| **Uploads** | Drag, drop, pick files or a whole folder; a bounded queue with per-file progress, retry and cancel; bodies are streamed to the storage path (no `/tmp` double-write), default cap 4 GB. |
| **Link imports** | MakerWorld, Printables and Thingiverse: public page and public downloads only, with SSRF-hardened, IP-pinned fetching. Account-gated content is yours to supply, by design. |
| **Mounted-library import** | Point at a directory, choose copy or reference mode, and watch a run history with counts, per-file errors and interruption status. |
| **ZIP in and out** | Inspect a ZIP before importing, keep only what you want; download a selection, a folder or a project with an `ATTRIBUTION.txt` naming source, creator and licence. |
| **Open in Slicer** | A small Go bridge registers `curiarium-slicer://` and `curiarium-engrave://` handlers so the browser can hand a file to the slicer installed on your own machine. |

**Safety**

| | |
|---|---|
| **Trash** | Folder and asset deletes move bytes to `.trash`; purge is a separate, explicit action. Restore is copy-back from the trash or a snapshot, then rescan. |
| **Filesystem snapshots** | If the storage volume supports them (CephFS `.snap`, ZFS via delegated rights, BTRFS via an opt-in privileged sidecar) Curiarium takes a snapshot before destructive operations, keeps a retention window, and exposes browse/restore. Your database is *not* covered unless it lives on a snapshottable volume. |
| **Audit log** | Every destructive or administrative action is recorded in an append-only table enforced by database triggers, with request ids. |
| **Signed file URLs** | File links carry short-lived, file-scoped grants signed separately from the session token. Session tokens are never accepted in a URL, and the nginx logs never record query strings. |

**Access**

| | |
|---|---|
| **Users and roles** | Local accounts (argon2id) with `admin` / `editor` / `contributor` / `viewer`: a contributor may upload and organise the library but never destroy or rename what is in it, while deletes and renames stay editor-and-up. Enforced by a per-route permission matrix that refuses to boot if a route is unclassified. |
| **OIDC single sign-on** | Authorization Code + PKCE, `state`/`nonce` validated, identity bound to a unique `(issuer, subject)`, allow-lists that compose with AND. Claims can grant at most `editor` — **OIDC can never mint an admin**. |
| **MFA** | TOTP enrolment with recovery codes, and a policy that can require MFA for admins. |
| **Sessions** | List your sessions (device, IP, last seen), revoke any of them; revocation is immediate because the access token is bound to a live session row. Multi-tab refresh uses a grace window and treats replays as a compromise signal. |
| **Throttling and headers** | Per-username login backoff, plus HSTS/CSP/`X-Content-Type-Options`/`Referrer-Policy`/`Permissions-Policy`/frame policy from the web container, all configurable. |

</details>

## The Curator

**Finding a model again is the pain, and you cannot find what has no metadata.** A
collection has two shelves: the disk, where bytes live, and the catalogue, where meaning
lives — maker, system, licence, source. Folder names are a terrible metadata store and
nobody hand-types metadata for a hundred thousand files, so The Curator does that step:
it reads names, structure and the documents inside archives, ranks the interpretations
the evidence supports, and writes nothing until you approve a plan.

Work arrives in **Review**. Each folder or archive that looks like one download is a row;
choosing one shows exactly what creating a project from it would do. Below, the review
for "Grimhollow Forge - The Sunken Abbey" lists the project it will create from seven
files, the two checks it runs afterwards, the four groups it found, the cover it chose —
and what it will leave out.

![The Review queue's bundle list: the selected row "Grimhollow Forge - The Sunken Abbey" (7 assets, Low confidence, Ready) and, beside it, a panel headed "7 of 22 · j/k to move" showing what creating it would do — a project from 7 files, two verify checks, four groups, the chosen cover, and "Nothing is excluded". Three rows above it, "DragonLock - Crypt of Embers", and two rows below it, "Kestrel Works - Cable Clips", show empty thumbnails and "Extract first".](docs/images/ui/review-bundles-what-will-happen.png)

Makers and systems are the library's own vocabulary, and you confirm them. On **Review →
Makers & Systems** each name the Curator proposes comes with its evidence and what
confirming it would change. "V3LLM00R Forge" and "Vellmoor Forge" are folded into one
name with two spellings; "Dice Tower" is only a run of repeated file names, not a
maker — the row you reject. Nothing moves until you confirm, rename, merge, split or
reject.

![The Makers & Systems review with five suggested makers, ranked: name, evidence, impact and a Confirm button per row. The rows are Vellmoor Forge (two spellings), Kestrel Works, Grimhollow Forge, MOTH Studios and Dice Tower, whose impact reads "would change nothing".](docs/images/ui/review-vocabulary-suggestions.png)

Once you confirm a maker, **Move projects under their makers** moves each project folder
under it — one operation you review before it runs, with an undo, and the project page
keeps its group tree either way. How the evidence is ranked, what the Curator refuses to
do, and what a pass costs are described on [their own page](curiarium/docs/THE_CURATOR.md).

## The staff

Six members keep the place. Each has a job, code that does it, and exactly one thing it
will not do. The roster, with the code each one lives in, is [STAFF.md](curiarium/docs/STAFF.md).

| Member | The job | Will not |
|---|---|---|
| **The Curator** | decides what belongs together | write anything at all |
| **The Registrar** | the scan: records what is on the shelf, notices what has gone missing | purge, move or rename anything |
| **The Porter** | intake: uploads, links, mounts, drops | move anything it brings in |
| **The Archivist** | opens packages, and keeps restorable copies before anything destructive | overwrite, or unwrap over an existing twin |
| **The Conservator** | previews: renders thumbnails, repairs drift, and says so when there is nothing to show | show a broken image or an empty hole |
| **The Auditor** | the record: every action, who, when, why | change or delete an entry |

## Quick start

Images are published to GHCR on every push to `main` — nothing to build. You need Docker
with Compose, `openssl`, and GNU `sed` (on macOS write `sed -i ''`).

```bash
git clone --depth 1 https://github.com/insanemal/curiarium.git
cd curiarium/curiarium

umask 077                                      # .env holds secrets: never world-readable
[ -e .env ] || cp api/.env.example .env
sed -i '/^AUTH_SECRET=replace-with-random-secret$/d' .env    # drop the sample line only
grep -qs '^AUTH_SECRET=' .env \
  || printf 'AUTH_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env
sed -i -e 's/^AUTH_MODE=auto$/AUTH_MODE=local/' \
       -e 's/^AUTH_FIRST_RUN_SETUP=0$/AUTH_FIRST_RUN_SETUP=1/' .env
${EDITOR:-nano} .env                           # set AUTH_PASSWORD to a password you choose

docker compose -f docker-compose.deploy.yml up -d
curl -s http://localhost:5173/api/health
```

The health check answers `{"ok":true,"auth_required":true,"version":"6.41.0"}`. Open
<http://localhost:5173>: the first visit shows **Set up your administrator account**,
which creates the first administrator — the password must be 12 characters or more — and
signs you in. Then set
`AUTH_FIRST_RUN_SETUP=0` and run the `up -d` line again.

Every line is safe to re-run. The recipe only ever removes the published sample secret,
and never rotates an `AUTH_SECRET` that is already there — appending a second one would
silently invalidate every session and refresh token.

### Setting up the .env file

The recipe above starts from `curiarium/api/.env.example`, copied to `curiarium/.env`
beside the deploy manifest. Edit anything else there before the first `up`.

### Generate the secrets, do not invent them

The secrets in that file come from four places — generated, chosen, issued and pasted.
The recipe generates only `AUTH_SECRET`:

| Value | Where it comes from |
|---|---|
| `AUTH_SECRET` | **generated** by the recipe — signs session tokens; at least 32 bytes |
| `SNAPSHOT_BTRFS_SIDECAR_TOKEN` | **generated by you**, and identical in both services that share it |
| `AUTH_PASSWORD` | **chosen by you**. It is the break-glass password: it works only while no account exists, and stops working the moment the first one is created |
| `OIDC_CLIENT_SECRET` | **issued by your identity provider** — paste it, do not make one up |
| `MAKERWORLD_COOKIE`, `THINGIVERSE_COOKIE` | **pasted from the site**, optional; they only raise public rate limits |

Leave `AUTH_PASSWORD` set to something strong even after your administrator exists. The
deploy manifest fills an *empty* value with the published sample (`super-secret`), and
the API refuses to start with that — which is the right answer for a manifest with no
`.env`, and a surprising one for a line you blanked on purpose.

A working baseline:

```yaml
PUID=1000
PGID=1000
API_IMAGE=ghcr.io/insanemal/curiarium-api:edge
WEB_IMAGE=ghcr.io/insanemal/curiarium-web:edge
API_PORT=8000
WEB_PORT=5173
PUBLIC_URL=
CORS_ORIGINS=
VITE_API_URL=
VITE_ALLOWED_HOSTS=
AUTH_USERNAME=admin
AUTH_PASSWORD=replace-with-a-strong-password
AUTH_SECRET=replace-with-a-long-random-string
AUTH_MODE=local
AUTH_FIRST_RUN_SETUP=1
AUTH_ACCESS_TOKEN_TTL=900
AUTH_REFRESH_TTL_SECONDS=2592000
MAX_UPLOAD_MB=4096
IMPORT_MOUNT_PATH=/imports
IMPORT_MOUNT_EXTS=3mf,stl,obj,step,stp,3dm,lbrn2,lbrn,ctb,pwmx,pwma,lys,sl1,sl1s,scad,zip,png,jpg,jpeg,webp,gif,bmp,tif,tiff,svg
IMPORT_MOUNT_ON_STARTUP=false
```

`PUID`/`PGID` make the containers run as your user so the mounted volumes stay writable.
`PUBLIC_URL` is the only value that matters behind a reverse proxy; leave `VITE_API_URL`
empty there. The deploy manifest fixes the in-container storage and database paths
(`/app/storage`, `sqlite:////app/data/curiarium.db`), so `FILE_STORAGE` and `DB_URL` in
`.env` are not read by it. The full inventory, including OIDC and snapshot knobs, is in
[CONFIGURATION.md](curiarium/docs/architecture/CONFIGURATION.md).

**Image tags.** `edge` (tip of `main`), `sha-<short>` (pin this for reproducible
deploys), and the tags that a `v*` git tag publishes (`<major>.<minor>.<patch>`,
`<major>.<minor>`, `<major>`, and `latest`). Pin a `sha-` or release tag if you want an
upgrade to be a decision rather than a side effect. The current release is
[6.41.0](CHANGELOG.md); what changed in it, and in every release before, is in the
CHANGELOG.

Each API tag except `latest` has a `-zfs` twin (`edge-zfs`, `sha-<short>-zfs`,
`<version>-zfs`, …): the same image with the `zfs` userspace baked in, for a deployment
whose storage lives on a ZFS pool. The plain tags stay slim — the variant measured about
43 MB larger — and the `-zfs` image still needs `/dev/zfs` passed through, as
[CONFIGURATION.md](curiarium/docs/architecture/CONFIGURATION.md) describes.

**First login.** Four ways in, in priority order:

1. **First-run setup (recommended)** — the quick start above: `AUTH_MODE=local`,
   `AUTH_FIRST_RUN_SETUP=1`, a real `AUTH_PASSWORD`. The setup screen creates the first
   administrator and signs you in; turn the flag off and restart afterwards. The window
   closes itself with the first **enabled administrator**, so a forgotten flag is not a
   hole — but while it is open *anyone who can reach the API* can create that
   administrator, so do it on a trusted network and finish in the same session. This is
   ADR [0009](curiarium/docs/adr/0009-first-run-administrator-setup.md).
2. **Local users** — create them in Settings → Users, which is also where an admin
   changes a role, disables an account or resets a password (that account's other
   sessions are signed out). Scripted deployments can use `POST /users` instead.
3. **OIDC** — set `OIDC_ENABLED` and friends; see [CONFIGURATION.md](curiarium/docs/architecture/CONFIGURATION.md).
   SSO can never mint the first administrator, so this is not a bootstrap path.
4. **Break-glass** — `AUTH_USERNAME` / `AUTH_PASSWORD` from the environment work **only
   while both are genuinely set and the users table is empty**. Create the first account
   *of any role* and they stop working; that is deliberate. The two thresholds differ:
   break-glass dies with the first account of any role, while the first-run window closes
   with the first *enabled administrator*.

The API refuses to start with the published sample credentials (`super-secret` /
`changeme-secret`) unless you explicitly set `AUTH_ALLOW_INSECURE_DEFAULTS=1`.

**Where your data lives**

| Volume | Mounted at | Contents |
|---|---|---|
| `curiarium_storage` | `/app/storage` | managed model files, thumbnails, supporting files, `.trash`, `.incoming` staging |
| `curiarium_db` | `/app/data` | `curiarium.db` (SQLite) |

Both are named volumes in the deploy manifest; to keep them somewhere specific, replace
them with bind mounts there. Putting the **database on a network filesystem is not
supported** — SQLite wants a local disk, and the container relies on WAL.

## Why you can leave it running

- **Local-first.** Files, database and previews live on your disks. Remote fetches are
  the link imports you start — plus the token exchange with your identity provider if you
  turn SSO on. The import client validates every redirect hop before following it, pins
  the address it validated, and refuses private and non-routable addresses.
- **Single-tenant.** One library, a few people, no publishing surface and no per-user
  silos — it is a shared household shelf, and says so.
- **Destruction is staged.** Deletes move bytes to `.trash`; a purge is a separate,
  explicit admin action behind a snapshot guard. On CephFS, ZFS or (opt-in) BTRFS,
  Curiarium snapshots before destructive operations and lets you browse and restore.
- **Changes are planned, then approved.** Creating projects, splitting a download and
  moving projects under their makers are operations: a plan you read, one action that
  runs it, and an undo.
- **Everything is written down.** An append-only audit table, enforced by two database
  triggers that refuse every `UPDATE` and `DELETE`, with request ids; a boot guard refuses
  to start when a mutating route is neither audited nor explicitly exempt.
- **Every route is classified.** Four roles — `admin`, `editor`, `contributor`, `viewer` —
  and a per-route permission matrix that refuses to boot when a route is unclassified.
- **Identity done properly.** Local accounts with argon2id; OIDC with PKCE that can grant
  at most `editor` and **never mints an admin**; TOTP MFA with recovery codes; sessions
  you can list and revoke immediately; short-lived, file-scoped signed URLs.

Who may do what is [PERMISSIONS.md](docs/PERMISSIONS.md); what is recorded is
[AUDIT.md](docs/AUDIT.md).

## Configuration

Everything lives in `.env`; the full inventory with owners and defaults is in
[CONFIGURATION.md](curiarium/docs/architecture/CONFIGURATION.md). The knobs people
actually touch:

| Variable | Default | Meaning |
|---|---|---|
| `PUBLIC_URL` | — | Public origin, e.g. `https://vault.example.com`. The web container derives `<PUBLIC_URL>/api` from it. |
| `CORS_ORIGINS` | — | Comma-separated extra origins for direct/LAN access. |
| `AUTH_USERNAME` / `AUTH_PASSWORD` | — | Break-glass admin, only while no user exists. |
| `AUTH_MODE` | `auto` | Which login paths exist: `auto` (legacy — on iff the env pair is set), `local`, `both`, `oidc` (SSO required, no local passwords), `off`. |
| `AUTH_FIRST_RUN_SETUP` | off | Opens the first-run setup window until the first enabled administrator exists. |
| `AUTH_ACCESS_TOKEN_TTL` | `900` | Access-token lifetime (seconds). Refresh tokens live `AUTH_REFRESH_TTL_SECONDS` (30 days) and are revocable. |
| `MAX_UPLOAD_MB` | `4096` | Direct upload cap. Your reverse proxy needs a matching body limit. |
| `IMPORT_MAX_MB` / `IMPORT_ZIP_MAX_MB` | `512` / `2048` | Remote import size and cumulative ZIP budget. |
| `ASSET_FILE_MAX_MB` / `_TOTAL_MAX_MB` / `_MAX_COUNT` | see example | Supporting-file limits. |
| `SNAPSHOT_*` | off | Snapshot policy per destructive operation, retention and the optional daily schedule. |
| `CURATOR_*` | see inventory | The Curator's pass budget and placement tunables. |

## Behind a reverse proxy

One hostname is enough. Send **all paths** to the web container (port 5173); it serves
the UI and proxies `/api/*` to the API container over the compose network. Set
`PUBLIC_URL` to the public origin and leave `VITE_API_URL` empty. TLS terminates at your
proxy. Details, including the header and body-size requirements, are in
[REVERSE_PROXY.md](curiarium/docs/architecture/REVERSE_PROXY.md).

## Backup, restore, upgrade

Snapshots cover *files*. The database needs its own copy, and an upgrade is only safe
with both. The procedure — snapshot, stop, back up DB + storage, upgrade, verify, roll
back — is in [ARCHITECTURE_RUNBOOK.md](curiarium/docs/ARCHITECTURE_RUNBOOK.md). Short
version: back up `curiarium.db` and the storage volume together, and never upgrade one
without the other.

## Architecture

```
browser ──► web container (nginx :5173) ──/api/*──► api container (FastAPI :8000)
                     │                                       │
                 static bundle                        SQLite (local disk)
                                                      storage root (files, trash,
                                                      thumbs, supporting files)
```

* `curiarium/api` — FastAPI, 19 routers, SQLModel, versioned migrations (currently
  **24**), per-route permission matrix, append-only audit, snapshot providers, import
  resolvers, and the Curator's engine.
* `curiarium/web` — React 18 + Vite + Tailwind + three.js: a virtualised grid, a
  single-flight preview queue, an upload queue, project pages and the review queues.
* `curiarium/slicer-bridge` — Go protocol handler for slicer handoff (per-machine install).
* `curiarium/scripts` — verification scripts: container smoke, wave planner, version guard.

The design decisions live as ADRs in [`curiarium/docs/adr/`](curiarium/docs/adr/); the
operational detail is in the [architecture runbook](curiarium/docs/ARCHITECTURE_RUNBOOK.md).

## Development

```bash
make verify-fast   # a few minutes: ruff + API tests, eslint + tsc + vitest, go test
make verify        # full gate: images, container smoke, compose validation
```

`make verify-fast` needs a repo-local `.venv` (see
[DEVELOPMENT.md](curiarium/docs/DEVELOPMENT.md)) and `npm ci` once. `make verify` is the
gate that certifies a batch; it must pass before anything is pushed as done.

Start with [AGENTS.md](AGENTS.md) if you are an AI agent or a new contributor — it maps
the repo, the gates and the guardrails in one read. The ticket loop this project is built
with is described in [docs/TICKET_WORKFLOW.md](docs/TICKET_WORKFLOW.md).

## Project status — honestly

Working and tested (`make verify-fast` runs the API and web suites and is the gate that
certifies them, so no counts are repeated here where they would rot):
folders-as-directories, scanning, trash, projects, the Curator's review queues,
snapshots (CephFS/ZFS providers, BTRFS via sidecar), users/roles, OIDC, MFA, sessions,
signed grants, audit, imports, previews, uploads, ZIP in/out, slicer handoff.

Known gaps, so nobody is surprised:

* **A full end-to-end pass on a real CephFS mount has not been run.** The gated snapshot
  test (`SNAPSHOT_INTEGRATION=1`) has been run there and passed, and several operation
  workflows have run end-to-end on a Ceph-backed test library — but not the whole chain:
  scan → Curator → snapshot → restore → place → undo. That run is ticketed.
* **No OIDC claim can grant admin, and SSO cannot create the first administrator** —
  admins are created or promoted locally, and a claim never rewrites a stored role, so an
  SSO account promoted to admin stays admin on later sign-ins.
* **No per-user ownership** of assets; it is a shared household library.
* **Slicer bridge binaries are not published** as releases; build from source with Go.
* **The Makers & Systems queue has no "suggest" button yet.** New suggestions come from
  `POST /curator/vocabulary/suggest`.
* Dependency majors (Tailwind 4, React 19) are deliberately deferred.

## Documentation map

Where each document root lives, grouped by what it is for. Paths are relative to this
file.

**Product documentation**

- [CHANGELOG.md](CHANGELOG.md) — what each release changed, with the upgrade notes, so a
  deployment that skipped a version can see what it is getting before it pulls.
- [docs/THUMBNAILS.md](docs/THUMBNAILS.md) — how a generated model preview is stored and
  served: PNG so the alpha survives, one read route for both suffixes, and the sweeps
  that keep the files and their `thumb_version` in step.
- [curiarium/docs/README.md](curiarium/docs/README.md) — the documentation index: what is
  authoritative, what is historical, and what to read when.
- [curiarium/docs/ARCHITECTURE_RUNBOOK.md](curiarium/docs/ARCHITECTURE_RUNBOOK.md) — how the
  system fits together, its failure modes, and backup, restore and upgrade procedures.
- [curiarium/docs/architecture/CONFIGURATION.md](curiarium/docs/architecture/CONFIGURATION.md)
  — every environment variable: default, owner and effect.
- [curiarium/docs/architecture/REVERSE_PROXY.md](curiarium/docs/architecture/REVERSE_PROXY.md)
  — one public hostname in front, plus the header and body-size requirements.
- [curiarium/docs/DEVELOPMENT.md](curiarium/docs/DEVELOPMENT.md) — local toolchains, the
  verification gates and the migration rules.
- [curiarium/docs/THE_CURATOR.md](curiarium/docs/THE_CURATOR.md) — the feature page: the two
  shelves, the structure we aim for, the evidence it ranks, and what it refuses to do.
- [curiarium/docs/STAFF.md](curiarium/docs/STAFF.md) — the roster: six staff members, each
  mapped to the code that already does the job, with the one thing it will not do.
- [curiarium/docs/adr/](curiarium/docs/adr/) — architecture decision records, one file per
  decision, with the reasoning behind it.
- [curiarium/docs/guides/truenas.md](curiarium/docs/guides/truenas.md) — installing on
  TrueNAS as a Docker Compose custom app: datasets, permissions, `.env`, ZFS snapshots.
- [curiarium/docs/guides/cosmos.md](curiarium/docs/guides/cosmos.md) — installing on
  Cosmos Cloud: the template, the env placeholders, a route to `web:5173`, the OIDC client
  and the claims caveat.

**Repository and process**

- [AGENTS.md](AGENTS.md) — orientation for an agent or new contributor picking the
  repository up cold.
- [CONTRIBUTING.md](CONTRIBUTING.md) — how to contribute to this fork: the divergence
  rule, the boot guards and the review path.
- [docs/TICKET_WORKFLOW.md](docs/TICKET_WORKFLOW.md) — how a ticket is planned, verified
  and landed, one commit per ticket.
- [docs/PERMISSIONS.md](docs/PERMISSIONS.md) — the four roles and the per-route permission
  matrix the API enforces.
- [docs/AUDIT.md](docs/AUDIT.md) — the append-only audit table: what is recorded, where it
  is emitted, and how coverage is guarded.
- [docs/images/README.md](docs/images/README.md) — the screenshots and diagrams the
  documentation embeds, organised by topic.

**Operations and components**

- [curiarium/docker-compose.deploy.yml](curiarium/docker-compose.deploy.yml) — the canonical
  production manifest, running the published images.
- [curiarium/deploy/README.md](curiarium/deploy/README.md) — the deployment-artefact
  contract and the target index: placeholder-only templates, one per platform, each paired
  with a walkthrough.
- [curiarium/docker-deploy.yml](curiarium/docker-deploy.yml) — compatibility alias for
  deployments that still use the historical filename.
- [curiarium/api/.env.example](curiarium/api/.env.example) — the environment file to copy
  and edit before the first start.
- [curiarium/slicer-bridge/README.md](curiarium/slicer-bridge/README.md) — the Go helper
  behind **Open in Slicer**: protocol handlers for Windows and Linux clients.
- [curiarium/snapshot-sidecar/README.md](curiarium/snapshot-sidecar/README.md) — the opt-in
  BTRFS snapshot sidecar, and why you probably do not need it.

**History and archive**

- [curiarium/docs/archive/](curiarium/docs/archive/) — superseded strategy, roadmap and
  security documents, kept for provenance.
- [curiarium/docs/archive/evidence/gate-0/BASELINE.md](curiarium/docs/archive/evidence/gate-0/BASELINE.md)
  — the Gate 0 baseline record; historical, not a description of the current system.
- [curiarium/docs/archive/evidence/gate-0/RESULTS.md](curiarium/docs/archive/evidence/gate-0/RESULTS.md)
  — the Gate 0 evidence review, likewise kept for provenance.

## Guides

Step-by-step walkthroughs for specific platforms. More guides live in
[curiarium/docs/guides/](curiarium/docs/guides/).

- [Installing on TrueNAS](curiarium/docs/guides/truenas.md) — Docker Compose custom app:
  datasets, permissions, `.env`, first-run setup and ZFS snapshots.
- [Installing on Cosmos Cloud](curiarium/docs/guides/cosmos.md) — the Cosmos application
  template, its env placeholders, a route to `web:5173`, the OIDC client and the claims
  caveat. The TrueNAS guide above is the sibling example.

## Licence and attribution

MIT. Curiarium is a fork of [MakersVault](https://github.com/GhostLabs-ent/MakersVault)
by VincentCinque and GhostLabs-ent; their copyright notice is retained in
[LICENSE](LICENSE) and the fork relationship, rework summary and trademark position are
recorded in [NOTICE](NOTICE). Upstream work is ported by hand, one change at a time —
the two trees diverged deliberately and are not merged.
