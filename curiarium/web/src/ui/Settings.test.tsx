// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The queue owns bundle detection now, so Settings must never reach it.
// Mocking the domain module keeps a regression observable as "called" rather
// than a module-resolution failure.
vi.mock("../lib/api/bundles", () => ({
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
// The settings index reads the Curator engine triple from its own route
// (Mf-nogz). These suites are about the settings screen, so the read is mocked;
// an unmocked fetch would trip the no-network guard.
vi.mock("../lib/api/curator", () => ({
  getCuratorStatus: vi.fn().mockResolvedValue(null),
  engineTriple: () => null,
}));

vi.mock("../lib/api/trash", () => ({
  getTrash: vi.fn(),
  purgeTrash: vi.fn(),
}));

// Every network touchpoint of Settings is mocked. Settings keeps the storage
// template, the capabilities card and the snapshot card, and nothing else: the
// storage rescan and the trash queue both moved to REVIEW (ADR 0011).
//
// "Every" now includes the ledger read the storage card's re-encode action
// makes: `RegenerateThumbsAction` renders `OperationPanel`, whose in-flight
// lookup reads `GET /operations` from the DOMAIN module - which the barrel mock
// below cannot stand in for. It reached the host's API on :8000 (14 requests a
// run) until the network guard in src/test/setup.ts made that a failure.
const operationsApi = vi.hoisted(() => ({ listOperations: vi.fn() }));
vi.mock("../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../lib/api/operations")>()),
  listOperations: operationsApi.listOperations,
}));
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
// this file only proves Settings routes the card to it and passes it the role
// and `/health`'s `auth_required`. The stub no longer renders its own heading:
// SectionHeader's `h2` went, and the section's title is the PageHeader `h1`
// now, so the "every section renders a heading" table below is honest about
// `mfa` without the stub having to pretend.
vi.mock("./settings/MfaSection", async () => {
  const react = await import("react");
  return {
    default: ({ role, authRequired = true }: { role?: string | null; authRequired?: boolean }) =>
      authRequired
        ? react.createElement("div", { "data-testid": "mfa-section" }, `role:${role ?? "none"}`)
        : react.createElement(
            "p",
            null,
            "Sign-in is off on this server, so there is no second factor to manage.",
          ),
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
import { getBundleReport, setBundleDismissed } from "../lib/api/bundles";
import {
  getLibraryScanStatus,
  getMountImportStatus,
  startLibraryScan,
} from "../lib/api/settings";
import { getTrash, purgeTrash } from "../lib/api/trash";
import type { AppSettings } from "../lib/settings";
import type { Section } from "./settings/types";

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

// Nothing is walking for the storage card's re-encode door in this file, so the
// in-flight read answers "no row" rather than the host's ledger.
beforeEach(() => {
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
});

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
  username?: string | null;
  onChange?: (next: AppSettings) => void;
  /** The section token the URL would name; `null` is the Settings root. */
  initialSection?: string | null;
  onSectionChange?: (section: Section | null) => void;
  /** `/health`'s `auth_required`; `true` is the screen's own default. */
  authRequired?: boolean;
  /** `/health`'s `ok`; `null` is "not answered yet", which is the screen's default. */
  apiUp?: boolean | null;
};

/** The section is a route now, so `Settings` is controlled. This wrapper is the
 *  smallest host that turns `onSectionChange` into a real state change: every
 *  section-navigation test below still drives the component's public API. */
function Harness({
  role,
  username,
  onChange,
  initialSection = null,
  onSectionChange,
  authRequired,
  apiUp,
}: HarnessProps) {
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
      username={username}
      authRequired={authRequired}
      apiUp={apiUp}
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

/** Render Settings and navigate from the index into the storage section. */
async function renderStorageSection() {
  render(<Harness onChange={() => {}} role="admin" />);

  fireEvent.click(await screen.findByRole("link", { name: /Storage structure/ }));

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
      fireEvent.click(await screen.findByRole("link", { name: /Storage structure/ }));
      // Positive control: the section really mounted, so "no rescan surface"
      // below is a statement about rendered content, not about an empty page.
      await screen.findByDisplayValue("{folder}/{model}/{filename}");
    } else {
      // The storage section is admin-only, so a non-admin cannot reach it at
      // all. The honest proof for them is that the index offers no way to it
      // and the section they CAN open shows no rescan either.
      await screen.findByRole("link", { name: /Enrichment sources/ });
      expect(screen.queryByRole("link", { name: /Storage structure/ })).toBeNull();
      expectNoScanSurface();

      fireEvent.click(screen.getByRole("link", { name: /Enrichment sources/ }));
      // Positive control: the enrichment section settled.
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
      fireEvent.click(await screen.findByRole("link", { name: /Storage structure/ }));
      // Positive control: the section really mounted, so "no trash surface"
      // below is a statement about rendered content, not about an empty page.
      await screen.findByDisplayValue("{folder}/{model}/{filename}");
    } else {
      // The storage section is admin-only, so a non-admin cannot reach it at
      // all. The honest proof for them is the section they CAN open.
      await screen.findByRole("link", { name: /Enrichment sources/ });
      expectNoTrashSurface();

      fireEvent.click(screen.getByRole("link", { name: /Enrichment sources/ }));
      await screen.findByText(/Remember import cookies on this device/);
    }

    expectNoTrashSurface();
  });
});

describe("Settings imports (AC-5)", () => {
  beforeEach(() => {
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

  /**
   * Open the section that holds this role's import work. Import sources is
   * admin-only now: a below-admin role's cookie workarounds live in Enrichment
   * sources, which is open to everyone, and the mount card is the server's.
   */
  async function renderImports(role: "admin" | "editor" | "contributor" | "viewer") {
    render(<Harness onChange={() => {}} role={role} />);
    if (role === "admin") {
      fireEvent.click(await screen.findByRole("link", { name: /Import sources/ }));
      // Positive control: the section has settled (the mount card rendered).
      await screen.findByText("Mount import (server)");
    } else {
      fireEvent.click(await screen.findByRole("link", { name: /Enrichment sources/ }));
      await screen.findByText(/Remember import cookies on this device/);
    }
  }

  /** The run history and the folder scan are work surfaces, not configuration. */
  function expectNoWorkSurface(): void {
    expect(screen.queryByText("Latest walk")).toBeNull();
    expect(screen.queryByText("No import is running")).toBeNull();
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
    await renderImports("admin");

    // SectionHeader's `h2` went; the page title is the PageHeader `h1` now.
    expect(screen.getByRole("heading", { level: 1, name: "Import sources" })).toBeTruthy();
    expect(screen.queryByText("Imports & Folder Scan")).toBeNull();
  });

  it("scopes the cookie copy to rate limits and reports the remember opt-in", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} role="viewer" />);

    fireEvent.click(await screen.findByRole("link", { name: /Enrichment sources/ }));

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

  it("lets an editor toggle remember-cookies in Enrichment sources", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} role="editor" />);

    fireEvent.click(await screen.findByRole("link", { name: /Enrichment sources/ }));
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
    const mountCard = screen.getByText("Mount import (server)").closest(".panel");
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

    await screen.findByRole("link", { name: /Enrichment sources/ });
    expect(screen.queryByRole("link", { name: /Storage structure/ })).toBeNull();
  });

  it("replaces the storage section with a notice when a non-admin opens it", async () => {
    const { rerender } = render(
      <Harness onChange={() => {}} role="admin" />,
    );
    fireEvent.click(await screen.findByRole("link", { name: /Storage structure/ }));
    await screen.findByDisplayValue("{folder}/{model}/{filename}");

    rerender(<Harness onChange={() => {}} role="viewer" />);

    expect(await screen.findByText("Administrator access required.")).toBeTruthy();
    expect(screen.queryByDisplayValue("{folder}/{model}/{filename}")).toBeNull();
  });

  it("replaces the users section with a notice when the role is revalidated down", async () => {
    const { rerender } = render(
      <Harness onChange={() => {}} role="admin" />,
    );
    fireEvent.click(await screen.findByRole("link", { name: /Users/ }));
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

    fireEvent.click(await screen.findByRole("link", { name: /Sessions/ }));

    // SectionHeader's subtitle is the PageHeader meta now; the table's wording
    // is the single source, and it is "hold a session", not "signed in".
    expect(await screen.findByText("Devices that hold a session for this account.")).toBeTruthy();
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
    fireEvent.click(await screen.findByRole("link", { name: /Two-factor authentication/ }));

    expect((await screen.findByTestId("mfa-section")).textContent).toBe("role:editor");
  });
});

// The identity panel is the shell's: it lives beside Log out in the sidebar, and
// a second copy on Settings answered the same question with a different value
// for the moment between two `/me` reads. AC-5 keeps it deleted.
describe("Settings identity (AC-5)", () => {
  afterEach(() => {
    cleanup();
  });

  it("renders no signed-in panel even when the session is named", () => {
    render(<Harness onChange={() => {}} role="admin" username="mal" />);

    expect(screen.queryByTestId("settings-username")).toBeNull();
    expect(screen.queryByTestId("settings-role")).toBeNull();
    expect(screen.queryByText(/Signed in as/)).toBeNull();
  });
});

// AC-6: Import sources is the server's mount configuration and is admin-only;
// the cookie workarounds are per-browser and open to every role.
describe("Settings section split (AC-6)", () => {
  beforeEach(() => {
    getMountImportSettingsMock.mockReset();
    getMountImportSettingsMock.mockResolvedValue({ enabled: false, copy_files: true, path: null });
    updateMountImportSettingsMock.mockReset();
    updateMountImportSettingsMock.mockResolvedValue({ enabled: false, copy_files: true, path: null });
    getStorageSettingsMock.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("gives a contributor NotPermitted on /settings/imports", async () => {
    render(<Harness initialSection="imports" role="contributor" />);

    expect(await screen.findByText("Administrator access required.")).toBeTruthy();
    expect(screen.queryByText("Mount import (server)")).toBeNull();
    expect(getMountImportSettingsMock).not.toHaveBeenCalled();
  });

  it("keeps the mount-import card in Import sources and out of Enrichment sources", async () => {
    render(<Harness initialSection="imports" role="admin" />);

    expect(await screen.findByText("Mount import (server)")).toBeTruthy();
    expect(getMountImportSettingsMock).toHaveBeenCalledTimes(1);

    // Into the cookie section: the mount card and its read belong to Import
    // sources alone. Sections have no Back button any more (SectionHeader's),
    // so the move goes through the section list beside the page.
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    fireEvent.click(within(nav).getByRole("link", { name: "Enrichment sources" }));
    await screen.findByLabelText(/Remember import cookies on this device/);

    expect(screen.queryByText("Mount import (server)")).toBeNull();
    expect(getMountImportSettingsMock).toHaveBeenCalledTimes(1);
  });

  it("lets an editor paste a cookie and toggle remember-cookies in Enrichment sources", async () => {
    const onChange = vi.fn();
    render(<Harness initialSection="enrichment" role="editor" onChange={onChange} />);

    fireEvent.click(await screen.findByLabelText(/Remember import cookies on this device/));
    const afterToggle = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0] as AppSettings;
    expect(afterToggle.imports.rememberCookies).toBe(true);

    // The MakerWorld card is the first one; scope to it so the Thingiverse Save
    // button cannot answer for it.
    const makerworld = screen.getByText("MakerWorld").closest(".panel");
    if (!makerworld) throw new Error("No MakerWorld card");
    fireEvent.change(within(makerworld as HTMLElement).getByRole("textbox"), {
      target: { value: "mw_session=abc" },
    });
    fireEvent.click(within(makerworld as HTMLElement).getByRole("button", { name: "Save" }));

    const afterSave = onChange.mock.calls[onChange.mock.calls.length - 1]?.[0] as AppSettings;
    expect(afterSave.makerworld.cookie).toBe("mw_session=abc");
  });
});

// AC-7: the reverse-proxy URL is per-browser configuration, so a viewer may set
// it, and Save writes that one key and nothing else.
describe("Settings reverse proxy (AC-7)", () => {
  afterEach(() => {
    cleanup();
  });

  it("is reachable for a viewer and Save writes only network.publicUrl", async () => {
    const onChange = vi.fn();
    render(<Harness role="viewer" onChange={onChange} />);

    // Reachable from the INDEX, not only by typing the address: the row is the
    // door a viewer actually has, so the row and the section are one claim.
    fireEvent.click(await screen.findByRole("link", { name: /Reverse proxy/ }));

    const input = (await screen.findByPlaceholderText(
      "https://curiarium.local",
    )) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "https://curiarium.local" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toEqual({
      ...settings,
      network: { publicUrl: "https://curiarium.local" },
    });
  });
});

// The section is a route now: the URL names it, and an unknown token is not a
// screen but a typo the host replaces with the Settings index.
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
    // Proof the section really mounted instead of the index: only a section page
    // carries the section list, and the open one is marked in it. The old
    // "no Storage Structure link" no longer proves it - the list is on a
    // section page too.
    const nav = screen.getByRole("navigation", { name: "Settings sections" });
    expect(within(nav).getByText("Users").getAttribute("aria-current")).toBe("page");
  });

  it("an unknown section replaces the URL with /settings", async () => {
    const onSectionChange = vi.fn();

    render(
      <Harness initialSection="not-a-section" onSectionChange={onSectionChange} role="admin" />,
    );

    await waitFor(() => expect(onSectionChange).toHaveBeenCalledTimes(1));
    expect(onSectionChange).toHaveBeenCalledWith(null);
    // The index is what renders meanwhile.
    expect(await screen.findByRole("link", { name: /Enrichment sources/ })).toBeTruthy();
  });

  // AC-11: every surviving token is addressable and renders its own heading, so
  // a deep link never lands on an empty pane.
  it.each([
    ["appearance", "Appearance", "viewer"],
    ["apps", "Connected apps", "viewer"],
    ["network", "Reverse proxy", "viewer"],
    ["enrichment", "Enrichment sources", "viewer"],
    ["imports", "Import sources", "admin"],
    ["sessions", "Sessions", "viewer"],
    ["mfa", "Two-factor authentication", "viewer"],
    ["storage", "Storage structure", "admin"],
    ["users", "Users", "admin"],
  ] as const)("routes /settings/%s to its own section", async (token, heading, role) => {
    getStorageSettingsMock.mockReset();
    getStorageSettingsMock.mockResolvedValue(storedStorage);
    getMountImportSettingsMock.mockReset();
    getMountImportSettingsMock.mockResolvedValue({ enabled: false, copy_files: true, path: null });
    listSessionsMock.mockReset();
    listSessionsMock.mockResolvedValue([]);

    render(<Harness initialSection={token} role={role} />);

    // SectionHeader's `h2` went; each section's own name is the PageHeader `h1`.
    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeTruthy();
    // The body is never blank, and the index really went away.
    expect((document.body.textContent || "").trim().length).toBeGreaterThan(0);
    expect(screen.queryByRole("heading", { level: 1, name: "Settings" })).toBeNull();
  });

  // The four retired tokens are not screens any more: a bookmark for one is an
  // unknown token, which the screen replaces with the index.
  it.each(["theme", "previews", "slicer", "engraving"])(
    "replaces the retired /settings/%s with /settings",
    async token => {
      const onSectionChange = vi.fn();

      render(<Harness initialSection={token} onSectionChange={onSectionChange} role="admin" />);

      await waitFor(() => expect(onSectionChange).toHaveBeenCalledTimes(1));
      expect(onSectionChange).toHaveBeenCalledWith(null);
      expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
    },
  );

  // Audit is its own destination with its own gates; it is deliberately not a
  // Settings section, so the token is unknown here too.
  it("has no audit section: /settings/audit replaces to /settings", async () => {
    const onSectionChange = vi.fn();

    render(<Harness initialSection="audit" onSectionChange={onSectionChange} role="admin" />);

    await waitFor(() => expect(onSectionChange).toHaveBeenCalledTimes(1));
    expect(onSectionChange).toHaveBeenCalledWith(null);
    expect(await screen.findByRole("heading", { level: 1, name: "Settings" })).toBeTruthy();
  });
});

// The trail is the page's own location: the index is a page too, so it gets one
// crumb, a section names itself after `Settings`, and a section the role may not
// open names nothing at all.
describe("Settings trail", () => {
  beforeEach(() => {
    getStorageSettingsMock.mockReset();
    getStorageSettingsMock.mockResolvedValue(storedStorage);
    getMountImportSettingsMock.mockReset();
    getMountImportSettingsMock.mockResolvedValue({ enabled: false, copy_files: true, path: null });
    listSessionsMock.mockReset();
    listSessionsMock.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it("shows one Settings crumb on the index, and no link in it", async () => {
    render(<Harness role="viewer" />);

    await screen.findByRole("link", { name: /Enrichment sources/ });

    // DESIGN-SYSTEM 6.6: a trail is rendered only at depth >= 2, so the index
    // has none - there is no one-crumb trail a self-link could hide in.
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    // The page still names itself, once, on the one marked heading.
    const headings = document.querySelectorAll("h1[data-page-heading]");
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent).toBe("Settings");
    expect(headings[0].getAttribute("tabindex")).toBe("-1");
  });

  it("names a permitted section after Settings, with neither crumb a link", async () => {
    render(<Harness initialSection="network" role="viewer" />);

    // SectionHeader's `h2` went; the section's own name is the PageHeader `h1`,
    // and the table's sentence-case label is what it reads.
    await screen.findByRole("heading", { level: 1, name: "Reverse proxy" });

    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(within(trail).getByText("Settings").getAttribute("aria-current")).toBeNull();
    expect(within(trail).getByText("Reverse proxy").getAttribute("aria-current")).toBe("page");
    // No link anywhere in the trail: it is text only, and the section list
    // beside the page is the one way between sections - it routes every move
    // through `requestExit`, so a raw link here would discard a draft silently.
    expect(within(trail).queryByRole("link")).toBeNull();
  });

  it("does not name an admin section in the trail of a viewer who is refused it", async () => {
    render(<Harness initialSection="users" role="viewer" />);

    expect(await screen.findByText("Administrator access required.")).toBeTruthy();

    // The row's label would tell a viewer what the admin menu contains, so the
    // header stops at the destination they actually reached: no trail at all,
    // and the one heading is the destination's own name.
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();
    const headings = document.querySelectorAll("h1[data-page-heading]");
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent).toBe("Settings");
    expect(document.body.textContent).not.toMatch(/Users/);
  });
});

// `/health` answering `auth_required: false` is a fact about the deployment, not
// a fault in the screen: each account section states it once, neutrally, and
// asks nothing - those routes answer 503 while sign-in is off.
describe("Settings with sign-in off", () => {
  beforeEach(() => {
    listSessionsMock.mockReset();
    listSessionsMock.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
  });

  it.each([
    ["sessions", "Sign-in is off on this server, so there are no sessions to manage."],
    ["mfa", "Sign-in is off on this server, so there is no second factor to manage."],
    ["users", "Sign-in is off: everyone who can reach this server is an administrator."],
  ] as const)("says sign-in is off, not unavailable, on /settings/%s", async (token, sentence) => {
    render(<Harness initialSection={token} role="admin" authRequired={false} />);

    expect(await screen.findByText(sentence)).toBeTruthy();
    // Neither the word nor an assertion: an empty state is not an error state.
    expect(document.body.textContent || "").not.toMatch(/unavailable/i);
    expect(screen.queryByRole("alert")).toBeNull();
    // The removal proof is the call, not the DOM.
    expect(listSessionsMock).not.toHaveBeenCalled();
  });
});

// The section list is the page's own way between sections: it is rendered beside
// every section (never on the index as a list beside something - the index's own
// grouped rows are the same label), and the section on screen is marked in it.
describe("Settings section list", () => {
  afterEach(() => {
    cleanup();
  });

  it("puts the section list beside a section and marks the current one", async () => {
    render(<Harness initialSection="network" role="viewer" />);

    const nav = await screen.findByRole("navigation", { name: "Settings sections" });

    // The open section is marked, and a link to where you already are would be a
    // tab stop that does nothing: it is a span, and not inside an anchor.
    const current = within(nav).getByText("Reverse proxy");
    expect(current.tagName).toBe("SPAN");
    expect(current.getAttribute("aria-current")).toBe("page");
    expect(current.closest("a")).toBeNull();

    // Every other entry is a real link, so it is inspectable and openable.
    expect(within(nav).getByRole("link", { name: "Appearance" }).getAttribute("href")).toBe(
      "/settings/appearance",
    );
  });
});

// The deployment facts belong to no single row, so the index footer states them
// - each with its own honest wording rather than a cheerful default.
describe("Settings footer", () => {
  afterEach(() => {
    cleanup();
  });

  /** The footer's whole sentence: the version, then the two deployment facts. */
  function footerText(): string {
    return screen.getByTestId("app-version").closest("p")?.textContent ?? "";
  }

  it("reports the deployment facts in the footer", async () => {
    const { rerender } = render(<Harness role="viewer" apiUp={false} />);

    expect(await screen.findByTestId("app-version")).toBeTruthy();
    expect(footerText()).toContain(`Curiarium ${__APP_VERSION__}`);
    expect(footerText()).toContain("API unreachable");
    expect(footerText()).toContain("sign-in required on this deployment");

    rerender(<Harness role="viewer" apiUp authRequired={false} />);

    expect(footerText()).toContain("API reachable");
    expect(footerText()).toContain("sign-in disabled on this deployment");
  });
});
