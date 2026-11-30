// @vitest-environment jsdom
/**
 * Ticket-Mf-opuh acceptance guard: the two "Generate preview" chips (the only
 * two in the app) carry the app's 6.0 secondary-button string, and nothing else
 * about them changed - same label, same `type="button"`, still focusable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, within } from "@testing-library/react";

import LightBurnPreview from "./LightBurnPreview";
import { ModelSnapshot, SECONDARY_BUTTON } from "./ModelViewer";

/** Neither chip observes anything in on-demand mode, but both modules reference it. */
class NoopIntersectionObserver {
  observe() {}

  unobserve() {}

  disconnect() {}

  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}

/** The pre-6.0 string's distinctive halves; either one reappearing is drift. */
const PRE_60_CLASSES = ["hover:bg-panel-strong", "text-xs font-medium"];

const SIX_0_CLASSES = [
  "rounded-md",
  "border-panel-strong",
  "text-sm",
  "transition-colors",
  "hover:bg-panel-soft",
];

function chipIn(container: HTMLElement): HTMLButtonElement {
  return within(container).getByRole("button", { name: "Generate preview" });
}

function renderModelSnapshot(): HTMLElement {
  const { container } = render(
    <ModelSnapshot url="/api/assets/chip/file" ext="stl" theme="light" mode="on-demand" />,
  );
  return container;
}

function renderLightBurnPreview(): HTMLElement {
  const { container } = render(
    <LightBurnPreview
      url="/api/assets/chip/file"
      assetId="chip"
      filename="chip.lbrn2"
      imgClass="w-full h-full object-cover"
      variant="card"
      mode="on-demand"
    />,
  );
  return container;
}

const SURFACES = [
  { name: "ModelSnapshot", renderContainer: renderModelSnapshot },
  { name: "LightBurnPreview", renderContainer: renderLightBurnPreview },
];

/**
 * The chips are asserted against the imported const so they cannot drift from
 * it; this pins the const's own value, so calling something else
 * `SECONDARY_BUTTON` cannot make the guards pass by definition.
 */
const SIX_0_SECONDARY_BUTTON =
  "inline-flex items-center gap-1.5 rounded-md border border-panel-strong px-3 py-2 text-sm transition-colors hover:bg-panel-soft disabled:opacity-60";

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", NoopIntersectionObserver);
  // Loud rather than silent: the chips must never fetch on render.
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new Error("the Generate preview chips must not fetch on render"))),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SECONDARY_BUTTON", () => {
  it("is the app's 6.0 secondary-button string, not merely whatever the chips share", () => {
    expect(SECONDARY_BUTTON).toBe(SIX_0_SECONDARY_BUTTON);
  });
});

describe.each(SURFACES)("$name Generate preview chip", ({ renderContainer }) => {
  it("carries exactly the app's 6.0 secondary-button string", () => {
    const chip = chipIn(renderContainer());
    expect(chip.className).toBe(SECONDARY_BUTTON);
  });

  it("carries the 6.0 secondary-button utilities", () => {
    const chip = chipIn(renderContainer());
    for (const utility of SIX_0_CLASSES) {
      expect(chip.className).toContain(utility);
    }
  });

  it("no longer carries the pre-6.0 string", () => {
    const chip = chipIn(renderContainer());
    for (const utility of PRE_60_CLASSES) {
      expect(chip.className).not.toContain(utility);
    }
  });

  it("is still a focusable button", () => {
    const chip = chipIn(renderContainer());
    expect(chip.getAttribute("type")).toBe("button");
    expect(chip.tabIndex).toBe(0);
    chip.focus();
    expect(document.activeElement).toBe(chip);
  });
});
