// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import Field from "./Field";

afterEach(() => cleanup());

describe("Field", () => {
  it("is a textbox named by its label", () => {
    render(<Field label="Username" value="" onChange={() => {}} />);

    const input = screen.getByRole("textbox", { name: "Username" }) as HTMLInputElement;
    expect(input.tagName).toBe("INPUT");
    expect(input.closest("label")?.textContent).toBe("Username");
  });

  it("forwards the input attributes to the real input", () => {
    render(<Field label="Username" id="username-field" autoComplete="username" type="email" name="user" required />);

    const input = screen.getByRole("textbox", { name: "Username" }) as HTMLInputElement;
    expect(input.id).toBe("username-field");
    expect(input.getAttribute("autocomplete")).toBe("username");
    expect(input.getAttribute("type")).toBe("email");
    expect(input.getAttribute("name")).toBe("user");
    expect(input.required).toBe(true);
  });

  it("generates an id when none is given", () => {
    render(<Field label="Port" inputMode="numeric" />);

    const input = screen.getByRole("textbox", { name: "Port" }) as HTMLInputElement;
    expect(input.id).not.toBe("");
    expect(input.getAttribute("inputmode")).toBe("numeric");
  });

  it("wires the hint as a description, never as part of the name", () => {
    render(<Field label="Port" hint="1024 and up" />);

    const input = screen.getByRole("textbox", { name: "Port" });
    const describedBy = input.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy as string)?.textContent).toBe("1024 and up");
    // The hint sits outside the <label>, or its text would become the name.
    expect(input.closest("label")?.textContent).toBe("Port");
  });

  it("leaves aria-describedby off when there is no hint", () => {
    render(<Field label="Port" />);

    expect(screen.getByRole("textbox", { name: "Port" }).getAttribute("aria-describedby")).toBeNull();
  });

  it("puts the box and the label class on the wrapper", () => {
    render(<Field label="Port" className="w-full" />);

    const label = screen.getByText("Port").closest("label");
    expect(label?.className).toBe("field-label w-full");
    expect(label?.querySelector(".field")).not.toBeNull();
  });

  it("puts the mono face on the control, never on the label", () => {
    render(<Field label="Template" mono />);

    const input = screen.getByRole("textbox", { name: "Template" });
    expect(input.className).toBe("font-mono");
    // The label keeps the UI face: only the control is code.
    expect(screen.getByText("Template").className).toBe("label");
  });

  it("leaves the control in the UI face by default", () => {
    render(<Field label="Template" />);

    expect(screen.getByRole("textbox", { name: "Template" }).className).toBe("");
  });
});
