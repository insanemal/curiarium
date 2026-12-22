# 0016. Settings is an index, and a draft is guarded

**Status:** Accepted

**Accepted:** 2026-12-03

**Implementation:** ticket `Mf-qiaf` (the last of the six UI-overhaul slices), on
the shell from [ADR 0012](0012-client-routes-for-destinations.md) and the
destinations from [ADR 0011](0011-review-is-a-destination-for-work-queues.md).

**Implements:** the owner's IA decision that Settings is a stable configuration
destination with a local section index, and "Do not repeat identity on Settings
home" (`.plans/archive/plans-before-2026-12-23/ui-overhaul/IA-PROPOSAL.md`, decisions 13 and 15).

## Context

By slice 5 Settings had become an addressable destination
(`/settings/:section`, [ADR 0012](0012-client-routes-for-destinations.md)) but its
body had not caught up with the rest of the overhaul. Three things were wrong,
and each one was a different kind of wrong:

* **It repeated an answer the shell already gave.** The root menu opened with a
  "Signed in as …" panel built from a second set of props (`username`, `kind`)
  threaded through `App`. The status bar states the identity, its role and how
  the session was authenticated - including `auth disabled` when the server
  attributes nobody - from the same `/me` read everything else uses. A second
  copy is not a second opinion; it is a second opportunity to disagree, and it
  did: the panel could not see an auth-disabled session's role the way the bar
  does.
* **It presented ten parallel root cards as if they were ten equal decisions.**
  Four of them were halves of two decisions: Theme and Model previews are both
  per-browser look-and-feel, and Slicer and Engraving are both "which helper app
  answers this file kind". Import sources mixed an admin-only *server* setting
  (the mount) with a per-browser cookie workaround that every role may set, so
  the section as a whole had to be reached by everyone while half of it had to
  be refused to them.
* **A section move silently threw the operator's typing away.** Going Back, or
  clicking a rail destination, re-seeded every draft from the saved settings in
  an effect keyed on the section. Typing a storage template and pressing Back
  discarded it with no question and no notice.

## Decision

**1. One table, one index, and the retired tokens become unknown.** The set of
sections is `types.ts`'s `SECTION_ROWS`, which is the only ordered list: each row
carries its group heading, token, label, summary and `adminOnly`, and the groups
are emitted in the order the table first names each heading. A group whose every
row is hidden is not rendered at all, so a below-admin role sees no
"Administration" heading and no reserved space. The nine surviving tokens are
`appearance`, `apps`, `network`, `enrichment`, `imports`, `sessions`, `mfa`,
`storage`, `users`; the four that merged (`theme`, `previews`, `slicer`,
`engraving`) are **absent** from `SECTIONS`, so `isSection()` makes them unknown
and the existing unknown-token path replaces the URL with `/settings`.
`lib/route.ts` is deliberately unchanged: it never knew the section set
(`parseRoute` carries the token verbatim), which is exactly why retiring a token
is a one-file change. `audit` is not a token and never was - Audit is its own
destination with its own rail gate (decision 15), and `/settings/audit` is a typo
that lands on the index like any other.

**2. Every row is one real link, and the screen owns the move.** A row is an
`<a href="/settings/…">` (`ui/Link.tsx`), so it is inspectable, copyable,
openable in a new tab and reachable by any assistive technology that understands
links - one tab stop per row, no `tabindex`, no button. A plain primary click is
refused by the index and handed to the screen (`onRowClick` -> `requestExit`),
because only the screen knows whether a draft is in the way; a modified click is
left entirely to the browser.

**3. Identity leaves Settings.** `Settings` no longer takes `kind`, and the root
menu no longer takes `username`; the status bar is the only statement of who is
signed in, and `UsersSection` still receives `username` because it marks the
operator's own row. `App.tsx` loses one prop and nothing else in the shell moves.

**4. Two sections were merged, and two were split by permission.** `Appearance`
(`AppearanceSection`) owns the six theme radios and the three preview modes;
`Connected apps` (`ConnectedAppsSection`) owns the slicer and engraving panels,
each with its own updater so one key can never write the other. `Import sources`
is now `MountImportCard` alone and is **admin-only**; the remember-cookies toggle
and the two cookie cards moved to `Enrichment sources`, which every role may open
because a cookie is per-browser configuration and not an API write. That is a
behaviour change stated rather than hidden: a non-admin bookmark to
`/settings/imports` now lands on `NotPermitted` instead of the cookie cards.

**5. A draft is a fact about the screen, so the screen keeps it and asks.**
`settings/drafts.ts` is a pure function of the drafts and the saved settings:
the reverse-proxy URL (`trim(draft) !== saved`), an import cookie (`editing &&
draft !== saved` - a read-only textarea mirrors the saved value and is not a
draft), and the storage template (admin only, `trim(draft) !== initial`). While
any of them is dirty, every exit - a section's Back button and an index row -
goes through `requestExit`, which opens the one `ConfirmDialog` the app already
owns: `Discard` resets the drafts and then moves, `Keep editing` (or Escape)
stays and puts the caret back on the field that holds the draft.

**6. What the guard cannot do, it does not pretend to do.** The rail, browser
Back/Forward and closing the tab are `App`'s `navigate`/`popstate` and the
browser's own, not this screen's; blocking them would need knowledge of the shell
that this ticket forbids. So a move the screen did not initiate **keeps** the
draft - the re-seed effects that used to discard it are deleted - and the index
reports it with `Resume` and `Discard`. "Dirty-edit protection" here covers the
screen's own exits plus a reported, resumable draft; it does not cover a closed
tab, and nothing says it does.

**7. `ConfirmDialog` traps Tab with the shared ring.** It was the last modal
surface with a key handler of its own: Escape (first, in-tree, and still
swallowed while `busy`) and nothing else, so Tab walked out of an `aria-modal`
dialog into the page behind it. Tab now goes through `wrapTab(root,
DRAWER_TABBABLE_SELECTOR, event)` from `lib/focusTrap.ts` - the same ring the
folder drawer, `FolderPicker` and `ZipImportModal` use - and `wrapTab` returns
early on `defaultPrevented`, so a nested surface that claims the key still wins.
No prop, accessible name or busy behaviour changed: eight production call sites
(logout, grid delete, supporting files, the asset page, the project landing,
trash purge, snapshot delete, user retire) share this primitive.

**8. The storage template's draft lives apart from the server value.**
`useStorageSettings` keeps `draft: string | null` beside `serverTemplate`, and
`template` is `draft ?? serverTemplate`. A load refreshes the server value and
leaves the draft alone; a save takes the draft and clears it. The plan's phrasing
was "the load is active only when the template is not dirty"; that gate is
rejected on measurement rather than taste, because the same boolean flips false
the instant a save lands, which re-runs the load effect, issues a second
`GET /settings/storage` and blanks the "Storage structure saved" confirmation
that is still on screen. Two states have neither problem, and the public
`StorageSettingsState` shape is unchanged, so `StorageSection.tsx` did not move.

## Consequences

* `Settings.tsx` has no early returns: the body is computed and rendered as
  `{body}{dialog}`, so the confirmation can sit over whichever section is showing
  and the guard's state survives a section move (the screen is keyed per
  destination, `routeKey`, so moving between sections does not remount it).
* The section list, its labels, its summaries and its gates are one table. Adding
  a section is one row plus one arm in the body switch; a row with no
  `adminOnly` gate is offered to every known role, and an unknown (`null`) role
  fails closed on the admin-only rows, as everywhere else in the app.
* `enrichment` is a new address and `imports` became admin-only; both are
  additive to the URL map's existing tolerance of an unknown token, so no route
  code changed.
* Focus restoration names the field by a per-section selector
  (`draftFieldSelector`) instead of a `data-draft-field` attribute: the three
  field components (`NetworkSection`, `StorageSection`, `ImportCookiesCard`) are
  outside this slice's touch set, so the attribute could not be added to the
  inputs they render. The behaviour is pinned by the test, not by the selector.
* The `ConfirmDialog` family traps Tab now; a caller that puts a `<select>` or a
  `<textarea>` in a dialog body would be outside the selector's member list, and
  no body holds one today.
* The zero state is honest in both directions: a section that looks reachable
  renders content for the roles that may open it (`/settings/<token>` deep links
  are tested over all nine), and every retired token replaces rather than
  rendering a blank pane.
