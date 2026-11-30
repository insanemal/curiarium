// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

// The panel is a separate subject with its own suite, so it is replaced here:
// this file proves the DOOR hands it the mode's exact arguments and nothing else.
// The mock renders exactly one button, which keeps the tab-stop assertion below
// honest.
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

import RegenerateThumbsAction, { THUMB_DOOR_LABELS } from "./RegenerateThumbsAction";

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
    // The fill door submits exactly what it submitted before this split: no
    // params, so the server applies its own default mode.
    expect(props.params).toBeUndefined();
  });

  it("hands the panel the re-encode door's own arguments", () => {
    const { container } = render(<RegenerateThumbsAction canContribute mode="regenerate-stale" />);

    expect(container.childNodes).toHaveLength(1);
    expect(panelProps).toHaveBeenCalledTimes(1);
    const props = panelProps.mock.calls[0][0] as Record<string, unknown>;
    // One workflow, one step op, one target: only the mode and its namespace
    // differ, so the two doors share everything the panel already does.
    expect(props.workflow).toBe("regenerate-thumbs");
    expect(props.target).toBe("");
    expect(props.variant).toBe("trigger");
    expect(props.dataPrefix).toBe("thumbs-stale");
    expect(props.triggerLabel).toBe("Re-encode small thumbnails");
    // The second door names its mode, which is how the panel narrates the run
    // the operator actually started.
    expect(props.params).toEqual({ mode: "regenerate-stale" });
  });

  it("exposes one tab stop and opens no native dialog, in either mode", () => {
    // Catches a door that starts a run on press: the press only asks for a plan,
    // so nothing here may raise `window.confirm` or offer a second control.
    const confirmSpy = vi.spyOn(window, "confirm");
    for (const mode of ["fill-gaps", "regenerate-stale"] as const) {
      const { container, unmount } = render(
        <RegenerateThumbsAction canContribute mode={mode} />,
      );
      expect(container.querySelectorAll("button, input, select, a[href]").length).toBe(1);
      unmount();
    }
    expect(confirmSpy).not.toHaveBeenCalled();
    confirmSpy.mockRestore();
  });

  it("gives the two modes different labels, so the card is not one button twice", () => {
    // Two triggers sharing one label would be the same button twice, and the
    // operator could not tell a re-encode from a fill.
    expect(THUMB_DOOR_LABELS["fill-gaps"]).not.toBe(THUMB_DOOR_LABELS["regenerate-stale"]);
  });
});
