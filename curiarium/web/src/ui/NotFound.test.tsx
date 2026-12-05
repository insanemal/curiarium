// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import NotFound from "./NotFound";
import css from "../index.css?raw";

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

/**
 * Source guard for the Not found shell: `index.css` must not shrink `.not-found`
 * itself.
 *
 * The defect it catches: `.not-found { max-width: 720px }` sized the whole
 * section, so its `.page-head` and `<h1>` measured 720px while every other
 * destination's page head spanned the 1144px shell. The 720px measure was meant
 * for the Empty's prose only.
 *
 * SCOPE, stated so nobody assumes more than it checks: this scans the *source
 * text* of `index.css` and cannot see a cascade, specificity or a media query.
 * The real proof of the layout is the browser capture; this guard only keeps
 * the declarations from coming back unnoticed.
 *
 * It also holds the other half of the layout: the 720px box must be centred
 * (`margin-inline: auto`), because a capped-but-left-aligned box leaves the
 * Empty's content in the left third of the full-width page head.
 */

/** The raw source with comments removed, so a comment's braces and examples
 *  cannot be mistaken for CSS. */
function withoutComments(sheet: string): string {
  return sheet.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The declaration body of the rule whose selector is exactly `selector`, or
 *  `null` when no such rule exists. Nested rules are matched by the same loop.
 *  `.not-found .empty` and `.not-found code` are different selectors and are
 *  therefore never returned for `.not-found`. */
function declarationsOf(sheet: string, selector: string): string | null {
  const text = withoutComments(sheet);
  for (const match of text.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    if (match[1].trim() === selector) return match[2];
  }
  return null;
}

/** The value a declaration body gives `property`, or `null` when it declares
 *  none. A missing rule is also `null`: it declares nothing. */
function declaredValue(declarations: string | null, property: string): string | null {
  if (declarations === null) return null;
  const match = declarations.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`));
  return match === null ? null : match[1].trim();
}

describe("Not found keeps the destination's full width", () => {
  it("declares no max-width on .not-found itself", () => {
    const body = declarationsOf(css, ".not-found");
    // A parser that silently matched nothing would make the assertion below
    // pass forever, so an existing rule must carry declarations.
    if (body !== null) {
      expect(body.trim(), "the .not-found rule exists, so it declares something").not.toBe("");
    }
    expect(
      declaredValue(body, "max-width"),
      "a max-width on .not-found shrinks its page head and <h1> to 720px while every other destination's head spans the destination width"
    ).toBeNull();
  });

  it("keeps the 720px reading measure on the Empty's prose, centred", () => {
    // The positive control: the measure must not have merely disappeared.
    const empty = declarationsOf(css, ".not-found .empty");
    expect(
      declaredValue(empty, "max-width"),
      ".not-found .empty is the block the 720px reading measure belongs to"
    ).toBe("720px");

    // Capped is not the same as centred: a 720px box left-aligned inside the
    // 1144px content box puts the Empty's centred content in the left third of
    // a full-width page head (measured: box at x=280, 424px of dead space on
    // its right), while every other screen's Empty is centred.
    expect(
      declaredValue(empty, "margin-inline"),
      "the 720px measure is centred in the destination's content box by margin-inline: auto, not left-aligned inside it"
    ).toBe("auto");
  });

  it("detects the measure wherever it is declared (the parser cannot rot)", () => {
    const onSection = ".not-found { max-width: 720px; }";
    expect(declaredValue(declarationsOf(onSection, ".not-found"), "max-width")).toBe("720px");

    const onEmpty = ".not-found .empty { max-width: 720px; margin-inline: auto; }";
    expect(declaredValue(declarationsOf(onEmpty, ".not-found"), "max-width")).toBeNull();
    expect(declaredValue(declarationsOf(onEmpty, ".not-found .empty"), "max-width")).toBe("720px");
    expect(declaredValue(declarationsOf(onEmpty, ".not-found .empty"), "margin-inline")).toBe("auto");
  });
});
