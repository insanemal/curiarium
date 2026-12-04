// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { FileQuestion } from "lucide-react";

import TypeTile from "./TypeTile";

afterEach(() => cleanup());

describe("TypeTile", () => {
  it("shows the extension as a mono chip above the one sentence", () => {
    const { container } = render(<TypeTile ext="skp" icon={FileQuestion} line="Not rendered yet" />);

    const tile = container.firstElementChild as HTMLElement;
    expect(tile.className).toBe("typetile");
    expect(tile.querySelector(".ext")?.textContent).toBe("SKP");
    expect(tile.querySelector(".why")?.textContent).toBe("Not rendered yet");
    expect(tile.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("shows only the sentence when the kind has no extension", () => {
    const { container } = render(<TypeTile ext={null} icon={FileQuestion} line="No preview for this kind" />);

    const tile = container.firstElementChild as HTMLElement;
    expect(tile.querySelector(".ext")).toBeNull();
    expect(tile.querySelector(".why")?.textContent).toBe("No preview for this kind");
  });

  it("names itself only when a name is passed", () => {
    const { container } = render(
      <TypeTile ext="3mf" icon={FileQuestion} line="Not rendered yet" ariaLabel="Preview of benchy.3mf" />,
    );
    expect(container.firstElementChild?.getAttribute("role")).toBe("img");
    expect(screen.getByRole("img", { name: "Preview of benchy.3mf" })).toBeTruthy();

    cleanup();

    const unnamed = render(<TypeTile ext="3mf" icon={FileQuestion} line="Not rendered yet" />);
    expect(unnamed.container.firstElementChild?.getAttribute("role")).toBeNull();
    expect(unnamed.container.firstElementChild?.getAttribute("aria-label")).toBeNull();
  });

  it("never owns the layout box and never fades itself", () => {
    const { container } = render(<TypeTile ext="skp" icon={FileQuestion} line="Not rendered yet" />);

    // The caller measures the cell; an opacity modifier would drop text-muted
    // from AA to 2.30 / 3.34 / 4.36 on bg-panel-soft.
    const className = (container.firstElementChild as HTMLElement).className;
    expect(className).not.toContain("opacity");
    expect(className).not.toContain("h-full");
    expect(className).not.toContain("w-full");
  });
});
