// @vitest-environment jsdom
//
// Mf-2h7w: the card's spacing lives in tokens, not in Tailwind literals. The
// preview's height and the body's padding/gap are the SAME numbers
// `lib/virtualGrid.ts` uses for its row estimate, so the stylesheet is the one
// owner of both. This file pins the class wiring and the parsed declarations;
// it never asserts a computed custom-property pixel value, because jsdom does
// not resolve `var()`.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import type { Asset } from "../../lib/api";

vi.mock("../../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  addProjectAssets: vi.fn(),
  batchDeleteAssets: vi.fn(),
  batchMoveAssets: vi.fn(),
  batchSetMeta: vi.fn(),
  batchSetTags: vi.fn(),
  createProject: vi.fn(),
  createFolder: vi.fn(),
  deleteAsset: vi.fn(),
  deleteAssetFile: vi.fn(),
  deletePreparedPrint: vi.fn(),
  downloadZip: vi.fn(),
  fileUrl: vi.fn((rel: string) => rel),
  getAssetDeletePreview: vi.fn(),
  getLibraryScanStatus: vi.fn(),
  assetFilePreviewUrl: vi.fn((rel: string) => `${rel}?inline=1`),
  listAssetFileLimits: vi.fn(async () => ({
    count: 0,
    total_bytes: 0,
    max_count: 0,
    max_file_bytes: 0,
    max_total_bytes: 0,
  })),
  listAssetFiles: vi.fn(async () => []),
  renameAssetFile: vi.fn(),
  reorderAssetFiles: vi.fn(async (_assetId: string, fileIds: string[]) => fileIds),
  listAssets: vi.fn(),
  listFolders: vi.fn(async () => []),
  listProjects: vi.fn(async () => []),
  listCreators: vi.fn(async () => []),
  listTags: vi.fn(async () => []),
  setTags: vi.fn(),
  startLibraryScan: vi.fn(),
  updateAssetFolder: vi.fn(),
  updateAssetMeta: vi.fn(),
  uploadAsset: vi.fn(),
  uploadAssetFile: vi.fn(),
}));

vi.mock("../ModelViewer", () => ({
  default: () => null,
  ModelSnapshot: () => null,
}));

vi.mock("../LightBurnPreview", () => ({
  default: () => null,
}));

import css from "../../index.css?raw";
import AssetCard from "./AssetCard";
import type { AssetCardProps } from "./assetCardProps";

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

/** The `--mv-density-*` declarations of one top-level block. */
function densityTokens(block: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of block.matchAll(/(--mv-density-[a-z-]+)\s*:\s*([^;]+);/g)) {
    tokens.set(match[1], match[2].trim());
  }
  return tokens;
}

function makeAsset(id: string, overrides: Partial<Asset> = {}): Asset {
  return {
    id,
    name: `Model ${id}`,
    filename: `${id}.png`,
    mime: "image/png",
    size: 12_345,
    tags: [],
    url: `/file/${id}.png`,
    thumb_url: `/thumb/${id}.jpg`,
    supporting_file_count: 0,
    ...overrides,
  };
}

/** Full editor privileges: the widest card, which is the one being measured. */
function cardProps(item: Asset): AssetCardProps {
  return {
    item,
    canContribute: true,
    canDelete: true,
    onDownloadSingle: vi.fn(),
    onDownloadByTag: vi.fn(),
    downloading: false,
    onDelete: vi.fn(),
    onAddToProject: vi.fn(),
    selected: false,
    onToggleSelected: vi.fn(),
    slicerEnabled: true,
    slicerLabel: "Orca",
    onOpenInSlicer: vi.fn(),
    engravingEnabled: true,
    engraverLabel: "LightBurn",
    onOpenInEngraving: vi.fn(),
    theme: "dark",
    previewMode: "automatic",
    onAssetChanged: vi.fn(),
    onForgetMissing: vi.fn(),
    onRescanMissing: vi.fn(),
    onExtractArchive: vi.fn(),
    rescanning: false,
    onClearPreparedPrint: vi.fn(),
    preparedClearing: false,
  };
}

/** A card with every optional block present, so no spacing slot is skipped. */
const TAGGED = makeAsset("tagged", {
  tags: ["pla", "strong", "gift"],
  creator: "Grace Hopper",
  created_by: "Ada",
});

/** Classes of one element as a list, so a utility can be matched exactly. An
 *  SVG's `className` is not a string, so the attribute is read directly. */
function classesOf(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

describe("AssetCard spacing tokens (Mf-2h7w)", () => {
  afterEach(cleanup);

  it("takes the preview's height from the token, not from a literal utility", () => {
    const view = render(<AssetCard {...cardProps(TAGGED)} />);
    const card = view.container.querySelector<HTMLElement>('[data-asset-id="tagged"]');
    if (!card) throw new Error("card did not render");

    const preview = card.querySelector<HTMLElement>(".asset-card-preview");
    expect(preview).not.toBeNull();
    expect(classesOf(preview as HTMLElement)).not.toContain("h-40");
    // No element inside the card carries a fixed preview height any more.
    for (const node of Array.from(card.querySelectorAll<HTMLElement>("*"))) {
      for (const utility of ["h-32", "h-36", "h-40", "h-44"]) {
        expect(classesOf(node), utility).not.toContain(utility);
      }
    }
    expect((preview as HTMLElement).getAttribute("style")).toBeNull();
  });

  it("takes the body's padding and gap from the token, not from literals", () => {
    const view = render(<AssetCard {...cardProps(TAGGED)} />);
    const card = view.container.querySelector<HTMLElement>('[data-asset-id="tagged"]');
    if (!card) throw new Error("card did not render");

    const body = card.querySelector<HTMLElement>(".asset-card-body");
    expect(body).not.toBeNull();
    const classes = classesOf(body as HTMLElement);
    for (const utility of ["p-3", "p-2", "gap-2", "gap-1", "px-3", "py-2"]) {
      expect(classes, utility).not.toContain(utility);
    }
  });

  it("parses the stylesheet declarations the card's two wrappers rely on", () => {
    expect(RULES.get(".asset-card-preview")).toBe("height: var(--mv-density-card-preview-h);");
    expect(RULES.get(".asset-card-body")).toBe(
      "padding: var(--mv-density-card-pad); gap: var(--mv-density-card-gap);",
    );

    const comfortable = densityTokens(BLOCKS.get("html") ?? "");
    const compact = densityTokens(BLOCKS.get('html[data-density="compact"]') ?? "");
    // The values the row estimate is built from: 160 -> 128 preview, 12 -> 8
    // padding, 8 -> 6 gap.
    expect(comfortable.get("--mv-density-card-preview-h")).toBe("160px");
    expect(comfortable.get("--mv-density-card-pad")).toBe("12px");
    expect(comfortable.get("--mv-density-card-gap")).toBe("8px");
    expect(compact.get("--mv-density-card-preview-h")).toBe("128px");
    expect(compact.get("--mv-density-card-pad")).toBe("8px");
    expect(compact.get("--mv-density-card-gap")).toBe("6px");
  });

  it("routes the compact tokens through the attribute the stylesheet matches", () => {
    // Wiring, not computed pixels: the sheet carries the compact selector, and
    // the attribute round-trips on the element that selector targets.
    expect(BLOCKS.has('html[data-density="compact"]')).toBe(true);
    expect(css).toContain('html[data-density="compact"]');

    document.documentElement.dataset.density = "compact";
    expect(document.documentElement.dataset.density).toBe("compact");
    document.documentElement.removeAttribute("data-density");
    expect(document.documentElement.hasAttribute("data-density")).toBe(false);
  });

  it("leaves the card's hit targets untouched", () => {
    const view = render(<AssetCard {...cardProps(TAGGED)} />);

    const select = view.container.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(select).not.toBeNull();
    // `w-4 h-4` (16px) is the card's own control size and does not shrink with
    // the density: the spacing tokens never touch a control.
    expect(classesOf(select as HTMLElement)).toEqual(expect.arrayContaining(["w-4", "h-4"]));

    const kebab = view.container.querySelector<HTMLElement>('button[aria-label="More actions"]');
    expect(kebab).not.toBeNull();
  });
});
