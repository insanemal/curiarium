// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import TextArea from "./TextArea";

afterEach(() => cleanup());

describe("TextArea", () => {
  it("is a multi-line textbox named by its label", () => {
    render(<TextArea label="Notes" value="" onChange={() => {}} />);

    const textarea = screen.getByRole("textbox", { name: "Notes" }) as HTMLTextAreaElement;
    expect(textarea.tagName).toBe("TEXTAREA");
    expect(textarea.closest("label")?.textContent).toBe("Notes");
  });

  it("forwards rows to the real textarea", () => {
    render(<TextArea label="Notes" rows={6} />);

    expect(screen.getByRole("textbox", { name: "Notes" }).getAttribute("rows")).toBe("6");
  });

  it("wires the hint as a description", () => {
    render(<TextArea label="Notes" hint="Markdown is fine" />);

    const textarea = screen.getByRole("textbox", { name: "Notes" });
    const describedBy = textarea.getAttribute("aria-describedby");
    expect(document.getElementById(describedBy as string)?.textContent).toBe("Markdown is fine");
  });
  it("puts the mono face on the control, never on the label", () => {
    render(<TextArea label="Header" mono />);

    const textarea = screen.getByRole("textbox", { name: "Header" });
    expect(textarea.className).toBe("font-mono");
    expect(screen.getByText("Header").className).toBe("label");
  });
});
