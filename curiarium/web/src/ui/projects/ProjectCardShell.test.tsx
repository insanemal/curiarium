// @vitest-environment jsdom
//
// Mf-vopu: when a project card offers a selection tick it is wrapped in
// `<div className="project-card-shell">` with the tick first and the unchanged
// card `<button>` beside it. This file pins the shell's CSS contract - the
// wrapper is the grid item and fills the cell, the button stretches with
// `flex: 1 1 auto`, and the tick is an out-of-flow corner overlay revealed on
// hover, :focus-within and :checked - plus the DOM shape with and without the
// tick.
//
// MEASUREMENT HONESTY: jsdom has no layout engine, so `offsetWidth` and
// `offsetHeight` are always 0 and an equality assertion on them would assert
// `0 === 0`, not a rendered size. No such assertion appears here. The real
// geometry proof is (a) the parsed CSS assertions below and (b) a throwaway
// headless-Chromium measurement run outside the repository:
//   - buggy state (no `.project-card-shell` rule): short-name card 72x147 vs
//     long-name card 460x467, and the card button's top edge shifted +27px;
//   - fixed state: all four cards 289x369, button box equals shell box, button
//     top offset 0, cover 287x215, tick 24x24.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";

import type { Project } from "../../lib/api";

// The grant minter is installed by importing the real `lib/api` barrel; this
// suite has no transport, so the one function the covers read is stubbed.
vi.mock("../../lib/api", () => ({
  fileUrl: (rel: string) => rel,
}));

import css from "../../index.css?raw";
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

/** Comments may hold braces, so strip them before parsing the raw sheet. */
function withoutComments(sheet: string): string {
  return sheet.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Every `@layer components` body, in sheet order. */
function componentLayers(sheet: string): string[] {
  const text = withoutComments(sheet);
  const bodies: string[] = [];
  let cursor = 0;
  while (true) {
    const start = text.indexOf("@layer components", cursor);
    if (start === -1) break;
    const open = text.indexOf("{", start);
    if (open === -1) break;
    let depth = 0;
    let end = open;
    for (; end < text.length; end += 1) {
      if (text[end] === "{") depth += 1;
      else if (text[end] === "}") {
        depth -= 1;
        if (depth === 0) {
          end += 1;
          break;
        }
      }
    }
    bodies.push(text.slice(open + 1, end - 1));
    cursor = end;
  }
  return bodies;
}

type Declaration = { property: string; value: string };
type Rule = { parts: string[]; declarations: Declaration[] };

function parseDeclarations(body: string): Declaration[] {
  const declarations: Declaration[] = [];
  for (const fragment of body.split(";")) {
    const text = fragment.trim();
    if (!text) continue;
    const colon = text.indexOf(":");
    if (colon < 0) continue;
    const property = text.slice(0, colon).trim();
    const value = text.slice(colon + 1).replace(/\s+/g, " ").trim();
    if (property && value) declarations.push({ property, value });
  }
  return declarations;
}

/** Every leaf rule (`selector { declarations }`) of a layer body. */
function parseRules(source: string): Rule[] {
  const rules: Rule[] = [];
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(source)) !== null) {
    const parts = match[1]
      .split(",")
      .map(part => part.replace(/\s+/g, " ").trim())
      .filter(Boolean);
    rules.push({ parts, declarations: parseDeclarations(match[2]) });
  }
  return rules;
}

const COMPONENT_LAYERS = componentLayers(css);
const COMPONENT_RULES = COMPONENT_LAYERS.flatMap(parseRules);

/** Every declaration the component layers give `selector`. */
function declarationsOf(selector: string): Declaration[] {
  return COMPONENT_RULES.filter(rule => rule.parts.includes(selector))
    .flatMap(rule => rule.declarations);
}

function valueOf(selector: string, property: string): string[] {
  return declarationsOf(selector)
    .filter(declaration => declaration.property === property)
    .map(declaration => declaration.value);
}

const MOTION_DECLARATION = /^(?:transition|animation)(?:-[a-z]+)*$/;

/** The one shared motion-ledger rule (it is the only rule listing `.chip`). */
const LEDGER_RULES = COMPONENT_RULES.filter(
  rule =>
    rule.parts.includes(".chip") &&
    rule.declarations.some(declaration => MOTION_DECLARATION.test(declaration.property)),
);

/** Rules belonging to the shell itself, excluding the shared ledger rule. */
const SHELL_OWN_RULES = COMPONENT_RULES.filter(
  rule => rule !== LEDGER_RULES[0] && rule.parts.some(part => part.includes(".project-card-shell")),
);

/** Classes of one element as a list, so a utility can be matched exactly. */
function classesOf(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

/** Tag/class chain from the card button up to and including the grid container. */
function chainToGrid(card: Element): string[] {
  const chain: string[] = [];
  for (let node: Element | null = card; node !== null; node = node.parentElement) {
    const classTokens = classesOf(node);
    chain.push(`${node.tagName.toLowerCase()}${classTokens.length ? `.${classTokens.join(".")}` : ""}`);
    if (classTokens.includes("grid")) break;
  }
  return chain;
}

describe("project card shell CSS (Mf-vopu)", () => {
  it("makes the wrapper the full-width flex-column grid item inside @layer components", () => {
    expect(COMPONENT_LAYERS.length).toBeGreaterThanOrEqual(1);
    expect(
      COMPONENT_RULES.some(rule => rule.parts.includes(".project-card-shell")),
      ".project-card-shell must be defined inside a @layer components block",
    ).toBe(true);
    expect(valueOf(".project-card-shell", "width")).toEqual(["100%"]);
    expect(valueOf(".project-card-shell", "min-width")).toEqual(["0"]);
    expect(valueOf(".project-card-shell", "display")).toEqual(["flex"]);
    expect(valueOf(".project-card-shell", "flex-direction")).toEqual(["column"]);
    expect(valueOf(".project-card-shell", "position")).toEqual(["relative"]);
  });

  it("stretches the card button across the shell with flex: 1 1 auto", () => {
    expect(valueOf(".project-card-shell > button", "width")).toEqual(["100%"]);
    const flex = valueOf(".project-card-shell > button", "flex");
    // Exact: `flex: 1` would give a 0% basis and let a content-sized
    // overflow-hidden shell collapse.
    expect(flex).toEqual(["1 1 auto"]);
    const [grow, shrink, basis] = flex[0].split(/\s+/);
    expect(Number(grow), `flex grow must be > 0 so the button fills the shell, got ${grow}`).toBeGreaterThan(0);
    expect(shrink, "flex shrink stays 1").toBe("1");
    expect(basis, "flex basis must be auto (not 0%) so a content-sized shell cannot collapse").toBe("auto");
  });

  it("overlays the tick out of flow, reveals it on hover/:focus-within/:checked, and borrows the shared ledger fade", () => {
    expect(valueOf(".project-card-shell > .check", "position")).toEqual(["absolute"]);
    expect(valueOf(".project-card-shell > .check", "inset")).toEqual(["6px auto auto 6px"]);
    expect(valueOf(".project-card-shell > .check", "width")).toEqual(["24px"]);
    expect(valueOf(".project-card-shell > .check", "height")).toEqual(["24px"]);
    expect(valueOf(".project-card-shell > .check", "z-index")).toHaveLength(1);
    expect(valueOf(".project-card-shell > .check", "opacity")).toEqual(["0"]);
    expect(valueOf(".project-card-shell > .check", "background")).toEqual([
      "color-mix(in srgb, var(--mv-surface-1) 85%, transparent)",
    ]);

    for (const selector of [
      ".project-card-shell:hover > .check",
      ".project-card-shell:focus-within > .check",
      ".project-card-shell > .check:checked",
    ]) {
      expect(valueOf(selector, "opacity"), `${selector} must reveal the tick`).toEqual(["1"]);
    }
    expect(valueOf(".project-card-shell > .check:checked", "background")).toEqual([
      "var(--mv-accent)",
    ]);

    // The tick's own rules carry no motion declaration; its opacity fade comes
    // from the shared ledger rule, which must list the tick selector.
    expect(SHELL_OWN_RULES.length).toBeGreaterThanOrEqual(3);
    for (const rule of SHELL_OWN_RULES) {
      const motion = rule.declarations.filter(declaration =>
        MOTION_DECLARATION.test(declaration.property),
      );
      expect(motion, `${rule.parts.join(", ")} must not declare its own motion`).toEqual([]);
    }
    expect(LEDGER_RULES).toHaveLength(1);
    expect(LEDGER_RULES[0].parts).toContain(".project-card-shell > .check");
    expect(LEDGER_RULES[0].declarations.some(declaration => declaration.property === "transition")).toBe(true);
  });
});

describe("project card shell DOM (Mf-vopu)", () => {
  it("puts the tick as the shell's out-of-flow first child beside the card button", () => {
    render(
      <ProjectCardGrid
        projects={[makeProject({ id: "p1", name: "Hydra" })]}
        onOpenProject={vi.fn()}
        onToggleSelect={vi.fn()}
      />,
    );

    const card = screen.getByRole("button", { name: "Open project Hydra" });
    const box = screen.getByRole("checkbox", { name: "Select Hydra" });
    const shell = box.parentElement as HTMLElement;

    expect(shell.className).toBe("project-card-shell");
    expect(box.parentElement?.className).toBe("project-card-shell");
    expect(shell.firstElementChild).toBe(box);
    expect(Array.from(shell.children)).toEqual([box, card]);
    expect(card.contains(box)).toBe(false);
    expect(card.parentElement).toBe(shell);
  });

  it("omits the tick for a project the selectable set excludes, leaving only the button in its shell", () => {
    render(
      <ProjectCardGrid
        projects={[
          makeProject({ id: "p1", name: "Hydra" }),
          makeProject({ id: "p2", name: "Solo" }),
        ]}
        onOpenProject={vi.fn()}
        onToggleSelect={vi.fn()}
        selectable={new Set(["p1"])}
      />,
    );

    expect(screen.getByRole("checkbox", { name: "Select Hydra" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Select Solo" })).toBeNull();

    const card = screen.getByRole("button", { name: "Open project Solo" });
    const shell = card.parentElement as HTMLElement;
    expect(shell.className).toBe("project-card-shell");
    expect(shell.children).toHaveLength(1);
    expect(shell.firstElementChild?.tagName).toBe("BUTTON");
    expect(shell.firstElementChild).toBe(card);
  });

  it("leaves the card button and its cover byte-identical with and without a tick, and the no-tick grid plain", () => {
    const projects = [
      makeProject({ id: "p1", name: "Hydra", cover_thumb_url: "/thumb/p1.jpg" }),
    ];

    const withTick = render(
      <ProjectCardGrid
        projects={projects}
        onOpenProject={vi.fn()}
        onToggleSelect={vi.fn()}
      />,
    );
    const tickedCard = screen.getByRole("button", { name: "Open project Hydra" });
    const classNameWithTick = tickedCard.className;
    const innerHtmlWithTick = tickedCard.innerHTML;
    const coverHtmlWithTick = tickedCard.querySelector(".project-card-cover")?.outerHTML;
    expect(document.querySelectorAll(".project-card-shell")).toHaveLength(1);
    withTick.unmount();

    render(<ProjectCardGrid projects={projects} onOpenProject={vi.fn()} />);
    const plainCard = screen.getByRole("button", { name: "Open project Hydra" });
    expect(plainCard.className).toBe(classNameWithTick);
    expect(plainCard.innerHTML).toBe(innerHtmlWithTick);
    expect(plainCard.querySelector(".project-card-cover")?.outerHTML).toBe(coverHtmlWithTick);

    expect(document.querySelectorAll(".project-card-shell")).toHaveLength(0);
    const grid = plainCard.parentElement as HTMLElement;
    expect(grid).not.toBeNull();
    const cards = Array.from(document.querySelectorAll("[data-project-card]"));
    expect(cards).toHaveLength(1);
    for (const card of cards) {
      expect(card.tagName).toBe("BUTTON");
      expect(card.parentElement).toBe(grid);
    }
    expect(Array.from(grid.children).every(child => child.tagName === "BUTTON")).toBe(true);
  });

  it("gives a 1-char, 60-char, no-cover and three-system project one card class and one wrapper chain", () => {
    const projects = [
      makeProject({ id: "p1", name: "A", cover_thumb_url: "/thumb/p1.jpg" }),
      makeProject({
        id: "p2",
        name: "L".repeat(60),
        cover_thumb_url: "/thumb/p2.jpg",
      }),
      makeProject({ id: "p3", name: "No Cover", cover_thumb_url: null }),
      makeProject({
        id: "p4",
        name: "Three Systems",
        cover_thumb_url: "/thumb/p4.jpg",
        systems: ["DragonLock", "OpenForge", "Gridfinity"],
      }),
    ];

    render(
      <ProjectCardGrid
        projects={projects}
        onOpenProject={vi.fn()}
        onToggleSelect={vi.fn()}
      />,
    );

    const cards = projects.map(project => {
      const card = document.querySelector(`[data-project-card="${project.id}"]`) as HTMLElement;
      expect(card, `card for ${project.id} must render`).not.toBeNull();
      return { project, card };
    });
    const referenceClass = cards[0].card.className;
    const referenceChain = chainToGrid(cards[0].card);
    expect(referenceChain[referenceChain.length - 1]).toContain(".grid");
    expect(referenceChain).toContain("div.project-card-shell");

    for (const { project, card } of cards) {
      expect(card.tagName).toBe("BUTTON");
      expect(card.className, `${project.id} card className`).toBe(referenceClass);
      expect(chainToGrid(card), `${project.id} wrapper chain`).toEqual(referenceChain);

      const title = within(card).getByText(project.name);
      expect(classesOf(title), `${project.id} title must truncate`).toContain("truncate");

      const cover = card.querySelector(".project-card-cover");
      expect(cover, `${project.id} must carry a cover or placeholder`).not.toBeNull();
      const coverClasses = classesOf(cover as Element);
      expect(coverClasses, `${project.id} cover class`).toContain("project-card-cover");
      expect(coverClasses, `${project.id} cover width class`).toContain("w-full");
    }

    // The no-cover fixture renders the placeholder span, not an image; the
    // three-system fixture renders exactly three system chips.
    const noCoverCard = cards[2].card;
    expect(noCoverCard.querySelector("img")).toBeNull();
    expect(noCoverCard.querySelector(".project-card-cover")?.tagName).toBe("SPAN");
    const systemChips = cards[3].card.querySelectorAll("[data-systems-chip] > span");
    expect(systemChips).toHaveLength(3);
  });
});
