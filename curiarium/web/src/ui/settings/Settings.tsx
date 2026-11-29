import React from "react";
import { roleAtLeast, type Role } from "../../lib/auth";
import type { AppSettings } from "../../lib/settings";
import NotPermitted from "../NotPermitted";
import EngravingSection from "./EngravingSection";
import ImportsSection from "./ImportsSection";
import MfaSection from "./MfaSection";
import NetworkSection from "./NetworkSection";
import PreviewsSection from "./PreviewsSection";
import SessionsSection from "./SessionsSection";
import SettingsRootMenu from "./SettingsRootMenu";
import SlicerSection from "./SlicerSection";
import StorageSection from "./StorageSection";
import ThemeSection from "./ThemeSection";
import UsersSection from "./UsersSection";
import { isSection, type Section } from "./types";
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
  kind?: string | null;
  /** The section the URL names. `null` is the root menu. */
  section: string | null;
  /** Ask the host to navigate: `null` = the Settings root. The host turns it
   *  into a `replace` navigation when the current section token is unknown. */
  onSectionChange: (section: Section | null) => void;
};

export default function Settings({
  settings,
  onChange,
  onUnauthorized,
  role = null,
  username = null,
  kind = null,
  section: sectionToken,
  onSectionChange,
}: Props) {
  const isAdmin = roleAtLeast(role, "admin");
  // The URL carries the section token verbatim (`lib/route.ts` does not know
  // the section set), so this screen is the only place it is validated. An
  // unknown token shows the root menu while the host replaces the URL, and the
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

  React.useEffect(() => {
    if (section !== "imports") return;
    setMakerworldDraft(settings.makerworld.cookie || "");
    setThingiverseDraft(settings.thingiverse.cookie || "");
    setMakerworldEditing(!settings.makerworld.cookie);
    setThingiverseEditing(!settings.thingiverse.cookie);
  }, [section, settings.makerworld.cookie, settings.thingiverse.cookie]);

  const mount = useMountImportSettings({ section, onUnauthorized, enabled: isAdmin });

  React.useEffect(() => {
    if (section !== "network") return;
    setNetworkDraft(settings.network.publicUrl || "");
  }, [section, settings.network.publicUrl]);

  const storage = useStorageSettings({ section, onUnauthorized, enabled: isAdmin });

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

  const updateNetwork = (patch: Partial<AppSettings["network"]>) => {
    onChange({
      ...settings,
      network: {
        ...settings.network,
        ...patch,
      },
    });
  };

  if (section === "slicer") {
    return <SlicerSection settings={settings} onChange={onChange} onBack={() => onSectionChange(null)} />;
  }

  if (section === "engraving") {
    return <EngravingSection settings={settings} onChange={onChange} onBack={() => onSectionChange(null)} />;
  }

  if (section === "theme") {
    return <ThemeSection settings={settings} onChange={onChange} onBack={() => onSectionChange(null)} />;
  }

  if (section === "network") {
    return (
      <NetworkSection
        settings={settings}
        networkDraft={networkDraft}
        setNetworkDraft={setNetworkDraft}
        updateNetwork={updateNetwork}
        onBack={() => onSectionChange(null)}
      />
    );
  }

  if (section === "storage" && !isAdmin) {
    return <NotPermitted />;
  }

  if (section === "storage") {
    return (
      <StorageSection
        storage={storage}
        onUnauthorized={onUnauthorized}
        onBack={() => onSectionChange(null)}
      />
    );
  }

  if (section === "users" && !isAdmin) {
    return <NotPermitted />;
  }

  if (section === "users") {
    return (
      <UsersSection
        username={username}
        onBack={() => onSectionChange(null)}
        onUnauthorized={onUnauthorized}
      />
    );
  }

  if (section === "previews") {
    return <PreviewsSection settings={settings} onChange={onChange} onBack={() => onSectionChange(null)} />;
  }

  if (section === "sessions") {
    return (
      <SessionsSection onBack={() => onSectionChange(null)} onUnauthorized={onUnauthorized} />
    );
  }

  if (section === "mfa") {
    return (
      <MfaSection
        role={role}
        onBack={() => onSectionChange(null)}
        onUnauthorized={onUnauthorized}
      />
    );
  }

  if (section === "imports") {
    return (
      <ImportsSection
        settings={settings}
        onChange={onChange}
        mount={mount}
        isAdmin={isAdmin}
        makerworld={{
          draft: makerworldDraft,
          editing: makerworldEditing,
          setDraft: setMakerworldDraft,
          setEditing: setMakerworldEditing,
        }}
        thingiverse={{
          draft: thingiverseDraft,
          editing: thingiverseEditing,
          setDraft: setThingiverseDraft,
          setEditing: setThingiverseEditing,
        }}
        onBack={() => onSectionChange(null)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <SettingsRootMenu
        username={username}
        kind={kind} onOpen={onSectionChange} role={role} />
    </div>
  );
}
