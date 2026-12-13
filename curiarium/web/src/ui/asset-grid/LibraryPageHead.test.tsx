// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

// The head plans nothing itself: the press opens a dialog whose panel does the
// one plan read, so the whole planning module is stubbed and pinned.
const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
  getOperation: vi.fn(),
  listOperations: vi.fn(),
}));
vi.mock("../../lib/api/operations", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/operations")>()),
  planOperation: operationsApi.planOperation,
  submitOperation: operationsApi.submitOperation,
  getOperation: operationsApi.getOperation,
  listOperations: operationsApi.listOperations,
}));

import type { OperationPlan } from "../../lib/api/operations";
import type { LibraryScanStatus } from "../../lib/api/settings";
import { filesScope } from "../filesScope";
import type { Uploader } from "../useUpload";
import LibraryPageHead from "./LibraryPageHead";
import type { LibraryScanState } from "../review/useLibraryScan";

const scope = filesScope({ folderId: null, unfiled: false, folders: [] });

const uploader: Uploader = {
  upload: async () => ({ uploaded: 0, failed: [], failedEntries: [], cancelled: 0 }),
  promptZip: async () => {},
  modal: null,
  busy: false,
};

function makeStatus(overrides: Partial<LibraryScanStatus> = {}): LibraryScanStatus {
  return {
    running: false,
    started_at: 1_700_000_000,
    finished_at: 1_700_000_010,
    scope: "",
    registered: 3,
    known: 1,
    ignored: 0,
    missing: 1,
    failed: 0,
    errors: [],
    ...overrides,
  };
}

/** The shell's single scan read, armed: a finished whole-library run. */
function makeState(overrides: Partial<LibraryScanState> = {}): LibraryScanState {
  return {
    scan: makeStatus(),
    running: false,
    error: null,
    loaded: true,
    refresh: vi.fn(),
    adopt: vi.fn(),
    ...overrides,
  };
}

/** The plan the server issues for a whole-library scan: one step, no counts. */
function scanPlan(): OperationPlan {
  return {
    plan_id: "plan-scan",
    workflow: "library-scan",
    target: "",
    steps: [{ index: 0, op: "scan", summary: "walk 'the library'" }],
    review: {
      workflow: "library-scan",
      target: "",
      moves: 0,
      creates: 0,
      adopts: 0,
      deletes: 0,
      members: 0,
      groups: [],
      cover: null,
      excluded: [{ path: "import/.DS_Store", reason: "system metadata" }],
      existing_project_id: null,
      existing_project_name: null,
      move_list: [],
      projects: [],
    },
  };
}

function renderHead(overrides: { canContribute?: boolean; libraryScan?: LibraryScanState } = {}) {
  return render(
    <LibraryPageHead
      scope={scope}
      total={9}
      missing={1}
      subfolderCount={0}
      canContribute={overrides.canContribute ?? true}
      libraryScan={overrides.libraryScan ?? makeState()}
      onScanChanged={vi.fn()}
      onUnauthorized={vi.fn()}
      destination={{ folderId: null, label: "the library root" }}
      uploader={uploader}
      onUploaded={vi.fn()}
    />,
  );
}

/** The title row, which is the surface the defect exploded. */
function pageHead(container: HTMLElement): HTMLElement {
  const head = container.querySelector<HTMLElement>(".page-head");
  if (head === null) throw new Error("the page head is not rendered");
  return head;
}

function pageActions(container: HTMLElement): HTMLElement {
  const actions = container.querySelector<HTMLElement>(".page-actions");
  if (actions === null) throw new Error("the action row is not rendered");
  return actions;
}

/** What the action row IS: one entry per child, named by the marker the child
 *  publishes - not by its HTML, because a control legitimately turns busy while
 *  the dialog it opened is on screen. */
function actionShape(container: HTMLElement): string[] {
  return Array.from(pageActions(container).children).map(child => {
    if (child.hasAttribute("data-scan-surface")) {
      return `scan:${child.getAttribute("data-scan-surface")}`;
    }
    if (child.hasAttribute("data-add-files")) return "add-files";
    return child.tagName.toLowerCase();
  });
}

beforeEach(() => {
  operationsApi.planOperation.mockReset();
  operationsApi.planOperation.mockResolvedValue(scanPlan());
  operationsApi.listOperations.mockReset();
  operationsApi.listOperations.mockResolvedValue([]);
  operationsApi.getOperation.mockReset();
  operationsApi.submitOperation.mockReset();
});

afterEach(cleanup);

describe("LibraryPageHead scan dialog (Mf-6olg)", () => {
  it("opens the review in a dialog and leaves the title row alone", async () => {
    // The defect: the review rendered INSIDE `.page-actions`, a flex row with no
    // width, and the head went 46 -> 226 px with one review node in it.
    const { container } = renderHead();
    const headText = pageHead(container).textContent;
    const actionsText = pageActions(container).textContent;
    const shape = actionShape(container);
    expect(shape).toEqual(["scan:library-toolbar", "add-files"]);

    fireEvent.click(screen.getByRole("button", { name: "Scan library" }));

    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });
    // The review is in the dialog, and it is the panel's own.
    expect(within(dialog).getByRole("group", { name: "Library scan review" })).toBeTruthy();
    expect(within(dialog).getByText("What will happen")).toBeTruthy();
    expect(within(dialog).getByText("What is excluded")).toBeTruthy();

    // The head and its action row are untouched: same text, same children.
    expect(pageHead(container).textContent).toBe(headText);
    expect(pageActions(container).textContent).toBe(actionsText);
    expect(actionShape(container)).toEqual(shape);
    // ...and the row is still ONE control, with no review node in it.
    const row = container.querySelector<HTMLElement>('[data-scan-surface="library-toolbar"]');
    if (row === null) throw new Error("the scan row is not rendered");
    expect(row.querySelectorAll("button")).toHaveLength(1);
    expect(row.querySelector("[data-scan-plan]")).toBeNull();
    expect(row.querySelector("[data-scan-step]")).toBeNull();

    // The dialog is mounted BESIDE the head, so it can never enter the head's
    // text - which is what made the old inline review change it.
    expect(pageHead(container).contains(dialog)).toBe(false);
  });

  it("gives the row back when the dialog is cancelled, and the head is unchanged again", async () => {
    const { container } = renderHead();
    const headText = pageHead(container).textContent;
    const shape = actionShape(container);

    fireEvent.click(screen.getByRole("button", { name: "Scan library" }));
    const dialog = await screen.findByRole("dialog", { name: "Scan the library" });

    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(pageHead(container).textContent).toBe(headText);
    expect(actionShape(container)).toEqual(shape);
    // Cancelling writes nothing: the plan was a READ, the confirm was never pressed.
    expect(operationsApi.submitOperation).not.toHaveBeenCalled();
  });

  it("gives a viewer no trigger and no dialog", () => {
    // `library-scan` is CONTRIBUTE, so a viewer's row mounts nothing at all - not
    // a disabled control and not an empty wrapper.
    const { container } = renderHead({ canContribute: false });

    expect(container.querySelector('[data-scan-surface="library-toolbar"]')).toBeNull();
    expect(screen.queryByRole("button", { name: /Scan library/ })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(operationsApi.planOperation).not.toHaveBeenCalled();
  });
});
