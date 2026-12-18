# Roles and permissions (Mf-2nbc)

Curiarium enforces four roles server-side, on every route. The web client is
not part of the security boundary: anything it hides (or forgets to hide) is
still refused by the API.

## Roles

| Role          | Intended for                          | Usable level                    |
|---------------|---------------------------------------|---------------------------------|
| `admin`       | the operator of the deployment        | `admin` (everything)            |
| `editor`      | someone who manages the library       | `write` (rename/move/delete)    |
| `contributor` | family members who add to and organise the library but must never destroy it | `contribute` (upload/edit, no destroy) |
| `viewer`      | read-only access (default for new accounts; the SSO default is `OIDC_DEFAULT_ROLE`) | `read`                    |

Levels are ranked: `public` (0) < `read` (1) < `contribute` (2) < `write` (3) <
`admin` (4). A principal may use every level at or below its own. A role that is
unknown or blank ranks as `public`, i.e. it is denied even reads - fail closed.

| Capability                                           | admin | editor | contributor | viewer |
|------------------------------------------------------|:-----:|:------:|:-----------:|:------:|
| Browse assets, folders, tags, trash                  |  yes  |  yes   |     yes     |  yes   |
| Browse projects and their member assets              |  yes  |  yes   |     yes     |  yes   |
| Download files, thumbnails, prepared prints          |  yes  |  yes   |     yes     |  yes   |
| Download a zip of a selection/folder/tag             |  yes  |  yes   |     yes     |  yes   |
| Poll library scan status                             |  yes  |  yes   |     yes     |  yes   |
| View and browse snapshots                            |  yes  |  yes   |     yes     |  yes   |
| List and revoke own sessions (devices)               |  yes  |  yes   |     yes     |  yes   |
| Upload, and import from a URL, a zip or a project    |  yes  |  yes   |     yes     |   no   |
| Tag / notes / creator / collection edits             |  yes  |  yes   |     yes     |   no   |
| Add a supporting file, generate a thumbnail          |  yes  |  yes   |     yes     |   no   |
| Rename or reorder supporting files (display only)    |  yes  |  yes   |     yes     |   no   |
| Create folders                                       |  yes  |  yes   |     yes     |   no   |
| Create a project (a folder's files, or a confirmed detection row - both through the `create-project` plan), edit its details, add/remove members |  yes  |  yes   |     yes     |   no   |
| Read the operations queue                            |  yes  |  yes   |     yes     |  yes   |
| Plan an operation (a review; writes nothing)         |  yes  |  yes   |     yes     |   no   |
| Submit or cancel a planned operation                 |  yes  |  yes   |     yes     |   no   |
| Undo a finished operation                            |  yes  |  yes   |     yes     |   no   |
| Rename an asset on disk                             |  yes  |  yes   |     no      |   no   |
| Move an asset between folders                        |  yes  |  yes   |     no      |   no   |
| Rename or move a folder (it carries its tags)        |  yes  |  yes   |     no      |   no   |
| Delete assets, folders (to the trash), supporting files or prepared prints |  yes  |  yes   |     no      |   no   |
| Bulk move or bulk delete of assets                   |  yes  |  yes   |     no      |   no   |
| Start a library scan                                 |  yes  |  yes   |     yes     |   no   |
| Take or restore a snapshot                           |  yes  |  yes   |     no      |   no   |
| Manage retention, delete a snapshot, read scheduler status |  yes  |   no   |     no      |   no   |
| Change storage / mount-import settings               |  yes  |   no   |     no      |   no   |
| List and revoke any user's sessions                  |  yes  |   no   |     no      |   no   |
| Create, re-role, disable or retire accounts          |  yes  |   no   |     no      |   no   |
| Read the audit log                                   |  yes  |   no   |     no      |   no   |
| Purge the trash                                      |  yes  |   no   |     no      |   no   |

The rows are split so that no single row spans the contribute/write line: one
row that conflated an upload with a rename would make the `contributor` column
unreadable, which is the whole point of the column. Everything reversible that
adds to or organises the library is `contribute`; anything that destroys or
renames a file on disk is `write`. An operation follows the owner's rubric
(Mf-215n): a workflow is `contribute` unless it can REMOVE data, and the handler
refuses data-removing workflows to contributors - so submitting, cancelling and
undoing are only as strict as the workflow they act on.

The Settings snapshot card is **admin-only in the UI** -- the storage section that
mounts it is shown to admins -- while `POST /snapshots` and
`POST /snapshots/{name}/restore` are editor-level in the matrix above. So an
editor holds capability the UI never offers: the matrix, not the UI, is the
authorization contract. Deleting a snapshot, reading or changing the retention
policy and reading the scheduler status are admin on both sides.

## How enforcement works

`curiarium/api/permissions.py` is the only mechanism. Each guarded route names
its level in the signature:

```python
@app.get("/assets", response_model=List[AssetOut])
def list_assets(..., _: Optional[AuthContext] = Depends(require_read)):
```

`require_read` / `require_contribute` / `require_write` / `require_admin` wrap
`auth.require_auth` and then call `permissions.authorize(request, context, level)`,
which raises 403
when the principal's role does not reach the level. `require_auth` reads the
`Authorization: Bearer` header and nothing else: `?token=` was retired with the
file grants, so a session token in the query string is a 401 on every route,
the four file routes included. Two tests pin that in `curiarium/api`:
`tests/test_auth_users.py::test_query_token_no_longer_authorizes` and
`tests/test_file_grants.py::test_a_session_token_in_the_query_is_retired_on_every_file_route`.
The declaration *is* the enforcement: there is no second place to look for a
permission check.

`require_file_read` is the one route-level exception
(`api/permissions.py`, `require_permission(READ, require_auth_or_file_grant)`).
It declares the same READ level and adopts a second authenticator,
`auth.require_auth_or_file_grant`, and it is attached only to the four
file-serving routes - `GET /file/{asset_id}/{name}`,
`GET /asset/{asset_id}/files/{file_id}`, `GET /thumb/{asset_id}.{ext}` and
`GET /asset/{asset_id}/prepared-print`. The level is unchanged, so a grant is
read-only through the ordinary rank ladder; the scope is what keeps it away
from every list, write and admin route, because those carry plain
`require_read` / `require_contribute` / `require_write` / `require_admin` and
never consult `?sig=`.

Because a per-route dependency is easy to forget, `ROUTE_PERMISSIONS` in the same
module records the audited matrix, and `assert_routes_classified(routes)` proves
the two agree. `routes` is the route list enumerated from the routers we own,
`permissions.router_routes(*main.API_ROUTERS)` - not `app.routes`, which under
current fastapi is a lazy tree that hides the included routes and would check
nothing. `main.API_ROUTERS` drives both that enumeration and the `include_router`
loop, so a served router cannot go unchecked. The check runs in `main.lifespan`
**before** migrations and before the server accepts connections, so a route that
ships without a level - or with a level the matrix does not expect - fails the
boot instead of failing open. The matrix tests cross-check the enumeration
against fastapi's own walk of `app.routes` and assert the route count equals the
matrix key count, so a partial or empty enumeration fails there instead of
passing vacuously; the permission sweeps (`tests/test_permissions_matrix.py`)
are parametrised from `ROUTE_PERMISSIONS`, so the table that documents the rules
is the table the tests enforce.

The startup check reports all drift at once:

* a route that declares a level must match the matrix for that `(method, path)`;
* a route that declares no level must be `public` in the matrix;
* a route must never declare two levels;
* every route must be in the matrix, and every matrix key must be a real route
  (no stale entries).

403 details are per level and say what was needed, not what exists:
`read` -> "Authentication required", `contribute` -> "Contributor, editor or
administrator access required", `write` -> "Editor or administrator access
required", `admin` -> "Administrator access required".

**Authorization is not auditing (Mf-s3z0).** `permissions.authorize()` decides;
it does not emit audit events. It runs before the mutation, has no target, and
cannot see what changed or whether the request succeeded, so it cannot record an
event that is true. Audit rows are written at the action site instead, in the
same transaction as the mutation, and `audit.assert_audit_coverage()` in
`main.lifespan` (right after `assert_routes_classified`) refuses to boot when a
mutating route is neither audited nor exempt with a reason. See
[`AUDIT.md`](AUDIT.md).

### File grants (`?sig=`)

A URL credential still exists because a browser surface cannot carry a header:
an `<img>` preview, an `<a download>` and the `curiarium-slicer://` OS
handoff are navigations, not fetches, and none of them can set `Authorization`.
What travels in the query now is not a session token but a **grant**:

* signed with a domain-separated subkey (`auth.file_grant_key()`): HMAC-SHA256
  over `AUTH_SECRET` with the info string `curiarium/file-grant/v1`, so a grant
  never verifies as a session token and a session token never verifies as a
  grant;
* one path (`p`), read-only (`scope="file:read"`, `typ="file-grant"`,
  `aud="curiarium:file-grant"`), 60 seconds (`FILE_GRANT_TTL_SECONDS`), with
  the verifier independently refusing any grant whose `exp - iat` exceeds 300
  (`FILE_GRANT_MAX_TTL_SECONDS`);
* bound to a live session (`sid`), so signing out invalidates every outstanding
  grant;
* minted by `POST /file-grants`, which is itself READ - a viewer may mint one,
  and the grants it produces reach nothing but the four file routes.

**The session JWT is no longer accepted in a URL at all.** `require_auth` is
header-only, and the grant verifier matches `request.url.path` against the `p`
claim and allows only `sig`, `v` and `inline` alongside it, so a grant cannot be
replayed on another path or with another route's parameters.

The mint is an allow-list, not a signing oracle. Exactly four templates are
grantable (`api/routers/asset_files.py`, `_FILE_GRANT_TEMPLATES`), each is
existence-checked against the database before it is signed, and anything else -
a path outside the four, an empty batch, more than 50 paths, an unknown query
key, `inline` on a route that does not take it - is a 400; an unknown asset or
file is a 404.

`inline` is taken by the **asset-file** (`GET /file/{asset_id}/{name}`) and
**supporting-file** (`GET /asset/{asset_id}/files/{file_id}`) templates and
refused on `thumb` and `prepared-print`; its value must be exactly `1`, so
`inline=yes` is a 400 whichever route names it (Mf-wtk1). The flag selects a
*rendering*, never a permission: the claim is already bound to that exact path,
and the disposition stays server-decided, so a caller gains no reach it did not
have with a plain grant. The two routes read one media-type table with two
policies over it (`api/asset_file_service.py`: `preview_media_type` for the
supporting-file reader that fetches into a `<pre>`, `browser_media_type` for the
`/file/` frame). Markup - `text/html`, `application/xhtml+xml`, `image/svg+xml` -
is never `inline` on `/file/`, because a browser rendering it from the API's own
origin is same-origin stored XSS; `inline=1` on one of those answers 200 with
`Content-Disposition: attachment` and the declared type, not an error, since a
frame cannot recover from an error document. `POST /file-grants` is in `ROUTE_PERMISSIONS` as READ and in
`audit.EXEMPT_ROUTES` with the reason "mints a short-lived read-only file grant;
mutates nothing". It also answers 200 when `AUTH_ENABLED` is false, minting with
`sid=None`, unlike the token endpoints that 503.

Log posture: `web/nginx.conf` declares `log_format curiarium` and binds it with
`access_log`; the format rebuilds the request line from `$request_method`,
`$uri` and `$server_protocol` (never `$request`), so the query never reaches the
access log, and adds the query-free `$upstream_addr`/`$upstream_status`. The same
file sets `error_log /dev/null` because nginx has no error-log format and embeds
the whole request line - query included - in upstream-failure and
malformed-request messages; request-time error text is deliberately traded for
that guarantee. `api/Dockerfile` runs uvicorn with `--no-access-log`, and
`scripts/container-smoke.sh` sends `/api/health?token=<canary>&sig=<canary>`
through the live proxy, then stops the API and sends the same query shape again,
failing if the canary, `?token=` or `?sig=` appears in any container log. The
design, its residual risks and its rollback are in
[ADR 0005](../curiarium/docs/adr/0005-file-grant-urls.md).

### OIDC / external identity (Mf-4c24)

SSO is a second front door, not a replacement for the first: with
`OIDC_ENABLED=false` (the default) the four routes below answer 503 and local
password login, the break-glass environment admin, the login throttle and the
file-grant path are exactly as they were. With it on, the provider says *who you
are* and the local `users` row still says *what you may do* — no claim ever
becomes a permission:

* **Identity binds only on `(issuer, subject)`.** The new `oidc_identities`
  table (migration 10) has a unique constraint on that pair and `api/oidc.py`
  resolves an SSO login by it and nothing else. A `preferred_username` or an
  `email` claim is display material: neither is looked up, so neither can be used
  to take over an existing local account.
* **A new SSO user gets the configured default role** (`OIDC_DEFAULT_ROLE`,
  default `viewer`) with `password_hash = NULL`, so the account cannot be
  replayed against `POST /login`. The accepted set is every role in
  `accounts.ROLES` except `admin`, derived at call time rather than listed
  twice, and `admin` is refused at boot.
* **`editor` is the highest a group match can grant, and it comes only from
  `OIDC_EDITOR_GROUPS`** — a group match on the claim named by
  `OIDC_GROUPS_CLAIM`. It beats a lower `OIDC_DEFAULT_ROLE` at provisioning time.
* **A claim cannot mint a `contributor` per principal.** The role a non-matching
  principal is provisioned with is **operator configuration**, not an IdP
  decision: it is `OIDC_DEFAULT_ROLE` (`viewer` unless the deployment says
  otherwise), read once when the account is created. Only an `editor` group match
  is honoured, so no claim can choose `contributor` for one person and not for
  another. A stored role is never rewritten on re-login, so a role set locally
  survives every later sign-in, and a later `PATCH /users/{user_id}` overrides
  whatever the default provisioned. A third *claim* tier (an
  `OIDC_CONTRIBUTOR_GROUPS`) would hand an authorization decision to the IdP,
  which is exactly why there is none.
* **`admin` is unreachable from claims.** `OIDC_ADMIN_GROUPS` is refused at boot
  if it is non-empty, `OIDC_DEFAULT_ROLE=admin` is refused the same way, and an
  existing account's `users.role` is **never** rewritten by a claim on re-login.
  Promotion is `PATCH /users/{user_id}` by an admin, with the last-admin
  invariant and a `user.role_change` audit row.
* **The two allow-lists compose with AND.** When `OIDC_ALLOWED_GROUPS` and
  `OIDC_ALLOWED_DOMAINS` are both set a principal must satisfy both; a security
  control composes restrictively, and OR would fail open. A boot with neither set
  is refused.
* **Provisioning needs an enabled admin first.** `POST /auth/oidc/exchange`
  refuses to create the first SSO account unless an enabled `admin` already
  exists (`sso_error=no_admin_bootstrap`), because a provisioned account of any
  default role empties the users table's break-glass path while leaving zero
  admins.
* **The handoff code is a URL fragment, single-use, and lives 120 seconds.**
  The callback redirects with `#sso_code=`, never `?sso_code=`, so the code never
  reaches browser history, `Referer`, the access log or the proxy; the exchange
  pops it before looking it up, so it cannot be redeemed twice.

The flow, the claim policy, the threat model and the in-process-store limitation
are in
[ADR 0006](../curiarium/docs/adr/0006-oidc-sso-flow-and-role-policy.md).

## The route matrix

Paths are FastAPI templates exactly as declared. 114 routes: 11 public, 43 read,
28 contribute, 12 write, 20 admin.

The collection/instance templates are deliberately asymmetric: the collection is
`/projects` while one project is `/project/{project_id}`, exactly like `/folders`
vs `/folder/{folder_id}`. Match on the template, not on the noun.

### public (no authentication)

| Method | Path       | Why |
|--------|------------|-----|
| GET    | `/health`  | liveness; reports `auth_required` |
| POST   | `/login`   | issues tokens (503 when auth is disabled) |
| POST   | `/refresh` | rotates tokens (503 when auth is disabled) |
| POST   | `/logout`  | revokes by refresh token (503 when auth is disabled) |
| GET    | `/auth/oidc/status` | reports whether SSO is enabled (503 when auth is disabled) |
| GET    | `/auth/oidc/start` | begins the Authorization Code + PKCE flow (503 when auth is disabled) |
| GET    | `/auth/oidc/callback` | IdP redirect target; parks a single-use handoff code (503 when auth is disabled) |
| POST   | `/auth/oidc/exchange` | the only mutation: provisions/links, opens a session, writes the audit row (503 when auth is disabled) |
| POST   | `/mfa/verify` | trades the five-minute challenge `/login` minted for the real token pair; it runs before a session exists, so it cannot carry a bearer token (503 when auth is disabled) |
| GET    | `/auth/first-run/setup` | reports whether the first-run setup window is open and the password policy it enforces; 404 unless `AUTH_FIRST_RUN_SETUP` is on and no enabled administrator exists |
| POST   | `/auth/first-run/setup` | creates the first administrator and signs them in; the window closes with that row, and both routes answer the same 404 when it is shut |

### read (any authenticated role, viewers included)

| Method | Path                                   | Why |
|--------|----------------------------------------|-----|
| GET    | `/me`                                  | own profile |
| GET    | `/me/sessions`                         | own active sessions; ownership scoping is a data constraint |
| DELETE | `/me/sessions/{session_id}`            | revoke one of your own sessions; a foreign id is a 404, never a 403 |
| GET    | `/mfa`                                 | own two-factor status (enrolled, recovery codes left, policy, `can_enrol`) |
| POST   | `/mfa/enrol`                           | mints a candidate TOTP secret; persists nothing, sudo-gated by the body password |
| POST   | `/mfa/confirm`                         | stores the seed the caller proved they can use and returns ten recovery codes once |
| POST   | `/mfa/step-up`                         | proves a code for the *current* session; the one route an admin who did not come through `/login` needs |
| DELETE | `/mfa`                                 | disables two-factor for the caller; refused while the admin policy depends on it |
| POST   | `/mfa/recovery-codes`                  | replaces the caller's ten recovery codes; the plaintext is returned once |
| GET    | `/file/{asset_id}/{name}`               | download |
| GET    | `/asset/{asset_id}/files`               | list supporting files |
| GET    | `/asset/{asset_id}/files/{file_id}`     | download a supporting file |
| GET    | `/asset/{asset_id}/files/limits`        | supporting-file count/total against the caps; no secrets |
| GET    | `/asset/{asset_id}/prepared-print`      | download a prepared print |
| GET    | `/thumb/{asset_id}.{ext}`               | thumbnail |
| POST   | `/file-grants`                          | mints a short-lived read-only signed file grant; nothing mutates |
| GET    | `/assets`                               | list assets; `missing=true` scopes the listing to the rows a scan flagged (`missing_since IS NOT NULL`), the filter behind REVIEW → Missing files |
| GET    | `/asset/{asset_id}`                     | one asset by id: the deep link behind the client's `/asset/<id>` page; `GET /assets`' `q` never matches an id, so no listing filter can answer it |
| GET    | `/assets/delete-preview`                | pure SELECT that counts a bulk delete, and reports whether a pre-delete snapshot will be taken |
| GET    | `/assets/counts`                        | pure SELECT: the whole library, the library-root and the flagged-missing counts the sidebar labels show |
| GET    | `/tags`                                 | list tags; the same `missing=true` scopes the facet to the queue's own set, so a chip cannot count a different set than the grid beside it |
| GET    | `/creators`                             | list the distinct creator facet; the same `missing=true` scopes it to the queue's own set, so a chip cannot count a different set than the grid beside it |
| GET    | `/systems`                              | serves the systems THIS library confirmed, for the edit dialog's suggestions; rows read, nothing written. A fresh install serves an empty vocabulary, which is the truth (Mf-im8f) |
| POST   | `/download/zip`                         | POST-for-download: it builds a temp zip and streams it, nothing is stored |
| GET    | `/folders`                              | list folders |
| GET    | `/folder/{folder_id}/delete-preview`    | pure SELECT that counts what a delete would remove |
| GET    | `/folder/{folder_id}/download`          | download a folder as a zip |
| GET    | `/projects`                             | list projects with their member counts |
| GET    | `/projects/placement`                   | REVIEW → Projects to move: the rows placement would move (and the rows an unconfirmed maker blocks), read from cached answers; rows read, nothing written, no folder walked |
| GET    | `/projects/adoptions`                   | REVIEW → Files not in their project: each project's adopt census, the same count the adopt plan answers as `review.members`; four SELECTs, nothing probed on disk |
| GET    | `/project/{project_id}/assets`          | list one project's member assets |
| GET    | `/project/{project_id}/bundle-drift`    | asks whether a bundle project's folder has grown; one prefix SELECT over registered rows, writes nothing |
| GET    | `/trash`                                | list the trash |
| GET    | `/storage/capabilities`                 | read-only filesystem capability report; creates nothing |
| GET    | `/curator/status`                       | the running engine triple, the pass budgets, and the last pass's cost and coverage; a pure local read |
| GET    | `/curator/vocabulary`                   | this library's maker and system rows plus the queue's counts; rows read, nothing written |
| GET    | `/curator/vocabulary/impact`            | what confirming a candidate would change, computed from cached facts only: no document is read and no archive opened |
| GET    | `/curator/vocabulary/proposals`         | pairs of suggested names that look like the same name, with both spellings, both witness counts and what a merge would move; rows and one settings list read, nothing written |
| GET    | `/bundles/detect`                       | the detection report, served from the Curator cache; writes nothing, resolves nothing, heals nothing: which directories are vendor bundles and what a create would make of each; writes nothing, resolves nothing, heals nothing |
| GET    | `/snapshots`                           | lists the snapshots this volume has; reads the provider view, creates nothing |
| GET    | `/snapshots/{name}/browse`             | browses one snapshot read-only; creates nothing |
| GET    | `/operations`                          | the queue, newest first, with each operation's steps, status and undo state; the server-side filters are `state`, `workflow`, `target`, `submitted_by` and `acknowledged` (`false`, `true` or `both`, absent meaning `both`; an empty value is dropped before the vocabulary check), plus a `limit`/`offset` page, so "the running operation for THIS archive" is one query rather than a client scan. An acknowledged failure stays in the queue marked with when and by whom it was acknowledged. A viewer may read what is running |
| GET    | `/operations/{operation_id}`           | one operation and its step ledger |

### contribute (contributor, editor or admin)

Everything here adds to or organises the library and is reversible from the
library's point of view: it creates rows, writes metadata, or uploads new bytes.
Nothing in this table deletes or renames anything already on disk - that is the
`write` table below - which is exactly the line the `contributor` role is built
on. An operation's three workflow mutations - submit, cancel and undo - are here
because their level is the workflow's (see "Operations"), and the handler
refuses a workflow that can REMOVE data; an operation row is not library content.
The three acknowledgement routes are here for a shorter reason: they remove
nothing and touch only the ledger row, so the declared CONTRIBUTE is the whole
gate and no workflow level is consulted.

| Method | Path                                        | Why |
|--------|---------------------------------------------|-----|
| POST   | `/upload`                                   | creates an asset: new bytes in, nothing existing touched |
| POST   | `/import/inspect`                           | no mutation, but an outbound-fetch oracle (URL in, remote response out). Contribute rather than read because the client's link-import flow calls it immediately before it plans `import-link`: whoever may start an import needs it, and nobody below contributor starts one |
| POST   | `/import/zip/entries`                       | same: outbound fetch, no mutation, and the zip-import dialog calls it to list entries before it plans `import-zip` |
| POST   | `/asset/{asset_id}/files`                   | uploads a supporting file next to an asset; removes nothing |
| PATCH  | `/asset/{asset_id}/files/{file_id}`         | renames a supporting file (display only; the bytes never move) |
| PUT    | `/asset/{asset_id}/files/order`             | rewrites the supporting-file display order (display only; the bytes never move) |
| POST   | `/asset/{asset_id}/thumbnail-generated`     | writes a thumbnail |
| POST   | `/assets/batch/tags`                        | bulk tag mutation |
| POST   | `/assets/batch/meta`                        | bulk creator/notes edit; the route has no title/name field, so no batch can rename on disk |
| POST   | `/asset/{asset_id}/tags`                    | metadata mutation |
| POST   | `/asset/{asset_id}/meta`                    | notes/creator/collection edits do not touch the file; the route **escalates to write when `name` or `title` is in the body**, because those rename the asset on disk (`permissions.authorize_metadata_edit`) |
| POST   | `/folders`                                  | create a folder |
| POST   | `/projects`                                 | create a project (a row set, no files) |
| PATCH  | `/project/{project_id}`                     | rename / describe / set the cover of a project: its rows, not its assets |
| POST   | `/project/{project_id}/assets`              | add project memberships |
| DELETE | `/project/{project_id}/assets`              | removes a membership row, not an asset; the bytes stay (the one DELETE with a JSON body) |
| POST   | `/bundles/dismiss`                          | hides bundles from the report, or undoes a dismissal: one appconfig value, and it removes nothing from the library |
| POST   | `/curator/measure`                          | enqueues a scoped Curator pass, or adopts the covering one already in flight: it writes only the Curator's own cache rows and removes nothing |
| POST   | `/curator/vocabulary/suggest`               | proposes names the tree demonstrates: a name-only walk, no document and no archive read, and nothing is confirmed by it |
| POST   | `/curator/vocabulary/decision`              | confirm, rename, merge, split, reject, add one name or add a list of names. It moves NO file: it changes what the Curator may propose, and a proposal still needs a person to accept it in the bundle queue |
| POST   | `/curator/vocabulary/undo`                  | replays one decision batch's before-state from the audit journal; the same level as the decision it reverses |
| POST   | `/operations/plan`                          | computes a plan and writes nothing: the step list, the counts and every exclusion with its reason. The `plan_id` it returns is the only thing a submit may name |
| POST   | `/operations`                               | queues a plan this server issued, under an idempotency key; writes a row and answers 202, the in-process runner does the work. The request body has no steps field, so a client cannot invent a step list, and the plan is recomputed at submit so a stale one is a 409. Contributing is enough because the handler refuses a data-removing workflow to a contributor (`operations_service.WORKFLOW_LEVELS`) |
| POST   | `/operations/{operation_id}/cancel`         | a queued operation stops now; a running one is asked to stop after the step it is in completes, and its remaining steps are skipped. Cancelling removes nothing, so the row's workflow decides the level and the handler enforces it |
| POST   | `/operations/{operation_id}/undo`           | undoes a finished operation by putting its own writes back and never deleting the files: a `create-project` deletes the project row it created, a `split-and-create` folds its moves back, deletes the projects it created and restores the retired container row, and an `adopt` takes back exactly the memberships it added and restores the marker's group snapshot. An `import-link`/`import-zip` undo removes the asset rows (and their bytes) its fetch step created, and the zip leg also deletes the folder rows the mirrored tree created - never a folder that predated the run. What it may remove is the workflow's question, enforced per workflow. Refused with 409 once a later operation over the same paths has superseded it |
| POST   | `/operations/acknowledge`                   | acknowledges a batch of finished operations in one request - the ids it names, or every unacknowledged failure the work chip counted, bounded by the same limit the chip reads. CONTRIBUTE with no workflow escalation, because it removes nothing: it writes only the ack stamps |
| POST   | `/operations/{operation_id}/acknowledge`    | marks one finished operation acknowledged so it leaves the work chip; a queued or running row is a 409, a second acknowledgement is one fact and one audit row, and the error and step ledger are never rewritten. CONTRIBUTE with no workflow escalation, because it removes nothing |
| POST   | `/operations/{operation_id}/unacknowledge`  | reverses an acknowledgement, restoring the failure to the chip's count, and records the reversal in the audit log with the previous stamps so the ack fact stays. CONTRIBUTE with no workflow escalation, because it removes nothing |

### write (editor or admin)

Destroy or rename on disk - the editor line. Every route here either moves bytes
out of the library, renames a file the library owns, or takes a snapshot.
Submitting an operation is not on this line: its level is its workflow's, and
the handler refuses a data-removing workflow to a contributor. A whole-library
scan is an operation whose workflow is `contribute` (see "Operations"), kept to
one whole-library scan per ten minutes; a folder scan has no cooldown.

| Method | Path                                        | Why |
|--------|---------------------------------------------|-----|
| POST   | `/asset/{asset_id}/rename`                  | rename on disk |
| POST   | `/asset/{asset_id}/folder`                  | move an asset into a folder |
| POST   | `/assets/batch/folder`                      | bulk move |
| POST   | `/assets/batch/delete`                      | bulk delete (to trash; confirmed by item count) |
| DELETE | `/asset/{asset_id}`                         | delete an asset (to trash; the file name must be confirmed) |
| DELETE | `/asset/{asset_id}/files/{file_id}`         | deletes a supporting file |
| DELETE | `/asset/{asset_id}/prepared-print`          | deletes a prepared print |
| PATCH  | `/folder/{folder_id}`                       | rename/move a folder - and it carries the folder's tags in the same body, which is why a contributor cannot retag one (see "Known consequences") |
| DELETE | `/folder/{folder_id}`                       | delete a folder (to trash) |
| DELETE | `/project/{project_id}`                     | delete a project and its memberships (never an asset) |
| POST   | `/snapshots`                                | takes a snapshot of the library; an editor's library action |
| POST   | `/snapshots/{name}/restore`                 | copies snapshot bytes into `recovered/`; never overwrites |
### admin (administrators only)

| Method | Path                           | Why |
|--------|--------------------------------|-----|
| GET    | `/audit`                       | reading the audit trail is administration |
| GET    | `/settings/mount-import`       | settings namespace is admin-only |
| POST   | `/settings/mount-import`       | mutates settings |
| POST   | `/settings/mfa`                | the MFA policy decides what every admin route demands, so changing it is administration |
| GET    | `/settings/storage`            | settings namespace is admin-only |
| POST   | `/settings/storage`            | storage template governs every future upload |
| GET    | `/settings/curator`            | settings namespace is admin-only: the five placement tunables and the per-library import area folder setting beside the signposts, each with its default and evidence |
| POST   | `/settings/curator`            | mutates settings: the sibling floor, the creator floor, the dominance ratio, the maker page cap, the container drops floor (each drop is an immediate child folder holding a registered model or a registered managed archive sitting directly in the folder) and the per-library import area folder (plus the optional signposts) |
| POST   | `/users`                       | user administration |
| GET    | `/users`                       | user administration |
| PATCH  | `/users/{user_id}`             | user administration (including role changes) |
| POST   | `/users/{user_id}/password`    | user administration: an administrator replacing a password is a re-credential write, and it revokes the target's other sessions |
| DELETE | `/users/{user_id}`             | retiring an account is irreversible and takes its sessions, SSO binding and recovery codes with it; the audit rows it already wrote keep their username snapshot |
| GET    | `/users/{user_id}/sessions`    | session administration over another principal |
| DELETE | `/sessions/{session_id}`       | revoking another principal's device is administration |
| POST   | `/trash/purge`                 | destroying deleted data is irreversible |
| GET    | `/snapshots/retention`         | retention decides what history survives; admin namespace |
| POST   | `/snapshots/retention`         | mutates retention |
| GET    | `/snapshots/schedule`          | the scheduler's status report: last attempt, count, retention echo, warnings; operates nothing |
| DELETE | `/snapshots/{name}`            | deleting a snapshot decides what history survives |

## Operations

A workflow's level follows the owner's rubric (Mf-215n amendment, 2026-11-27):
**contribute unless the action can REMOVE data.** Destruction is not a
contributor's job; uploading and organising are. The table below is
`operations_service.WORKFLOW_LEVELS`, the one source of truth the submit, cancel
and undo handlers enforce.

| Workflow             | Level      | Removes data? |
|----------------------|------------|---------------|
| `create-project`     | contribute | no: writes rows, leaves the member files where they are |
| `adopt`              | contribute | no: declares a directory a project holds |
| `extract-and-create` | contribute | no: extracts an archive into its twin directory and creates the project |
| `extract`            | contribute | no: extracts an archive into its twin directory and registers the files; the bytes stay |
| `import-folder`      | contribute | no: uploads a folder as new bytes |
| `import-zip`         | contribute | no: uploads a zip as new bytes |
| `import-link`        | contribute | no: uploads from a URL |
| `enrich`             | contribute | no: fills only empty metadata fields |
| `split-and-create`   | contribute | no: splits one directory into several projects in place |
| `relocate`           | contribute | no: moves project folders under the maker and site folders placement proposes, and files projects strictly inside the configured import area out of it (under a confirmed maker or the library top level), off the Curator's cached evidence; it reads no bytes, renames nothing and removes nothing |
| `library-scan`       | contribute | no: it walks the library, registers the files it finds and stamps the ones it cannot as `missing_since`; it removes nothing, and the whole-library walk is bounded below |
| `regenerate-thumbs`  | contribute | no: it writes only a `thumbs/*.png` the library was missing (`fill-gaps`, which never re-encodes one that exists) or re-encodes one stored below the current preview ceiling (`regenerate-stale`, which never fills a gap); no library file is touched, and a model's preview stays the browser's |
| `mount-import`       | contribute | no: the boot walk registers what the mounted folder holds, copying into storage or referencing in place; it removes nothing, and no client can plan or submit it |
| `curator-measure`    | contribute | no: it walks the tree, reads documents and archives, and writes only `curator_*` cache, history and checkpoint rows; no library file or row is touched |
| `vocabulary-suggest` | contribute | no: it reads the rows this library already holds - the folder tree, the managed asset paths and the Curator's own measured rows - and upserts `suggested` vocabulary rows; it lists no directory, reads no document, opens no archive, and never touches a decided row or a library file |
| `vocabulary-impact`  | contribute | no: it previews what confirming each name would move, from the cached facts and the cached vocabulary, and writes only its own derived `impact_*`/`rank_*` columns on the vocabulary rows; it lists no directory, reads no document, opens no archive, and touches no library file or row |
| `vocabulary-rebuild` | contribute | no: it re-derives the whole suggestion queue under the current rules, clears only `suggested` rows the rules no longer propose, and never touches confirmed or rejected rows; it is undoable through both the operations undo and `POST /curator/vocabulary/undo` |

**Undo keeps the level of the operation it acts on (Mf-d588, 2026-11-27).**
Not the level of the effect it turns out to have: `create-project`'s undo
deletes the project row it created, `split-and-create`'s undo folds its moves
back, deletes the projects it created and restores the container folder row it
retired, and `adopt`'s undo takes back the memberships it added and restores the
marker's group list it refreshed - and none of those undos deletes a file: a row
removed, a move reversed, a row put back and a membership unjoined, four effects
at the one level, `contribute`,
because the level belongs to the workflow the undo acts on and not to what the
undo removes. The rubric still holds because the row a contributor removes that
way is one they created moments earlier by an action they were already allowed
to take, and because no undo is a way onto a destructive route: the project,
folder and asset deletes are `write` (`DELETE /project/{project_id}`,
`/folder/{folder_id}`, `/asset/{asset_id}`) and the account and snapshot
deletes are `admin`, so undo is not a second, wider door onto deletion, only a
way back out of what this workflow itself just did. That is the falsifier the
decision rests on: a contributor cannot use undo to remove a row they could not
remove through the direct destructive route. What is deliberately NOT encoded
is an undo whose level follows its effect: it would need a per-workflow table
of what each undo really does, and the first divergent case - a create's undo
at `write`, a move's at `contribute` - would make one button two different
levels depending on history.

**Declarations for the record.** `operations_service.WORKFLOWS` is
`("create-project", "split-and-create", "relocate", "adopt", "extract-and-create",
"extract", "library-scan", "import-link", "import-zip", "enrich",
"regenerate-thumbs", "curator-measure", "vocabulary-suggest",
"vocabulary-impact", "vocabulary-rebuild")`:
those fifteen have a planner and run. Every other row records the level the owner
decided for a workflow a client cannot plan or submit - `import-folder` and
`mount-import` are exactly that - so a row is a decision, not a claim about what
a client may start. Read a row against `WORKFLOWS` before believing it runs; a
name reaches `WORKFLOWS` when it has a planner, never before. `adopt` left this
list when its planner landed (Mf-ytig), `library-scan` when part 1/4 of Mf-y2u3
replaced the deleted `GET`/`POST /library/scan` routes
with the workflow, `import-link`/`import-zip` when part 2/4 replaced the two
deleted ingest doors (`POST /import`, `POST /import/zip`) with them, and `extract`
when part 3/4 replaced `POST /import/archive` and `GET /import/archive/entries`,
and `enrich` when part 4/4 replaced `POST /bundles/enrich`, and
`regenerate-thumbs` when its planner landed (Mf-ywky), and `relocate` when
placement's planner landed (Mf-94h6) - it held a level row, and a wording that
said a client could not start it, for as long as it had no planner.

**`library-scan` is CONTRIBUTE, and the whole-library walk is rate-limited
(Mf-gciy, 2026-11-27).** The rubric's answer: a scan removes nothing. The
capacity consequence that used to hold the level at `write` - an unbounded walk
of the whole root - is paid for with bounded work instead of a higher rank, and
that work landed first. The planner refuses a whole-library scan while the
library's last one is inside a 600 s window: one whole-library scan per ten
minutes, charged to the LIBRARY and not to the submitter, from the newest
`queued`, `running`, `cancelling`, `done` or `failed` row - so N contributors do
not get N walks, a demoted account cannot reset its own allowance by losing its
role, and a scan cancelled before it started walked nothing and costs nothing.
The refusal is a 429 carrying `Retry-After`, it names the submitter of the
blocking row, and it says: "a whole-library scan was submitted by <submitter>
<age> s ago, and one whole-library scan per 10 minutes is the limit: the next
one is allowed in <remaining> s. A folder scan has no cooldown." The plan's
`target` IS the scope: `""` is the whole library, the root, and the only target
that is ever refused; any folder is a scoped and therefore bounded walk, never
charged, and serialised against every overlapping operation by its declared
path. That is why the missing queue's per-card Re-scan scans the file's own
folder. A restore's or an extract's own re-scan does not come through the
planner at all, so it is never refused. The level is the workflow's
(`WORKFLOW_LEVELS`), enforced at submit, cancel and undo, and the two deleted
routes are gone from the matrix above. A scan an operator asks for now reviews
through the shared operation panel like every other workflow, and the only two
machine scans left - the post-extract re-kick in `lib/scanSettle.ts` and the
per-card Re-scan in `useAssetActions.ts` - owe no review UI because each is a
follow-up to an operation the operator already confirmed.

**A confirmed detection row is `create-project`'s `bundle` param, and it is
CONTRIBUTE.** `POST /bundles/create` is gone: the row a click confirms travels to
`POST /operations/plan` as `{"workflow": "create-project", "target": <key>,
"params": {"name": ..., "bundle": {...}}}` and the server runs that row's own read
half at review time, so every refusal the old door answered per item - an archive
row, an unmet auto gate, an unoffered shape, a shape that needs arranging, an
exclusion that cannot be honoured - is a 409 the operator reads before submitting,
and the members the review names are the members the run attaches. The param
surface is exactly `name` and `bundle`, and `bundle` itself takes only the row's
own fields (`shape`, `name_only`, `exclude_groups`, `auto`, `cover`, `metadata`):
anything else is a 400, because a parameter the planner never reads must not join
the reviewed digest. The level is the same as the deleted route's and the same as
`POST /projects`' - it is still a create - which is why the matrix simply loses
one `contribute` row and gains no new level. One thing did change in front of that
create: when placement says the project's own folder belongs under a CONFIRMED
maker folder, the planner prepends the move step `relocate` plans, and the review
says `will be moved under <Maker>/` BEFORE the operator approves it. A row strictly
inside the configured import area which the engine lifted to the library top level
(`Mf-snso`) with an unconfirmed maker MOVES, and its `placement.unconfirmed` entry
carries `disposition: "top-level"` and the note `confirm '<maker>' and re-run to
file it under the maker`, so the review says why the folder left the import area; a
row under an unconfirmed maker outside the area (or whose destination is actually
under the suggestion) moves nothing and is reported as a refusal the review names
with its `/review/vocabulary` link, `disposition: "refused"`, `note: ""`, exactly
as `relocate` refuses it. The undo folds that move back first - restoring the folder
rows the run retired - and then removes the project the create made, in that order,
because the create's root is the move's destination.

**`mount-import` is a SYSTEM operation, declared for cancel and undo
(Mf-i9ko).** The server submits it at boot - `submitted_by: "system"`,
`submitted_by_id` NULL - and the operations runner executes its single step, so
the walk appears in the one shared operations queue (labelled "Mounted import")
beside every other workflow. It is deliberately absent from
`operations_service.WORKFLOWS`: `POST /operations/plan` and `POST /operations`
refuse it with a 400, so no client can make the server walk an arbitrary path.
Its `WORKFLOW_LEVELS` row is `contribute` because that row is what
`level_for_workflow` and `authorize_workflow` resolve for **cancel** and
**undo** on an existing row; the rubric's answer is contribute because the walk
removes nothing. Any contributor may cancel it - a `queued` operation becomes
`cancelled` at once, a `running` one becomes `cancelling` and the walk finishes
its step - and the next boot submits again. It is never undoable
(`undo_state: none`), because its undo would be a delete workflow nobody owns.

Everything under `/operations` is a persisted plan with a review, and the plan
is the server's: `POST /operations/plan` computes it from the library as it is
now, returns the step list, the counts and every exclusion with its reason, and
issues the `plan_id`. A submit names that `plan_id` and an idempotency key and
nothing else - the body has no steps field (`extra="forbid"`), so a client
cannot invent a step list - and the plan is recomputed at submit, so a stale one
is a 409 rather than a run nobody reviewed.

A submit is idempotent: the same key with the same plan answers the same
operation, and the same key with a different plan is a 409 naming both. The
route writes one row and answers 202; the in-process runner does the work, not
the request.

An operation declares the library paths it touches, so operations over
overlapping paths queue behind each other and operations over disjoint paths run
in parallel. Cancel lands between steps: a queued operation is cancelled at
once, while a running one finishes the step it is in, skips the rest, and
reports `cancelling` until it does.

Undo is bounded rather than final. It lasts only until a later operation changes
the same paths: the later one marks the earlier `superseded` and names itself,
and both the 409 reason and `superseded_by` on `GET /operations/{operation_id}`
say which operation it was. Only the nine workflows with an undo leg
(`create-project`, `split-and-create`, `relocate`, `adopt`, `extract-and-create`,
`extract`, `import-link`, `import-zip`, `enrich`) supersede another operation's
undo over overlapping paths; a vocabulary rebuild supersedes only older
vocabulary rebuilds, and `vocabulary-suggest`, `vocabulary-impact`,
`curator-measure`, `library-scan`, `regenerate-thumbs` and `mount-import`
supersede nothing. No non-vocabulary operation ever supersedes a rebuild. A restart
resumes an interrupted operation from the
step ledger - the steps that finished are skipped, the step that never started
runs - and a step caught mid-flight fails the operation instead of being
silently re-run, because its side effects are unknown. Finished operations are
pruned to the newest 200 plus everything from the last 30 days; the audit log is
the permanent record.

Fifteen workflows run: `create-project`, `split-and-create`, `relocate`, `adopt`,
`extract-and-create`, `extract`, `library-scan`, `import-link`, `import-zip`,
`enrich`, `regenerate-thumbs`, `curator-measure`, `vocabulary-suggest`,
`vocabulary-impact` and `vocabulary-rebuild`. The client calls these
routes - `curiarium/web/src/lib/api/operations.ts` plans, submits, cancels, reads
and undoes - and every other name in `WORKFLOW_LEVELS` is declared, not
client-runnable.

The queue is CONSUMED by the browser now, not only written by it: the Review
group's fifth row (`Operations`, `ui/operations/OperationsQueue.tsx`) lists every
workflow's history from `GET /operations`, says each row's status and undo state,
attributes it to its submitter (with a "only mine" filter that is the server's
`submitted_by`, not a client-side drop), and can resume an operation already in
flight for a target. A resumed row is shown INSTEAD of a fresh review, because a
second submit over the same paths would queue a second run. `GET
/operations/{operation_id}` is the single-row read the resume and the progress
popup poll, one read per 250 ms until the row is terminal.

A failed operation can be acknowledged from that queue - one row, or a batch in
one request - and the queue asks for `acknowledged=both` so an acknowledged row
stays in the list, marked with when and by whom it was acknowledged. The
acknowledgement is deliberately reversible and both directions are audited:
`operation.acknowledge` records the fact and `operation.unacknowledge` carries
the previous stamps, so an unacknowledge puts the failure back in the work
chip's count with the reversal on the record. Acknowledging removes nothing, so
the declared CONTRIBUTE is the whole gate; no workflow level is consulted, and
nothing is acknowledged on a read, a poll, a filter change or a navigation.

The two ingest doors are back in the browser as their operations (`UrlImportPanel`
in `ui/operations/`, mounted by `UploadBar`): a link or a zip is inspected, given
a place to land, and planned as `import-link`/`import-zip`, so the deleted
`POST /import` and `POST /import/zip` routes have a review, a narration and an
undo where they had none.

The archive entry picker's listing is the PLAN's own `review.entries` - the
path, the bytes and the server's `junk` verdict, exactly the rows the deleted
`GET /import/archive/entries` route served, byte sizes included. No route was
added for it: the plan is one request that answers both the review and the
picker, so a member the review excludes is refused by the picker with the same
sentence, from the same array, and the two cannot disagree about what is
selectable.

The two ingest workflows are the deleted `POST /import` and `POST /import/zip`
doors as operations: one `fetch`/`fetch-zip` step whose args are the request the
door read off `ImportRequest`, so the file is fetched once, at run time, and the
plan is the review the door never had. Planning an import fetches nothing:
`normalize_import_url` resolves DNS, so the planner keeps to string checks and
the paid/gated table, and the review names what the run will refuse. When a plan
names a project (`project_id` or `project_name`), its one step is
`attach-project`, which calls the deleted `POST /import/project` door's own
primitive: the gated outcome is the fetch and its page together, so it is one
step, never a `[fetch, attach]` split.

`extract` is the deleted in-library archive door without its door: the plan's
review is the listing (its `excluded` is the old entries route's junk verdict),
and the run is two steps, `extract` then `register`. It is not
`extract-and-create`: it moves no archive and creates no project, and a second
extract answers `already_present` rather than a zero-step plan. Its undo removes
only the empty folder rows the register step measured creating; the extracted
files stay, and the response says so.

`enrich` is the deleted `POST /bundles/enrich` door without its door: the
plan's review names the enrichment rules (fill only empty fields, the
licence-and-URL pair, no licence but the page's), and its one step calls
`bundle_service.enrich_bundles` unchanged, so the per-key vocabulary, the single
cache write and the per-bundle refusal are still the primitive's. Planning fetches
nothing, and its target is deliberately empty: the workflow's target is the
working set of `params.keys`, not one page. Its undo removes only the cache
records that run itself fetched, and only while a later enrich has not replaced
them; it edits no bundle row or project, because the step writes none. The guided
import panel's "Read the source page" button now REVEALS that door
(`ui/operations/OperationPanel`) instead of blocking on a plan+submit+poll inside
`lib/api/bundles`: the operator reads the plan, the run is narrated step by step,
and the fold is offered while the server says it is still meaningful. The
create half of that panel is untouched.

`relocate` moves project folders under the maker and site folders placement
proposes, and files projects strictly inside the configured import area out of it
(`Mf-snso`): under a CONFIRMED maker's folder, otherwise lifted to the library top
level (an unconfirmed maker's row moves to the top level with the confirm-maker note
`confirm '<maker>' and re-run to file it under the maker`; no evidence files top
level unchanged; site folders are kept; archive rows are never directory-moved). It
is the arrangement half of the Curator's work, where the pass measures and this
workflow acts on what it measured. No route was added for it - a review is
`POST /operations/plan`, a run is `POST /operations`, the fold is
`POST /operations/{operation_id}/undo` - and the browser's door is "Move projects
under their makers" (`ui/projects/PlaceDialog.tsx`), which mounts the shared plan panel
rather than a preview of its own. One workflow, three targets: `""` is the whole
library, a folder is that subtree of the Curator's answer, and
`params: {"paths": [...]}` is an explicit selection - a FILTER over that same
library-wide answer, never a re-scope, because a placement destination is a
top-level folder - and it is the only parameter the workflow takes, so an unknown
one is a 400 naming it. The move cap is `MAX_RELOCATE_MOVES = 400` and NO setting
raises it: a plan above the cap is a plan-time 409 naming the count and the cap,
before any byte moves, and the remedy is narrowing the scope or naming fewer paths
with `params.paths` as separate operations, each independently undoable. Measured on
the owner fixture, the 151 projects inside `import/` plan 157 moves (61 top level,
96 site folders), which fits under 400 in one run.

What it does, and what it refuses to do, is the contract. Every destination,
every stay and every refusal is read off the Curator's CACHED decision: the plan
opens no archive, reads no bytes and re-measures nothing - a Curator pass does the
measuring, and a row no pass has measured is refused by name rather than guessed
at. `review.placement.archive_reads` puts that on the wire: `read` is always 0 and
`cached` counts the rows whose evidence the cache already held. It never renames:
placement decides a folder's PARENT, the folder keeps its own name, and a rename
is the arrange axis's business. A row whose maker is only a SUGGESTION does not
move - the review refuses it, names the maker and links `/review/vocabulary` -
because the engine's `ancestor-maker` branch would otherwise move a row under a
container nobody confirmed. That consent boundary holds only when the destination is
actually UNDER the unconfirmed maker (an ancestor component, never the basename): a
project strictly inside the import area is lifted to the top level by the engine's
`import-area` rule and therefore MOVES, recorded in `placement.unconfirmed` with
`disposition: "top-level"` and the confirm-maker note; refused entries carry
`disposition: "refused"` and `note: ""`. And "no evidence" is never a silent move:
a row already where placement wants it plans 0 moves with the engine's own reason,
served as a 200 with its review rather than a 409 that could not carry one.

Every collision is a refusal at PLAN time, with the colliding path named: a
destination that exists, a destination that would sit beside an existing folder
differing only in case, a pinned row, a cross-device destination, a hidden or
system destination, a source that is not on disk, and a destination inside another
project. Those are `move_service.preflight_refusals`' questions, asked one pair at
a time so each refusal keeps its own path and its own sentence, plus the rules this
planner owns: a project is never moved inside another project; a project whose
folder holds another project is never moved separately (nested source, both paths
named); and two projects cannot share one destination folder (duplicate or
casefold-equal target, both paths named).

The review carries the placement block, and it is what the operator reads before
approving: `moves`, `stays` and `refused` are the counts, `folders` is the set of
destination folders the moves would create, `sentence` is the server's summary
rendered verbatim (when moves leave the import area it reads `N project(s) move
out of the import area, M stay, K refused - each refusal names the path and the
reason it cannot move`, or the mixed `N project(s) move (X out of the import area),
...` form; the step summary follows), `nothing_reason` is non-null exactly when
there is no work to approve, `stay` and `unconfirmed` are the rows behind two of
the counts, and `archive_reads` is the plan's own statement that it read nothing
(`curiarium/api/schemas/operations.py`). `unconfirmed` holds the rows behind an
unconfirmed maker, sorted by path: refused rows (`disposition: "refused"`, `note:
""`) and top-level lifts out of the import area (`disposition: "top-level"`, `note`
= the confirm-maker note) - not every refused row has a maker. The run is one `move` step over the
approved pairs, so the move ledger is the record: its undo folds those moves back,
restores the folder rows the run retired for the directories it emptied, and
retires the destination folders it emptied in turn. Its declared paths are the
sources, the destinations and the destination folders - never the target scope,
because `paths_overlap("", x)` is true and declaring `""` would supersede every
undoable operation in the system. The level is `contribute`, and it is the
workflow's, as `split-and-create`'s in-place moves are: `PATCH /folder/{folder_id}`
stays `write` because it renames the folder and carries its tags, while this plan
moves folders without renaming them and removes no data.

The level split follows the owner's rule: viewers read the queue, and a
contributor may plan, submit, cancel and undo any workflow that removes nothing
(a plan writes nothing; submit writes a queued row; cancel and undo act on that
row). A contributor may also acknowledge a finished operation, and unacknowledge
it again: the ack stamps are not library content and ask no workflow at all. The
asymmetry with `POST /projects` is resolved rather than reconciled
away: a contributor may create a project directly AND through `POST /operations`
when the workflow removes nothing, because the level is the workflow's, resolved
from the plan for a submit and from the operation row for cancel and undo.

## Destructive confirmations

Deleting is recoverable, but it still asks the caller to prove it meant the
object it named. These gates are enforced by the API, not by the web client, and
they are deliberately declared as optional fields: a missing value is a readable
`400`, never a FastAPI `422`.

| Route | Gate |
|---|---|
| `DELETE /folder/{folder_id}` | `?confirm_name=<folder name>` must match exactly |
| `DELETE /asset/{asset_id}` | `?confirm_name=<file name>` must match exactly |
| `POST /assets/batch/delete` | `confirm_count` must equal the number of ids |

The asset gate compares the file name rather than the model name because
`Asset.name` may be empty, which would make the gate a no-op. A batch confirms
with a count instead of one name per id: typing N names is absurd, while a count
still proves the client is deleting exactly the rows it showed the user.

Deleting the last managed file of a folder also removes the directory it left
empty, and the folder's row is retired with it, so the sidebar stops listing a
folder that is gone. The row goes only after that removal is observed to have
succeeded, in a step after the delete is committed, and it is audited as
`folder.delete` attributed to the caller. No snapshot precedes it: a
single-asset delete stays snapshot-free, so unlike the trashed asset the retired
row's name and tags are not restorable. The gate is the directory being
verifiably gone, which is what makes that acceptable. The same rule applies when
a folder delete empties a managed file's parent directory outside the deleted
subtree. A folder row is never retired while it still has child folders, while
any asset still references it, or when its path does not exactly
(case-insensitively) match the removed directory - so folders that legitimately
own no directory (zip imports, legacy rows, rows whose bytes were never
materialised) keep their rows.

## Authentication modes

`AUTH_MODE` decides which login paths exist: `auto` (default, and the legacy
rule), `local`, `both`, `oidc` and `off`. "Auth on" is now a property of the
mode, not of the `AUTH_USERNAME`/`AUTH_PASSWORD` pair.

| Mode | Auth on | Password login for user rows | Break-glass | OIDC |
|---|---|---|---|---|
| `auto` (default) | iff the env pair is set | iff auth on | iff the pair is set and the users table is empty | iff auth on |
| `local` | yes | always | iff the pair is set and the users table is empty | refused at boot |
| `both` | yes | always | iff the pair is set and the users table is empty | permitted |
| `oidc` | yes | refused (401) | iff the pair is set and the users table is empty | required |
| `off` | no | refused (503) | never | refused at boot |

* **Auth enabled** (`AUTH_ENABLED`, derived from `AUTH_MODE`): every guarded
  route needs a bearer token in the `Authorization` header - there is no
  `?token=` fallback on any route; `require_auth` re-reads the session row and
  the account on every request, so a revoked session or a disabled account stops
  working immediately. The four file routes additionally accept a `?sig=` grant
  (see "File grants" above). Session lifecycle (rotation, the 60-second grace
  window and refresh replay) is described in
  [ADR 0007](../curiarium/docs/adr/0007-session-lifecycle-and-refresh-replay.md).
* **Break-glass admin**: the env credentials authenticate as the `admin` role -
  but only while the users table is **empty** and only when `AUTH_USERNAME` and
  `AUTH_PASSWORD` are genuinely set (a blank pair is never a login, in any
  mode). The first `POST /users` revokes the break-glass sessions in the same
  transaction as the insert, and after that the env credentials are refused.
  This is why the last-admin invariant below is enforced in code rather than
  relying on an escape hatch. In `oidc` mode break-glass is the bootstrap door -
  SSO cannot create the first admin - so the pair stays the way in.
* **Auth disabled** (`AUTH_MODE=off`): `auth.require_auth` returns `None` and
  `permissions.authorize` treats `None` as "no authentication on this
  deployment", so every route stays open exactly as it was before authorization
  existed. `/login`, `/refresh` and `/logout` answer 503 in that mode, and so do
  `/me`, the `/users` routes and all eight `/mfa*` routes.

In `oidc` mode `/login` answers **401, never 503**: the break-glass bootstrap door
is genuinely open there, so "auth is not configured" would be a lie. The route
matrix's `(503 when auth is disabled)` wording holds for `off` and for the legacy
default with a blank pair. One row is broader: `POST /mfa/verify` answers 503 in
`oidc` mode too, because its gate is `AUTH_ENABLED and password_login_allowed()` - a
mode that refuses password sign-in will not spend a password challenge either.

## Multi-factor authentication

Two-factor is TOTP (RFC 6238: HMAC-SHA1, six digits, thirty-second steps) and it
is self-service: every `/mfa*` route is READ, because it acts on the caller's own
account exactly like `/me/sessions`, while the admin-wide policy is one ADMIN
route. The design and its threat model are in
[ADR 0008](../curiarium/docs/adr/0008-mfa-totp-enrolment.md).

**The policy.** `mfa_require_admin` is an appconfig setting, `false` by default,
and `POST /settings/mfa` (`{"require_admin": true|false}`) is the only way to
change it; the change is audited as `settings.mfa_require_admin.update`, even
when the value is unchanged. While it is on, `permissions.enforce_admin_mfa` runs
after the ordinary rank check in `authorize()` and refuses an ADMIN call unless
the *session* carries `sessions.mfa_verified_at`. A viewer or editor never
reaches it: they are refused by the rank check first, with the ordinary 403.

**The 403 and its header.** Both "this session has not stepped up" and "this
account has no factor" answer 403 `"Multi-factor authentication required"` -
deliberately not the `"Administrator access required"` string, because the
caller *is* an admin and the session is the problem. The second case adds
`X-MFA-Enrolment-Required: 1`, which is the client's cue to show an enrol-now
panel rather than a dead end. The eight `/mfa*` routes are READ, not ADMIN, so
they stay reachable from the very session that just received the 403: the header
would be useless if the fix required the permission being denied.

**Step-up.** `POST /mfa/step-up` proves a code against the caller's own seed and
sets `mfa_verified_at` on the *current* session. This is what an OIDC login
needs: an SSO exchange opens a session without a marker and never passes through
the `/login` challenge, but it is not exempt from the policy either - the IdP
authenticated a person, it did not prove a second factor to this application.
A password login on an enrolled account is already `mfa_ok` because `/login`
returns a challenge and `/mfa/verify` opens the session with the marker set.

**Break-glass is exempt.** `permissions.enforce_admin_mfa` returns for
`context.kind == sessions.BREAK_GLASS_KIND` before it reads the policy. The
break-glass principal has `user_id = None`, so there is nowhere to store a seed,
and gating the bootstrap path on a secret that needs a user row is circular.

**No lockout is reachable through the switch.** Enabling the policy is a 409
unless the calling session is already `mfa_ok` *and* the caller's account is
enrolled (`"Enrol two-factor authentication and step up before turning this
policy on"`), so the admin who flips it can satisfy it. `DELETE /mfa` is a 409
for an admin while the policy is on
(`"An administrator with the MFA policy on cannot disable two-factor
authentication"`), so the factor cannot be removed from under the policy;
turning the policy off is the way out, and that call is itself an admin route, so
it needs an `mfa_ok` session - the same precondition, which an enrolled admin can
re-establish through `/login` at any time. Both guards are code, not prose.

**Enrolment is sudo-gated.** `POST /mfa/enrol`, `POST /mfa/confirm`,
`DELETE /mfa` and `POST /mfa/recovery-codes` carry the caller's password and
re-check it, so a wrong password is a 403 and a hijacked session cannot plant or
swap a second factor; while an account is enrolled, enrolment is a 409. An
SSO-only account (`password_hash IS NULL`) is a 409: its credential lives at the
IdP, so there is no local password to confirm - and, consequently, no local
seed to enrol. `POST /mfa/verify` is the one new public route, because it runs
before a session exists; it is throttled per challenge subject by a second
`LoginThrottle` instance, so TOTP guesses cannot lock the password login out and
vice versa.

## Changing roles and accounts

`PATCH /users/{user_id}` (admin only):

* body: `{"disabled": true|false}` and/or
  `{"role": "admin"|"editor"|"contributor"|"viewer"}`; unknown fields are
  rejected (`extra="forbid"`);
* both fields are optional, but an empty patch is a **422**
  ("provide disabled and/or role") rather than a silent no-op;
* an unknown role is a **422** from the same validator that guards
  `POST /users`;
* both changes are applied in one transaction with the guard below.

**Last-admin invariant (409).** A change that would leave the deployment with no
enabled administrator is refused with
`"at least one enabled administrator is required"`. It covers **both** paths to
the same footgun:

* demoting the last enabled admin (`role` -> `editor`/`viewer`);
* disabling the last enabled admin (`disabled` -> `true`).

The guard evaluates the target's *post-change* viability (`role == admin and not
disabled`), excludes the target from the count of other enabled admins, and runs
in the same transaction as the mutation. Self-demotion is allowed as soon as
another enabled admin exists. It is not cosmetic: once the users table is
non-empty the break-glass env admin no longer authenticates, so a demoted last
admin cannot be recovered through the API.

**Password reset (admin only):** `POST /users/{user_id}/password` takes
`{"password"}` and answers 204 without echoing anything. It refuses a disabled
account (409) and an SSO account with no local password (409); the optional
`allow_disabled` and `allow_sso` flags open each of those doors deliberately,
and the audit row records which one was used. A reset changes neither `role` nor
`disabled`, so the last-admin guard cannot apply to it; instead every session of
the target is revoked except the caller's own, so the session an admin is typing
in survives their own reset and a compromised member device does not.

**Retiring an account (admin only):** `DELETE /users/{user_id}` answers 204
with no body and is **irreversible**: the account row goes for good, and with it
the sessions, the SSO binding and any unused MFA recovery codes that belonged to
it. Projects it owned survive - `project.owner_id` is `ON DELETE SET NULL`, so
they are orphaned rather than destroyed. The last-admin guard applies to this
path too and is the *same* guard as above, with the target's post-change
viability unconditionally false: retiring the deployment's last enabled
administrator is a 409 with the same
`"at least one enabled administrator is required"` sentence. The account's audit
rows are **not** touched and stay fully attributed - `audit_events.actor` is a
username snapshot taken when each row was written and `actor_user_id` is a
nullable non-key, so history still names who did what after the account is gone.

**Accepted risk (not fixed): a TOCTOU window on concurrent demotions.** Two
requests that demote the last two admins can both read a count that still
includes the other, both pass the guard, and both commit, leaving zero admins.
SQLite serialises commits, not the count reads. For a single-operator,
self-hosted deployment the window requires two simultaneous admin requests and
is accepted rather than paid for with a second lock or a unique-index trick.
Say it out loud in the report if this ever bites.

**Role changes do not revoke sessions.** `require_auth` calls
`sessions.role_for()` and re-reads `users.role` from the database on every
request; the `role` claim in the JWT is informational and never trusted. A
demotion therefore takes effect on the demoted account's next request while its
sessions stay valid.

## Known consequences worth knowing

* **A whole-library scan is `contribute`, and it is a workflow now.** A scan is
  library work - it walks storage, registers files found on disk and refreshes
  `missing_since` - not an administration job, and it removes nothing, so
  contributors may start one; it is recorded as an `operation.submit`/
  `operation.done` pair rather than as the deleted `library.scan.start`, because
  the operation row carries the actor and the counts. Reading a scan's status is
  `GET /operations?workflow=library-scan` (`read`), open to every client, so
  polling is not a write and every client still sees the counters. The
  whole-library walk is rate-limited to one per ten minutes and refused with a
  429 whose sentence the panel shows verbatim; a folder scan is not. A viewer
  submitting that workflow still gets a 403, and the missing-file banner offers
  Re-scan to contributors.
* **A scan's step result carries `errors: List[str]`** that may contain storage
  filenames. That is the same disclosure class as `storage_path` on `AssetOut`
  and `FolderOut`, which viewers already receive, so it is not a new leak.
* **A `mount-import` operation's step result discloses run telemetry.** It
  carries the mount root, per-file relative paths in its error list, and the
  walk's mode/counters. That is the same disclosure class as the storage
  filenames in a scan operation's step result, which viewers already receive;
  viewers read it through `GET /operations` (`read`), which grants no new
  action.
* **Settings reads are admin**, and the client no longer makes a non-admin pay
  for it: the Storage Structure, Import sources and Users rows are absent from
  the Settings index below `admin`, and the reads behind them are never issued
  (`settings/Settings.tsx` passes `enabled: isAdmin` to
  `useStorageSettings`/`useMountImportSettings`). Reaching one of those sections
  directly renders a not-permitted state instead of the section, so the index
  offers nothing the API would refuse and a below-admin deep link issues no
  request. That is honest: they cannot change it either. The cookie workarounds
  are not in that group - they moved to Settings -> Enrichment sources, which
  every role may open, because a cookie is per-browser configuration and not an
  API write (`Mf-qiaf`).
* **A contributor cannot retag a folder.** `PATCH /folder/{folder_id}` carries
  the name, the parent and the tags in one body, and renaming or moving a folder
  is `write`, so the whole route is `write` and the tag half goes with it. A
  contributor therefore has no way to edit a folder's tags even though tags on
  an *asset* are theirs. Splitting that route into a tag-only `contribute` call
  and a name/parent `write` call is deliberately out of scope for Mf-01f0: it is
  a second route, not a permission change.
* **Editors act on every asset.** There is no per-asset ownership in this
  ticket; Mf-arm6 owns that, and it will need a per-record check inside the
  handlers (the level stays `write`). A contributor acts on every asset too.
* **The web client** maps a 403 to "Your role does not allow this action."
  (`lib/api/http.ts`, `assertOk`) and gates the admin-only surfaces on the role
  `GET /me` reports: the rail's **Audit** destination, the Settings index's
  Storage Structure, Import sources and Users rows and their sections are
  hidden below `admin`, as is the Empty trash control in REVIEW → Trash, and a
  direct visit to `/audit` renders a not-permitted
  state instead of the raw 403 (`lib/auth.ts` `roleAtLeast`,
  `ui/DestinationNav.tsx` - the Audit entry's carrier since `Mf-ice3`, where it
  was `ui/WorkspaceUtilities.tsx` until that file was deleted with the old shell
  header, `ui/useSessionRole.ts`, `ui/NotPermitted.tsx`,
  `ui/settings/Settings.tsx`). That is honesty, not
  enforcement: the API remains the control, and every hidden or ungated control
  is still refused by it.
* **Write surfaces are gated client-side, as three capabilities: `canContribute`
  and `canDelete` since `Mf-01f0`, and `canPurgeTrash` since `Mf-rz5k`.**
  The `contribute` and `write` thresholds live in one helper,
  `roleAtLeast(role, ...)` (`lib/auth.ts`), and the app shell derives both once
  in `ui/App.tsx` from the same `/me` role cache:
  `canContribute = roleAtLeast(role, "contributor")` and
  `canDelete = roleAtLeast(role, "editor")`. Both are threaded as **required**
  props: `ui/UploadBar.tsx` receives only `canContribute` (its only write is an
  upload/import), while `ui/asset-grid/*` (`AssetGrid`, `AssetCard`,
  `useAssetDrop`), `ui/BulkActionBar.tsx`, `ui/ProjectView.tsx`,
  `ui/ProjectLanding.tsx` and `ui/project-attach/useAttachDrop.ts` receive
  both. `ui/UploadQueuePanel.tsx` is rendered by `App` only when
  `canContribute` is set. `ui/Sidebar.tsx` receives `role` and derives both
  capabilities locally, and `ui/settings/Settings.tsx` is configuration only:
  it derives no write capability at all. REVIEW's own mutating surfaces each
  take the capability of the route they call: the missing queue's per-card
  Re-scan (the `library-scan` workflow, `contribute`) renders when
  `canContribute`, because it is scoped to that file's folder, Forget
  (`DELETE /asset/{asset_id}`, `write`) still renders only when `canDelete`, the
  bundle queue's create and dismiss are gated per row at `require_contribute`,
  and Empty trash needs `canPurgeTrash`. The local folder-scan panel in
  `ui/review/ImportsReviewView.tsx` is the one exception: it receives
  `canWrite={canDelete}` and is hidden, not disabled, below `editor`, although
  both of its calls - creating the top-level folder (`POST /folders`) and
  storing the selected files (`POST /upload`) - are `contribute`. Its gate is
  one rank stricter than its routes, so it shows nothing the API would deny,
  while a contributor is not offered a surface whose calls the API would have
  allowed. One threshold in one helper rather than a comparison per surface.
  That third capability is `canPurgeTrash = roleAtLeast(role, "admin")`, derived
  in `ui/App.tsx` from the same `/me` role, gating only the Empty trash button and
  its dialog in REVIEW → Trash, because `GET /trash` is `read` while
  `POST /trash/purge` is `admin` - and MFA-gated by `enforce_admin_mfa` after the
  rank check. It too is hidden, not disabled, so a viewer, a contributor or an
  editor keeps that read surface - the queue, its rows, the sizes, the total,
  the header count and Refresh - and simply has no way to empty it. `role` is
  `null` until `/me` answers, so an unknown role holds none of the three (fail
  closed), and a demotion lands on the next `/me` refresh.
  A viewer loses the upload bar, drag-and-drop upload, folder
  create/rename/delete, asset edit/tags/move/delete/add-to-project, per-file
  mutation/re-scan/forget, the bulk write actions, project
  edit/delete/cover/attach/remove-member, the local folder-scan panel (REVIEW →
  Imports running) and the upload-queue panel. A viewer keeps search, sort and
  filters, breadcrumbs, subfolder tiles, downloads (including folder ZIP
  export), preview, the slicer, project browsing, the read-only mount-import
  history (REVIEW → Imports running, from the newest `mount-import` operation
  row via `GET /operations?workflow=mount-import`, which is `read`) and the
  cookie preferences (client-side settings, not API writes).
  A contributor sits between the two, and the UI shows it: they gain the upload
  bar, drag-and-drop upload (onto the grid in a folder or in the Unfiled scope,
  onto the Unfiled row or a folder row in the sidebar - never onto the All-files
  scope, which spans every folder and is a result scope with no destination),
  link/zip/project import, asset tag and notes/creator/collection edits, folder
  create and subfolder create, project create/edit/add-member/remove-member,
  attaching files to a project, adding a supporting file, the display-only
  supporting-file rename and reorder, thumbnail generation, the per-card Re-scan
  of a missing file (the `library-scan` workflow, scoped to that file's folder),
  the contribute half of the bulk bar (tags and metadata) and the upload-queue
  panel (a retry of an upload is a contribute, not a write). They still lose
  folder rename and move (and therefore folder retagging), asset rename, moving
  an asset between folders, folder delete, asset delete, supporting-file delete,
  prepared-print delete, batch move and batch delete, the local folder-scan
  panel (REVIEW → Imports running, hidden below `editor` although both of its
  calls are `contribute`) and snapshot actions. The client is still not the
  boundary: a stale or tampered role cache only hides or shows a button, it
  cannot change what the API allows.
* **A direct visit is a real visit now, and the shell answers it honestly.**
  Destinations are addressable URLs since `Mf-ice3` (`/library`, `/projects`,
  `/review/:queue`, `/settings`, `/audit`), so `/audit` can be typed,
  bookmarked or followed from the rail below `admin`, and it renders the
  `NotPermitted` screen ("Not permitted" / "Administrator access required.")
  inside the shell rather than a blank page or a redirect - while the API still
  answers 403 (`ui/NotPermitted.tsx`, `ui/App.tsx`). The client is a display of
  the server's decision, never the boundary. What the shell *offers* follows the
  same rule: a write control is rendered only where `roleAtLeast` says the
  session may perform it. `Scan library` is `contributor`-and-above, and the
  button is hidden rather than disabled below that
  (`ui/review/ScanStorageAction.tsx`); the upload bar is `contributor`-and-above
  and lives in the Library body behind its own `canContribute` gate
  (`ui/UploadBar.tsx`); the active-work chip is read-only - it links to
  REVIEW → Operations and offers no Cancel and no Undo, because acting on work
  is the queue's job (`ui/ActiveWorkChip.tsx`,
  `ui/operations/useActiveWork.ts`). Nothing contribute-only or write-only is a
  view of its own, so the admin destination is the only one a role can be
  refused. Settings is configuration only and, since `Mf-qiaf`, it is split by
  threshold rather than mixing them: `Import sources` is the admin-only server
  mount configuration, while `Enrichment sources` (the remember-cookies toggle
  and the two cookie cards) is open to every role because it writes nothing but
  this browser's settings; the mixed surfaces are REVIEW → Imports running, which hides the
  folder-scan panel below `editor` while the read-only mount-import history (the
  newest `mount-import` operation row) stays for every role that may read
  `GET /operations`, and REVIEW → Trash, which is readable by every role that
  may read `GET /trash` while the purge is available to no one below `admin`
  (and is MFA-gated as well). The audit and storage `NotPermitted` states from
  Mf-5tyz are unchanged.
* **The delete confirmations name a destination, not a Settings section.**
  `ui/AssetDeleteDialog.tsx` and `ui/FolderDeleteDialog.tsx` now say REVIEW →
  Trash where they used to say Settings → Storage, and restoring remains manual:
  there is no restore control in the UI, only the instruction to move an entry
  back into the storage folder and rescan the library in REVIEW → Missing files.
* **Audit.** Every audited action now writes one row (one per affected asset on
  the batch routes) in the same transaction as the mutation, so an audit write
  failure is a failed mutation - fail-closed, except for the one filesystem-only
  action (`trash.purge`), which is fail-loud. That costs
  one insert per audited action and grants nothing new: the actor is the
  principal the request already carried, or `local` when auth is disabled.
  `GET /audit` is an admin read; the rail's Audit entry is offered only
  when `/me` reports `admin`, and a non-admin who reaches `/audit` anyway
  gets a not-permitted state while the API still answers 403 - the client is not
  the security boundary. Details in [`AUDIT.md`](AUDIT.md).

## Non-goals (owned by other tickets)

* Mf-arm6 - per-asset ownership (editors act on all assets until then).

## Migrations

None for roles. `users.role` and `users.disabled` already exist (migration 005);
the roles ticket adds enforcement and the mutation path, not schema.

Migration 006 (`audit_events`) belongs to Mf-s3z0 and adds no permission column;
it is described in [`AUDIT.md`](AUDIT.md).

Migration 010 (`oidc_identities`) belongs to Mf-4c24 and adds no permission
column either. It adds one table — `(issuer, subject)` under a unique
constraint, the local `user_id`, and the timestamps — which is what makes an
external identity a persisted fact rather than a claim compared at login time.
No role is stored there: the account's role stays on `users.role`, so a claim
set can never be the authority for what an SSO user may do.

Migration 011 (`session_rotation_history`) belongs to Mf-7op4 and adds no
permission column. It appends two nullable columns to `sessions` —
`previous_refresh_token_hash` (one superseded hash, never a token) and
`rotated_at` — plus a non-unique index on the former. They back the one-
generation grace window in ADR 0007; the session routes themselves needed no
schema change, because `device`, `user_agent` and `client_ip` have been recorded
since migration 005.

Migration 012 (`mfa_totp`) belongs to Mf-lg02 and adds no permission column
either. It appends three nullable columns to `users` — `totp_secret` (AES-256-GCM
ciphertext under an `AUTH_SECRET` subkey; NULL means not enrolled),
`totp_enrolled_at` and `totp_last_step` (the counter of the last accepted TOTP
code) —
one nullable column to `sessions` (`mfa_verified_at`, the per-session proof the
admin policy reads), and a `mfa_recovery_codes` table with a unique
`(user_id, code_hmac)` index. Every object is `IF NOT EXISTS`/`_add_column`
guarded, so re-applying 012 is harmless. The schema and the reasoning are in
[ADR 0008](../curiarium/docs/adr/0008-mfa-totp-enrolment.md).
