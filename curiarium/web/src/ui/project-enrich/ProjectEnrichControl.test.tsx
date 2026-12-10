// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { Project } from "../../lib/api/projects";

// The control imports the domain modules directly, not the `../../lib/api`
// barrel: several suites replace that barrel with a fixed object. Each mock
// here is the one function under test plus, for the operations module, the two
// doorways this component must never open.
const bundleApi = vi.hoisted(() => ({ enrichBundles: vi.fn() }));
vi.mock("../../lib/api/bundles", () => ({ enrichBundles: bundleApi.enrichBundles }));

const projectApi = vi.hoisted(() => ({ updateProject: vi.fn() }));
vi.mock("../../lib/api/projects", () => ({ updateProject: projectApi.updateProject }));

const operationsApi = vi.hoisted(() => ({
  planOperation: vi.fn(),
  submitOperation: vi.fn(),
}));
vi.mock("../../lib/api/operations", () => ({
  planOperation: operationsApi.planOperation,
  submitOperation: operationsApi.submitOperation,
}));

import ProjectEnrichControl from "./ProjectEnrichControl";
import { UnauthorizedError } from "../../lib/api/http";
import type { BundleEnrichItemResult, BundleEnrichResponse } from "../../lib/api/bundles";
import { getToasts, resetToasts } from "../../lib/toast";

const enrichBundlesMock = vi.mocked(bundleApi.enrichBundles);
const updateProjectMock = vi.mocked(projectApi.updateProject);
const planOperationMock = vi.mocked(operationsApi.planOperation);
const submitOperationMock = vi.mocked(operationsApi.submitOperation);

const MARKER = { key: "Hydra" };

/** A project missing `creator`, `licence` and `licence_url`, with a marker. */
function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Hydra",
    description: null,
    creator: null,
    source_url: "https://example.test/hydra",
    licence: null,
    licence_url: null,
    origin: "local",
    systems: [],
    cover_asset_id: null,
    cover_thumb_url: null,
    asset_count: 3,
    metadata_json: { _bundle: MARKER },
    total_size: 0,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

/** One row of the step's report, everything defaulted. */
function makeResult(overrides: Partial<BundleEnrichItemResult> = {}): BundleEnrichItemResult {
  return {
    key: "Hydra",
    status: "fetched",
    source_url: "https://example.test/hydra",
    creator: null,
    licence: null,
    licence_url: null,
    filled: [],
    fetched_at: "2026-02-03T00:00:00Z",
    reason: null,
    ...overrides,
  };
}

/** The step's result verbatim: counters plus the per-key rows. */
function makeResponse(result: BundleEnrichItemResult): BundleEnrichResponse {
  return {
    fetched: result.status === "fetched" ? 1 : 0,
    cached: result.status === "cached" ? 1 : 0,
    refused: result.status === "refused" ? 1 : 0,
    unavailable: result.status === "unavailable" ? 1 : 0,
    unknown: result.status === "unknown" ? 1 : 0,
    results: [result],
  };
}

function renderControl(overrides: Partial<Parameters<typeof ProjectEnrichControl>[0]> = {}) {
  const onProjectUpdated = overrides.onProjectUpdated ?? vi.fn();
  const onUnauthorized = overrides.onUnauthorized ?? vi.fn();
  return render(
    <ProjectEnrichControl
      project={overrides.project ?? makeProject()}
      canContribute={overrides.canContribute ?? true}
      onProjectUpdated={onProjectUpdated}
      onUnauthorized={onUnauthorized}
    />,
  );
}

function readButton(): HTMLElement {
  return screen.getByRole("button", { name: "Fill in project details" });
}

function applyButton(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-project-enrich-apply]");
}

beforeEach(() => {
  vi.clearAllMocks();
  resetToasts();
  updateProjectMock.mockImplementation(async (_id, patch) =>
    makeProject({ ...(patch as Partial<Project>) }),
  );
});

afterEach(() => {
  cleanup();
});

describe("ProjectEnrichControl", () => {
  it("test_the_read_click_is_one_enrich_for_the_marker_key_and_the_write_is_one_patch", async () => {
    enrichBundlesMock.mockResolvedValue(
      makeResponse(makeResult({ filled: ["licence"], licence: "CC-BY-4.0" })),
    );
    renderControl();

    // Consent 1: the read. One key, no options - the plan's params are the
    // adapter's business, and this component never plans or submits one itself.
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(submitOperationMock).not.toHaveBeenCalled();
    fireEvent.click(readButton());

    await waitFor(() =>
      expect(enrichBundlesMock).toHaveBeenCalledWith([MARKER.key]),
    );
    expect(enrichBundlesMock).toHaveBeenCalledTimes(1);
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(submitOperationMock).not.toHaveBeenCalled();

    const apply = await waitFor(() => {
      const button = applyButton();
      if (button === null) throw new Error("no apply action");
      return button;
    });
    expect(apply.textContent).toBe("Save licence");

    // Consent 2: the write. Still exactly one read, and the second click is one
    // PATCH - not another plan request.
    fireEvent.click(apply);
    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledTimes(1));
    expect(updateProjectMock).toHaveBeenCalledWith("p1", { licence: "CC-BY-4.0" });
    expect(enrichBundlesMock).toHaveBeenCalledTimes(1);
    expect(planOperationMock).not.toHaveBeenCalled();
    expect(submitOperationMock).not.toHaveBeenCalled();
  });

  it("the read button says so while the run is in flight", async () => {
    // The read is a real persisted operation, narrated by the status chip; the
    // control's own progress is the disabled button and nothing else.
    let finish: (response: BundleEnrichResponse) => void = () => {};
    enrichBundlesMock.mockReturnValue(
      new Promise<BundleEnrichResponse>(resolve => {
        finish = resolve;
      }),
    );
    renderControl();

    fireEvent.click(readButton());

    const busy = await screen.findByRole("button", { name: "Reading the source page..." });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    expect(document.querySelector("[data-project-enrich-apply]")).toBeNull();

    finish(makeResponse(makeResult({ filled: ["creator"], creator: "Bob" })));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Reading the source page..." })).toBeNull(),
    );
  });

  it("test_apply_writes_only_the_blank_fields_the_page_reported", async () => {
    // The human already named Alice; the page says Bob and carries a licence URL
    // it did not claim to fill. Neither may be written: the first is non-blank,
    // the second is not in `filled`.
    enrichBundlesMock.mockResolvedValue(
      makeResponse(
        makeResult({
          filled: ["creator", "licence"],
          creator: "Bob",
          licence: "CC-BY-4.0",
          licence_url: "https://example.test/l",
        }),
      ),
    );
    renderControl({ project: makeProject({ creator: "Alice" }) });

    fireEvent.click(readButton());
    const apply = await waitFor(() => {
      const button = applyButton();
      if (button === null) throw new Error("no apply action");
      return button;
    });
    // The label names what it writes, never a generic "Apply".
    expect(apply.textContent).toBe("Save licence");

    fireEvent.click(apply);
    await waitFor(() => expect(updateProjectMock).toHaveBeenCalledTimes(1));
    expect(updateProjectMock).toHaveBeenCalledWith("p1", { licence: "CC-BY-4.0" });
    // `source_url` is never a field this control writes.
    const patch = updateProjectMock.mock.calls[0][1] as Record<string, unknown>;
    expect(Object.keys(patch)).toEqual(["licence"]);
  });

  it("test_an_unavailable_answer_says_so_and_offers_no_write", async () => {
    const reason = "this bundle names no vendor id, so there is no page to read";
    enrichBundlesMock.mockResolvedValue(
      makeResponse(makeResult({ status: "unavailable", reason, filled: [] })),
    );
    renderControl();

    fireEvent.click(readButton());

    expect(await screen.findByText(reason)).toBeTruthy();
    expect(applyButton()).toBeNull();
    expect(updateProjectMock).not.toHaveBeenCalled();
    // The read produced no applicable fields, so the empty-answer sentence is
    // not used for a refusal.
    expect(
      screen.queryByText("The page answered, but this project is not missing any of what it said."),
    ).toBeNull();
  });

  it("test_an_unknown_answer_says_so_and_offers_no_write", async () => {
    const reason = "not a live bundle";
    enrichBundlesMock.mockResolvedValue(
      makeResponse(makeResult({ status: "unknown", reason, filled: [] })),
    );
    renderControl();

    fireEvent.click(readButton());

    expect(await screen.findByText(reason)).toBeTruthy();
    expect(applyButton()).toBeNull();
    expect(updateProjectMock).not.toHaveBeenCalled();
  });

  it("a refused answer says the server's sentence verbatim and offers no write", async () => {
    // A refusal names the env var the site needs - the operator's one clue.
    const reason = "set THINGIVERSE_COOKIE to read this page";
    enrichBundlesMock.mockResolvedValue(
      makeResponse(makeResult({ status: "refused", reason, filled: [] })),
    );
    renderControl();

    fireEvent.click(readButton());

    expect(await screen.findByText(reason)).toBeTruthy();
    expect(applyButton()).toBeNull();
    expect(updateProjectMock).not.toHaveBeenCalled();
  });

  it("test_a_fetched_answer_with_nothing_applicable_offers_no_write", async () => {
    // The page filled `creator`, but this project already has one - only
    // `licence` is missing, and the page said nothing about it.
    enrichBundlesMock.mockResolvedValue(
      makeResponse(makeResult({ filled: ["creator"], creator: "Bob" })),
    );
    renderControl({ project: makeProject({ creator: "Alice" }) });

    fireEvent.click(readButton());

    expect(
      await screen.findByText(
        "The page answered, but this project is not missing any of what it said.",
      ),
    ).toBeTruthy();
    expect(applyButton()).toBeNull();
    expect(updateProjectMock).not.toHaveBeenCalled();
  });

  it("test_a_viewer_and_a_complete_project_render_nothing_and_issue_no_request", async () => {
    // A viewer: no wrapper, no reserved space, no request - not on mount, not
    // ever.
    const viewer = renderControl({ canContribute: false });
    expect(viewer.container.firstChild).toBeNull();
    expect(enrichBundlesMock).not.toHaveBeenCalled();
    expect(updateProjectMock).not.toHaveBeenCalled();
    cleanup();

    // A complete project: all four details set, so there is nothing to fill.
    const complete = renderControl({
      project: makeProject({
        creator: "Ada",
        licence: "CC-BY-4.0",
        licence_url: "https://example.test/licence",
        source_url: "https://example.test/hydra",
      }),
    });
    expect(complete.container.firstChild).toBeNull();
    expect(enrichBundlesMock).not.toHaveBeenCalled();
    expect(updateProjectMock).not.toHaveBeenCalled();
    cleanup();

    // And a project with no marker has no page to read.
    const markerless = renderControl({
      project: makeProject({ metadata_json: { source_url: "https://example.test/hydra" } }),
    });
    expect(markerless.container.firstChild).toBeNull();
    expect(enrichBundlesMock).not.toHaveBeenCalled();
  });

  it("the confirmation names the saved fields and splices the fresh row in", async () => {
    const onProjectUpdated = vi.fn();
    const fresh = makeProject({ licence: "CC-BY-4.0", licence_url: "https://example.test/l" });
    updateProjectMock.mockResolvedValue(fresh);
    enrichBundlesMock.mockResolvedValue(
      makeResponse(
        makeResult({
          filled: ["licence", "licence_url"],
          licence: "CC-BY-4.0",
          licence_url: "https://example.test/l",
        }),
      ),
    );
    renderControl({ onProjectUpdated });

    fireEvent.click(readButton());
    const apply = await waitFor(() => {
      const button = applyButton();
      if (button === null) throw new Error("no apply action");
      return button;
    });
    expect(apply.textContent).toBe("Save licence and licence URL");

    fireEvent.click(apply);

    await waitFor(() => expect(onProjectUpdated).toHaveBeenCalledWith(fresh));
    // The control unmounts once its own predicate goes false, so the
    // confirmation is a toast, not an inline line.
    expect(getToasts().some(toast => toast.message === "Saved the licence and licence URL.")).toBe(
      true,
    );
  });

  it("a write that 401s reports the session expiry and renders no error of its own", async () => {
    const onUnauthorized = vi.fn();
    updateProjectMock.mockRejectedValue(new UnauthorizedError());
    enrichBundlesMock.mockResolvedValue(
      makeResponse(makeResult({ filled: ["creator"], creator: "Bob" })),
    );
    renderControl({ onUnauthorized });

    fireEvent.click(readButton());
    await waitFor(() => {
      if (applyButton() === null) throw new Error("no apply action");
    });
    fireEvent.click(applyButton() as HTMLElement);

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    expect(document.querySelector("[data-project-enrich-error]")).toBeNull();
  });

  it("the action label joins the fields it writes, or names all three", async () => {
    // The label names what it will write, never a generic "Apply".
    enrichBundlesMock.mockResolvedValue(
      makeResponse(
        makeResult({
          filled: ["creator", "licence", "licence_url"],
          creator: "Bob",
          licence: "CC-BY-4.0",
          licence_url: "https://example.test/l",
        }),
      ),
    );
    renderControl();

    fireEvent.click(readButton());
    const apply = await waitFor(() => {
      const button = applyButton();
      if (button === null) throw new Error("no apply action");
      return button;
    });
    expect(apply.textContent).toBe("Save all three details");
    // The preview names each human label and the value the page returned.
    const preview = document.querySelector("[data-project-enrich-preview]");
    expect(preview?.textContent).toContain("Creator");
    expect(preview?.textContent).toContain("Bob");
    expect(preview?.textContent).toContain("Licence URL");
    expect(preview?.textContent).toContain("https://example.test/l");
    // The page that was read is a link, with the date the server recorded.
    const link = preview?.parentElement?.querySelector("a");
    expect(link?.getAttribute("href")).toBe("https://example.test/hydra");
  });
});
