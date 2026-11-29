// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The queue owns bundle detection now, so Settings must never reach it.
// Mocking the domain module keeps a regression observable as "called" rather
// than a module-resolution failure.
vi.mock("../lib/api/bundles", () => ({
  createBundles: vi.fn(),
  getBundleReport: vi.fn(),
  setBundleDismissed: vi.fn(),
}));

// The mounted import moved to REVIEW, and its hook imports the ledger read from
// this domain module. This mock is what makes "Settings makes no
// GET /operations?workflow=mount-import" observable: the barrel mock below is a
// fixed object with no `getMountImportStatus`, so a regression that reached for
// the barrel would surface as a swallowed "The mount import status is
// unavailable." while this mock stayed uncalled.
// The storage scan is the same trap for the same reason: `useLibraryScan` moved
// to REVIEW -> Missing files and imports its two calls from here, so a Settings
// regression would fire these spies rather than fail to resolve a module.
vi.mock("../lib/api/settings", async importOriginal => {
  const actual = await importOriginal<typeof import("../lib/api/settings")>();
  return {
    ...actual,
    getMountImportStatus: vi.fn(),
    getLibraryScanStatus: vi.fn(),
    startLibraryScan: vi.fn(),
  };
});

// The trash queue lives in REVIEW and its hook imports this domain module, so
// a Settings regression that reached for trash would fire these spies. The
// barrel mock below deliberately has no `getTrash`/`purgeTrash`: nothing may
// reach them through the barrel any more.
vi.mock("../lib/api/trash", () => ({
  getTrash: vi.fn(),
  purgeTrash: vi.fn(),
}));

// Every network touchpoint of Settings is mocked. Settings keeps the storage
// template, the capabilities card and the snapshot card, and nothing else: the
// storage rescan and the trash queue both moved to REVIEW (ADR 0011).
vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  createFolder: vi.fn(),
  createUser: vi.fn(),
  getMountImportSettings: vi.fn(),
  getStorageCapabilities: vi.fn(async () => ({ volumes: [] })),
  getStorageSettings: vi.fn(),
  listSessions: vi.fn(async () => []),
  listUsers: vi.fn(async () => []),
  listUserSessions: vi.fn(),
  resetUserPassword: vi.fn(),
  revokeSession: vi.fn(),
  revokeUserSession: vi.fn(),
  updateMountImportSettings: vi.fn(),
  updateStorageSettings: vi.fn(),
  updateUser: vi.fn(),
}));

// The section is stubbed: its own flows are covered in MfaSection.test.tsx, so
// this file only proves Settings routes the card to it and passes the role.
vi.mock("./settings/MfaSection", async () => {
  const react = await import("react");
  return {
    default: ({ role }: { role?: string | null }) =>
      react.createElement("div", { "data-testid": "mfa-section" }, `role:${role ?? "none"}`),
  };
});

import Settings from "./settings/Settings";
import {
  getMountImportSettings,
  getStorageSettings,
  listSessions,
  updateMountImportSettings,
  updateStorageSettings,
} from "../lib/api";
import { createBundles, getBundleReport, setBundleDismissed } from "../lib/api/bundles";
import {
  getLibraryScanStatus,
  getMountImportStatus,
  startLibraryScan,
} from "../lib/api/settings";
import { getTrash, purgeTrash } from "../lib/api/trash";
import type { AppSettings } from "../lib/settings";
import type { Section } from "./settings/types";

const createBundlesMock = vi.mocked(createBundles);
const getBundleReportMock = vi.mocked(getBundleReport);
const setBundleDismissedMock = vi.mocked(setBundleDismissed);
const getMountImportStatusMock = vi.mocked(getMountImportStatus);
const getLibraryScanStatusMock = vi.mocked(getLibraryScanStatus);
const startLibraryScanMock = vi.mocked(startLibraryScan);
const getMountImportSettingsMock = vi.mocked(getMountImportSettings);
const getStorageSettingsMock = vi.mocked(getStorageSettings);
const listSessionsMock = vi.mocked(listSessions);
const updateMountImportSettingsMock = vi.mocked(updateMountImportSettings);
const updateStorageSettingsMock = vi.mocked(updateStorageSettings);
const getTrashMock = vi.mocked(getTrash);
const purgeTrashMock = vi.mocked(purgeTrash);

const settings: AppSettings = {
  slicer: { enabled: false, selected: "orca" },
  engraving: { enabled: false, selected: "lightburn" },
  theme: { selected: "system" },
  makerworld: { cookie: "" },
  thingiverse: { cookie: "" },
  imports: { rememberCookies: false },
  network: { publicUrl: "" },
  previews: { mode: "automatic" },
};

type HarnessProps = {
  role?: "admin" | "editor" | "contributor" | "viewer" | null;
  onChange?: (next: AppSettings) => void;
  /** The section token the URL would name; `null` is the Settings root. */
  initialSection?: string | null;
  onSectionChange?: (section: Section | null) => void;
};

/** The section is a route now, so `Settings` is controlled. This wrapper is the
 *  smallest host that turns `onSectionChange` into a real state change: every
 *  section-navigation test below still drives the component's public API. */
function Harness({ role, onChange, initialSection = null, onSectionChange }: HarnessProps) {
  const [section, setSection] = useState<string | null>(initialSection);

  function handleSectionChange(next: Section | null): void {
    onSectionChange?.(next);
    setSection(next);
  }

  return (
    <Settings
      settings={settings}
      onChange={onChange ?? (() => {})}
      role={role}
      section={section}
      onSectionChange={handleSectionChange}
    />
  );
}

const storedStorage = {
  template: "{folder}/{model}/{filename}",
  default_template: "{folder}/{model}/{filename}",
  allowed_tokens: ["folder", "model", "filename"],
  sample_path: "Props/Cable clip/Cable clip.3mf",
  moved: 0,
  skipped: 0,
};

/** Render Settings and navigate from the root menu into the storage section. */
async function renderStorageSection() {
  render(<Harness onChange={() => {}} role="admin" />);

  fireEvent.click(await screen.findByRole("button", { name: /Storage Structure/ }));

  const input = await screen.findByDisplayValue("{folder}/{model}/{filename}");
  return input as HTMLInputElement;
}

describe("Settings storage structure", () => {
  beforeEach(() => {
    getStorageSettingsMock.mockReset();
    getStorageSettingsMock.mockResolvedValue(storedStorage);
    updateStorageSettingsMock.mockReset();
    updateStorageSettingsMock.mockResolvedValue(storedStorage);
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the editable path template", async () => {
    const input = await renderStorageSection();

    expect(input.tagName).toBe("INPUT");
    expect(input.disabled).toBe(false);
    expect(screen.getByText(/never moved/)).toBeTruthy();
  });

  it("offers no control to reorganize existing files", async () => {
    await renderStorageSection();

    expect(screen.queryByText(/reorganize existing|apply to existing/i)).toBeNull();
    expect(document.body.textContent || "").not.toMatch(/reorganize existing|apply to existing/i);
    expect(document.body.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("saves only the template and confirms existing files are untouched", async () => {
    const input = await renderStorageSection();

    fireEvent.change(input, { target: { value: "{folder}/{model}" } });
    fireEvent.click(screen.getByRole("button", { name: "Save storage structure" }));

    await waitFor(() => expect(updateStorageSettingsMock).toHaveBeenCalledTimes(1));
    const payload = updateStorageSettingsMock.mock.calls[0][0];
    expect(Object.keys(payload)).toEqual(["template"]);
    expect(payload).toEqual({ template: "{folder}/{model}" });

    await screen.findByText(/Storage structure saved\. New uploads and imports use this template; existing files are never moved\./);
  });
});

// The storage rescan is work on the library, not configuration: it moved to
// REVIEW -> Missing files (ADR 0011 decision 15). Settings must neither render
// it nor ask for its status, from any section, for any role.
describe("Settings storage scan removal", () => {
  beforeEach(() => {
    getLibraryScanStatusMock.mockReset();
    startLibraryScanMock.mockReset();
    getStorageSettingsMock.mockReset();
    getStorageSettingsMock.mockResolvedValue(storedStorage);
    getMountImportSettingsMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  /** No rescan wording anywhere in the document, and no scan request made. */
  function expectNoScanSurface(): void {
    expect(screen.queryByRole("button", { name: /Rescan storage folder/ })).toBeNull();
    const text = document.body.textContent || "";
    expect(text).not.toContain("Rescan storage folder");
    expect(text).not.toContain("Last scan:");
    expect(text).not.toContain("Files added from outside Curiarium");
    // The removal proof is the call, not the DOM: Settings used to load the
    // status and offer the start button on every mount.
    expect(getLibraryScanStatusMock).not.toHaveBeenCalled();
    expect(startLibraryScanMock).not.toHaveBeenCalled();
  }

  it.each<"admin" | "editor" | "contributor" | "viewer">([
    "admin",
    "editor",
    "contributor",
    "viewer",
  ])("shows no rescan surface and makes no scan request for a %s", async role => {
    render(<Harness onChange={() => {}} role={role} />);

    if (role === "admin") {
      fireEvent.click(await screen.findByRole("button", { name: /Storage Structure/ }));
      // Positive control: the section really mounted, so "no rescan surface"
      // below is a statement about rendered content, not about an empty page.
      await screen.findByDisplayValue("{folder}/{model}/{filename}");
    } else {
      // The storage section is admin-only, so a non-admin cannot reach it at
      // all. The honest proof for them is that the root menu offers no way to
      // it and the section they CAN open shows no rescan either.
      await screen.findByRole("button", { name: /Import sources/ });
      expect(screen.queryByRole("button", { name: /Storage Structure/ })).toBeNull();
      expectNoScanSurface();

      fireEvent.click(screen.getByRole("button", { name: /Import sources/ }));
      // Positive control: the import section settled.
      await screen.findByText(/Remember import cookies on this device/);
    }

    expectNoScanSurface();
  });
});

// Emptying the trash is work on the library, not configuration: it moved to
// REVIEW -> Trash (ADR 0011 decisions 9/15/16). `StorageSection` used to own the
// card, and `settings/Settings.tsx` never mentions trash at all, so the removal
// proof has to be by call against the domain module `useTrash` imports.
describe("Settings trash removal", () => {
  beforeEach(() => {
    getTrashMock.mockReset();
    purgeTrashMock.mockReset();
    getStorageSettingsMock.mockReset();
    getStorageSettingsMock.mockResolvedValue(storedStorage);
    getMountImportSettingsMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  /** No purge or empty-trash wording, and no trash request made. */
  function expectNoTrashSurface(): void {
    expect(screen.queryByRole("button", { name: "Empty trash" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Empty trash permanently" })).toBeNull();
    const text = document.body.textContent || "";
    expect(text).not.toContain("The trash is empty");
    // The removal proof is the call, not the DOM: the embedded card used to
    // fetch the listing on every mount and offer the purge here.
    expect(getTrashMock).not.toHaveBeenCalled();
    expect(purgeTrashMock).not.toHaveBeenCalled();
  }

  it.each<"admin" | "editor" | "contributor" | "viewer">([
    "admin",
    "editor",
    "contributor",
    "viewer",
  ])("shows no trash surface and makes no trash request for a %s", async role => {
    render(<Harness onChange={() => {}} role={role} />);

    if (role === "admin") {
      fireEvent.click(await screen.findByRole("button", { name: /Storage Structure/ }));
      // Positive control: the section really mounted, so "no trash surface"
      // below is a statement about rendered content, not about an empty page.
      await screen.findByDisplayValue("{folder}/{model}/{filename}");
    } else {
      // The storage section is admin-only, so a non-admin cannot reach it at
      // all. The honest proof for them is the section they CAN open.
      await screen.findByRole("button", { name: /Import sources/ });
      expectNoTrashSurface();

      fireEvent.click(screen.getByRole("button", { name: /Import sources/ }));
      // Positive control: the import section settled.
      await screen.findByText(/Remember import cookies on this device/);
    }

    expectNoTrashSurface();
  });
});

describe("Settings imports (AC-5)", () => {
  beforeEach(() => {
    createBundlesMock.mockReset();
    getBundleReportMock.mockReset();
    setBundleDismissedMock.mockReset();
    getMountImportStatusMock.mockReset();
    // These are shared spies: without a reset here a request made by another
    // section's test would read as a Settings regression (or hide one).
    getStorageSettingsMock.mockReset();
    getMountImportSettingsMock.mockReset();
    getMountImportSettingsMock.mockResolvedValue({ enabled: false, copy_files: true, path: null });
    updateMountImportSettingsMock.mockReset();
    updateMountImportSettingsMock.mockResolvedValue({ enabled: true, copy_files: true, path: null });
  });

  afterEach(() => {
    cleanup();
  });

  /** Render Settings and open the Import sources section for the given role. */
  async function renderImports(role: "admin" | "editor" | "contributor" | "viewer") {
    render(<Harness onChange={() => {}} role={role} />);
    fireEvent.click(await screen.findByRole("button", { name: /Import sources/ }));
    // Positive control: the section has settled (the cookie copy rendered), so
    // the "never called" assertions below cannot pass on a not-yet-run effect.
    await screen.findByText(/Remember import cookies on this device/);
  }

  /** The run history and the folder scan are work surfaces, not configuration. */
  function expectNoWorkSurface(): void {
    expect(screen.queryByText("Latest walk")).toBeNull();
    expect(screen.queryByText("No walk currently running")).toBeNull();
    expect(screen.queryByText("Mount import runs")).toBeNull();
    expect(screen.queryByText("Local folder scan")).toBeNull();
    // The missing-export trap: a walk read that only reached the fixed barrel
    // mock would land here as the panel's swallowed error string instead.
    expect(screen.queryByText("The mount import status is unavailable.")).toBeNull();
  }

  it.each<"admin" | "editor" | "contributor" | "viewer">([
    "admin",
    "editor",
    "contributor",
    "viewer",
  ])("shows no walk surface and reads no mount import for a %s", async role => {
    await renderImports(role);

    expectNoWorkSurface();
    // The removal proof is the call, not the DOM: Settings used to fire the run
    // history read on every mount, from any section.
    expect(getMountImportStatusMock).not.toHaveBeenCalled();
  });

  it("keeps the section labelled Import sources", async () => {
    await renderImports("viewer");

    expect(screen.getByText("Import sources")).toBeTruthy();
    expect(screen.queryByText("Imports & Folder Scan")).toBeNull();
  });

  it("scopes the cookie copy to rate limits and reports the remember opt-in", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} role="admin" />);

    fireEvent.click(await screen.findByRole("button", { name: /Import sources/ }));

    // Both cards state that the cookie is never used for paid content.
    expect((await screen.findAllByText(/Never used for paid content/)).length).toBe(2);

    // The Thingiverse paste is read by the review queue's enrich action as well
    // as by an import, so the copy must not scope it to importing alone.
    expect((await screen.findAllByText(/when importing or enriching free models/)).length).toBe(1);

    fireEvent.click(screen.getByLabelText(/Remember import cookies on this device/));

    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1];
    const next = lastCall?.[0] as AppSettings;
    expect(next.imports.rememberCookies).toBe(true);
  });

  it("lets an editor toggle remember-cookies in Import sources", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} role="editor" />);

    fireEvent.click(await screen.findByRole("button", { name: /Import sources/ }));
    fireEvent.click(await screen.findByLabelText(/Remember import cookies on this device/));

    const lastCall = onChange.mock.calls[onChange.mock.calls.length - 1];
    expect((lastCall?.[0] as AppSettings).imports.rememberCookies).toBe(true);
  });

  it("keeps the mount-import card editable for an admin", async () => {
    await renderImports("admin");

    // Mount settings are admin-only (the load is admin-gated), so the editable
    // card belongs to the admin case; a non-admin sees no card at all.
    const enable = (await screen.findByLabelText(
      "Enable mount import on startup",
    )) as HTMLInputElement;
    expect(enable.checked).toBe(false);

    fireEvent.click(enable);

    await waitFor(() =>
      expect(
        (screen.getByLabelText("Enable mount import on startup") as HTMLInputElement).checked,
      ).toBe(true),
    );

    // Both cookie cards have a Save button, so scope to the mount card.
    const mountCard = screen.getByText("Mount import (server)").closest(".rounded-lg");
    if (!mountCard) throw new Error("No mount-import card");
    fireEvent.click(within(mountCard as HTMLElement).getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(updateMountImportSettingsMock).toHaveBeenCalledWith({
        enabled: true,
        copy_files: true,
      }),
    );
  });

  it("omits the mount-import card and never fetches admin settings for a viewer", async () => {
    await renderImports("viewer");

    expect(screen.queryByText("Mount import (server)")).toBeNull();
    expect(getMountImportSettingsMock).not.toHaveBeenCalled();
    expect(getStorageSettingsMock).not.toHaveBeenCalled();
    expect(getBundleReportMock).not.toHaveBeenCalled();
    expect(getMountImportStatusMock).not.toHaveBeenCalled();
    // No review destination lives inside Settings, for any role.
    expect(screen.queryByRole("button", { name: /^Bundles to confirm/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Imports running/ })).toBeNull();
  });

  it("gives a contributor no folder scan and no bundle fetch", async () => {
    await renderImports("contributor");

    // The folder scan is a WRITE surface and lives in the queue now; the bundle
    // queue only needs CONTRIBUTE - a contributor acts there, not here.
    expectNoWorkSurface();
    expect(getBundleReportMock).not.toHaveBeenCalled();
    expect(getMountImportStatusMock).not.toHaveBeenCalled();
  });
});

describe("Settings role gating", () => {
  beforeEach(() => {
    getBundleReportMock.mockClear();
    getStorageSettingsMock.mockReset();
    getMountImportSettingsMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("hides the admin-only storage section from a viewer", async () => {
    render(<Harness onChange={() => {}} role="viewer" />);

    await screen.findByRole("button", { name: /Import sources/ });
    expect(screen.queryByRole("button", { name: /Storage Structure/ })).toBeNull();
  });

  it("replaces the storage section with a notice when a non-admin opens it", async () => {
    const { rerender } = render(
      <Harness onChange={() => {}} role="admin" />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Storage Structure/ }));
    await screen.findByDisplayValue("{folder}/{model}/{filename}");

    rerender(<Harness onChange={() => {}} role="viewer" />);

    expect(await screen.findByText("Administrator access required.")).toBeTruthy();
    expect(screen.queryByDisplayValue("{folder}/{model}/{filename}")).toBeNull();
  });

  it("replaces the users section with a notice when the role is revalidated down", async () => {
    const { rerender } = render(
      <Harness onChange={() => {}} role="admin" />,
    );
    fireEvent.click(await screen.findByRole("button", { name: /Users/ }));
    await screen.findByText("Accounts that can sign in to this vault.");

    // The menu entry is hidden for non-admins, so a rerender at the same URL is
    // the honest test of "the role dropped while the section was open".
    rerender(<Harness onChange={() => {}} role="viewer" />);

    expect(await screen.findByText("Administrator access required.")).toBeTruthy();
    expect(screen.queryByText("Accounts that can sign in to this vault.")).toBeNull();
  });
});

describe("Settings sessions", () => {
  beforeEach(() => {
    listSessionsMock.mockReset();
    listSessionsMock.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it("opens the sessions section for a viewer and loads the device list once", async () => {
    render(<Harness onChange={() => {}} role="viewer" />);

    fireEvent.click(await screen.findByRole("button", { name: /Sessions/ }));

    expect(await screen.findByText("Devices signed in to this account.")).toBeTruthy();
    expect(listSessionsMock).toHaveBeenCalledTimes(1);
  });
});

describe("Settings two-factor", () => {
  afterEach(() => {
    cleanup();
  });

  it("opens the two-factor section and hands it the role", async () => {
    render(<Harness onChange={() => {}} role="editor" />);

    // The card is not admin-gated: any account may enrol itself.
    fireEvent.click(await screen.findByRole("button", { name: /Two-factor authentication/ }));

    expect((await screen.findByTestId("mfa-section")).textContent).toBe("role:editor");
  });
});

// The section is a route now: the URL names it, and an unknown token is not a
// screen but a typo the host replaces with the Settings root.
describe("Settings as a route", () => {
  beforeEach(() => {
    getStorageSettingsMock.mockReset();
    getStorageSettingsMock.mockResolvedValue(storedStorage);
  });

  afterEach(() => {
    cleanup();
  });

  it("a /settings/users deep link renders Users", async () => {
    render(<Harness initialSection="users" role="admin" />);

    expect(await screen.findByText("Accounts that can sign in to this vault.")).toBeTruthy();
    // Proof the section really mounted instead of the root menu.
    expect(screen.queryByRole("button", { name: /Storage Structure/ })).toBeNull();
  });

  it("an unknown section replaces the URL with /settings", async () => {
    const onSectionChange = vi.fn();

    render(
      <Harness initialSection="not-a-section" onSectionChange={onSectionChange} role="admin" />,
    );

    await waitFor(() => expect(onSectionChange).toHaveBeenCalledTimes(1));
    expect(onSectionChange).toHaveBeenCalledWith(null);
    // The root menu is what renders meanwhile.
    expect(await screen.findByRole("button", { name: /Import sources/ })).toBeTruthy();
  });
});
