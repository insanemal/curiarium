// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import LicenceChip from "./LicenceChip";

afterEach(cleanup);

describe("LicenceChip", () => {
  describe("a blank licence", () => {
    it.each([null, undefined, "", "   "])("renders the unknown pill for %j", licence => {
      const { container } = render(<LicenceChip licence={licence} />);

      const pill = screen.getByText("Licence unknown");
      expect(pill.getAttribute("data-licence-unknown")).toBe("true");
      expect(pill.hasAttribute("data-licence-chip")).toBe(false);
      expect(pill.getAttribute("title")).toBe("No licence is recorded for this project");
      expect(container.querySelectorAll("[data-licence-chip]").length).toBe(0);
      expect(container.querySelectorAll("[data-licence-unknown]").length).toBe(1);
    });
  });

  describe("a spelled-out nothing", () => {
    // The ticket's core claim: these are not different answers, they are the
    // same answer spelled differently.
    it.each(["unknown", "n/a", "N/A", "no license", "none", "-"])(
      "renders the same unknown pill as a blank field for %j",
      licence => {
        const { container } = render(<LicenceChip licence={licence} />);

        const pill = screen.getByText("Licence unknown");
        expect(pill.getAttribute("data-licence-unknown")).toBe("true");
        expect(pill.hasAttribute("data-licence-chip")).toBe(false);
        expect(container.querySelectorAll("[data-licence-unknown]").length).toBe(1);
        expect(container.querySelectorAll("[data-licence-chip]").length).toBe(0);
      },
    );

    it("quotes the stored value in the title", () => {
      render(<LicenceChip licence="n/a" />);

      expect(screen.getByText("Licence unknown").getAttribute("title")).toBe(
        "“n/a” records no licence",
      );
    });
  });

  describe("a recognised Creative Commons term", () => {
    it("renders the canonical label instead of the stored token", () => {
      render(<LicenceChip licence="cc-sa" />);

      expect(screen.getByText("CC BY-SA")).toBeTruthy();
      expect(screen.queryByText("cc-sa")).toBeNull();
    });

    it("renders CC0 for a public-domain token", () => {
      render(<LicenceChip licence="pd0" />);

      expect(screen.getByText("CC0")).toBeTruthy();
      expect(screen.queryByText("pd0")).toBeNull();
    });

    it("says the version is not given for a bare CC term", () => {
      render(<LicenceChip licence="cc" />);

      expect(screen.getByText("CC (version not given)")).toBeTruthy();
    });

    it("shortens a long Thingiverse display name", () => {
      render(<LicenceChip licence="Creative Commons - Attribution - Share Alike" />);

      expect(screen.getByText("CC BY-SA")).toBeTruthy();
    });
  });

  describe("an unrecognised real value", () => {
    it("is printed as stored", () => {
      render(<LicenceChip licence="MIT" />);

      expect(screen.getByText("MIT")).toBeTruthy();
      expect(screen.queryByText("Licence unknown")).toBeNull();
    });
  });

  describe("the linkable variant", () => {
    it("wraps the label in a link when a url is given", () => {
      const { container } = render(
        <LicenceChip licence="MIT" licenceUrl="https://example.test/licence" linkable />,
      );

      const anchor = container.querySelector("a");
      expect(anchor).not.toBeNull();
      expect(anchor?.getAttribute("data-licence-chip")).toBe("true");
      expect(anchor?.getAttribute("href")).toBe("https://example.test/licence");
      expect(anchor?.getAttribute("target")).toBe("_blank");
      expect(anchor?.getAttribute("rel")).toBe("noopener noreferrer");
      expect(anchor?.querySelector("svg")).not.toBeNull();
    });

    it("renders a plain span when not linkable, even with a url", () => {
      const { container } = render(
        <LicenceChip licence="MIT" licenceUrl="https://example.test/licence" />,
      );

      // A nested anchor inside a card button would be invalid HTML.
      expect(container.querySelector("a")).toBeNull();
      const chip = screen.getByText("MIT");
      expect(chip.tagName).toBe("SPAN");
      expect(chip.getAttribute("data-licence-chip")).toBe("true");
    });

    it("renders a plain span when linkable but the url is blank", () => {
      const { container } = render(<LicenceChip licence="MIT" licenceUrl="   " linkable />);

      expect(container.querySelector("a")).toBeNull();
      expect(screen.getByText("MIT").getAttribute("data-licence-chip")).toBe("true");
    });

    it("links the canonical label, not the stored token", () => {
      render(<LicenceChip licence="cc-sa" licenceUrl="https://example.test/l" linkable />);

      const link = screen.getByRole("link");
      expect(link.textContent).toContain("CC BY-SA");
      expect(link.textContent).not.toContain("cc-sa");
    });
  });
});
