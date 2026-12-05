import type { MouseEvent, ReactElement } from "react";

import type { Role } from "../../lib/auth";
import { isPlainLeftClick } from "../../lib/navigation";
import { settingsHref } from "../../lib/route";
import Link from "../Link";
import SectionLabel from "../primitives/SectionLabel";
import { visibleGroups, type Section } from "./types";

type Props = {
  /** `null` until `/me` answers; an unknown role fails closed on admin-only rows. */
  role: Role | null;
  /** The section being shown. It is marked, never made a link to itself. */
  current: Section;
  /** Ask `Settings` to move. It goes through `requestExit`, so a draft is never
   *  abandoned without the discard dialog. */
  onNavigate: (event: MouseEvent<HTMLAnchorElement>, next: Section) => void;
};

/** A heading id that survives the space in "Library & imports". */
function groupSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * The section list that sits beside every section: one way between sections that
 * does not have to pass back through the index.
 *
 * It is the same grouped table the index renders (`visibleGroups`), so it can
 * never offer a section the index does not or in a different order, and a
 * below-admin role sees no Administration heading here either.
 *
 * The current section is a `<span aria-current="page">` and not an `<a>`: a link
 * to where you already are is a tab stop that does nothing, and the marked item
 * is the one thing in the list that must not navigate. Every other entry is one
 * real `<a href>` with the plain-left-click handling the index rows use, so
 * Ctrl/middle-click still open a new tab natively.
 */
export default function SettingsSectionNav({ role, current, onNavigate }: Props): ReactElement {
  function handleClick(event: MouseEvent<HTMLAnchorElement>, next: Section): void {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onNavigate(event, next);
  }

  return (
    <nav aria-label="Settings sections" className="settings-nav">
      {visibleGroups(role).map(group => {
        const id = `settings-nav-${groupSlug(group.title)}`;
        return (
          <section key={group.title} aria-labelledby={id}>
            <h2 id={id}>
              <SectionLabel>{group.title}</SectionLabel>
            </h2>
            <ul>
              {group.rows.map(row => (
                <li key={row.token}>
                  {row.token === current ? (
                    <span aria-current="page">{row.label}</span>
                  ) : (
                    <Link
                      to={settingsHref(row.token)}
                      onClick={event => handleClick(event, row.token)}
                    >
                      {row.label}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </nav>
  );
}
