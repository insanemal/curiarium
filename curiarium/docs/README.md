# Documentation index

What is authoritative, what is historical, and what to read when.

## Authoritative — describes the product as it is now

| Document | Read it for |
|---|---|
| [ARCHITECTURE_RUNBOOK.md](ARCHITECTURE_RUNBOOK.md) | How the system fits together, failure modes, recovery and upgrade procedures |
| [architecture/CONFIGURATION.md](architecture/CONFIGURATION.md) | Every environment variable: default, owner, effect |
| [architecture/REVERSE_PROXY.md](architecture/REVERSE_PROXY.md) | Exposing one hostname, header and body-size requirements |
| [DEVELOPMENT.md](DEVELOPMENT.md) | Local toolchains, the gates, migration rules |
| [THE_CURATOR.md](THE_CURATOR.md) | The feature page: the two shelves, the structure we aim for, the evidence it ranks, and what it refuses to do |
| [STAFF.md](STAFF.md) | The roster: six staff members, each mapped to the code that already does the job, and the one thing it will not do |
| [guides/truenas.md](guides/truenas.md) | Installing on TrueNAS as a Docker Compose custom app: datasets, permissions, `.env`, ZFS snapshots |
| [guides/cosmos.md](guides/cosmos.md) | Installing on Cosmos Cloud: template, env, route to web:5173, OIDC client, first admin |
| [adr/](adr/) | Decisions with their rationale — read these before changing a design |
| [../../docs/PERMISSIONS.md](../../docs/PERMISSIONS.md) | The role matrix, per route |
| [../../docs/AUDIT.md](../../docs/AUDIT.md) | Which actions are audited and why some are exempt |
| [../../docs/TICKET_WORKFLOW.md](../../docs/TICKET_WORKFLOW.md) | How work is gated and landed |
| [../../CONTRIBUTING.md](../../CONTRIBUTING.md) | For a new contributor: where documents and figures go, ADR rules, the gates — start here |
| [../../AGENTS.md](../../AGENTS.md) | Repo map, commands, guardrails |
| [../../README.md](../../README.md) | What the product is, quick start, configuration highlights |

### Architecture decision records

| ADR | Decision |
|---|---|
| [0001](adr/0001-canonical-compose-manifests.md) | Canonical compose manifests; the historic filename is an alias |
| [0002](adr/0002-versioned-sqlite-migrations.md) | An append-only, versioned SQLite migration ledger |
| [0003](adr/0003-retire-asset-collection.md) | `Asset.collection` is retired, not migrated, and never reused for projects |
| [0004](adr/0004-token-and-cookie-threat-model.md) | Token and cookie threat model |
| [0005](adr/0005-file-grant-urls.md) | File URLs carry short-lived, file-scoped grants |
| [0006](adr/0006-oidc-sso-flow-and-role-policy.md) | OIDC flow and the rule that claims can never mint an admin |
| [0007](adr/0007-session-lifecycle-and-refresh-replay.md) | Session lifecycle, refresh grace window, replay as compromise |
| [0008](adr/0008-mfa-totp-enrolment.md) | TOTP enrolment, recovery codes, the admin MFA policy |
| [0009](adr/0009-first-run-administrator-setup.md) | First-run administrator setup from the browser: an opt-in window that closes itself at the first enabled admin |
| [0010](adr/0010-vendor-bundle-detection.md) | Vendor bundles are detected from disk as a dry run and become one project each, with no migration and no stored candidate set |
| [0011](adr/0011-review-is-a-destination-for-work-queues.md) | Work queues live in a REVIEW destination shared by both modes, with one count coordinator and an unknown count shown as a dash |
| [0012](adr/0012-client-routes-for-destinations.md) | Destinations are URLs, parsed by a hand-rolled router: one status bar, navigation in the rail, and no routing dependency |
| [0014](adr/0014-project-contents-are-the-engines-groups.md) | A project's contents are the detection engine's nested groups, measured on read from the one route that already reads the marker and the disk |
| [0015](adr/0015-review-is-one-queue-with-no-direct-write-path.md) | A create is one queue with no direct write path: `POST /bundles/create` is deleted and a confirmed detection row is a `create-project` plan |
| [0016](adr/0016-settings-is-an-index-and-drafts-are-guarded.md) | Settings is one table rendered as an index of real links, its drafts are kept and asked about rather than re-seeded, and identity is stated only by the shell |
| [0017](adr/0017-a-planned-operation-ends-in-one-of-four-states.md) | A planned operation ends in one of four states, and "nothing to do" always states its reason and offers the door that can act |
| [0018](adr/0018-one-suffix-vocabulary.md) | One suffix vocabulary, so a format supported by one door is supported by every door, with rendering kept as a capability rather than an acceptance rule |
| [0019](adr/0019-a-write-transaction-never-spans-io.md) | A write transaction never spans filesystem I/O: the Curator pass commits at every boundary, and an exhausted write-lock retry is a retryable 503 |
| [0020](adr/0020-archive-drivers-and-backends.md) | An archive format declares a stable driver and an ordered backend list, with backend availability as a runtime state rather than a boot failure |

## Historical — kept for provenance, describes an earlier project

These were written for upstream's v5.1 gate process, before this fork diverged. They are
useful as archaeology and for the reasoning they preserve; they are **not** a description
of the current system, and their counts, schemas and roadmap are stale.

| Document | What it was |
|---|---|
| [archive/V5.1_SCOPE.md](archive/V5.1_SCOPE.md) | Upstream's v5.1 release contract |
| [archive/ROADMAP.md](archive/ROADMAP.md) | The v5.x roadmap as planned at the fork point |
| [archive/PRODUCT_STRATEGY.md](archive/PRODUCT_STRATEGY.md) | Product strategy for a multi-user service — superseded by the household scope |
| [archive/SUSTAINABILITY.md](archive/SUSTAINABILITY.md) | Sustainability and funding notes |
| [archive/Curiarium_v5.1_Competitive_Strategy(1).md](archive/Curiarium_v5.1_Competitive_Strategy(1).md) | Competitor survey |
| [archive/Curiarium_v5.1_Security_Analysis.md](archive/Curiarium_v5.1_Security_Analysis.md) | The long-form security analysis that seeded the hardening work |
| [archive/security/GATE_0_REVALIDATION.md](archive/security/GATE_0_REVALIDATION.md) | Security findings ledger from Gate 0 |
| [archive/evidence/gate-0/BASELINE.md](archive/evidence/gate-0/BASELINE.md) | Gate 0 baseline record |
| [archive/evidence/gate-0/RESULTS.md](archive/evidence/gate-0/RESULTS.md) | Gate 0 results record |
| [archive/Curiarium_GitIgnore_Audit.md](archive/Curiarium_GitIgnore_Audit.md) | The repository-ownership audit that removed 8,311 generated paths from git |

## Other

| Path | Contents |
|---|---|
| [../../docs/images/](../../docs/images/README.md) | Documentation figures, by topic — naming, sizes and the redaction rules a public repository requires |
| [../../docs/brand/](../../docs/brand/) | Brand sources: the AI reference, the originally supplied SVG, generated SVGs, and `build.py` which regenerates every asset |
| [../api/tests/fixtures/prepared/](../api/tests/fixtures/prepared/) | Fixtures for the prepared-print parser tests |
| [../slicer-bridge/README.md](../slicer-bridge/README.md) | Bridge installation and protocol |
| [../snapshot-sidecar/README.md](../snapshot-sidecar/README.md) | The opt-in BTRFS snapshot helper: when you need it, and the invariant that makes it work |

## Keeping this honest

Docs in this repo have drifted in predictable ways: version numbers, schema versions,
route counts, and image names. When you change behaviour, grep for the number you just
changed before you close the ticket. `make verify-version` guards the product version;
nothing guards the rest, so it is a review responsibility.
