// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import SearchField from "./SearchField";

afterEach(() => cleanup());

describe("SearchField", () => {
  it("is a searchbox named by its label", () => {
    render(<SearchField label="Files" placeholder="Search 60 files" />);

    const input = screen.getByRole("searchbox", { name: "Files" }) as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    // The placeholder sets the scope of the search, it is not the name.
    expect(input.getAttribute("placeholder")).toBe("Search 60 files");
  });

  it("hides the leading icon from assistive technology", () => {
    const { container } = render(<SearchField label="Files" />);

    const icon = container.querySelector(".field > svg");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
  });

  it("renders a keyboard hint when one is given", () => {
    const { container } = render(<SearchField label="Files" kbdHint="/" />);

    expect(container.querySelector(".field > kbd.kbd")?.textContent).toBe("/");
  });

  it("has no keyboard hint by default", () => {
    const { container } = render(<SearchField label="Files" />);

    expect(container.querySelector("kbd")).toBeNull();
  });

  it("wires a hint without touching the name", () => {
    render(<SearchField label="Files" hint="Names and paths" />);

    const input = screen.getByRole("searchbox", { name: "Files" });
    const describedBy = input.getAttribute("aria-describedby");
    expect(document.getElementById(describedBy as string)?.textContent).toBe("Names and paths");
  });
  it("puts the mono face on the control, never on the label", () => {
    render(<SearchField label="Path" mono />);

    const input = screen.getByRole("searchbox", { name: "Path" });
    expect(input.className).toBe("font-mono");
    expect(screen.getByText("Path").className).toBe("label");
  });
});
