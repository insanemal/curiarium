// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import Chip from "./Chip";

afterEach(() => cleanup());

describe("Chip", () => {
  it("is a dashed pill when it is off", () => {
    render(<Chip on={false}>Resin</Chip>);

    const chip = screen.getByRole("button", { name: "Resin" });
    expect(chip.className).toBe("chip");
    expect(chip.getAttribute("type")).toBe("button");
    expect(chip.getAttribute("aria-pressed")).toBe("false");
  });

  it("adds is-on and reports the pressed state when it is on", () => {
    render(<Chip on>Resin</Chip>);

    const chip = screen.getByRole("button", { name: "Resin" });
    expect(chip.className).toBe("chip is-on");
    expect(chip.getAttribute("aria-pressed")).toBe("true");
  });

  it("still clicks like a button", () => {
    const onClick = vi.fn();
    render(
      <Chip on={false} onClick={onClick}>
        Resin
      </Chip>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Resin" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("appends the caller's className last", () => {
    render(
      <Chip on className="ml-1">
        Resin
      </Chip>,
    );

    expect(screen.getByRole("button", { name: "Resin" }).className).toBe("chip is-on ml-1");
  });
});
