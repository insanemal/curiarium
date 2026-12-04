// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import Wordmark from "./Wordmark";

afterEach(cleanup);

describe("Wordmark", () => {
  it("is exactly one link home, named Curiarium", () => {
    // Catches a mark that changes the accessible name, a wordmark that
    // navigates nowhere, and a second link appearing beside it.
    render(<Wordmark />);

    const links = screen.getAllByRole("link");
    expect(links).toHaveLength(1);
    // The accessible name is exactly the word: the mark is `aria-hidden`.
    expect(screen.getByRole("link", { name: "Curiarium" })).toBe(links[0]);
    expect(links[0].getAttribute("href")).toBe("/library");
    expect(links[0].textContent).toContain("Curiarium");
  });

  it("draws the mark as an aria-hidden C, and no image", () => {
    // The mark is decoration: hidden from the name, still visible to the eye.
    const { container } = render(<Wordmark />);

    const mark = container.querySelector(".brand-mark");
    expect(mark).not.toBeNull();
    expect(mark?.getAttribute("aria-hidden")).toBe("true");
    expect(mark?.textContent).toBe("C");
    expect(container.querySelectorAll("img")).toHaveLength(0);
  });
});
