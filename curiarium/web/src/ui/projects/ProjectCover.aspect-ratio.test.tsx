// @vitest-environment jsdom
//
// Mf-u9qa: a project card's cover has a frame, and that frame is a token
// (`--mv-project-cover-aspect`), not a Tailwind literal. The old cover was a
// fixed `h-32` (128px); a 4:3 box on the 260px card track is ~195px, and the
// ratio must be the sheet's so retuning it is one declaration. This file pins
// the parsed declarations and the class wiring, and - in the same file, because
// it guards the same decision - proves the square Library cards and the 28px row
// thumb did NOT move. It never asserts a computed custom-property value: jsdom
// does not resolve `var()`, so the proof is the sheet plus the rendered classes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import type { Project } from "../../lib/api";

// The grant minter is installed by importing the real `lib/api` barrel; this
// suite has no transport, so the one function the covers read is stubbed.
vi.mock("../../lib/api", () => ({
  fileUrl: (rel: string) => rel,
}));

import css from "../../index.css?raw";
import type { VirtualRowsResult } from "../useVirtualRows";
import ProjectCardGrid from "./ProjectCardGrid";
import ProjectsTable from "./ProjectsTable";
import type { ProjectSort } from "./projectsIndex";

/** Every top-level `selector { ... }` block of the sheet, keyed by its selector. */
function topLevelBlocks(sheet: string): Map<string, string> {
  const blocks = new Map<string, string>();
  // Comments can contain braces, so they are stripped before depth counting.
  const text = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
  let depth = 0;
  let selector = "";
  let body = "";
  let buffer = "";
  for (const char of text) {
    if (char === "{") {
      depth += 1;
      if (depth === 1) {
        selector = buffer.trim();
        body = "";
      }
      buffer = "";
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) blocks.set(selector, body);
      buffer = "";
    } else if (char === ";") {
      if (depth === 1) body += `${buffer};`;
      buffer = "";
    } else if (depth <= 1) {
      buffer += char;
    }
  }
  return blocks;
}

/** Every leaf rule (`selector { body }`) anywhere in the sheet, including inside
 *  `@layer components`; the at-rule wrappers are skipped because their body has
 *  braces. */
function leafRules(sheet: string): Map<string, string> {
  const rules = new Map<string, string>();
  const text = sheet.replace(/\/\*[\s\S]*?\*\//g, "");
  const pattern = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    rules.set(match[1].trim(), match[2].trim());
  }
  return rules;
}

const BLOCKS = topLevelBlocks(css);
const RULES = leafRules(css);

/** The custom-property declarations of one top-level block. */
function tokensOf(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of block.matchAll(/(--mv-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    tokens.set(match[1], match[2].trim());
  }
  return tokens;
}

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: null,
    creator: null,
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

/** The window the real virtualiser hands the table, flattened for a fixture. */
function windowFor(count: number): VirtualRowsResult {
  return {
    cols: 1,
    rowCount: count,
    startRow: 0,
    endRow: count - 1,
    gap: 0,
    topSpacer: 0,
    bottomSpacer: 0,
    setGridWrapRef: () => undefined,
    setRowRef: () => () => undefined,
  };
}

/** Classes of one element as a list, so a utility can be matched exactly. */
function classesOf(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

function renderGrid(projects: readonly Project[]): void {
  render(<ProjectCardGrid projects={projects} onOpenProject={() => undefined} />);
}

afterEach(cleanup);

describe("Project cover frame (Mf-u9qa)", () => {
  it("declares the ratio once, in the html token block, and not in compact", () => {
    const comfortable = tokensOf(BLOCKS.get("html") ?? "");
    // Parsed, not grepped: the token must be a declaration of the default block.
    expect(comfortable.get("--mv-project-cover-aspect")).toBe("4 / 3");

    // One owner for the number: a second declaration is a second value to keep
    // in step with the 4:3 box the card actually paints.
    expect(css.match(/--mv-project-cover-aspect\s*:/g) ?? []).toHaveLength(1);

    // The density blocks move geometry; the ratio is the same at either density,
    // so compact must not redeclare it.
    const compact = BLOCKS.get('html[data-density="compact"]') ?? "";
    expect(compact).not.toContain("--mv-project-cover-aspect");
  });

  it("consumes the token from a .project-card-cover rule", () => {
    const rule = RULES.get(".project-card-cover") ?? "";
    expect(rule).toMatch(/aspect-ratio:\s*var\(--mv-project-cover-aspect\)/);
  });

  it("puts the frame on a card's cover image, with no fixed height left", () => {
    renderGrid([
      makeProject({ id: "p1", name: "Hydra", cover_thumb_url: "/thumb/p1.jpg" }),
    ]);

    const cover = document.querySelector('[data-project-card="p1"] img');
    expect(cover).not.toBeNull();
    const classes = classesOf(cover as Element);
    expect(classes).toContain("project-card-cover");
    // The 128px literal is what the token replaced; it must not survive.
    expect(classes).not.toContain("h-32");
    // The frame crops; a letterboxed cover would be a different picture.
    expect(classes).toContain("object-cover");
  });

  it("puts the same frame on the placeholder when a project has no cover", () => {
    renderGrid([makeProject({ id: "p1", name: "Hydra", cover_thumb_url: null })]);

    // No image: the placeholder span is the cover, so it carries the frame.
    const cover = document.querySelector('[data-project-card="p1"] .project-card-cover');
    expect(cover).not.toBeNull();
    expect(cover?.tagName).toBe("SPAN");
    const classes = classesOf(cover as Element);
    expect(classes).not.toContain("h-32");
    expect(classes).toContain("object-cover");
  });

  it("leaves the row thumb and the square Library preview as they were", () => {
    render(
      <ProjectsTable
        virtual={windowFor(1)}
        rows={[makeProject({ cover_thumb_url: "/thumb/p1.jpg" })]}
        sort={{ key: "name", dir: "asc" } as ProjectSort}
        onSortKey={() => undefined}
        onOpenProject={() => undefined}
      />,
    );

    const thumb = document.querySelector('[data-project-row="p1"] .rowthumb');
    expect(thumb).not.toBeNull();
    // The row's cover is the fixed 28px box: the card's ratio must not leak in.
    expect(thumb?.querySelector(".project-card-cover")).toBeNull();
    for (const node of Array.from(thumb?.querySelectorAll("*") ?? [])) {
      expect(classesOf(node).some(name => name.startsWith("aspect-"))).toBe(false);
    }

    // The thumb box itself still owns its size, from its own token.
    const rowThumb = RULES.get(".rowthumb") ?? "";
    expect(rowThumb).toContain("width: var(--mv-row-thumb)");
    expect(rowThumb).toContain("height: var(--mv-row-thumb)");
    expect(rowThumb).toContain("overflow: hidden");

    // The owner's "square library cards must not move" decision, guarded in the
    // file that changes the project card's shape.
    expect(RULES.get(".card .preview") ?? "").toContain("aspect-ratio: 1 / 1");
  });
});
