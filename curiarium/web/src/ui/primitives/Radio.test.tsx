// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import Radio from "./Radio";

afterEach(() => cleanup());

const SHAPES = ["Box", "Round", "Flat"];

function Harness({ initial = "Round" }: { initial?: string }) {
  const [selected, setSelected] = useState(initial);
  return (
    <fieldset>
      <legend>Shape</legend>
      {SHAPES.map(shape => (
        <Radio
          key={shape}
          label={shape}
          name="bundle-shape"
          value={shape}
          checked={shape === selected}
          onChange={() => setSelected(shape)}
        />
      ))}
    </fieldset>
  );
}

describe("Radio", () => {
  it("is a radio named by its label", () => {
    render(
      <Radio label="Round" name="bundle-shape" value="round" checked onChange={() => {}} />,
    );

    const radio = screen.getByRole("radio", { name: "Round" }) as HTMLInputElement;
    expect(radio.type).toBe("radio");
    expect(radio.className).toBe("radio");
    expect(radio.closest("label")?.textContent).toBe("Round");
  });

  it("groups on name so only one is checked", () => {
    render(<Harness />);

    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(3);
    expect(radios.filter(radio => radio.checked)).toHaveLength(1);
    expect(screen.getByRole("radio", { name: "Round" })).toHaveProperty("checked", true);
  });

  it("moves the group's single selection on click", () => {
    render(<Harness />);

    fireEvent.click(screen.getByRole("radio", { name: "Flat" }));

    expect(screen.getByRole("radio", { name: "Flat" })).toHaveProperty("checked", true);
    expect(screen.getByRole("radio", { name: "Round" })).toHaveProperty("checked", false);
  });

  it("disables natively and explains itself in the title", () => {
    render(
      <Radio
        label="Round"
        name="bundle-shape"
        value="round"
        checked={false}
        disabled
        reason="Another write is in progress"
        onChange={() => {}}
      />,
    );

    const radio = screen.getByRole("radio", { name: "Round" }) as HTMLInputElement;
    expect(radio.disabled).toBe(true);
    expect(radio.title).toBe("Another write is in progress");
  });
});
