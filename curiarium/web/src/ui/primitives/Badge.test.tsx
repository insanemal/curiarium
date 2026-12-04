// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { ShieldCheck } from "lucide-react";

import Badge from "./Badge";
import type { BadgeTone } from "./Badge";

afterEach(() => cleanup());

const TONES: BadgeTone[] = ["neutral", "accent", "danger", "warning", "success"];

describe("Badge", () => {
  it("paints one tone class per tone and names the tone in data-tone", () => {
    for (const tone of TONES) {
      const view = render(<Badge tone={tone}>{tone}</Badge>);
      const badge = view.container.firstElementChild as HTMLElement;

      expect(badge.className).toBe(`badge badge-${tone}`);
      expect(badge.dataset.tone).toBe(tone);

      view.unmount();
    }
  });

  it("renders the word, because a colour alone is not a state", () => {
    render(<Badge tone="success">Usable</Badge>);

    expect(screen.getByText("Usable").textContent).toBe("Usable");
  });

  it("composes the caller's className last", () => {
    const { container } = render(
      <Badge tone="danger" className="review-row-confidence">
        Failed
      </Badge>,
    );

    expect((container.firstElementChild as HTMLElement).className).toBe("badge badge-danger review-row-confidence");
  });

  it("keeps a title and data attributes on the element", () => {
    render(
      <Badge tone="warning" title="Two files could not be read" data-testid="state">
        Partial
      </Badge>,
    );

    const badge = screen.getByTestId("state");
    expect(badge.title).toBe("Two files could not be read");
    expect(badge.dataset.tone).toBe("warning");
  });

  it("puts an optional icon before the word, hidden from assistive tech", () => {
    const { container } = render(
      <Badge tone="success" icon={ShieldCheck}>
        Verified
      </Badge>,
    );

    const icon = container.querySelector("svg");
    expect(icon).not.toBeNull();
    expect(icon?.getAttribute("aria-hidden")).toBe("true");
    expect(container.firstElementChild?.textContent).toBe("Verified");
  });
});
