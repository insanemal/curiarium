// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";

import Skeleton from "./Skeleton";

afterEach(() => cleanup());

describe("Skeleton", () => {
  it("takes the real thing's geometry from the caller and stays out of the a11y tree", () => {
    const { container } = render(<Skeleton className="h-4 w-24" />);

    const skeleton = container.firstElementChild as HTMLElement;
    expect(skeleton.tagName).toBe("DIV");
    expect(skeleton.className).toBe("skel h-4 w-24");
    // A shimmer is not content: it must never be announced.
    expect(skeleton.getAttribute("aria-hidden")).toBe("true");
    expect(skeleton.textContent).toBe("");
  });

  it("renders nothing without geometry, because it would occupy no space", () => {
    const missing = render(<Skeleton />);
    expect(missing.container.innerHTML).toBe("");
    missing.unmount();

    const blank = render(<Skeleton className="  " />);
    expect(blank.container.innerHTML).toBe("");
  });
});
