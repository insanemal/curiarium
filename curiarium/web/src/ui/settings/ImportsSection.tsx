import type { ReactElement } from "react";

import MountImportCard from "./MountImportCard";
import type { MountImportSettingsState } from "./useMountImportSettings";

/** The draft each cookie card holds, owned by `Settings.tsx` so a section move
 *  can report it instead of silently re-seeding it. */
export type CookieDraft = {
  draft: string;
  editing: boolean;
  setDraft: (value: string) => void;
  setEditing: (value: boolean) => void;
};

type Props = {
  mount: MountImportSettingsState;
};

/** Import sources are admin-only configuration: the run history and the folder
 *  scan are work and live in REVIEW → Imports running, and the cookie
 *  workarounds live next door in Enrichment sources, where every role can set
 *  their own. */
export default function ImportsSection({ mount }: Props): ReactElement {
  return (
    <div className="flex flex-col gap-4">
      <MountImportCard {...mount} />
    </div>
  );
}
