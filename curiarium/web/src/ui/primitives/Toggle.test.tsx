// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import Toggle from "./Toggle";

afterEach(() => cleanup());

function Harness() {
  const [checked, setChecked] = useState(false);
  return <Toggle ariaLabel="Two-factor authentication" checked={checked} onChange={event => setChecked(event.target.checked)} />;
}

describe("Toggle", () => {
  it("is a switch named by its aria-label", () => {
    render(<Harness />);

    const toggle = screen.getByRole("switch", { name: "Two-factor authentication" }) as HTMLInputElement;
    expect(toggle.type).toBe("checkbox");
    expect(toggle.className).toBe("toggle");
  });

  it("applies immediately through the native control", () => {
    render(<Harness />);
    const toggle = screen.getByRole("switch", { name: "Two-factor authentication" }) as HTMLInputElement;

    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(true);
  });

  it("takes a visible label when it has one", () => {
    render(<Toggle label="Show previews" checked onChange={() => {}} />);

    const toggle = screen.getByRole("switch", { name: "Show previews" }) as HTMLInputElement;
    expect(toggle.closest("label")?.textContent).toBe("Show previews");
    expect(toggle.getAttribute("aria-label")).toBeNull();
  });

  it("disables natively and explains itself in the title", () => {
    render(
      <Toggle
        ariaLabel="Two-factor authentication"
        checked={false}
        disabled
        reason="Turn on a slicer in Settings › Connected apps"
        onChange={() => {}}
      />,
    );

    const toggle = screen.getByRole("switch", { name: "Two-factor authentication" }) as HTMLInputElement;
    expect(toggle.disabled).toBe(true);
    expect(toggle.title).toBe("Turn on a slicer in Settings › Connected apps");
  });
});
