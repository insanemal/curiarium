import { ChevronRight } from "lucide-react";
import React, { type MouseEvent, type ReactElement } from "react";

import { engineTriple, getCuratorStatus } from "../../lib/api/curator";

import type { Role } from "../../lib/auth";
import { useDensityMode } from "../../lib/density";
import { isPlainLeftClick } from "../../lib/navigation";
import { settingsHref } from "../../lib/route";
import type { AppSettings } from "../../lib/settings";
import Link from "../Link";
import Button from "../primitives/Button";
import SectionLabel from "../primitives/SectionLabel";
import type { Draft } from "./drafts";
import SettingsFooter from "./SettingsFooter";
import { settingsValues } from "./settingsValues";
import { visibleGroups, type Section } from "./types";

type Props = {
  /** `null` until `/me` answers; an unknown role fails closed on admin-only rows. */
  role?: Role | null;
  settings: AppSettings;
  /** `/health`'s `auth_required`; drives the account rows and the footer. */
  authRequired?: boolean;
  /** `/health`'s `ok`; drives the footer. */
  apiUp?: boolean | null;
  onRowClick: (event: MouseEvent<HTMLAnchorElement>, section: Section) => void;
  /** The drafts a move abandoned; reported here so they are not lost silently. */
  drafts?: readonly Draft[];
  onResume: (section: Section) => void;
  onDiscard: () => void;
};

/** A heading id that survives the space in "Library & imports". */
function groupSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * The Settings index: the four groups of SCREENS §8 as one list 720px wide.
 *
 * Every row is 52px and says icon · title · description · current value ·
 * chevron. The current value is the whole point of the redesign - it answers
 * "what is set now?" without opening anything - so it is derived in
 * `settingsValues.ts` from state the client already holds, and a value that has
 * not been read prints an en dash with the reason in its `title` instead of a
 * guess.
 *
 * One real `<a href>` per row, so the destination is inspectable, copyable and
 * openable in a new tab. Ctrl/cmd/middle-click keep the browser's own behaviour;
 * only the plain click that means "navigate in this tab" is taken, and taking it
 * is what `defaultPrevented` tells `Link` to stand down for.
 */
export default function SettingsRootMenu({
  role = null,
  settings,
  authRequired = true,
  apiUp = null,
  onRowClick,
  drafts = [],
  onResume,
  onDiscard,
}: Props): ReactElement {
  const density = useDensityMode();
  const values = settingsValues({ settings, density, authRequired });
  // The Curator's versions are separate facts, so they are read from their own
  // route rather than folded into `/health`. A failure renders nothing extra:
  // an unread engine triple must not look like a version claim.
  const [engine, setEngine] = React.useState<string | null>(null);
  React.useEffect(() => {
    let live = true;
    void getCuratorStatus()
      .then(status => {
        if (live) setEngine(engineTriple(status));
      })
      .catch(() => {
        /* an unread engine triple is absent, never fabricated */
      });
    return () => {
      live = false;
    };
  }, []);

  function handleRowClick(event: MouseEvent<HTMLAnchorElement>, section: Section): void {
    if (!isPlainLeftClick(event)) return;
    event.preventDefault();
    onRowClick(event, section);
  }

  return (
    <div className="flex flex-col gap-4">
      {drafts.length > 0 && (
        <div
          role="status"
          className="rounded-lg border border-panel bg-panel-soft px-4 py-3 text-sm flex flex-col gap-2 settings-index"
        >
          <span>
            <strong>Unsaved changes are kept.</strong> Leaving this screen did not discard them.
          </span>
          <ul className="flex flex-col gap-1">
            {drafts.map(draft => (
              <li key={draft.section} className="flex items-center gap-2">
                <span>{draft.label}</span>
                <Button size="sm" onClick={() => onResume(draft.section)}>
                  Resume
                </Button>
              </li>
            ))}
          </ul>
          <div>
            <Button size="sm" onClick={onDiscard}>
              Discard
            </Button>
          </div>
        </div>
      )}

      <nav aria-label="Settings sections" className="settings-index">
        {visibleGroups(role).map(group => {
          const id = `settings-group-${groupSlug(group.title)}`;
          return (
            <section key={group.title} aria-labelledby={id} className="settings-group">
              <h2 id={id}>
                <SectionLabel>{group.title}</SectionLabel>
              </h2>
              <ul className="settings-rows">
                {group.rows.map(row => {
                  const Icon = row.icon;
                  const value = values[row.token];
                  return (
                    <li key={row.token}>
                      <Link
                        to={settingsHref(row.token)}
                        onClick={event => handleRowClick(event, row.token)}
                        className="settings-row"
                      >
                        <Icon className="settings-row-icon" aria-hidden="true" />
                        <span className="settings-row-text">
                          <span className="settings-row-title">{row.label}</span>
                          <span className="settings-row-desc">{row.summary}</span>
                        </span>
                        {/* The value is a fact about state, so it is not a link
                            of its own; a title explains an unread one. */}
                        <span className="settings-row-value" title={value.title}>
                          {value.text}
                        </span>
                        <ChevronRight className="settings-row-chevron" aria-hidden="true" />
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </nav>

      <SettingsFooter
        apiUp={apiUp}
        authRequired={authRequired}
        engine={engine}
        className="settings-index"
      />
    </div>
  );
}
