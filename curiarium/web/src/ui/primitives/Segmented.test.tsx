// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import Segmented, { type SegmentedOption } from "./Segmented";

afterEach(() => cleanup());

const OPTIONS: SegmentedOption[] = [
  { id: "grid", label: "Grid", count: 12 },
  { id: "list", label: "List", count: 3 },
  { id: "table", label: "Table" },
];

/** The control is controlled, so a re-render is what proves selection moved. */
function Harness({ initial = "grid", onChange }: { initial?: string; onChange?: (id: string) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <Segmented
      aria-label="View"
      value={value}
      onChange={id => {
        setValue(id);
        onChange?.(id);
      }}
      options={OPTIONS}
    />
  );
}

function radios(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="radio"]'));
}

function tabStops(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[role="radio"][tabindex="0"]'));
}

function option(name: string): HTMLElement {
  return screen.getByRole("radio", { name });
}

describe("Segmented", () => {
  it("is a radiogroup with one radio per option", () => {
    const { container } = render(<Harness />);

    expect(screen.getByRole("radiogroup", { name: "View" })).toBeTruthy();
    expect(radios(container)).toHaveLength(3);
    expect(option("Grid: 12").getAttribute("aria-checked")).toBe("true");
  });

  it("has exactly one tab stop, held by the selected option", () => {
    const { container } = render(<Harness />);

    expect(tabStops(container)).toEqual([option("Grid: 12")]);
    expect(option("List: 3").getAttribute("tabindex")).toBe("-1");
  });

  it("puts the tab stop on the first option when nothing is selected", () => {
    const { container } = render(<Harness initial="absent" />);

    expect(tabStops(container)).toEqual([option("Grid: 12")]);
    expect(radios(container).every(radio => radio.getAttribute("aria-checked") === "false")).toBe(true);
  });

  it("moves focus AND selection with ArrowRight, reading the newly focused element", () => {
    const { container } = render(<Harness />);
    const grid = option("Grid: 12");
    grid.focus();

    fireEvent.keyDown(grid, { key: "ArrowRight" });

    const focused = document.activeElement as HTMLElement;
    expect(focused).toBe(option("List: 3"));
    expect(focused.getAttribute("aria-checked")).toBe("true");
    expect(focused.getAttribute("tabindex")).toBe("0");
    expect(tabStops(container)).toEqual([focused]);
  });

  it("moves with ArrowLeft and ArrowUp and selects what it lands on", () => {
    render(<Harness initial="list" />);
    const list = option("List: 3");
    list.focus();

    fireEvent.keyDown(list, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(option("Grid: 12"));
    expect(option("Grid: 12").getAttribute("aria-checked")).toBe("true");

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowUp" });
    expect(document.activeElement).toBe(option("Table"));
    expect(option("Table").getAttribute("aria-checked")).toBe("true");
  });

  it("wraps at both ends", () => {
    render(<Harness initial="table" />);
    const table = option("Table");
    table.focus();

    fireEvent.keyDown(table, { key: "ArrowRight" });
    expect(document.activeElement).toBe(option("Grid: 12"));

    fireEvent.keyDown(option("Grid: 12"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(option("List: 3"));

    fireEvent.keyDown(option("List: 3"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(option("Grid: 12"));

    fireEvent.keyDown(option("Grid: 12"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(option("Table"));
  });

  it("jumps to the ends with Home and End", () => {
    render(<Harness initial="list" />);
    option("List: 3").focus();

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "End" });
    expect(document.activeElement).toBe(option("Table"));

    fireEvent.keyDown(option("Table"), { key: "Home" });
    expect(document.activeElement).toBe(option("Grid: 12"));
  });

  it("selects once on Enter and once on Space, never twice", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const grid = option("Grid: 12");
    grid.focus();

    fireEvent.keyDown(grid, { key: "Enter" });
    expect(onChange).toHaveBeenCalledTimes(1);

    onChange.mockClear();
    fireEvent.keyDown(option("Grid: 12"), { key: " " });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("grid");
  });

  it("leaves other keys to the browser", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    const grid = option("Grid: 12");
    grid.focus();

    fireEvent.keyDown(grid, { key: "Tab" });
    expect(onChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(grid);
  });

  it("announces the count in the aria-label and the title, and omits an unknown one", () => {
    const { container } = render(<Harness />);

    expect(option("Grid: 12").getAttribute("title")).toBe("Grid: 12");
    expect(option("Table").getAttribute("aria-label")).toBe("Table");
    expect(option("Table").getAttribute("title")).toBe("Table");
    expect(container.querySelectorAll(".sidebar-count")).toHaveLength(2);
  });

  it("selects on click", () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);

    fireEvent.click(option("Table"));

    expect(onChange).toHaveBeenCalledWith("table");
    expect(option("Table").getAttribute("aria-checked")).toBe("true");
  });

  it("paints no ring of its own", () => {
    const { container } = render(<Harness />);

    for (const radio of radios(container)) {
      expect(radio.className).toBe("");
    }
  });

  it("renders nothing at all with no options", () => {
    const { container } = render(<Segmented aria-label="View" value="" onChange={() => {}} options={[]} />);

    expect(container.querySelector('[role="radiogroup"]')).toBeNull();
  });
});
