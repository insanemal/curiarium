// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

import ConnectedAppsSection from "./ConnectedAppsSection";
import type { AppSettings } from "../../lib/settings";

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

/** One app's panel, found by its own heading: the selects carry no `for`, so
 *  the panel is the honest scope for "the slicer select" and "the engraving one". */
function panel(heading: string): HTMLElement {
  const section = screen.getByRole("heading", { level: 3, name: heading }).closest("section");
  if (!section) throw new Error(`missing the ${heading} panel`);
  return section as HTMLElement;
}

function renderSection(
  overrides: Partial<AppSettings> = {},
): Mock<(next: AppSettings) => void> {
  const onChange = vi.fn<(next: AppSettings) => void>();
  render(
    <ConnectedAppsSection settings={{ ...settings, ...overrides }} onChange={onChange} onBack={vi.fn()} />,
  );
  return onChange;
}

afterEach(() => {
  cleanup();
});

describe("ConnectedAppsSection", () => {
  // The two panels write the same shape of patch to DIFFERENT keys, so each
  // case asserts the other key survived byte for byte: a shared updater would
  // pass a looser test and still overwrite the sibling.
  it("enabling the slicer toggle moves only slicer.enabled", () => {
    const onChange = renderSection();

    fireEvent.click(screen.getByLabelText("Enable Open in Slicer"));

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0];
    expect(next.slicer.enabled).toBe(true);
    expect(next.engraving).toEqual(settings.engraving);
  });

  it("picking a slicer moves only slicer.selected", () => {
    const onChange = renderSection({ slicer: { enabled: true, selected: "orca" } });

    fireEvent.change(within(panel("Slicer")).getByRole("combobox"), { target: { value: "prusa" } });

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0];
    expect(next.slicer.selected).toBe("prusa");
    expect(next.engraving.selected).toBe(settings.engraving.selected);
  });

  it("enabling the engraving toggle moves only engraving.enabled", () => {
    const onChange = renderSection();

    fireEvent.click(screen.getByLabelText("Enable Open in Engraving Software"));

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0];
    expect(next.engraving.enabled).toBe(true);
    expect(next.slicer).toEqual(settings.slicer);
  });

  it("the engraving panel writes its own key", () => {
    const onChange = renderSection({ engraving: { enabled: true, selected: "lightburn" } });

    fireEvent.change(within(panel("Engraving software")).getByRole("combobox"), {
      target: { value: "ezcad" },
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0];
    expect(next.engraving.selected).toBe("ezcad");
    expect(next.slicer.selected).toBe(settings.slicer.selected);
  });
});
