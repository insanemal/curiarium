// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

// The panel is a separate subject with its own suite, so it is replaced here:
// this file proves the DOOR hands it the thumbnail fill's exact arguments and
// nothing else. The mock renders exactly one button, which keeps the tab-stop
// assertion below honest.
const panelProps = vi.hoisted(() => vi.fn());
vi.mock("../operations/OperationPanel", async () => {
  const react = await import("react");
  return {
    default: (props: Record<string, unknown>) => {
      panelProps(props);
      return react.createElement("button", { type: "button" }, String(props.triggerLabel));
    },
  };
});

import RegenerateThumbsAction from "./RegenerateThumbsAction";

afterEach(() => {
  cleanup();
});

describe("RegenerateThumbsAction", () => {
  beforeEach(() => {
    panelProps.mockClear();
  });

  it("renders nothing at all for a viewer, so no host layout shifts", () => {
    const { container } = render(<RegenerateThumbsAction canContribute={false} />);

    expect(container.firstChild).toBeNull();
    expect(panelProps).not.toHaveBeenCalled();
  });

  it("hands the panel the whole-library thumbnail fill's own arguments", () => {
    const { container } = render(<RegenerateThumbsAction canContribute />);

    expect(container.childNodes).toHaveLength(1);
    expect(panelProps).toHaveBeenCalledTimes(1);
    const props = panelProps.mock.calls[0][0] as Record<string, unknown>;
    expect(props.workflow).toBe("regenerate-thumbs");
    expect(props.target).toBe("");
    expect(props.variant).toBe("trigger");
    expect(props.dataPrefix).toBe("thumbs");
    expect(props.triggerLabel).toBe("Fill missing thumbnails");
  });

  it("exposes one tab stop and opens no native dialog", () => {
    // Catches a door that starts a fill on press: the press only asks for a plan,
    // so nothing here may raise `window.confirm` or offer a second control.
    const confirmSpy = vi.spyOn(window, "confirm");
    const { container } = render(<RegenerateThumbsAction canContribute />);

    expect(container.querySelectorAll("button, input, select, a[href]").length).toBe(1);
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });
});
