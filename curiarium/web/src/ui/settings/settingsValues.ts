import type { Density } from "../../lib/density";
import {
  engraverLabelFor,
  slicerLabelFor,
  THEME_OPTIONS,
  type AppSettings,
} from "../../lib/settings";
import type { Section } from "./types";

/**
 * The "current value" column of the Settings index.
 *
 * The rule this module exists to enforce: a row may only print something the
 * client actually holds. Everything below comes from `AppSettings`, from the
 * browser's density preference, or from `/health`'s `auth_required` - the three
 * reads the shell already made before it rendered. Nothing is fetched here, and
 * nothing is invented: a value that lives on the server behind an admin-only
 * section prints as an en dash with a `title` that says where to read it
 * (`UNREAD_VALUE`), never as a plausible-looking default.
 */

/** The one sentence that makes sign-in-off a fact rather than a mystery. The
 *  deployment switch is `AUTH_MODE` (`README.md` §Configuration, `curiarium/api/
 *  auth.py`), read once at API startup. */
export const SIGN_IN_OFF_TURN_ON =
  "Set AUTH_MODE=local (or both, or oidc) on the API with a username and password, then restart it to turn sign-in on.";

/** The title on a row whose value this screen has not read. */
export const UNREAD_VALUE = {
  imports: "The mount path is a server setting. Open Import sources to read it.",
  storage: "The storage template is a server setting. Open Storage structure to read it.",
  curator: "The Curator's thresholds are server settings. Open Curator tunables to read them.",
} as const;

/** What a row prints, plus the `title` that explains it when it cannot be read. */
export type SettingsValue = { text: string; title?: string };

export type SettingsValueInputs = {
  settings: AppSettings;
  density: Density;
  /** `/health`'s `auth_required`. Until `/health` answers, App assumes `true`,
   *  so this is never "unknown" - the row prints the sign-in-on wording. */
  authRequired: boolean;
};

const NOT_SET = "Not set";
const EN_DASH = "\u2013";

function themeLabelOf(settings: AppSettings): string {
  const selected = settings.theme.selected;
  return THEME_OPTIONS.find(option => option.id === selected)?.label ?? selected;
}

function densityLabelOf(density: Density): string {
  return density === "compact" ? "Compact" : "Comfortable";
}

/** "Neon Purple · Comfortable" - the two per-browser look settings, in one line. */
function appearanceValue({ settings, density }: SettingsValueInputs): SettingsValue {
  return { text: `${themeLabelOf(settings)} \u00b7 ${densityLabelOf(density)}` };
}

/**
 * The pair of connections, each stated as either its app's name or "off", so a
 * half-configured pair reads as exactly that instead of one word for two facts.
 */
function appsValue({ settings }: SettingsValueInputs): SettingsValue {
  const slicer = settings.slicer.enabled ? slicerLabelFor(settings.slicer.selected) : "Slicer off";
  const laser = settings.engraving.enabled
    ? engraverLabelFor(settings.engraving.selected)
    : "Laser off";
  return { text: `${slicer} \u00b7 ${laser}` };
}

function networkValue({ settings }: SettingsValueInputs): SettingsValue {
  const url = settings.network.publicUrl.trim();
  return { text: url === "" ? NOT_SET : url };
}

/**
 * How many of the two cookies are saved - never the cookie itself, which is a
 * credential and has no business on a summary line.
 */
function enrichmentValue({ settings }: SettingsValueInputs): SettingsValue {
  const makerworld = settings.makerworld.cookie.trim() !== "";
  const thingiverse = settings.thingiverse.cookie.trim() !== "";
  if (makerworld && thingiverse) return { text: "MakerWorld and Thingiverse saved" };
  if (makerworld) return { text: "MakerWorld saved \u00b7 Thingiverse not set" };
  if (thingiverse) return { text: "Thingiverse saved \u00b7 MakerWorld not set" };
  return { text: "None saved" };
}

/**
 * Sign-in-off is a neutral fact, not a fault: the sections still exist in the
 * menu, they simply have nothing to manage. With sign-in on the row says what
 * opening it does, because the state behind it (how many devices, whether a
 * second factor is enrolled) is a read this screen has not made.
 */
function accountValue(authRequired: boolean, off: string): SettingsValue {
  return { text: authRequired ? "Manage" : off };
}

const SIGN_IN_OFF = "Not used \u2014 sign-in is off";

/** The table. One entry per section the index can show; `root` is the index. */
export function settingsValues(inputs: SettingsValueInputs): Record<Section, SettingsValue> {
  return {
    root: { text: "" },
    appearance: appearanceValue(inputs),
    network: networkValue(inputs),
    apps: appsValue(inputs),
    enrichment: enrichmentValue(inputs),
    imports: { text: EN_DASH, title: UNREAD_VALUE.imports },
    storage: { text: EN_DASH, title: UNREAD_VALUE.storage },
    curator: { text: EN_DASH, title: UNREAD_VALUE.curator },
    sessions: accountValue(inputs.authRequired, SIGN_IN_OFF),
    mfa: accountValue(inputs.authRequired, SIGN_IN_OFF),
    users: accountValue(
      inputs.authRequired,
      "Sign-in is off: everyone is admin"
    ),
  };
}

/** One row's value, for a caller that stopped needing the whole table. */
export function sectionValue(
  section: Section,
  inputs: SettingsValueInputs
): SettingsValue {
  return settingsValues(inputs)[section];
}
