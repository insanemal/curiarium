// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import IconButton from "./IconButton";

afterEach(() => cleanup());

describe("IconButton", () => {
  it("is a button whose accessible name is the aria-label", () => {
    render(
      <IconButton aria-label="Close" title="Close" onClick={() => {}}>
        <svg aria-hidden="true" />
      </IconButton>,
    );

    const button = screen.getByRole("button", { name: "Close" });
    expect(button.getAttribute("aria-label")).toBe("Close");
    expect(button.title).toBe("Close");
    expect(button.className).toBe("btn btn-ghost btn-icon");
    expect(button.getAttribute("type")).toBe("button");
  });

  it("takes the secondary variant and the small size", () => {
    render(
      <IconButton aria-label="Remove" title="Remove one" variant="secondary" size="sm">
        <svg aria-hidden="true" />
      </IconButton>,
    );

    expect(screen.getByRole("button", { name: "Remove" }).className).toBe(
      "btn btn-secondary btn-icon btn-sm",
    );
  });

  it("replaces the tooltip with the reason when it cannot act", () => {
    const onClick = vi.fn();
    render(
      <IconButton aria-label="Delete" title="Delete" disabled reason="Only the owner can delete" onClick={onClick}>
        <svg aria-hidden="true" />
      </IconButton>,
    );

    const button = screen.getByRole("button", { name: "Delete" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Only the owner can delete");

    fireEvent.click(button);
    expect(onClick).not.toHaveBeenCalled();
  });
});
