// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import Banner from "./Banner";

afterEach(() => cleanup());

describe("Banner", () => {
  it("is one row: a tone icon, a text column and the actions", () => {
    const { container } = render(
      <Banner tone="danger" actions={<button type="button">Retry</button>}>
        The API is unreachable.
      </Banner>,
    );

    const banner = container.firstElementChild as HTMLElement;
    expect(banner.className).toBe("banner banner-danger");
    expect(banner.querySelector("svg.lucide-circle-alert")).not.toBeNull();
    expect(banner.querySelector(".banner-txt")?.textContent).toBe("The API is unreachable.");
    // The action sits after the text, at the row's far end.
    expect(banner.lastElementChild?.tagName).toBe("BUTTON");
  });

  it("warns with its own icon and edge", () => {
    const { container } = render(<Banner tone="warning">Two files could not be read.</Banner>);

    const banner = container.firstElementChild as HTMLElement;
    expect(banner.className).toBe("banner banner-warning");
    expect(banner.querySelector("svg.lucide-triangle-alert")).not.toBeNull();
    expect(banner.querySelector("svg.lucide-circle-alert")).toBeNull();
  });

  it("is a plain surface with no tone class when neutral", () => {
    const { container } = render(<Banner>Imports finish in the background.</Banner>);

    const banner = container.firstElementChild as HTMLElement;
    expect(banner.className).toBe("banner");
    expect(banner.querySelector("svg.lucide-info")).not.toBeNull();
  });

  it("renders nothing, not an empty box, when it has nothing to say", () => {
    const { container } = render(
      <Banner tone="danger">{null}</Banner>,
    );
    expect(container.innerHTML).toBe("");

    const empty = render(<Banner tone="warning">{""}</Banner>);
    expect(empty.container.innerHTML).toBe("");
    empty.unmount();
  });

  it("takes role=alert on itself, so there is exactly one alert and it is the whole row", () => {
    render(
      <Banner tone="danger" role="alert">
        <span>The API is unreachable.</span>
      </Banner>,
    );

    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(alerts[0].className).toBe("banner banner-danger");
  });

  it("appends the caller's className last", () => {
    const { container } = render(<Banner tone="warning" className="mb-3">Careful.</Banner>);

    expect((container.firstElementChild as HTMLElement).className).toBe("banner banner-warning mb-3");
  });
});
