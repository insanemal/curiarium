# Design: the interface

**Status:** built, from version 6.4 on. These are the rules the screens follow. The colour
values live in `curiarium/web/src/index.css`, and tests check their contrast
(`src/lib/palette.test.ts`). Where this page and the code differ on a detail, the code wins.

---

## 1. Principles (the tie-breakers)

1. **Say what it is, then what you can do.** Every page has one `h1`, one meta line of facts, and its actions at the right-hand end of the title row. The primary action is labelled with its outcome: "Add 171 files", not "Apply".
2. **Count honestly, in one place.** A number appears with its scope ("33 awaiting", "+20 not in project"). If two places show the same number, they read it from the same field. Unknown is `–`. A filter that hides rows shows how many it hides.
3. **Dense but calm.** Use a 13px UI text size, 36px rows (28px compact), hairline dividers in place of boxes, and colour only where it means something. Whitespace is for grouping, not for decoration.
4. **The accent means "act here or you are here".** That covers primary buttons, the current location, selection, links and focus. Nothing else is accent-coloured: not headings, not labels, not secondary text.
5. **Status colours mean status.** Danger, warning and success appear only on state: missing, blocked, failed, done. They never appear on decoration.
6. **No flourish.** No gradients, glows or glass. No transforms on hover. Motion appears only where it explains a change (§7).

---

## 2. Colour

### 2.1 Roles

The new semantic tokens are defined **beside** the legacy ones. In every theme block, the legacy tokens stay literal (hex or `rgba()`), because `palette.test.ts` parses them as literals.

| role | token | what it is for | legacy name it replaces / aliases |
|---|---|---|---|
| Canvas | `--mv-surface-0` | page background behind content | `--mv-bg` (gradient removed, same selector) |
| Surface | `--mv-surface-1` | rail, top bar, cards, panels, tables on panels | `--mv-panel` (now opaque, `rgba(…,1)`) |
| Raised | `--mv-surface-2` | menus, popovers, dialogs, toasts, the selection bar | `--mv-panel-strong` |
| Sunken | `--mv-surface-sunken` | inputs, preview wells, code, segmented-control track | `--mv-panel-soft` (for inputs) |
| Hover wash | `--mv-hover` | row and ghost-button hover (translucent) | `--mv-panel-soft` (for hover) |
| Selected wash | `--mv-selected` | selected rows, current nav row | `--mv-accent-soft` |
| Divider | `--mv-border` | between rows; hairlines | `--mv-border` |
| Outline | `--mv-border-strong` | card and panel edges, secondary-button edge | `--mv-border-strong` |
| Control outline | `--mv-border-control` | **input, checkbox, radio, toggle edges: ≥ 3:1** | *new* |
| Text | `--mv-text` | names, values, headings | `--mv-text` |
| Text, secondary | `--mv-text-muted` | labels, descriptions, secondary cells | `--mv-text-muted` (desaturated) |
| Text, tertiary | `--mv-text-subtle` | meta, counts, placeholders, column headers: **still ≥ 4.5:1** | `--mv-text-subtle` (raised to AA) |
| Accent | `--mv-accent`, `-strong`, `-soft`, `-border`, `-contrast` | primary, current, selection, links | unchanged roles |
| Focus | `--mv-focus-ring` | the one ring | unchanged |
| Danger | `--mv-danger`, `-soft`, `-solid`, `-contrast` | missing, failed, destructive | *new*, replaces 108 hard-coded `red/emerald/amber` utilities |
| Warning | `--mv-warning`, `-soft` | blocked, pending, needs attention | *new* |
| Success | `--mv-success`, `-soft` | done, ready | *new* |
| Overlay | `--mv-scrim`, `--mv-shadow-pop` | behind dialogs and sheets; under raised surfaces | `--mv-panel-overlay`, ad-hoc `bg-black/70 backdrop-blur-sm` ×8 |

**Elevation rule.** In dark themes, elevation is shown by a lighter surface plus one outline (`surface-0 < surface-1 < surface-2`). Only `surface-2` gets a shadow. In Light, `surface-1` and `surface-2` are both white, and elevation comes from the outline plus `--mv-shadow-pop`. **No translucency anywhere, and no `backdrop-filter`.**

**Dashed borders mean exactly one thing:** *an empty slot you can fill.* That covers a filter chip not yet applied and a drop target. They are not used for "parsed from file" or "licence unknown".

### 2.2 The six themes

"System" picks Light or Dark from the OS, so there are **five palette blocks**. Their values are in `curiarium/web/src/index.css`:

| theme | surfaces 0 / 1 / 2 | text / muted / subtle | accent (unchanged) | character |
|---|---|---|---|---|
| **Neon Purple** (default) | `#09070f` / `#120e1c` / `#1a1528` | `#f1ecf9` / `#b8afc9` / `#918aa6` | `#c77dff` | Near-black with a violet cast. Neutral-ish secondary text, so the accent is the only purple that shouts. |
| Neon Green | `#060a06` / `#0c130c` / `#121b11` | `#e8f8dc` / `#a9c49c` / `#86a27a` | `#b6ff2b` | Same structure, green cast. |
| Neon Blue | `#060a11` / `#0c121d` / `#121a29` | `#e6f1fb` / `#a8bad0` / `#8496ad` | `#74d4ff` | Same structure, blue cast. |
| Dark | `#0b0c0f` / `#13151a` / `#1a1d23` | `#eef0f4` / `#aeb4bf` / `#8a909c` | `#c77dff` | Neutral grey, purple accent. |
| Light | `#f5f4f8` / `#ffffff` / `#ffffff` | `#16131d` / `#4d4859` / `#676176` | `#8b3cc7` | Cool off-white canvas, white cards. |

The accent tokens keep **exactly** their current values in every theme. The work is in the neutrals around them.

### 2.3 What must stay AA, and how it's checked

`curiarium/web/src/lib/palette.test.ts` reads the theme blocks and checks each text and background pair in every theme.

- **All 125 pairs passed when this was designed;** `palette.test.ts` keeps checking them.

Minimum ratios as designed, worst theme in brackets:

| pair | min | target |
|---|---:|---:|
| text-subtle on canvas / surface-1 / surface-2 / sunken | 5.09 (Light, sunken) | 4.5 |
| text-muted on a selected row · text-subtle on a hovered row | 7.12 (Dark) · 5.11 (Dark) | 4.5 |
| danger / warning / success text on surface-1 | 5.34 (Light success) | 4.5 |
| status text on its own soft fill (badges): danger · warning · success | 5.62 · 5.25 · **4.66** (all Light) | 4.5 |
| white-on-danger button (`danger-contrast` on `danger-solid`) | 5.07 (Purple) | 4.5 |
| control outline on surface-1 / sunken | 3.06 (Light, sunken) | 3.0 (WCAG 1.4.11) |
| accent on surfaces; accent-contrast on accent | 5.88 (Light) | 4.5 |

**PLAN phase 1 adds these pairs to `palette.test.ts`'s `CONTRAST_CHECKS`** and the new tokens to `REQUIRED_TOKENS`. Until then, the test can't catch a future regression in text or border contrast.

---

## 3. Typography

**Family.** Today no family is declared, so the UI renders in whatever `ui-sans-serif` resolves to on each OS. On this Linux box that's Noto Sans; on Windows it's Segoe; on a Mac it's SF. Proposal: self-host **IBM Plex Sans** (400/500/600) and **IBM Plex Mono** (400/500), both OFL. Plex has:
- tabular figures by default;
- a distinguishable `Il1` and `0O`, which matters for filenames like `0-1.stl`, `01_Wizard_v5.4`, `PlayTile - 1x1 - Full`;
- a slightly technical character that suits a workshop tool without being cute.

**Measured cost:** Latin subset woff2, 22.6 + 24.2 + 24.3 KB for sans and 14.7 + 14.9 KB for mono, **100.7 KB total**.

**Scale.** Seven steps, from `--mv-text-2xs` to `--mv-text-2xl`:

| token | size / line | weight | tracking | used for |
|---|---|---|---|---|
| `2xs` | 11 / 14 | 600 | +0.02em | table column headers, tree dividers, kbd hints. **Sentence case, not uppercase** (exception: tree dividers, which are tiny landmarks) |
| `xs` | 12 / 16 | 400–500 | 0 | meta lines, counts, chips, badges, breadcrumbs, helper text |
| `sm` | **13 / 18** | 400 · 500 for names · 600 for emphasis | 0 | **the default**: body UI, rows, nav, buttons, inputs, menus |
| `md` | 14 / 20 | 400 | 0 | prose (descriptions, dialog body, explanations) |
| `lg` | 16 / 22 | 600 | −0.01em | section titles, dialog titles, inspector object name |
| `xl` | 20 / 26 | 600 | −0.015em | **page `h1`** on every destination |
| `2xl` | 24 / 30 | 600 | −0.02em | object `h1` on the asset and project pages |

**Rules.**
- **One `h1` per page.** It's the page or object name, and route-change focus goes to it (`tabIndex=-1`), not to a Back button.
- Headings go `h1` → `h2` (section, `lg`) → `h3` (group, `sm`/600). There are no uppercase headings.
- **Weights: 400, 500 and 600 only.** 500 is for names in rows and for buttons. 600 is for headings and the selected count.
- **Inputs are 13px**, except under `@media (pointer: coarse)` where they become 16px so iOS doesn't zoom.
- **Mono** is for paths, filenames on detail views, template tokens and IDs, at 12px (11px inside dense meta). Never use mono for workflow names: "Library scan", not `library-scan`.

**Numbers and counts.**
- Every number is set with `font-variant-numeric: tabular-nums` (`.num`). Columns of numbers are right-aligned.
- **Thousands separators** (`4,014`, `2,684`) everywhere except IDs and years.
- **Units** sit one space after the value. Sizes use the existing binary math: one decimal under 100 (`5.2 MB`, `24.6 KB`), whole numbers above (`446 MB`), and bytes whole (`65 B`). Show exact bytes only on the asset page: `5.2 MB (5,423,279 bytes)`.
- **A count always names what it counts** unless its column header does: "33 awaiting", "+20 not in project", "0 running".
- **Unknown count:** `–` (en dash) with a `title` saying why. **Unknown value:** the word "Not set" in `text-subtle`, and nothing else. "Not recorded", "No notes yet" and `-` all retire.
- **Dates:** in tables, `30 Nov 2026, 10:13` (no seconds). Within 24 hours use relative time ("just now", "12 min ago") with the absolute time in the `title`. On detail views, seconds only where they matter (operation step timing).

---

## 4. Spacing and layout

**Scale (4px grid):** `0, 2, 4, 6, 8, 12, 16, 20, 24, 32, 40, 48` → `--mv-space-*`, which is Tailwind's default `0.5 / 1 / 1.5 / 2 / 3 / 4 / 5 / 6 / 8 / 10 / 12`. Nothing in between, so `px-2.5`, `py-1.5` and `p-[13px]` go.

| thing | value |
|---|---|
| Top bar height | **44px** (`--mv-topbar-h`) |
| Rail width | **264px** (`--mv-rail-w`). Tree indent 14px per level. |
| Rail row | 30px (26px compact) |
| Page gutter | 24px (16px compact, and below 1024px wide) |
| Page top padding | 16px. Breadcrumb 20px tall, then title |
| Section rhythm | 24px between sections, 12px between a section title and its content, 8px between related controls |
| Toolbar | min 40px tall, gap 8px, sticky at the top of the scroll area |
| Inspector (right panel) | 380px (asset), 400px (review detail) |
| Max widths | prose 68ch · settings and forms 720px · grids and tables full width |
| Radii | `sm` 4px (chips, checkboxes, row thumbs), `md` 6px (controls, cards, rows, menus' items), `lg` 10px (menus, dialogs, toasts). Pills only for filter chips and the work chip. |

**Page anatomy** (every destination):

```
crumbs (only when depth ≥ 2)                                     12px, text-subtle
h1 Title  count                                    [secondary] [secondary] [Primary]
meta · meta · meta                                               12px, text-muted
───────────────────────────────────────────── optional banner (one at most) ─────
[search] [sort] [filter chips…]                      summary  [view toggle]   ← sticky toolbar
content
```

---

## 5. Density

Density stays a browser-local preference (`data-density` on `<html>`). It now drives every repeated length, not just cards:

| token | comfortable | compact | used by |
|---|---:|---:|---|
| `--mv-control-h` | 32px | 28px | buttons, inputs, selects |
| `--mv-control-h-sm` | 26px | 24px | small buttons, chips, icon buttons |
| `--mv-row-h` | 36px | 28px | every table / list row |
| `--mv-row-thumb` | 28px | 20px | row thumbnails and type tiles |
| `--mv-rail-row-h` | 30px | 26px | rail destinations and tree rows |
| `--mv-card-min` | 176px | 140px | grid column minimum (`auto-fill`) |
| `--mv-card-pad` | 10px | 8px | card body padding |
| `--mv-gutter` | 24px | 16px | page side padding |
| `--mv-section-gap` | 24px | 16px | vertical rhythm |

**What that buys at 1440×900** (measured on the design mockups): the Library grid shows **18** (comfortable) or **21** (compact, 7 columns). Lists show about 20 rows (comfortable) or 26 (compact). `lib/virtualGrid.ts` derives its row estimate from the same numbers.

---

## 6. Components

The default size is 32px tall (comfortable). Every interactive component has these states: rest · hover · focus-visible (the global ring) · active/pressed · disabled · and, where it applies, selected/current, loading, invalid.

### 6.1 Buttons

| variant | look | use |
|---|---|---|
| **Primary** | `accent` fill, `accent-contrast` text | **one per view region**: the outcome of the page ("Add files", "Download", "Extract and create project · 14 files"). |
| **Secondary** | `surface-1` fill, `border-strong` edge | other real actions in the title row or panel. |
| **Ghost** | no fill; `text-muted` → `text` on hover with `hover` wash | toolbars, selection bar, inline "Edit", "Dismiss". |
| **Danger** | `danger-solid` fill, `danger-contrast` text | **only inside the confirm dialog** for the destructive outcome. |
| **Danger ghost** | `danger` text, `danger-soft` on hover | "Delete…" as an entry point (menus, selection bar). |
| **Icon** | square, `control-h`, ghost or secondary | must have `aria-label` **and** a `title` tooltip. |
| **Split** | primary + chevron menu | "Add files ▾" (file / folder / ZIP / link). One door, four sources. |

- **Sizes:** default (32), `sm` (26), `icon`.
- **Label rules:** verb + object + count when known ("Delete 3 files", "Add 171 files"). An ellipsis `…` means *asks before acting*. No ALL CAPS.
- **Disabled:** `surface-sunken` fill, `text-subtle` text, `not-allowed` cursor. **No opacity tricks.** A disabled button must have an adjacent reason or a `title` ("Turn on a slicer in Settings › Connected apps"). If there's no reason a user could act on, **don't render the button**. Disabled primary buttons are not allowed.
- **Loading:** keep the label, replace the icon with a 14px spinner, set `aria-busy`, keep the width.

### 6.2 Inputs, selects, toggles

- **Text field:** `surface-sunken` fill and a `border-control` edge, which gives 3:1 contrast. Leading icon optional, and a trailing `kbd` hint (`/`) for the page search. Label above at 12px/500 `text-muted`. Hint below at 12px `text-subtle`. Invalid state: `danger` edge plus a message below, wired with `aria-describedby`.
- **Search** sets its *scope* in the placeholder: "Search 60 files", "Filter folders", "Filter by name or path".
- **Select:** shows the setting name inside the control (`Sort  Name ⇅`, `Status  Any ▾`), so no separate floating label is needed. Native `<select>` is fine wherever a native menu suffices. A custom listbox only where there are rich options.
- **Segmented control:** 2–7 mutually exclusive options, each with its count. A radiogroup with roving tabindex: one tab stop, arrows move *and* select, because changing a view filter is cheap and reversible. Used for view mode, queue filters, density and preview mode.
- **Checkbox / radio / toggle:** 16px, `border-control` edge. Toggles only for settings that apply immediately; checkboxes for selection and form fields. Tri-state header checkbox for "select all".
- **Filter chip:** dashed when not applied ("+ Tag"), solid accent-soft when applied ("Tag: dragons ×"). Removing it is one click.

### 6.3 Chips, tags, badges

- **Tag** (user tags, groups in a plan): `surface-2` fill, `border` edge, 12px, 4px radius.
- **Badge** (state): 20px tall, 12px/500, icon + word. **Never colour alone**. Tones:

| tone | examples |
|---|---|
| neutral | "Licence unknown", "Not scanned", "Low confidence" |
| accent | "Running" (with spinner) |
| success | "Done", "Ready" |
| warning | "Extract first", "+20 not in project", "Blocked" |
| danger | "Missing", "Failed" |

- **Count** (in nav, tabs, titles): plain `text-subtle` tabular number. The *attention* variant (accent-soft pill) is only for "needs a decision" counts. Its predicate is the list's predicate, and its `title` names it ("33 bundles awaiting a decision").

### 6.4 Cards (asset and project grid)

```
┌──────────────────────┐   preview: square, surface-sunken
│☐                   ⋯ │   ☐ and ⋯ appear on hover/focus/when anything is selected;
│        [icon]        │   always visible on touch (pointer: coarse)
│        STL           │   type tile: kind icon + extension + one honest line
│   Not rendered yet   │     "Not rendered yet" (could have a preview) | "No preview for ZIP"
│ ⚠ Missing            │   state badge bottom-left (danger), art desaturated, text NOT dimmed
├──────────────────────┤
│ 0-1                  │   name 13/500, one line, full filename in title
│ Model · STL · 24.6 KB│   facts 12 text-subtle: kind · ext · size
└──────────────────────┘
```

- **Removed from the card:** the filename line (it repeats the name), "No tags", and the "Select" label.
- Click the card to open the asset page. The checkbox selects; shift-click selects a range. The `⋯` menu holds Open, Download, Add to project…, Move…, Rename…, then a divider and Delete…. Write items render only for roles that can write.
- **Selected:** 1px accent edge plus a 1px accent outline. The selection bar appears (§6.5).
- The grid uses `repeat(auto-fill, minmax(var(--mv-card-min), 1fr))`, so a wider window gets *more* columns.

### 6.5 List rows, tables, selection bar

- **Table:** sticky 30px header (11px/600 `text-subtle`, sentence case, with a sort indicator on the sorted column). Rows are `--mv-row-h` with a 1px `border` divider and no zebra striping. Numbers right-aligned. Name cell = row thumb (28px: thumbnail, or a mono 8px extension tile) + name (13/500). Truncate with an ellipsis and give the full text in `title`.
- Row states: hover wash; **selected** = `--mv-selected`; **current** (the one shown in the inspector) = selected plus a 3px accent inset bar on the first cell.
- **Keyboard:** a table that supports selection is a grid with one tab stop. Arrows move, Space toggles selection, Enter opens, `j`/`k` move the inspector in queues. This follows the APG grid pattern with roving tabindex.
- **Selection bar:** *replaces* the toolbar at the same height, so nothing shifts. Contents: tri-state checkbox · "3 selected" · Select all N · Clear | Move… · Edit tags & details… · Add to project… · Download | (spacer) Delete…. It's `surface-2` with an accent outline, sticky, and labelled `role="toolbar" aria-label="3 files selected"`. Inputs (target folder, tag text) move into the dialogs those actions open.
- **Grouped rows:** a group header row (chevron + name + count) is a disclosure button. Collapsed groups still count their rows.

### 6.6 Tabs, breadcrumbs, tree

- **Tabs** (Review queues): underlined, 36px, label + count. Selected = `text` + 2px accent underline. **APG tabs with manual activation** (arrows move focus, Enter/Space activates), one tab stop. This is what Review already does; only the look changes.
- **Breadcrumbs:** 12px. Rendered only at depth ≥ 2. Every crumb is a link except the last, which is plain text. When the opener differs from the parent (an asset opened from "All files"), a leading **"← All files"** back link sits before the crumbs, separated by a divider. That replaces the separate Back button.
- **Tree** (folder rail, project groups): APG tree with roving tabindex, one tab stop. Rows are `--mv-rail-row-h`, chevron 16px, folder icon 15px, indent 14px per level. Current = selected wash; the accent bar only on the innermost current item. In the project tree, **pending** groups (files in the folder but not in the project) sit under their own divider, with a warning-tone "+N" count.

### 6.7 Menus, popovers, dialogs, toasts

- **Menu:** `surface-2`, radius 10, padding 4, shadow-pop. Items 30px with icon + label + right-aligned shortcut. Danger items last, after a divider. APG menu button: arrows, Home/End, typeahead, Escape returns focus to the trigger.
- **Popover** (work chip, account): the same surface. Non-modal, closes on outside click or Escape, never traps focus.
- **Dialog:** `surface-2`, radius 10, width S 400 / M 520 / L 800, scrim `--mv-scrim`. **No blur.**
  - Head: title (16/600) phrased as the question ("Delete 3 files?").
  - Body: 14px, **consequences as at most three bullets**; extra detail goes in a `<details>` ("How to restore"). Today the delete dialog has up to 7 paragraphs.
  - Foot: right-aligned, safe action left ("Keep files"), outcome right ("Delete 3 files").
  - Always via `lib/focusTrap.ts`. Initial focus on the safe button for destructive dialogs, on the first field for forms. Escape closes the topmost dialog only. No native `alert`/`confirm`, guarded by `noNativeDialogs.test.ts`.
- **Toast:** bottom-right, 360px, `surface-2`. Icon + title + one line + at most one action ("Undo", "Retry"). 5s for success, sticky for errors, pauses on hover/focus, `role="status"` (`alert` for errors). The upload queue joins this same bottom-right stack, above the toasts (Q9).

### 6.8 Banners, empty, loading, error

| state | component | rule |
|---|---|---|
| Page-level notice | **Banner**: one line, icon + text + at most two actions; tone neutral/warning/danger | at most **one** per page, under the title; never a full card |
| Empty | **Empty**: 24px icon, one bold line, one sentence, at most one action | says what would appear here and how; never stacked with an error |
| Filtered to nothing | **Empty** variant | names the query and the count hidden: "249 files hidden by the search · 1 filter on" + "Clear search and filters" |
| Loading | **Skeleton** rows or cards **with the exact geometry** of the real thing | no layout shift when data lands; shimmer off under reduced motion; spinner only inside buttons and badges |
| Error | **Banner (danger)** inline, keeps the last good data visible, offers Retry, says when the data is from | no red paragraph text on its own |
| Unknown | `–` + `title` | never 0, never blank |
| Nothing rendered | `null` | no wrapper, no gap; components return `null`, never an empty `div` |

### 6.9 Icons

- **lucide-react**, already a dependency, so nothing new.
- Stroke 1.75. Sizes: **14** (inside dense rows, chips, small buttons), **16** (default: buttons, nav, menus), **20** (page-level, object placeholders), **24–28** (empty states, type tiles).
- Icons always sit with a label, except icon buttons, which need `aria-label` plus `title`.
- One icon per concept:

| concept | icon |
|---|---|
| model | `box` |
| image | `image` |
| archive | `archive` |
| document | `file-text` |
| folder | `folder` |
| project | `package` |
| review | `list-checks` |
| settings | `sliders-horizontal` |
| audit | `scroll-text` |
| add files | `upload` |
| download | `download` |
| delete | `trash-2` |
| undo | `undo-2` |

### 6.10 Focus ring

Unchanged: one 2px `--mv-focus-ring` outline at a 2px offset, from **the one** `:focus-visible` rule that `noPrivateFocusRing.test.ts` guards. The new field wrapper (`.field`) joins that rule's selector list as `.field:has(:focus-visible)`, exactly as `.sidebar-search` does today, and `.field :focus` joins the one outline-suppression list. That is the only edit the guard's expected selectors need. After navigation, code moves focus to the page `h1` (`tabIndex=-1`), not to "Back". **No outline suppression on the `h1`.** Browsers only match `:focus-visible` on programmatic focus when the user arrived by keyboard, so mouse users see no ring and keyboard users see where they landed.

---

## 7. Motion

Only these, all through `--mv-dur-*` and `--mv-ease` (`cubic-bezier(.2,0,0,1)`), and all set to 0 under `prefers-reduced-motion`:

| what | duration | why |
|---|---|---|
| Hover/press colour on buttons, rows, chips | 120ms | feedback, no movement |
| Menu / popover open | 160ms: opacity + 4px translate from the trigger side | shows where it came from |
| Disclosure chevron rotation | 160ms | links the click to the expansion |
| Dialog open | 220ms: scrim fade + dialog scale .98 → 1 | separates layers |
| Selection bar replacing the toolbar | 160ms cross-fade, same height | explains why the toolbar changed |
| Row added by a finished operation | 1.2s fade of `--mv-selected` to transparent | answers "what just changed?" |
| Skeleton shimmer | 1.4s linear | "still loading" |

**Not allowed:** hover lifts (`translateY`), animated heights on long lists, page transitions, glows, spinners outside buttons and badges.

---

## 8. Do / don't for the implementer

**Do**
- Add a token before adding a colour. If the colour is a state, it is `--mv-danger|warning|success`.
- Build from the primitives (`Button`, `Field`, `Select`, `Segmented`, `Badge`, `Table`, `Panel`, `Banner`, `Empty`, `Skeleton`, `Dialog`, `Menu`). If one doesn't fit, extend it rather than inlining a class string.
- Read every count from the same selector as the list it describes, and print what it counts.
- Label actions with their outcome and count. Put the primary action at the right end of the title row.
- Give every page one `h1` and focus it on navigation.
- Render `null` for absent things.
- Gate write controls on role before rendering them, so viewers never see them.

**Don't**
- Use `opacity` to show disabled, missing or secondary. Use tokens. (Exception: desaturating preview *art* on a missing card.)
- Use uppercase for headings, or put accent colour on text that isn't a link, the current location or a count needing attention.
- Show a disabled primary button. Remove the button or explain it.
- Hide rows to tidy a list. Show filters with counts instead.
- Put a second "Back" next to a breadcrumb, or a second "Add files" anywhere.
- Use `backdrop-filter`, `radial-gradient` backgrounds, `box-shadow` glows, or `translateY` on hover.
- Write copy that explains the implementation ("the library keeps no reverse read…"). Say what the user can do.
- Name a helper `confirm(…)` or `alert(…)`. `noNativeDialogs.test.ts` matches the bare call regardless of what it means.
