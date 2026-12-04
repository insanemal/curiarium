// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";

import SectionLabel from "./SectionLabel";

afterEach(() => cleanup());

describe("SectionLabel", () => {
  it("is a span with the one label look, in the caller's own sentence case", () => {
    const { container } = render(<SectionLabel>Recent activity</SectionLabel>);

    const label = container.firstElementChild as HTMLElement;
    expect(label.tagName).toBe("SPAN");
    expect(label.className).toBe("section-label");
    expect(label.textContent).toBe("Recent activity");
  });

  it("appends the caller's className instead of replacing the look", () => {
    const { container } = render(<SectionLabel className="mb-2">Tags</SectionLabel>);

    expect((container.firstElementChild as HTMLElement).className).toBe("section-label mb-2");
  });

  it("nests inside the element that owns the semantics", () => {
    const { container } = render(
      <th>
        <SectionLabel>Added by</SectionLabel>
      </th>,
    );

    expect(container.querySelector("th > span.section-label")?.textContent).toBe("Added by");
  });
});
