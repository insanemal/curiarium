import { roleAtLeast, type Role } from "../../lib/auth";

export type Section =
  | "root"
  | "appearance"
  | "apps"
  | "network"
  | "storage"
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

/** One index row. `group` is the heading it sits under; the group order is the
 *  order the table first names it, so there is no second list to keep in step. */
export type SectionRow = {
  group: string;
  token: Section;
  label: string;
  summary: string;
  /** Admin-only rows are absent for every role below admin, and an unknown
   *  (null) role fails closed: the same `roleAtLeast` rule as the rest of the app. */
  adminOnly: boolean;
};

/** The index, in reading order. A group whose every row is hidden is not
 *  rendered at all, which is why `Administration` is absent for a non-admin. */
export const SECTION_ROWS: readonly SectionRow[] = [
  {
    group: "This browser",
    token: "appearance",
    label: "Appearance",
    summary: "Pick one of six themes, how tightly the cards and rows pack, and when previews are generated.",
    adminOnly: false,
  },
  {
    group: "This browser",
    token: "network",
    label: "Reverse Proxy",
    summary: "Set the domain for proxied access.",
    adminOnly: false,
  },
  {
    group: "Connected apps",
    token: "apps",
    label: "Connected apps",
    summary: "Choose the slicer and the laser app the Open in buttons launch.",
    adminOnly: false,
  },
  {
    group: "Imports",
    token: "enrichment",
    label: "Enrichment sources",
    summary: "The optional import-cookie workarounds used by imports and enrich.",
    adminOnly: false,
  },
  {
    group: "Imports",
    token: "imports",
    label: "Import sources",
    summary: "Set the mount-import options the server reads at startup.",
    adminOnly: true,
  },
  {
    group: "Account",
    token: "sessions",
    label: "Sessions",
    summary: "See the devices signed in to this account and sign them out.",
    adminOnly: false,
  },
  {
    group: "Account",
    token: "mfa",
    label: "Two-factor authentication",
    summary: "Add an authenticator code on top of your password.",
    adminOnly: false,
  },
  {
    group: "Administration",
    token: "storage",
    label: "Storage Structure",
    summary:
      "Organize files with folders, model names, creators, and tags. Use Projects to group files.",
    adminOnly: true,
  },
  {
    group: "Administration",
    token: "users",
    label: "Users",
    summary: "Create accounts, change their roles, disable them, and reset passwords.",
    adminOnly: true,
  },
];

/** The trail label for a section: null when the token names no row (the index)
 *  or names an admin-only row this role cannot see, so a viewer never learns an
 *  admin section's name from the trail. */
export function sectionLabel(section: Section, role: Role | null): string | null {
  const row = SECTION_ROWS.find(candidate => candidate.token === section);
  if (row === undefined) return null;
  if (row.adminOnly && !roleAtLeast(role, "admin")) return null;
  return row.label;
}
