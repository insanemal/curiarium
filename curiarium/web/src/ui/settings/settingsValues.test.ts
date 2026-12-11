import { describe, expect, it } from "vitest";

import type { Density } from "../../lib/density";
import type { AppSettings } from "../../lib/settings";
import {
  SIGN_IN_OFF_TURN_ON,
  settingsValues,
  UNREAD_VALUE,
  type SettingsValueInputs,
} from "./settingsValues";
import { SECTIONS } from "./types";

/** The same shape `loadSettings()` builds, spelled out because the default table
 *  is private to `lib/settings.ts`. */
function settings(patch: Partial<AppSettings> = {}): AppSettings {
  return {
    slicer: { enabled: false, selected: "orca" },
    engraving: { enabled: false, selected: "lightburn" },
    theme: { selected: "purple" },
    makerworld: { cookie: "" },
    thingiverse: { cookie: "" },
    imports: { rememberCookies: false },
    network: { publicUrl: "" },
    previews: { mode: "automatic" },
    ...patch,
  };
}

function inputs(
  patch: Partial<AppSettings> = {},
  density: Density = "comfortable",
  authRequired = true
): SettingsValueInputs {
  return { settings: settings(patch), density, authRequired };
}

function text(
  patch: Partial<AppSettings> = {},
  density: Density = "comfortable",
  authRequired = true
): string {
  return settingsValues(inputs(patch, density, authRequired)).appearance.text;
}

describe("the index's current values", () => {
  it("covers every section the index can show", () => {
    const values = settingsValues(inputs());
    for (const section of SECTIONS) {
      expect(values[section], `no value for ${section}`).toBeDefined();
    }
  });

  describe("Appearance: the theme label and the density, which the client holds", () => {
    it.each([
      ["purple", "comfortable", "Neon Purple \u00b7 Comfortable"],
      ["purple", "compact", "Neon Purple \u00b7 Compact"],
      ["light", "compact", "Light \u00b7 Compact"],
      ["dark", "comfortable", "Dark \u00b7 Comfortable"],
      ["neon", "comfortable", "Neon Green \u00b7 Comfortable"],
      ["blue", "comfortable", "Neon Blue \u00b7 Comfortable"],
      ["system", "comfortable", "System \u00b7 Comfortable"],
    ] as const)("%s at %s is %s", (theme, density, expected) => {
      expect(text({ theme: { selected: theme } }, density)).toBe(expected);
    });
  });

  describe("Connected apps: each connection as its app's name, or off", () => {
    it.each([
      [false, "orca", false, "lightburn", "Slicer off \u00b7 Laser off"],
      [true, "orca", false, "lightburn", "OrcaSlicer \u00b7 Laser off"],
      [false, "orca", true, "lightburn", "Slicer off \u00b7 LightBurn"],
      [true, "bambu", true, "ezcad", "Bambu Studio \u00b7 EZCAD"],
      // An unknown id still reads as the app it would fall back to, never as a
      // number or a blank.
      [true, "gone", true, "gone", "Slicer \u00b7 Engraving"],
    ] as const)(
      "slicer %s/%s and laser %s/%s is %s",
      (slicerOn, slicerId, laserOn, laserId, expected) => {
        const values = settingsValues(
          inputs({
            slicer: { enabled: slicerOn, selected: slicerId },
            engraving: { enabled: laserOn, selected: laserId },
          })
        );
        expect(values.apps.text).toBe(expected);
      }
    );
  });

  describe("Reverse proxy: the address or 'Not set'", () => {
    it.each([
      ["", "Not set"],
      ["   ", "Not set"],
      ["https://vault.example.com", "https://vault.example.com"],
      ["  https://vault.example.com  ", "https://vault.example.com"],
    ])("%j reads as %j", (publicUrl, expected) => {
      expect(settingsValues(inputs({ network: { publicUrl } })).network.text).toBe(expected);
    });
  });

  describe("Enrichment sources: how many cookies are saved, never the cookie", () => {
    it.each([
      ["", "", "None saved"],
      ["   ", "", "None saved"],
      ["mw_session=secret", "", "MakerWorld saved \u00b7 Thingiverse not set"],
      ["", "tv_session=secret", "Thingiverse saved \u00b7 MakerWorld not set"],
      ["mw_session=secret", "tv_session=secret", "MakerWorld and Thingiverse saved"],
    ])("makerworld %j + thingiverse %j reads as %j", (makerworld, thingiverse, expected) => {
      const values = settingsValues(
        inputs({
          makerworld: { cookie: makerworld },
          thingiverse: { cookie: thingiverse },
        })
      );
      expect(values.enrichment.text).toBe(expected);
      // The line is a summary, not a place a credential may surface.
      expect(JSON.stringify(values)).not.toContain("secret");
    });
  });

  // The honesty rule: the index has not read these two, so it says so rather
  // than printing a plausible default (the template's default looks like
  // `{folder}/{filename}`, which would be a guess about the server).
  describe("values behind an admin-only server read print as an en dash", () => {
    it.each([
      ["imports", UNREAD_VALUE.imports],
      ["storage", UNREAD_VALUE.storage],
      ["curator", UNREAD_VALUE.curator],
    ] as const)("%s is an en dash with a title saying why", (section, reason) => {
      const value = settingsValues(inputs())[section];
      expect(value.text).toBe("\u2013");
      expect(value.title).toBe(reason);
      expect(value.title?.length).toBeGreaterThan(0);
      expect(value.title).toMatch(/server setting/);
    });
  });

  describe("Account rows: neutral when sign-in is off, a verb when it is on", () => {
    it("says sign-in is off for Sessions and Two-factor", () => {
      const off = settingsValues(inputs({}, "comfortable", false));
      expect(off.sessions.text).toBe("Not used \u2014 sign-in is off");
      expect(off.mfa.text).toBe("Not used \u2014 sign-in is off");
      expect(off.sessions.text).not.toMatch(/unavailable/i);
      expect(off.mfa.text).not.toMatch(/unavailable/i);
    });

    it("says everyone is an admin for Users", () => {
      const off = settingsValues(inputs({}, "comfortable", false));
      expect(off.users.text).toBe("Sign-in is off: everyone is admin");
      expect(off.users.text).not.toMatch(/unavailable/i);
    });

    it("falls back to 'Manage' while sign-in is on, because the state behind it is unread", () => {
      const on = settingsValues(inputs({}, "comfortable", true));
      expect(on.sessions.text).toBe("Manage");
      expect(on.mfa.text).toBe("Manage");
      expect(on.users.text).toBe("Manage");
    });
  });

  it("leaves the index itself without a value", () => {
    expect(settingsValues(inputs()).root.text).toBe("");
  });
});

describe("the one sentence that says how to turn sign-in on", () => {
  it("names the deployment setting the API actually reads", () => {
    expect(SIGN_IN_OFF_TURN_ON).toMatch(/AUTH_MODE=local/);
    // No invented environment variable: `AUTH_MODE` is the only switch
    // (`curiarium/api/auth.py`, README's configuration table).
    expect(SIGN_IN_OFF_TURN_ON).not.toMatch(/CURIARIUM_AUTH/);
  });
});
