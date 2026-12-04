// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import Panel from "./Panel";

afterEach(() => cleanup());

describe("Panel", () => {
  it("is one padded box: a div, a column, and a 12px gap by default", () => {
    const { container } = render(
      <Panel>
        <span>Body</span>
      </Panel>,
    );

    const panel = container.firstElementChild as HTMLElement;
    expect(panel.tagName).toBe("DIV");
    expect(panel.className).toBe("panel flex flex-col gap-3");
    expect(panel.textContent).toBe("Body");
  });

  it("appends the caller's className last", () => {
    const { container } = render(<Panel className="flex-1 min-h-0">Body</Panel>);

    expect((container.firstElementChild as HTMLElement).className).toBe("panel flex flex-col gap-3 flex-1 min-h-0");
  });

  it("takes the gap from an explicit table, so every gap has a real class", () => {
    const { container, rerender } = render(<Panel gap={0}>Body</Panel>);
    expect((container.firstElementChild as HTMLElement).className).toBe("panel flex flex-col gap-0");

    rerender(<Panel gap={2}>Body</Panel>);
    expect((container.firstElementChild as HTMLElement).className).toBe("panel flex flex-col gap-2");

    rerender(<Panel gap={4}>Body</Panel>);
    expect((container.firstElementChild as HTMLElement).className).toBe("panel flex flex-col gap-4");
  });

  it("stays a div unless the caller asks for a section", () => {
    const { container, rerender } = render(<Panel>Body</Panel>);
    expect((container.firstElementChild as HTMLElement).tagName).toBe("DIV");

    rerender(
      <Panel as="section" aria-label="Storage">
        Body
      </Panel>,
    );
    expect((container.firstElementChild as HTMLElement).tagName).toBe("SECTION");
    // Changing div to section adds a landmark, which is exactly why `as` exists.
    expect(screen.getByRole("region", { name: "Storage" })).toBeTruthy();
  });

  it("passes through the attributes a panel is addressed by", () => {
    render(
      <Panel data-testid="facts" role="group" aria-label="Facts">
        Body
      </Panel>,
    );

    const panel = screen.getByTestId("facts");
    expect(panel.getAttribute("role")).toBe("group");
    expect(panel.getAttribute("aria-label")).toBe("Facts");
  });
});
