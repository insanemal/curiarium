// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import Checkbox from "./Checkbox";

afterEach(() => cleanup());

function Harness({ initial = false }: { initial?: boolean }) {
  const [checked, setChecked] = useState(initial);
  return <Checkbox label="Show dismissed" checked={checked} onChange={event => setChecked(event.target.checked)} />;
}

describe("Checkbox", () => {
  it("is a checkbox named by its label", () => {
    render(<Harness />);

    const checkbox = screen.getByRole("checkbox", { name: "Show dismissed" }) as HTMLInputElement;
    expect(checkbox.type).toBe("checkbox");
    expect(checkbox.className).toBe("check");
    expect(checkbox.closest("label")).not.toBeNull();
  });

  it("toggles through the native control", () => {
    render(<Harness />);
    const checkbox = screen.getByRole("checkbox", { name: "Show dismissed" }) as HTMLInputElement;

    expect(checkbox.checked).toBe(false);
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);
  });

  it("reflects indeterminate to the DOM property", () => {
    const { rerender } = render(<Checkbox label="Select all" checked={false} indeterminate onChange={() => {}} />);
    const checkbox = screen.getByRole("checkbox", { name: "Select all" }) as HTMLInputElement;
    expect(checkbox.indeterminate).toBe(true);

    rerender(<Checkbox label="Select all" checked={false} onChange={() => {}} />);
    expect(checkbox.indeterminate).toBe(false);
  });

  it("takes an aria-label when the text lives elsewhere", () => {
    render(<Checkbox ariaLabel="Select all files" checked={false} onChange={() => {}} />);

    const checkbox = screen.getByRole("checkbox", { name: "Select all files" }) as HTMLInputElement;
    expect(checkbox.closest("label")).toBeNull();
    expect(checkbox.className).toBe("check");
  });

  it("disables natively and explains itself in the title", () => {
    render(<Checkbox label="Show dismissed" checked={false} disabled reason="Nothing is dismissed yet" onChange={() => {}} />);

    const checkbox = screen.getByRole("checkbox", { name: "Show dismissed" }) as HTMLInputElement;
    expect(checkbox.disabled).toBe(true);
    expect(checkbox.title).toBe("Nothing is dismissed yet");
  });
});
