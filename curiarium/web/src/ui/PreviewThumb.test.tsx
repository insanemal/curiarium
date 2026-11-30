// @vitest-environment jsdom
//
// `PreviewThumb` is the one place that decides whether a thumbnail can be
// shown, and the one placeholder every screen uses when it cannot. These cases
// cover the predicate's two halves (the row sent no thumb; the browser watched
// the bytes fail), the in-place replacement, the `?v=` re-arm, and the
// placeholder's "never moves the box" contract.
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import {
  PREVIEW_MISSING,
  PREVIEW_THUMB_MISSING,
  PreviewPlaceholder,
  PreviewThumb,
  thumbIsUsable,
} from "./PreviewThumb";

afterEach(cleanup);

describe("thumbIsUsable", () => {
  it("answers the row half: a src exists and this mount has not seen it fail", () => {
    expect(thumbIsUsable("/t/a.jpg", null)).toBe(true);
    expect(thumbIsUsable(null, null)).toBe(false);
    expect(thumbIsUsable("", null)).toBe(false);
    expect(thumbIsUsable(undefined, null)).toBe(false);
  });

  it("answers the disk half by comparing the failed src string", () => {
    expect(thumbIsUsable("/t/a.jpg", "/t/a.jpg")).toBe(false);
    expect(thumbIsUsable("/t/b.jpg", "/t/a.jpg")).toBe(true);
  });

  it("exports the two sentences as constants", () => {
    expect(PREVIEW_THUMB_MISSING).toBe("No thumbnail yet");
    expect(PREVIEW_MISSING).toBe("No preview yet");
  });
});

describe("PreviewThumb", () => {
  it("replaces itself, in place, when its bytes fail to load", () => {
    const { container } = render(
      <PreviewThumb
        src="/t/a.jpg"
        alt="a"
        fallback={
          <PreviewPlaceholder
            label={PREVIEW_THUMB_MISSING}
            ariaLabel="a"
            className="h-full w-full"
          />
        }
      />,
    );

    const img = screen.getByRole("img", { name: "a" });
    expect(img.tagName).toBe("IMG");
    fireEvent.error(img);

    expect(screen.getByText(PREVIEW_THUMB_MISSING)).toBeTruthy();
    // Nothing with the broken src stays mounted: the placeholder takes the box
    // and carries the same accessible name.
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByRole("img", { name: "a" }).tagName).toBe("DIV");
  });

  it("keeps the placeholder while the failed src is unchanged, then re-arms on a ?v= bump", () => {
    const fallback = <PreviewPlaceholder label={PREVIEW_THUMB_MISSING} />;
    const { rerender } = render(<PreviewThumb src="/t/a.jpg?v=3" alt="a" fallback={fallback} />);

    fireEvent.error(screen.getByRole("img", { name: "a" }));
    expect(screen.queryByRole("img")).toBeNull();

    // Same version: still the failed src, so the image stays replaced.
    rerender(<PreviewThumb src="/t/a.jpg?v=3" alt="a" fallback={fallback} />);
    expect(screen.queryByRole("img")).toBeNull();

    // A new version is a different src string, so the image is re-armed.
    rerender(<PreviewThumb src="/t/a.jpg?v=4" alt="a" fallback={fallback} />);
    expect(screen.getByRole("img", { name: "a" })).toBeTruthy();

    // A remount starts clean: the failure belonged to the previous mount.
    cleanup();
    render(<PreviewThumb src="/t/a.jpg?v=3" alt="a" fallback={fallback} />);
    expect(screen.getByRole("img", { name: "a" })).toBeTruthy();
  });

  it("renders the fallback straight away when the row has no thumb", () => {
    render(
      <PreviewThumb src={null} alt="a" fallback={<PreviewPlaceholder label={PREVIEW_THUMB_MISSING} />} />,
    );

    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByText(PREVIEW_THUMB_MISSING)).toBeTruthy();
  });

  it("renders no wrapper element around the image", () => {
    const { container } = render(
      <PreviewThumb
        src="/t/a.jpg"
        alt="a"
        className="h-full w-full"
        fallback={<PreviewPlaceholder label={PREVIEW_THUMB_MISSING} />}
      />,
    );

    expect(container.firstElementChild?.tagName).toBe("IMG");
  });
});

describe("PreviewPlaceholder", () => {
  it("owns no size of its own, so the caller's box never moves", () => {
    const { container } = render(
      <PreviewPlaceholder label={PREVIEW_THUMB_MISSING} className="h-full w-full" />,
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.classList.contains("w-full")).toBe(true);
    expect(root.classList.contains("h-full")).toBe(true);
    expect(root.classList.contains("text-muted")).toBe(true);
  });

  it("never fades its own text below the measured AA contrast", () => {
    const { container } = render(
      <PreviewPlaceholder label={PREVIEW_THUMB_MISSING} className="h-full w-full" />,
    );

    const root = container.firstElementChild as HTMLElement;
    expect(root.className).not.toContain("opacity-");
  });

  it("holds no focusable descendant: the card around it is already one tab stop", () => {
    const { container } = render(
      <PreviewPlaceholder label={PREVIEW_THUMB_MISSING} ariaLabel="a" className="h-full w-full" />,
    );

    expect(container.querySelectorAll("a,button,input,[tabindex]").length).toBe(0);
  });
});
