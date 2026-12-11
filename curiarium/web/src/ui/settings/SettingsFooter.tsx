import type { ReactElement } from "react";

import { cn } from "../primitives/cn";

type Props = {
  /** `/health`'s `ok`: `true` answered, `false` failed, `null` not answered yet. */
  apiUp?: boolean | null;
  /** `/health`'s `auth_required`; App assumes `true` until `/health` answers. */
  authRequired?: boolean;
  /** The Curator's engine triple (`Curator 3 / reader 1 / rules 426f0e78`), a
   *  SEPARATE fact from the product version: a rule can move without a release. */
  engine?: string | null;
  className?: string;
};

/** What the API answered, in three states rather than two. */
function apiFact(apiUp: boolean | null): string {
  if (apiUp === null) return "API status unknown";
  return apiUp ? "API reachable" : "API unreachable";
}

function signInFact(authRequired: boolean): string {
  return authRequired ? "sign-in required on this deployment" : "sign-in disabled on this deployment";
}

/**
 * The deployment facts that belong to no single row: the version this browser is
 * running, whether the API answered, and whether this deployment asks anyone to
 * sign in.
 *
 * Every part is stated from what the shell already knows (`__APP_VERSION__`,
 * `/health`), and each degrades to its own honest wording rather than to a
 * cheerful default: an unanswered `/health` says so, and a failed one says that
 * too. `data-testid="app-version"` stays on the version itself so the existing
 * pin on it keeps naming the same thing.
 */
export default function SettingsFooter({
  apiUp = null,
  authRequired = true,
  engine = null,
  className,
}: Props): ReactElement {
  return (
    <p className={cn("settings-footer", className)} data-testid="settings-footer">
      <span data-testid="app-version">{`Curiarium ${__APP_VERSION__}`}</span>
      {` \u00b7 ${apiFact(apiUp)} \u00b7 ${signInFact(authRequired)}`}
      {engine !== null && <span data-testid="curator-engine">{` \u00b7 ${engine}`}</span>}
    </p>
  );
}
