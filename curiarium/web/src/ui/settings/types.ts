import {
  FolderInput,
  FolderTree,
  Globe,
  Link2,
  Monitor,
  Palette,
  Plug,
  ShieldCheck,
  Tags,
  Users,
  type LucideIcon,
} from "lucide-react";

import { roleAtLeast, type Role } from "../../lib/auth";

export type Section =
  | "root"
  | "appearance"
  | "apps"
  | "network"
  | "storage"
  | "curator"
  | "enrichment"
  | "imports"
  | "sessions"
  | "mfa"
  | "users";

/** Every section token, so the URL's token can be recognised without a second
 *  list to keep in step. `root` is the Settings index itself. The four tokens
 *  that merged into `appearance`, `apps` and `enrichment` are deliberately
 *  absent: a bookmark for one of them is unknown, and the screen replaces it
 *  with `/settings`. */
export const SECTIONS: readonly Section[] = [
  "root",
  "appearance",
  "apps",
  "network",
  "storage",
  "curator",
  "enrichment",
  "imports",
  "sessions",
  "mfa",
  "users",
];

/** Whether a URL token names a section. Anything else is an unknown section the
 *  screen replaces with `/settings`. */
export function isSection(token: string): token is Section {
  return (SECTIONS as readonly string[]).includes(token);
}

/**
 * One index row.
 *
 * `group` is the heading it sits under; the group order is the order the table
 * first names it, so there is no second list to keep in step. The same table
 * feeds the index, the section list beside every section and the page subtitle,
 * which is why a row carries the icon and the subtitle as well as the label.
 */
export type SectionRow = {
  group: string;
  token: Section;
  label: string;
  /** The one line under the title on the index: what this section configures. */
  summary: string;
  /** The one quiet line under the page title once the section is open. */
  subtitle: string;
  /** The row's own icon; decorative, so every call site marks it `aria-hidden`. */
  icon: LucideIcon;
  /** Admin-only rows are absent for every role below admin, and an unknown
   *  (null) role fails closed: the same `roleAtLeast` rule as the rest of the app. */
  adminOnly: boolean;
};

/**
 * The index, in reading order: the four groups SCREENS §8 names, in the mockup's
 * order. A group whose every row is hidden is not rendered at all, which is why
 * `Administration` is absent for a non-admin.
 */
export const SECTION_ROWS: readonly SectionRow[] = [
  {
    group: "This browser",
    token: "appearance",
    label: "Appearance",
    summary: "Theme, density and when previews are drawn",
    subtitle: "Stored in this browser only. Changes apply immediately.",
    icon: Palette,
    adminOnly: false,
  },
  {
    group: "This browser",
    token: "network",
    label: "Reverse proxy",
    summary: "The public address this browser uses for the API",
    subtitle: "Point the app at your public domain.",
    icon: Globe,
    adminOnly: false,
  },
  {
    group: "Library & imports",
    token: "apps",
    label: "Connected apps",
    summary: "The slicer and laser app behind the Open in buttons",
    subtitle: "Choose the slicer and the laser app the Open in buttons launch.",
    icon: Plug,
    adminOnly: false,
  },
  {
    group: "Library & imports",
    token: "enrichment",
    label: "Enrichment sources",
    summary: "Cookies for MakerWorld and Thingiverse lookups",
    subtitle: "The optional import-cookie workarounds used when importing and enriching free models.",
    icon: Link2,
    adminOnly: false,
  },
  {
    group: "Library & imports",
    token: "imports",
    label: "Import sources",
    summary: "Mounted folders the server can import from",
    subtitle: "Mount-import options the server reads at startup.",
    icon: FolderInput,
    adminOnly: true,
  },
  {
    group: "Library & imports",
    token: "storage",
    label: "Storage structure",
    summary: "How new files are laid out on disk, and snapshots",
    subtitle: "Choose how managed model files are organized on disk.",
    icon: FolderTree,
    adminOnly: true,
  },
  {
    group: "Library & imports",
    token: "curator",
    label: "Curator tunables",
    summary: "How the Curator names makers and systems",
    subtitle: "Thresholds the Curator uses when it proposes a maker or system.",
    icon: Tags,
    adminOnly: true,
  },
  {
    group: "Account",
    token: "sessions",
    label: "Sessions",
    summary: "Devices signed in to this account",
    subtitle: "Devices that hold a session for this account.",
    icon: Monitor,
    adminOnly: false,
  },
  {
    group: "Account",
    token: "mfa",
    label: "Two-factor authentication",
    summary: "Codes from an authenticator app",
    subtitle: "A second factor on top of your password.",
    icon: ShieldCheck,
    adminOnly: false,
  },
  {
    group: "Administration",
    token: "users",
    label: "Users",
    summary: "Accounts, roles and password resets",
    subtitle: "Accounts that can sign in to this vault.",
    icon: Users,
    adminOnly: true,
  },
];

/** One heading's worth of rows, in reading order. */
export type SectionGroup = { title: string; rows: SectionRow[] };

/**
 * The rows this role may open, grouped in the order the table first names each
 * heading. A group with no visible row is never created, which is why a
 * below-admin role sees no Administration.
 *
 * The index and the section list both call this, so the two can never disagree
 * about what the operator has and in what order.
 */
export function visibleGroups(role: Role | null): SectionGroup[] {
  const groups: SectionGroup[] = [];
  for (const row of SECTION_ROWS) {
    if (row.adminOnly && !roleAtLeast(role, "admin")) continue;
    const group = groups.find(existing => existing.title === row.group);
    if (group) group.rows.push(row);
    else groups.push({ title: row.group, rows: [row] });
  }
  return groups;
}

/** The row for a section this role may open; `null` for the index, an unknown
 *  token, or an admin-only row this role cannot see. */
export function sectionRow(section: Section, role: Role | null): SectionRow | null {
  const row = SECTION_ROWS.find(candidate => candidate.token === section);
  if (row === undefined) return null;
  if (row.adminOnly && !roleAtLeast(role, "admin")) return null;
  return row;
}

/** The trail label for a section: null when the token names no row (the index)
 *  or names an admin-only row this role cannot see, so a viewer never learns an
 *  admin section's name from the trail. */
export function sectionLabel(section: Section, role: Role | null): string | null {
  return sectionRow(section, role)?.label ?? null;
}
