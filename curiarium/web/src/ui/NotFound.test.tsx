// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import NotFound from "./NotFound";

afterEach(cleanup);

describe("NotFound", () => {
  it("names the pathname it was given, verbatim", () => {
    // Catches a generic "404" screen: the operator must see the address that
    // failed, exactly as it arrived, so a typo or a stale bookmark is visible.
    const { container } = render(<NotFound pathname="/nope/thing?typo" />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Not found");
    expect(container.querySelector("code")?.textContent).toBe("/nope/thing?typo");
    expect(screen.getByText(/is not a page in this app/)).toBeTruthy();
  });

  it("offers one way back, and takes it", () => {
    // Catches a dead-end: the link must be a real href AND move the history.
    window.history.replaceState(null, "", "/nope");
    render(<NotFound pathname="/nope" />);

    const link = screen.getByRole("link", { name: "Go to the library" });
    expect(link.getAttribute("href")).toBe("/library");

    fireEvent.click(link);

    expect(window.location.pathname).toBe("/library");
  });

  it("invents no suggestions list", () => {
    // Catches a helpful-looking list of destinations the operator never asked
    // for: this screen knows the address is wrong and nothing more.
    render(<NotFound pathname="/nope" />);

    expect(screen.getAllByRole("link")).toHaveLength(1);
  });
});
