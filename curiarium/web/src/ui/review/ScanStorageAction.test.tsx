// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// The row must never ask for a plan: a cooldown that could still open the door
// would be a 429 discovered rather than stated, so the whole planning module is
// mocked and pinned as untouched.
const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  listOperations: vi.fn(),
}));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  planOperation: operationsApi.planOperation,
  listOperations: operationsApi.listOperations,
}));

import ScanStorageAction, { type ScanSurface } from "./ScanStorageAction";
import type { ScanDoor } from "./useScanDoor";

/** The door's four states, as the host hands them in. */
function makeDoor(overrides: Partial<Pick<ScanDoor, "phase" | "freesAt">> = {}) {
  return {
    phase: "idle" as const,
    freesAt: null,
    ...overrides,
  };
}

function renderAction(
  props: {
    surface?: ScanSurface;
    canContribute?: boolean;
    door?: Pick<ScanDoor, "phase" | "freesAt">;
    open?: boolean;
    onOpen?: () => void;
  } = {},
) {
  const onOpen = props.onOpen ?? vi.fn();
  const result = render(
    <ScanStorageAction
      canContribute={props.canContribute ?? true}
      surface={props.surface ?? "empty"}
      door={props.door ?? makeDoor()}
      open={props.open ?? false}
      onOpen={onOpen}
    />,
  );
  return { ...result, onOpen };
}

/** The row's one control. */
function control(): HTMLButtonElement {
  const node = document.querySelector<HTMLButtonElement>("[data-scan-surface] button");
  if (node === null) throw new Error("the scan control is not rendered");
  return node;
}

beforeEach(() => {
  operationsApi.planOperation.mockReset();
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
});

describe("ScanStorageAction", () => {
  it("is ONE control and nothing else", () => {
    // The defect this ticket exists for: the review ("What will happen", its one
    // step, "What is excluded") rendered INSIDE this row, which is a width-less
    // flex item in the Library head's `.page-actions` - measured, the head went
    // 46 -> 226 px with one review node in the action row.
    const { container } = renderAction({ surface: "library-toolbar" });

    const row = container.querySelector<HTMLElement>('[data-scan-surface="library-toolbar"]');
    if (!row) throw new Error("the scan row is not rendered");
    expect(row.querySelectorAll("button")).toHaveLength(1);
    expect(row.querySelector("button")?.textContent).toBe("Scan library");
    expect(row.querySelector("[data-scan-plan]")).toBeNull();
    expect(row.querySelector("[data-scan-step]")).toBeNull();
    expect(row.querySelector("[data-scan-dialog]")).toBeNull();
    expect(row.querySelector("[data-scan-result]")).toBeNull();
    // A command states no counters and no coverage.
    expect(row.textContent).toBe("Scan library");
  });

  it("names the idle control per surface, in the surface's own weight", () => {
    const toolbar = renderAction({ surface: "library-toolbar" });
    expect(control().textContent).toBe("Scan library");
    expect(control().className.split(" ")).toContain("btn-primary");
    expect(control().className.split(" ")).not.toContain("btn-secondary");
    toolbar.unmount();

    // The queue panel's scan is a secondary command beside a header that already
    // states the scan.
    renderAction({ surface: "panel" });
    expect(control().textContent).toBe("Rescan storage folder");
    expect(control().className.split(" ")).toContain("btn-secondary");
    expect(control().className.split(" ")).not.toContain("btn-primary");
    cleanup();

    renderAction({ surface: "empty" });
    expect(control().textContent).toBe("Rescan storage folder");
    expect(control().className.split(" ")).toContain("btn-primary");
    cleanup();

    renderAction({ surface: "detail" });
    expect(control().textContent).toBe("Scan this folder");
    expect(control().className.split(" ")).toContain("btn-primary");
  });

  it("reads exactly Scanning while a walk holds the scope, and cannot be pressed", () => {
    const { onOpen } = renderAction({
      surface: "library-toolbar",
      door: makeDoor({ phase: "running" }),
    });

    const button = control();
    expect(button.textContent).toBe("Scanning");
    // No ellipsis: §6.1 reserves `…` for a control that asks before acting, and
    // this one asks nothing - it is inert.
    expect(button.textContent).not.toBe("Scanning...");
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");

    fireEvent.click(button);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("is BUSY, not idle, while the host's dialog holds the plan", () => {
    const { onOpen } = renderAction({ surface: "library-toolbar", open: true });

    const button = control();
    expect(button.textContent).toBe("Scan library");
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.disabled).toBe(true);

    fireEvent.click(button);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("states the spent whole-root window and never asks for a plan to find out", () => {
    // 2026-01-01T00:10:00Z, far enough ahead that a countdown could not be
    // mistaken for the absolute clock this row must print.
    const freesAt = 1_767_226_200;
    const { container } = renderAction({ surface: "library-toolbar", door: makeDoor({ phase: "cooldown", freesAt }) });

    const button = control();
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe("Scan library");
    expect(button.getAttribute("data-scan-cooldown")).toBe(String(freesAt));

    // The reason is VISIBLE text, not a tooltip only: a disabled control drops out
    // of the Tab order, so the sentence has to be readable beside it.
    const local = new Date(freesAt * 1000).toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    });
    const reason = `Whole-library scans are limited to one per 10 minutes; the next one is allowed at ${local}. A folder scan has no cooldown.`;
    const describedBy = button.getAttribute("aria-describedby");
    expect(describedBy).toBe("library-toolbar-scan-cooldown");
    const span = container.querySelector<HTMLElement>(`#${describedBy}`);
    expect(span?.textContent).toBe(reason);
    expect(span?.className).toBe("text-xs opacity-80");
    // The same sentence is the tooltip, so a pointer user reads it too.
    expect(button.getAttribute("title")).toBe(reason);
    // The reason names an absolute time and no countdown.
    expect(reason).toMatch(/is allowed at \d\d:\d\d:\d\d\./);

    // The cooldown is SAID: the operator never spends a round trip to be refused.
    expect(operationsApi.planOperation).not.toHaveBeenCalled();
    expect(operationsApi.listOperations).not.toHaveBeenCalled();
  });

  it("shows a folder-scoped door no cooldown, because a folder scan has none", () => {
    // The server bounds the whole root only, so a detection row is idle at any
    // time (the door itself never reports a cooldown for a folder scope).
    const { container } = renderAction({ surface: "detail", door: makeDoor() });

    expect(control().textContent).toBe("Scan this folder");
    expect(control().disabled).toBe(false);
    expect(control().getAttribute("title")).toBeNull();
    expect(container.querySelector("[data-scan-cooldown]")).toBeNull();
    expect(container.querySelector(".text-xs.opacity-80")).toBeNull();
  });

  it("opens the review from the idle control", () => {
    const { onOpen } = renderAction({ surface: "panel" });

    fireEvent.click(control());
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("gives a viewer nothing at all", () => {
    const { container } = renderAction({ canContribute: false, surface: "panel" });

    expect(container.firstChild).toBeNull();
    expect(container.querySelector("[data-scan-surface]")).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
