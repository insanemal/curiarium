// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";

import Tag from "./Tag";

afterEach(() => cleanup());

describe("Tag", () => {
  it("is a neutral chip span carrying its text", () => {
    const { container } = render(<Tag>PLA</Tag>);

    const tag = container.firstElementChild as HTMLElement;
    expect(tag.tagName).toBe("SPAN");
    expect(tag.className).toBe("tag");
    expect(tag.textContent).toBe("PLA");
  });

  it("lets a per-tag colour ride through style, since that decision is not the primitive's", () => {
    const { container } = render(<Tag style={{ color: "var(--mv-accent)" }}>Resin</Tag>);

    expect((container.firstElementChild as HTMLElement).getAttribute("style")).toContain("color");
  });

  it("appends the caller's className last", () => {
    const { container } = render(<Tag className="mr-1">PETG</Tag>);

    expect((container.firstElementChild as HTMLElement).className).toBe("tag mr-1");
  });
});
