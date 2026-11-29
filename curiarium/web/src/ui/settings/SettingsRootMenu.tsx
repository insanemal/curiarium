import type { MouseEvent, ReactElement } from "react";

import { roleAtLeast, type Role } from "../../lib/auth";
import { isPlainLeftClick } from "../../lib/navigation";
import { settingsHref } from "../../lib/route";
import Link from "../Link";
import type { Draft } from "./drafts";
import { SECTION_ROWS, type Section, type SectionRow } from "./types";

type Props = {
  /** `null` until `/me` answers; an unknown role fails closed on admin-only rows. */
  role?: Role | null;
  onRowClick: (event: MouseEvent<HTMLAnchorElement>, section: Section) => void;
  /** The drafts a move abandoned; reported here so they are not lost silently. */
  drafts?: readonly Draft[];
  onResume: (section: Section) => void;
  onDiscard: () => void;
};

type Group = { title: string; rows: SectionRow[] };

/** The visible rows, grouped in the order the table first names each heading so
 *  there is no second list to keep in step. A group with no visible row is
 *  never created, which is why a below-admin role sees no Administration. */
function visibleGroups(role: Role | null): Group[] {
  const groups: Group[] = [];
  for (const row of SECTION_ROWS) {
    if (row.adminOnly && !roleAtLeast(role, "admin")) continue;
    const group = groups.find(existing => existing.title === row.group);
    if (group) group.rows.push(row);
    else groups.push({ title: row.group, rows: [row] });
  }
  return groups;
}

/** A heading id that survives the space in "This browser". */
function groupSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export default function SettingsRootMenu({
  role = null,
  onRowClick,
  drafts = [],
  onResume,
  onDiscard,
}: Props): ReactElement {
  // One real `<a href>` per row, so the destination is inspectable, copyable and
  // openable in a new tab. Ctrl/cmd/middle-click keep the browser's own
  // behaviour; only the plain click that means "navigate in this tab" is taken,
  // and taking it is what `defaultPrevented` tells `Link` to stand down for.
  function handleRowClick(event: MouseEvent<HTMLAnchorElement>, section: Section): void {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onRowClick(event, section);
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-2xl font-semibold">Settings</h1>
        <p className="text-sm opacity-70">Configuration for this vault and this browser.</p>
      </div>

      {drafts.length > 0 && (
        <div
          role="status"
          className="rounded-lg border border-panel bg-panel-soft px-4 py-3 text-sm flex flex-col gap-2"
        >
          <span>
            <strong>Unsaved changes are kept.</strong> Leaving this screen did not discard them.
          </span>
          <ul className="flex flex-col gap-1">
            {drafts.map(draft => (
              <li key={draft.section} className="flex items-center gap-2">
                <span>{draft.label}</span>
                <button
                  className="text-xs px-2 py-1 rounded-md border border-panel-strong"
                  onClick={() => onResume(draft.section)}
                >
                  Resume
                </button>
              </li>
            ))}
          </ul>
          <div>
            <button
              className="text-xs px-2 py-1 rounded-md border border-panel-strong"
              onClick={onDiscard}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      <nav aria-label="Settings sections" className="flex flex-col gap-4">
        {visibleGroups(role).map(group => {
          const id = `settings-group-${groupSlug(group.title)}`;
          return (
            <section key={group.title} aria-labelledby={id} className="flex flex-col gap-2">
              <h2 id={id} className="text-xs uppercase tracking-wide text-muted">
                {group.title}
              </h2>
              <ul className="flex flex-col gap-2">
                {group.rows.map(row => (
                  <li key={row.token}>
                    <Link
                      to={settingsHref(row.token)}
                      onClick={event => handleRowClick(event, row.token)}
                      className="flex flex-col gap-1 rounded-lg border border-panel bg-panel-soft p-4 hover:shadow"
                    >
                      <span className="text-lg font-semibold">{row.label}</span>
                      <span className="text-sm opacity-70">{row.summary}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </nav>

      <p data-testid="app-version" className="text-xs text-muted">
        Curiarium {__APP_VERSION__}
      </p>
    </div>
  );
}
