// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import Count from "./Count";

afterEach(() => cleanup());

const REASON = "The library has not been scanned yet";

describe("Count", () => {
  it("renders a known number with no tooltip at all", () => {
    const { container } = render(<Count value={3} noun="files" reason={REASON} />);

    const count = container.firstElementChild as HTMLElement;
    expect(count.className).toBe("count num");
    expect(count.textContent).toBe("3");
    // Nothing to explain: a title here would be a sentence about nothing.
    expect(count.getAttribute("title")).toBeNull();
  });

  it("renders an unknown count as an en dash and explains why in the title", () => {
    const { container } = render(<Count value={null} noun="files" reason={REASON} />);

    const count = container.firstElementChild as HTMLElement;
    expect(count.textContent).toBe("\u2013");
    expect(count.getAttribute("title")).toBe(REASON);
  });

  it("names what it counts, so the number is never bare", () => {
    render(<Count value={7} noun="bundles" reason={REASON} />);

    expect(screen.getByLabelText("7 bundles")).toBeTruthy();
  });

  it("renders an attention count with its pill and the sentence it counts", () => {
    const { container } = render(
      <Count attention value={33} noun="bundles" reason={REASON} predicate="33 bundles awaiting a decision" />,
    );

    const count = container.firstElementChild as HTMLElement;
    expect(count.className).toBe("count num is-attn");
    expect(count.textContent).toBe("33");
    expect(count.getAttribute("title")).toBe("33 bundles awaiting a decision");
    expect(count.getAttribute("aria-label")).toBe("33 bundles");
  });

  it("appends the caller's className last", () => {
    const { container } = render(<Count value={0} noun="files" reason={REASON} className="ml-auto" />);

    expect((container.firstElementChild as HTMLElement).className).toBe("count num ml-auto");
  });

  it("keeps zero a fact rather than an unknown", () => {
    const { container } = render(<Count value={0} noun="files" reason={REASON} />);

    const count = container.firstElementChild as HTMLElement;
    expect(count.textContent).toBe("0");
    expect(count.getAttribute("title")).toBeNull();
  });
});
