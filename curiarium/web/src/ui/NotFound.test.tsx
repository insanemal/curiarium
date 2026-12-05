// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import NotFound from "./NotFound";

afterEach(cleanup);

describe("NotFound", () => {
  it("names the pathname it was given, verbatim, as the Empty state's bold line", () => {
    // Catches a generic "404" screen: the operator must see the address that
    // failed, exactly as it arrived, so a typo or a stale bookmark is visible.
    const { container } = render(<NotFound pathname="/nope/thing?typo" />);

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Not found");

    // The body is the shared Empty primitive, not two bare paragraphs.
    const empty = container.querySelector(".empty");
    expect(empty).toBeTruthy();
    expect(empty?.querySelector(".t")?.textContent).toBe("Nothing at /nope/thing?typo");
    expect(container.querySelector("code")?.textContent).toBe("/nope/thing?typo");
    expect(screen.getByText(/isn’t a page in Curiarium/)).toBeTruthy();
  });

  it("renders the pathname as text, never as markup", () => {
    // Catches an injection (or a dangerouslySetInnerHTML shortcut): the address
    // is data from the address bar, so it may never become elements.
    const pathname = "/<b>bold</b>";
    const { container } = render(<NotFound pathname={pathname} />);

    expect(container.querySelector("b")).toBeNull();
    expect(container.querySelector("code")?.textContent).toBe(pathname);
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

  it("says nothing about asset pages for an address that is not an asset one", () => {
    // A suggestion has to be TRUE for the address in hand: `/wibble` is a typo
    // or a stale bookmark, and asset prose would be a non-sequitur.
    render(<NotFound pathname="/wibble" />);

    expect(screen.queryByText(/Asset pages live at/)).toBeNull();
    expect(screen.getByText(/isn’t a page in Curiarium/)).toBeTruthy();
  });

  it("names where asset pages live, but only for an asset-shaped address", () => {
    // `/asset` with no id is what the route parser answers with notFound; the
    // plural is the same mistake one keystroke over. Both are worth the hint.
    // (`/assets/<x>` is answered by nginx's own 404 and never reaches this page,
    // so the hint is keyed on the pathname the operator typed, not on a guess.)
    for (const pathname of ["/asset", "/assets", "/assets/ff4f"]) {
      cleanup();
      render(<NotFound pathname={pathname} />);

      expect(screen.getByText(/Asset pages live at \/asset\/<id>\./), pathname).toBeTruthy();
      expect(screen.getAllByRole("link"), pathname).toHaveLength(1);
    }
  });
});
