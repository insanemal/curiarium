import React from "react";
import { roleAtLeast, type Role } from "../../lib/auth";
import type { AppSettings } from "../../lib/settings";
import { type Crumb } from "../Breadcrumbs";
import PageHeader from "../primitives/PageHeader";
import ConfirmDialog from "../ConfirmDialog";
import NotPermitted from "../NotPermitted";
import AppearanceSection from "./AppearanceSection";
import ConnectedAppsSection from "./ConnectedAppsSection";
import CuratorTunablesSection from "./CuratorTunablesSection";
import { dirtyDrafts, type Draft } from "./drafts";
import EnrichmentSection from "./EnrichmentSection";
import ImportsSection from "./ImportsSection";
import MfaSection from "./MfaSection";
import NetworkSection from "./NetworkSection";
import SessionsSection from "./SessionsSection";
import SettingsRootMenu from "./SettingsRootMenu";
import SettingsSectionNav from "./SettingsSectionNav";
import StorageSection from "./StorageSection";
import UsersSection from "./UsersSection";
import { isSection, sectionRow, type Section } from "./types";
import { useCuratorTunables } from "./useCuratorTunables";
import { useMountImportSettings } from "./useMountImportSettings";
import { useStorageSettings } from "./useStorageSettings";

export type { Section };

type Props = {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
  onUnauthorized?: () => void;
  /** `null` until `/me` answers; admin-only sections stay hidden until then. */
  role?: Role | null;
  username?: string | null;
  /** `/health`'s `auth_required`, straight from the shell. When it is false the
   *  account sections state that fact instead of asking an API that answers 503. */
  authRequired?: boolean;
  /** `/health`'s `ok`; the index footer reports it. */
  apiUp?: boolean | null;
  /** The section the URL names. `null` is the Settings index. */
  section: string | null;
  /** Ask the host to navigate: `null` = the Settings root. The host turns it
   *  into a `replace` navigation when the current section token is unknown. */
  onSectionChange: (section: Section | null) => void;
};

/**
 * Where a cancelled exit puts the caret: the control that holds the replaced
 * section's draft. The field components are outside this slice's touch set, so
 * the screen names the control rather than asking each field to carry an
 * attribute; `enrichment` prefers an unlocked textarea, because a cookie draft
 * only exists while its card is being edited (`readOnly` follows `editing`).
 */
function draftFieldSelector(section: Section): string {
  switch (section) {
    case "network":
      return 'input[type="text"]';
    case "enrichment":
      return "textarea:not([readonly])";
    case "storage":
      return "input:not([type])";
    default:
      return "input, textarea";
  }
}

/** "the Reverse-proxy URL and the Storage template" — readable in a dialog body. */
function describeDrafts(drafts: readonly Draft[]): string {
  const names = drafts.map(draft => `the ${draft.label}`);
  if (names.length === 0) return "these changes";
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

export default function Settings({
  settings,
  onChange,
  onUnauthorized,
  role = null,
  username = null,
  authRequired = true,
  apiUp = null,
  section: sectionToken,
  onSectionChange,
}: Props) {
  const isAdmin = roleAtLeast(role, "admin");
  // The URL carries the section token verbatim (`lib/route.ts` does not know
  // the section set), so this screen is the only place it is validated. An
  // unknown token shows the index while the host replaces the URL, and the
  // ref makes that replacement fire once per token rather than on every render.
  const section: Section =
    sectionToken !== null && isSection(sectionToken) ? sectionToken : "root";
  const unknownToken =
    sectionToken !== null && !isSection(sectionToken) ? sectionToken : null;
  const reportedUnknownRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    if (unknownToken === null) {
      reportedUnknownRef.current = null;
      return;
    }
    if (reportedUnknownRef.current === unknownToken) return;
    reportedUnknownRef.current = unknownToken;
    onSectionChange(null);
  }, [unknownToken, onSectionChange]);

  const [makerworldDraft, setMakerworldDraft] = React.useState(settings.makerworld.cookie);
  const [thingiverseDraft, setThingiverseDraft] = React.useState(settings.thingiverse.cookie);
  const [makerworldEditing, setMakerworldEditing] = React.useState(!settings.makerworld.cookie);
  const [thingiverseEditing, setThingiverseEditing] = React.useState(!settings.thingiverse.cookie);
  const [networkDraft, setNetworkDraft] = React.useState(settings.network.publicUrl);
  /** The move a draft would abandon, held as an object so `next: null` (the
   *  index) is representable and distinguishable from "no pending exit". */
  const [pendingExit, setPendingExit] = React.useState<{ next: Section | null } | null>(null);
  const rootRef = React.useRef<HTMLDivElement>(null);
  /** The control that asked to leave, so staying can put the caret back on it
   *  when the draft's own field is gone (a Save button has nothing to re-focus). */
  const openerRef = React.useRef<Element | null>(null);

  const mount = useMountImportSettings({ section, onUnauthorized, enabled: isAdmin });
  const storage = useStorageSettings({ section, onUnauthorized, enabled: isAdmin });
  const curator = useCuratorTunables({ section, onUnauthorized, enabled: isAdmin });

  React.useEffect(() => {
    if (!makerworldEditing) {
      setMakerworldDraft(settings.makerworld.cookie || "");
    }
  }, [settings.makerworld.cookie, makerworldEditing]);

  React.useEffect(() => {
    if (!thingiverseEditing) {
      setThingiverseDraft(settings.thingiverse.cookie || "");
    }
  }, [settings.thingiverse.cookie, thingiverseEditing]);

  const drafts = dirtyDrafts({
    settings,
    role,
    networkDraft,
    makerworld: { draft: makerworldDraft, editing: makerworldEditing },
    thingiverse: { draft: thingiverseDraft, editing: thingiverseEditing },
    storage: { template: storage.template, initial: storage.initial },
    curator: { draft: curator.draft, initial: curator.initial },
  });

  function updateNetwork(patch: Partial<AppSettings["network"]>): void {
    onChange({
      ...settings,
      network: {
        ...settings.network,
        ...patch,
      },
    });
  }

  /** Leave this section; if a draft would be abandoned, ask first. */
  function requestExit(next: Section | null): void {
    if (drafts.length === 0) {
      onSectionChange(next);
      return;
    }
    openerRef.current = document.activeElement;
    setPendingExit({ next });
  }

  /** Stay: put the caret back where the draft is. */
  function cancelExit(): void {
    setPendingExit(null);
    const field = rootRef.current?.querySelector<HTMLElement>(draftFieldSelector(section));
    const opener = openerRef.current;
    if (field) field.focus();
    else if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
  }

  /**
   * The operator chose to throw the drafts away: reset them to the saved values,
   * then move. Resetting before the move means a return to the section shows the
   * saved value, not the abandoned typing.
   */
  function resetDrafts(): void {
    setNetworkDraft(settings.network.publicUrl || "");
    setMakerworldDraft(settings.makerworld.cookie || "");
    setMakerworldEditing(!settings.makerworld.cookie);
    setThingiverseDraft(settings.thingiverse.cookie || "");
    setThingiverseEditing(!settings.thingiverse.cookie);
    storage.setTemplate(storage.initial);
    curator.reset();
  }

  function confirmExit(): void {
    if (!pendingExit) return;
    resetDrafts();
    setPendingExit(null);
    onSectionChange(pendingExit.next);
  }

  const makerworld = {
    draft: makerworldDraft,
    editing: makerworldEditing,
    setDraft: setMakerworldDraft,
    setEditing: setMakerworldEditing,
  };
  const thingiverse = {
    draft: thingiverseDraft,
    editing: thingiverseEditing,
    setDraft: setThingiverseDraft,
    setEditing: setThingiverseEditing,
  };

  function sectionBody(): React.ReactElement {
    switch (section) {
      case "appearance":
        return <AppearanceSection settings={settings} onChange={onChange} />;
      case "apps":
        return <ConnectedAppsSection settings={settings} onChange={onChange} />;
      case "network":
        return (
          <NetworkSection
            settings={settings}
            networkDraft={networkDraft}
            setNetworkDraft={setNetworkDraft}
            updateNetwork={updateNetwork}
          />
        );
      case "enrichment":
        return (
          <EnrichmentSection
            settings={settings}
            onChange={onChange}
            makerworld={makerworld}
            thingiverse={thingiverse}
          />
        );
      case "imports":
        if (!isAdmin) return <NotPermitted heading={false} />;
        return <ImportsSection mount={mount} />;
      case "storage":
        if (!isAdmin) return <NotPermitted heading={false} />;
        return <StorageSection storage={storage} onUnauthorized={onUnauthorized} />;
      case "curator":
        if (!isAdmin) return <NotPermitted heading={false} />;
        return <CuratorTunablesSection state={curator} />;
      case "users":
        if (!isAdmin) return <NotPermitted heading={false} />;
        return (
          <UsersSection
            username={username}
            authRequired={authRequired}
            onUnauthorized={onUnauthorized}
          />
        );
      case "sessions":
        return <SessionsSection authRequired={authRequired} onUnauthorized={onUnauthorized} />;
      case "mfa":
        return (
          <MfaSection
            role={role}
            authRequired={authRequired}
            onUnauthorized={onUnauthorized}
          />
        );
      default:
        return (
          <SettingsRootMenu
            role={role}
            settings={settings}
            authRequired={authRequired}
            apiUp={apiUp}
            onRowClick={(event, next) => {
              // The row already stopped the plain click; the `void` keeps the
              // handler signature honest without re-preventing the default.
              void event;
              requestExit(next);
            }}
            drafts={drafts}
            onResume={next => onSectionChange(next)}
            onDiscard={resetDrafts}
          />
        );
    }
  }

  // Neither the trail nor the section list is a way out of a draft: the trail is
  // text only, and the list routes every move through `requestExit`, which is
  // what raises the discard dialog. A raw link in either place would abandon the
  // draft silently, which is the one thing this screen must not do.
  const row = sectionRow(section, role);
  const label = row?.label ?? null;
  const trail: Crumb[] =
    label === null ? [{ label: "Settings" }] : [{ label: "Settings" }, { label }];

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      {/* A null label is the index, an unknown token (which renders the index
          too) or a section this role may not open - in every one of those the
          trail stops at the destination the operator actually reached. */}
      {label === null ? (
        <PageHeader
          title="Settings"
          meta="Configuration for this vault and this browser."
        />
      ) : (
        <PageHeader crumbs={trail} title={label} meta={row?.subtitle} />
      )}
      {section === "root" ? (
        sectionBody()
      ) : (
        <div className="settings-layout">
          {/* Every section, including a refused admin one, keeps the list: it is
              the only in-page way to reach the sections this role may open. */}
          <SettingsSectionNav
            role={role}
            current={section}
            onNavigate={(event, next) => {
              void event;
              requestExit(next);
            }}
          />
          {sectionBody()}
        </div>
      )}
      {pendingExit && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          body={`Leaving will discard ${describeDrafts(drafts)}.`}
          confirmLabel="Discard"
          cancelLabel="Keep editing"
          danger
          onConfirm={confirmExit}
          onCancel={cancelExit}
        />
      )}
    </div>
  );
}
