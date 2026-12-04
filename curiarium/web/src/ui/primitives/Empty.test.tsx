// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { HardDrive } from "lucide-react";

import Empty from "./Empty";

afterEach(() => cleanup());

describe("Empty", () => {
  it("says what would appear here, how, and offers at most one action", () => {
    const { container } = render(
      <Empty icon={HardDrive} title="No storage volumes" action={<button type="button">Rescan</button>}>
        Connect a volume and rescan the library.
      </Empty>,
    );

    const empty = container.firstElementChild as HTMLElement;
    expect(empty.className).toBe("empty");
    expect(empty.querySelector("svg")).not.toBeNull();
    expect(empty.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(empty.querySelector(".t")?.textContent).toBe("No storage volumes");
    expect(screen.getByText("Connect a volume and rescan the library.")).toBeTruthy();
    expect(empty.lastElementChild?.tagName).toBe("BUTTON");
  });

  it("renders nothing when it has no title and no sentence", () => {
    const { container } = render(<Empty icon={HardDrive} title="   " />);

    expect(container.innerHTML).toBe("");
  });

  it("appends the caller's className last", () => {
    const { container } = render(<Empty icon={HardDrive} title="Nothing yet" className="py-0" />);

    expect((container.firstElementChild as HTMLElement).className).toBe("empty py-0");
  });
});
