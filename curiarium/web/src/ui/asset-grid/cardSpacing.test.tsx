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

/** The `--mv-card-*` and `--mv-density-*` declarations of one top-level block. */
function tokensOf(block: string, prefix: string): Map<string, string> {
  const tokens = new Map<string, string>();
  for (const match of block.matchAll(/(--mv-[a-z0-9-]+)\s*:\s*([^;]+);/g)) {
    if (match[1].startsWith(prefix)) tokens.set(match[1], match[2].trim());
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
  prepared_print: {
    printer: "X1C",
    slicer: "OrcaSlicer",
    material: "PLA",
    nozzle_mm: 0.4,
    estimated_seconds: 7200,
    removable: true,
  },
});

/** Classes of one element as a list, so a utility can be matched exactly. An
 *  SVG's `className` is not a string, so the attribute is read directly. */
function classesOf(element: Element): string[] {
  return (element.getAttribute("class") ?? "").split(/\s+/).filter(Boolean);
}

function renderCard(item: Asset = TAGGED): HTMLElement {
  const view = render(<AssetCard {...cardProps(item)} />);
  const card = view.container.querySelector<HTMLElement>(`[data-asset-id="${item.id}"]`);
  if (!card) throw new Error("card did not render");
  return card;
}

describe("AssetCard spacing tokens (Mf-gg4t)", () => {
  afterEach(cleanup);

  it("makes the preview square, so the card's height follows its column width", () => {
    const card = renderCard();
    const preview = card.querySelector<HTMLElement>(".preview");
    expect(preview).not.toBeNull();

    // No element inside the card carries a fixed preview height any more: the
    // square is the whole reason the row estimate takes a width.
    for (const node of Array.from(card.querySelectorAll<HTMLElement>("*"))) {
      for (const utility of ["h-32", "h-36", "h-40", "h-44"]) {
        expect(classesOf(node), utility).not.toContain(utility);
      }
    }
    expect((preview as HTMLElement).getAttribute("style")).toBeNull();
  });

  it("takes the body's padding from --mv-card-pad, not from literals", () => {
    const card = renderCard();
    const body = card.querySelector<HTMLElement>(".body");
    expect(body).not.toBeNull();
    const classes = classesOf(body as HTMLElement);
    for (const utility of ["p-3", "p-2", "p-4", "gap-2", "gap-1", "px-3", "py-2"]) {
      expect(classes, utility).not.toContain(utility);
    }
  });

  it("parses the stylesheet declarations the card and the grid rely on", () => {
    const preview = RULES.get(".card .preview") ?? "";
    expect(preview).toContain("aspect-ratio: 1 / 1");
    expect(RULES.get(".card .body")).toBe("padding: var(--mv-card-pad);");
    // The auto-fill track floor is the same number the row estimate is built
    // from, and the gap is the same 12 the virtualiser spaces rows by.
    expect(RULES.get(".card-grid") ?? "").toContain("minmax(var(--mv-card-min), 1fr)");
    expect(RULES.get(".card-grid") ?? "").toContain("gap: 12px");
  });

  it("reads the tokens the row estimate is derived from", () => {
    const comfortable = tokensOf(BLOCKS.get("html") ?? "", "--mv-card-");
    const compact = tokensOf(BLOCKS.get('html[data-density="compact"]') ?? "", "--mv-card-");
    // 176 -> 140 min width, 10 -> 8 padding: the values CARD_BOX carries.
    expect(comfortable.get("--mv-card-min")).toBe("176px");
    expect(comfortable.get("--mv-card-pad")).toBe("10px");
    expect(compact.get("--mv-card-min")).toBe("140px");
    expect(compact.get("--mv-card-pad")).toBe("8px");
  });

  it("no longer declares the three card tokens this ticket retired", () => {
    // The preview height is now the square's job and the body's gap is gone, so
    // re-adding either token would be a second, contradictory source for the one
    // number the row estimate depends on.
    expect(css).not.toContain("--mv-density-card-");
  });

  it("routes the compact tokens through the attribute the stylesheet matches", () => {
    expect(BLOCKS.has('html[data-density="compact"]')).toBe(true);
    expect(css).toContain('html[data-density="compact"]');

    document.documentElement.dataset.density = "compact";
    expect(document.documentElement.dataset.density).toBe("compact");
    document.documentElement.removeAttribute("data-density");
    expect(document.documentElement.hasAttribute("data-density")).toBe(false);
  });

  it("leaves the card's hit targets untouched", () => {
    const card = renderCard();

    const select = card.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(select).not.toBeNull();
    // `.check` is the primitive's own 16px box and does not shrink with the
    // density: the spacing tokens never touch a control.
    expect(classesOf(select as HTMLElement)).toContain("check");

    const kebab = card.querySelector<HTMLElement>('button[aria-label="More actions"]');
    expect(kebab).not.toBeNull();
  });
});
