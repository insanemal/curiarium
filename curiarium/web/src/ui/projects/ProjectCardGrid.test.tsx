// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import type { Project } from "../../lib/api";

// The grant minter is installed by importing the real `lib/api` barrel; a card
// grid test has no transport, so the one function it reads is stubbed.
vi.mock("../../lib/api", () => ({
  fileUrl: (rel: string) => rel,
}));

import ProjectCardGrid from "./ProjectCardGrid";

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: "A multi-part print",
    creator: "Ada",
    source_url: null,
    licence: null,
    licence_url: null,
    origin: "local",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 3,
    metadata_json: {},
    total_size: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

afterEach(() => cleanup());

describe("ProjectCardGrid", () => {
  it("renders one openable card per project", () => {
    const onOpenProject = vi.fn();
    render(
      <ProjectCardGrid
        projects={[
          makeProject({ id: "p1", name: "Hydra" }),
          makeProject({ id: "p2", name: "Solo", asset_count: 1, creator: null }),
        ]}
        onOpenProject={onOpenProject}
      />,
    );

    const hydra = screen.getByRole("button", { name: "Open project Hydra" });
    expect(hydra.getAttribute("data-project-card")).toBe("p1");
    expect(screen.getByRole("button", { name: "Open project Solo" })).toBeTruthy();
    expect(document.querySelectorAll("[data-project-card]")).toHaveLength(2);

    hydra.click();
    expect(onOpenProject).toHaveBeenCalledWith("p1");
  });

  it("states the file count and the creator, and never the boilerplate description", () => {
    render(<ProjectCardGrid projects={[makeProject()]} onOpenProject={vi.fn()} />);

    const card = screen.getByRole("button", { name: "Open project Hydra" });
    expect(within(card).getByText("3 files")).toBeTruthy();
    expect(within(card).getByText("By Ada")).toBeTruthy();
    // AC-5: a bundle import's boilerplate sentence is not a card fact.
    expect(screen.queryByText("A multi-part print")).toBeNull();
    expect(within(card).queryByText("A multi-part print")).toBeNull();
  });

  it("prints the source host as text, with no anchor nested in the card button", () => {
    render(
      <ProjectCardGrid
        projects={[
          makeProject({
            source_url: "https://www.printables.com/model/123-hydra",
          }),
        ]}
        onOpenProject={vi.fn()}
      />,
    );

    const card = screen.getByRole("button", { name: "Open project Hydra" });
    const chip = card.querySelector("[data-source-chip]");
    expect(chip?.textContent).toBe("Printables");
    expect(chip?.getAttribute("title")).toBe("https://www.printables.com/model/123-hydra");
    expect(within(card).queryByRole("link")).toBeNull();
    expect(card.querySelector("a")).toBeNull();
  });

  it("shows the licence, both canonical and explicitly unknown", () => {
    render(
      <ProjectCardGrid
        projects={[
          makeProject({ id: "p1", name: "Hydra", licence: "cc-sa" }),
          makeProject({ id: "p2", name: "Solo", licence: null }),
        ]}
        onOpenProject={vi.fn()}
      />,
    );

    const licensed = screen.getByRole("button", { name: "Open project Hydra" });
    expect(within(licensed).getByText("CC BY-SA")).toBeTruthy();
    expect(within(licensed).queryByText("Licence unknown")).toBeNull();

    const unlicensed = screen.getByRole("button", { name: "Open project Solo" });
    expect(within(unlicensed).getByText("Licence unknown")).toBeTruthy();
  });

  it("shows the systems as one chip per system, and the en dash for none", () => {
    render(
      <ProjectCardGrid
        projects={[
          makeProject({ id: "p1", name: "Hydra", systems: ["DragonLock", "OpenForge"] }),
          makeProject({ id: "p2", name: "Solo", systems: [] }),
        ]}
        onOpenProject={vi.fn()}
      />,
    );

    const systemed = screen.getByRole("button", { name: "Open project Hydra" });
    const chips = systemed.querySelectorAll("[data-systems-chip]")[0].children;
    expect(Array.from(chips).map(chip => chip.textContent)).toEqual([
      "DragonLock",
      "OpenForge",
    ]);
    // Text only: the whole card is one button, so no anchor and no nested
    // control can appear in the systems chip row.
    expect(systemed.querySelector("[data-systems-chip] a")).toBeNull();
    expect(systemed.querySelector("[data-systems-chip] button")).toBeNull();
    expect(
      systemed.querySelector("[data-systems-chip]")?.getAttribute("title"),
    ).toBe("DragonLock, OpenForge");

    const bare = screen.getByRole("button", { name: "Open project Solo" });
    const bareChip = bare.querySelector("[data-systems-chip]");
    // The ONE "holds none" string, by codepoint: never "", never "0".
    expect(bareChip?.textContent).toBe("\u2013");
    expect(bareChip?.textContent).not.toBe("");
    expect(bareChip?.textContent).not.toBe("0");
    expect(bareChip?.getAttribute("title")).toBe("\u2013");
  });

  it("paints the cover, or the Layers3 placeholder when there is none", () => {
    render(
      <ProjectCardGrid
        projects={[
          makeProject({ id: "p1", name: "Hydra", cover_thumb_url: "/thumb/p1.jpg" }),
          makeProject({ id: "p2", name: "Solo" }),
        ]}
        onOpenProject={vi.fn()}
      />,
    );

    expect(document.querySelector('[data-project-card="p1"] img')).not.toBeNull();
    expect(document.querySelector('[data-project-card="p2"] img')).toBeNull();
    expect(document.querySelector('[data-project-card="p2"] svg')).not.toBeNull();
  });

  it("puts the tick outside the card button, since the card is one control", () => {
    // The card is ONE `<button>`: a checkbox inside it would be a nested control
    // in an invalid DOM. The tick is the card's sibling in a neutral shell.
    const onToggleSelect = vi.fn();
    render(
      <ProjectCardGrid
        projects={[
          makeProject({ id: "p1", name: "Hydra" }),
          makeProject({ id: "p2", name: "Solo" }),
        ]}
        onOpenProject={vi.fn()}
        onToggleSelect={onToggleSelect}
      />,
    );

    const card = screen.getByRole("button", { name: "Open project Hydra" });
    const box = screen.getByRole("checkbox", { name: "Select Hydra" });
    expect(card.contains(box)).toBe(false);
    expect(box.getAttribute("data-project-select")).toBe("p1");
    // The shell holds the tick first and the unchanged card button beside it.
    const shell = card.parentElement as HTMLElement;
    expect(shell.className).toBe("project-card-shell");
    expect(shell.firstElementChild).toBe(box);
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);

    fireEvent.click(box);
    expect(onToggleSelect).toHaveBeenCalledTimes(1);
    expect(onToggleSelect).toHaveBeenCalledWith("p1");
  });

  it("renders exactly its plain button cards when the host gives no selection callback", () => {
    render(
      <ProjectCardGrid
        projects={[
          makeProject({ id: "p1", name: "Hydra" }),
          makeProject({ id: "p2", name: "Solo" }),
        ]}
        onOpenProject={vi.fn()}
      />,
    );

    expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    const cards = Array.from(document.querySelectorAll("[data-project-card]"));
    expect(cards).toHaveLength(2);
    expect(cards.every(card => card.tagName === "BUTTON")).toBe(true);
    // No shell wrapper crept into the grid: each card is still a direct child.
    expect(document.querySelector(".project-card-shell")).toBeNull();
  });
});
