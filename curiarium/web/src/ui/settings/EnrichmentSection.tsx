import type { ReactElement } from "react";

import type { AppSettings } from "../../lib/settings";
import ImportCookiesCard from "./ImportCookiesCard";
import type { CookieDraft } from "./ImportsSection";
import SectionHeader from "./SectionHeader";

type Props = {
  settings: AppSettings;
  onChange: (next: AppSettings) => void;
  makerworld: CookieDraft;
  thingiverse: CookieDraft;
  onBack: () => void;
};

/** The import-cookie workarounds are per-browser configuration, not a server
 *  file layout, so they are open to every role and separate from the admin-only
 *  mount-import card. */
export default function EnrichmentSection({
  settings,
  onChange,
  makerworld,
  thingiverse,
  onBack,
}: Props): ReactElement {
  function updateImports(patch: Partial<AppSettings["imports"]>): void {
    onChange({
      ...settings,
      imports: {
        ...settings.imports,
        ...patch,
      },
    });
  }

  function updateMakerWorld(patch: Partial<AppSettings["makerworld"]>): void {
    onChange({
      ...settings,
      makerworld: {
        ...settings.makerworld,
        ...patch,
      },
    });
  }

  function updateThingiverse(patch: Partial<AppSettings["thingiverse"]>): void {
    onChange({
      ...settings,
      thingiverse: {
        ...settings.thingiverse,
        ...patch,
      },
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <SectionHeader
        title="Enrichment sources"
        subtitle="The optional import-cookie workarounds used when importing and enriching free models."
        onBack={onBack}
      />

      <div className="rounded-lg border border-panel bg-panel-soft p-4 flex flex-col gap-2">
        <label className="text-xs flex items-center gap-2">
          <input
            type="checkbox"
            checked={settings.imports.rememberCookies}
            onChange={e => updateImports({ rememberCookies: e.target.checked })}
            className="accent-current"
          />
          Remember import cookies on this device
        </label>
        <p className="text-xs opacity-70">
          {settings.imports.rememberCookies
            ? "Stored in this browser until you clear it."
            : "Forgotten when you close this tab."}
        </p>
      </div>

      <ImportCookiesCard
        label="MakerWorld"
        summary="Optional rate-limit workaround for free MakerWorld models."
        description="Paste the Cookie header from a logged-in makerworld.com request only to skip anonymous download limits on free models. Never used for paid content - paid or account-gated files are yours to supply, not ours to fetch."
        placeholder="example: mw_session=...; mw_token=...;"
        draft={makerworld.draft}
        editing={makerworld.editing}
        setDraft={makerworld.setDraft}
        setEditing={makerworld.setEditing}
        onSave={cookie => updateMakerWorld({ cookie })}
      />

      <ImportCookiesCard
        label="Thingiverse"
        summary="Optional rate-limit workaround for free Thingiverse models, on import and enrich."
        description="Paste your Thingiverse Cookie header only to get past the anonymous rate limit when importing or enriching free models. Never used for paid content - paid or account-gated files are yours to supply, not ours to fetch."
        placeholder="example: cf_clearance=...; PHPSESSID=...;"
        draft={thingiverse.draft}
        editing={thingiverse.editing}
        setDraft={thingiverse.setDraft}
        setEditing={thingiverse.setEditing}
        onSave={cookie => updateThingiverse({ cookie })}
      />
    </div>
  );
}
