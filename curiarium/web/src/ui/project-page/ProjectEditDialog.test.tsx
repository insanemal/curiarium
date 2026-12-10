// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { Project, ProjectPatch } from "../../lib/api/projects";

// The dialog reads `fileUrl` from the barrel and its suggestion source from the
// systems domain module; both are stubbed (the originals are spread back so the
// canonicaliser under test is the REAL one).
vi.mock("../../lib/api", () => ({
  fileUrl: vi.fn((rel: string) => rel),
  stableFileUrl: vi.fn((rel: string) => `/api${rel}`),
}));

const systemsApi = vi.hoisted(() => ({ getSystems: vi.fn() }));
vi.mock("../../lib/api/systems", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/systems")>()),
  getSystems: systemsApi.getSystems,
}));

import ProjectEditDialog from "./ProjectEditDialog";

/** The served vocabulary, as `GET /systems` answers it. */
const VOCABULARY = {
  canonical: ["DragonLock", "OpenForge", "TerraTiles"],
  aliases: {
    dragonlock: "DragonLock",
    "dragon lock": "DragonLock",
    openforge: "OpenForge",
    "open forge": "OpenForge",
    terratiles: "TerraTiles",
    "terra tiles": "TerraTiles",
  },
};

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: null,
    creator: "Ada",
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "local",
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 0,
    systems: [],
    metadata_json: {},
    total_size: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

type Props = Parameters<typeof ProjectEditDialog>[0];

function renderDialog({
  project = makeProject(),
  onSave = vi.fn<(patch: ProjectPatch) => Promise<boolean>>(async () => true),
  onClose = vi.fn(),
  ...rest
}: Partial<Props> = {}) {
  const view = render(
    <ProjectEditDialog
      project={project}
      focusField="name"
      imageMembers={[]}
      galleryMembers={[]}
      coverSavingId={null}
      onSetCover={vi.fn()}
      saving={false}
      onSave={onSave}
      onClose={onClose}
      {...rest}
    />,
  );
  return { ...view, onSave, onClose };
}

/** The chips the field prints, by the spelling they SHOW (the stored form). */
function chipLabels(): string[] {
  return Array.from(document.querySelectorAll("[data-system-chip]")).map(
    element => element.getAttribute("data-system-chip") ?? "",
  );
}

/** The add field is a `combobox`, not a textbox: it carries a `list` (the
 *  datalist of served spellings), which is what an input with suggestions IS. */
function addInput(): HTMLInputElement {
  return screen.getByRole("combobox", { name: "Add system" }) as HTMLInputElement;
}

function typeSystem(value: string): void {
  fireEvent.change(addInput(), { target: { value } });
  fireEvent.keyDown(addInput(), { key: "Enter" });
}

function previewLine(): HTMLElement | null {
  return document.querySelector("[data-systems-preview]");
}

beforeEach(() => {
  systemsApi.getSystems.mockReset();
  systemsApi.getSystems.mockResolvedValue(VOCABULARY);
});

afterEach(() => cleanup());

describe("ProjectEditDialog systems", () => {
  it("prints the project's systems as chips and removes one from the draft", async () => {
    renderDialog({
      project: makeProject({ systems: ["DragonLock", "OpenForge"] }),
    });
    await waitFor(() => expect(systemsApi.getSystems).toHaveBeenCalled());

    expect(chipLabels()).toEqual(["DragonLock", "OpenForge"]);

    fireEvent.click(screen.getByRole("button", { name: "Remove DragonLock" }));

    // One chip went, one stayed, and nothing was re-derived: removing is a
    // draft edit, not a re-add.
    expect(chipLabels()).toEqual(["OpenForge"]);
  });

  it("folds a served alias in the chip and previews what will be stored", async () => {
    renderDialog();
    await waitFor(() => expect(systemsApi.getSystems).toHaveBeenCalled());

    typeSystem("dragon lock");

    // The chip prints the fold the server will store, immediately.
    expect(chipLabels()).toEqual(["DragonLock"]);
    // ...and the fold is never silent: the preview says what the draft will
    // become, because the draft holds what was typed.
    expect(previewLine()?.textContent).toBe("Stored as: DragonLock");
  });

  it("keeps an unknown name exactly as typed, with no preview to explain", async () => {
    renderDialog();
    await waitFor(() => expect(systemsApi.getSystems).toHaveBeenCalled());

    typeSystem("My Homebrew Set");

    // An unknown is never title-cased or merged: it is the operator's own word.
    expect(chipLabels()).toEqual(["My Homebrew Set"]);
    // Nothing needs folding, so nothing is announced.
    expect(previewLine()).toBeNull();
  });

  it("offers the served canonical names and alias spellings in the datalist", async () => {
    renderDialog({ project: makeProject({ systems: ["Homebrew"] }) });
    await waitFor(() => expect(systemsApi.getSystems).toHaveBeenCalled());

    const list = document.getElementById(addInput().getAttribute("list") ?? "");
    if (!list) throw new Error("the input points at no datalist");

    const options = Array.from(list.querySelectorAll("option")).map(
      option => option.getAttribute("value") ?? "",
    );
    expect(options).toContain("DragonLock");
    expect(options).toContain("OpenForge");
    expect(options).toContain("TerraTiles");
    // The alias keys are offered as spellings too, so the operator can see the
    // vocabulary's own alternatives.
    expect(options).toContain("dragon lock");
    expect(options).toContain("terra tiles");
    // The project's own current systems are never dropped from the list.
    expect(options).toContain("Homebrew");
    // Sorted: the list is not the table's order.
    expect(options).toEqual([...options].sort((a, b) => a.localeCompare(b)));
    // Deduped case-insensitively: no spelling appears twice.
    expect(new Set(options.map(option => option.toLowerCase())).size).toBe(options.length);
  });

  it("sends systems only when the set changed", async () => {
    const onSave = vi.fn<(patch: ProjectPatch) => Promise<boolean>>(async () => true);
    renderDialog({ project: makeProject({ systems: ["DragonLock"] }), onSave });
    await waitFor(() => expect(systemsApi.getSystems).toHaveBeenCalled());

    fireEvent.change(screen.getByRole("textbox", { name: "Licence" }), {
      target: { value: "CC-BY" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // The exact patch: an untouched systems set is absent, not re-sent.
    expect(onSave.mock.calls[0][0]).toEqual({ licence: "CC-BY" });

    cleanup();

    const changed = vi.fn<(patch: ProjectPatch) => Promise<boolean>>(async () => true);
    renderDialog({ project: makeProject({ systems: [] }), onSave: changed });
    await waitFor(() => expect(systemsApi.getSystems).toHaveBeenCalled());
    typeSystem("OpenForge");
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
    expect(changed.mock.calls[0][0]).toEqual({ systems: ["OpenForge"] });
  });

  it("sends an empty list when every chip was removed", async () => {
    const onSave = vi.fn<(patch: ProjectPatch) => Promise<boolean>>(async () => true);
    renderDialog({
      project: makeProject({ systems: ["DragonLock", "OpenForge"] }),
      onSave,
    });
    await waitFor(() => expect(systemsApi.getSystems).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "Remove DragonLock" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove OpenForge" }));
    expect(chipLabels()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // `[]` IS the clear: a list field never sends a null.
    expect(onSave.mock.calls[0][0]).toEqual({ systems: [] });
    expect(onSave.mock.calls[0][0]).not.toHaveProperty("systems", null);
  });

  it("never blocks the field when the vocabulary cannot be read", async () => {
    systemsApi.getSystems.mockRejectedValue(new Error("offline"));
    renderDialog();
    await waitFor(() => expect(systemsApi.getSystems).toHaveBeenCalled());

    // The empty vocabulary means "no suggestions", never "no field".
    typeSystem("Whatever I Type");
    expect(chipLabels()).toEqual(["Whatever I Type"]);
  });
});
