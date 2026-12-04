// @vitest-environment jsdom
//
// What each capability may DO on one asset's page, and nothing about what an
// editor would find nice: a viewer's read-only surface, an editor's full one, a
// contributor's contribute-but-not-destroy split, and a demotion arriving while
// an edit is still open. The page is the only detail surface since the preview
// modal was deleted (ADR 0013), so this file, not the grid's, owns that split.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

/** Domain-module mocks, as `AssetPage.test.tsx` documents. */
const api = vi.hoisted(() => ({
  getAsset: vi.fn(),
  setTags: vi.fn(),
  updateAssetMeta: vi.fn(),
  updateAssetFolder: vi.fn(),
  deleteAsset: vi.fn(),
  listAssetFiles: vi.fn(),
  listAssetFileLimits: vi.fn(),
  deleteAssetFile: vi.fn(),
  renameAssetFile: vi.fn(),
  reorderAssetFiles: vi.fn(),
  deletePreparedPrint: vi.fn(),
}));

/**
 * `uploadAssetFile` is re-exported by the barrel from `lib/api/upload`, not from
 * the assets module, so it needs its own mock: without it the panel would call
 * the real uploader and this file could never tell a contribute upload from a
 * write.
 */
const uploadApi = vi.hoisted(() => ({ uploadAssetFile: vi.fn() }));

vi.mock("../../lib/api/upload", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/upload")>()),
  uploadAssetFile: uploadApi.uploadAssetFile,
}));

vi.mock("../../lib/api/assets", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/assets")>()),
  ...api,
}));

const foldersApi = vi.hoisted(() => ({ listFolders: vi.fn() }));

vi.mock("../../lib/api/folders", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/folders")>()),
  listFolders: foldersApi.listFolders,
}));

const projectsApi = vi.hoisted(() => ({ addProjectAssets: vi.fn() }));

vi.mock("../../lib/api/projects", async importOriginal => ({
  ...(await importOriginal<typeof import("../../lib/api/projects")>()),
  addProjectAssets: projectsApi.addProjectAssets,
}));

import { resetFileGrants } from "../../lib/fileGrants";
import type { Asset, AssetFile } from "../../lib/api/assets";
import AssetPage, { type AssetPageProps } from "./AssetPage";

/**
 * A flat raster row. `makeAsset`'s default fixture is an STL, which would mount
 * the real 3D viewer; these cases are about the editors and the file console,
 * so the preview body stays a plain `<img>`.
 */
function flatAsset(overrides: Partial<Asset> = {}): Asset {
  return makeAsset({ filename: "calibration-cube.png", mime: "image/png", ...overrides });
}

/** One supporting file: the page's own file console is expanded on mount. */
const supportingFile: AssetFile = {
  id: "sf1",
  filename: "notes.pdf",
  mime: "application/pdf",
  size: 12,
  position: 0,
  url: "/files/sf1",
};

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "a1",
    name: "Calibration cube",
    filename: "calibration-cube.stl",
    mime: "model/stl",
    size: 2048,
    tags: [],
    url: "/file/a1/calibration-cube.stl",
    supporting_file_count: 0,
    ...overrides,
  };
}

function installGrantFetch(): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const path = String(input).split("?")[0];
      const paths =
        path.endsWith("/file-grants") && (init?.method ?? "GET").toUpperCase() === "POST"
          ? ((JSON.parse(String(init?.body ?? "{}")) as { paths?: string[] }).paths ?? [])
          : [];
      return {
        ok: true,
        status: 200,
        json: async () => ({
          grants: paths.map(grantPath => ({
            path: grantPath,
            url: `${grantPath}${grantPath.includes("?") ? "&" : "?"}sig=test`,
            expires_at: Math.floor(Date.now() / 1000) + 60,
          })),
        }),
        text: async () => "",
      };
    }),
  );
}

function renderPage(overrides: Partial<AssetPageProps> = {}) {
  const props: AssetPageProps = {
    assetId: "a1",
    canContribute: true,
    canDelete: true,
    theme: "light",
    ...overrides,
  };
  return render(<AssetPage {...props} />);
}

function installServerRow(row: Asset): void {
  api.getAsset.mockResolvedValue(row);
  api.setTags.mockImplementation(async (_id: string, tags: string[]) => ({ ...row, tags }));
  api.updateAssetMeta.mockImplementation(
    async (_id: string, patch: Partial<Asset>) => ({ ...row, ...patch }),
  );
  api.updateAssetFolder.mockImplementation(
    async (_id: string, folderId: string | null) => ({ ...row, folder_id: folderId }),
  );
  api.listAssetFiles.mockResolvedValue([]);
  api.listAssetFileLimits.mockResolvedValue({
    count: 0,
    total_bytes: 0,
    max_count: 10,
    max_file_bytes: 0,
    max_total_bytes: 0,
  });
  foldersApi.listFolders.mockResolvedValue([{ id: "f1", name: "Brackets", tags: [] }]);
}

beforeEach(() => {
  resetFileGrants();
  installGrantFetch();
  for (const mock of Object.values(api)) mock.mockReset();
  foldersApi.listFolders.mockReset();
  uploadApi.uploadAssetFile.mockReset();
  projectsApi.addProjectAssets.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AssetPage capabilities", () => {
  it("a viewer sees no write control and the page issues no write request", async () => {
    const row = makeAsset({
      id: "a1",
      name: "Bundle",
      filename: "bundle.zip",
      mime: "application/zip",
      storage_path: "bundle.zip",
      supporting_file_count: 2,
      created_by: "ada",
      // Removable, so a Clear affordance exists as soon as the capability does.
      prepared_print: { removable: true, slicer: "OrcaSlicer" },
    });
    installServerRow(row);
    renderPage({ assetId: row.id, canContribute: false, canDelete: false });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // Every write surface the page can offer, one by one: editor saves, the
    // supporting-file upload, the folder axis, the archive extract and delete.
    expect(screen.queryByRole("button", { name: "Save name" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save tags" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save details" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Folder:/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Extract / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();

    // Clicking everything that IS left must not smuggle a write through.
    for (const button of screen.getAllByRole("button")) {
      fireEvent.click(button);
    }
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add files" })).toBeNull());
    expect(api.setTags).not.toHaveBeenCalled();
    expect(api.updateAssetMeta).not.toHaveBeenCalled();
    expect(api.updateAssetFolder).not.toHaveBeenCalled();
    expect(api.deleteAsset).not.toHaveBeenCalled();
    expect(uploadApi.uploadAssetFile).not.toHaveBeenCalled();
    expect(projectsApi.addProjectAssets).not.toHaveBeenCalled();
  });

  it("auth disabled shows the write actions, because /health says auth_required:false and every route is open", async () => {
    // THE OWNER'S BINDING CORRECTION: the page must not gate on any identity read
    // of its own. `canContribute`/`canDelete` are what `useSessionRole` reports
    // when `auth_required` is false (it returns `role: "admin"` with
    // `username: null`), and the page renders from those two props alone.
    //
    // With auth off `require_auth` returns None, so an ASSET row is written
    // `created_by = NULL` while an OPERATION row is `submitted_by = "local"`.
    // The page reports the server's column verbatim and derives nothing: a null
    // uploader is `Not set`, never `local`, and no session identity is read.
    const row = makeAsset({
      id: "a1",
      name: "Hollow box",
      filename: "hollow-box.stl",
      created_by: null,
      created_via: null,
      creator: null,
      notes: null,
    });
    installServerRow(row);
    const { container } = renderPage({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    expect(screen.getByRole("button", { name: "Save name" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save tags" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save details" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add files" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Folder:/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete…" })).toBeTruthy();

    // The uploader and the door are absent, not invented.
    expect(screen.getAllByText("Not set").length).toBeGreaterThan(0);
    expect(container.textContent).not.toMatch(/local/i);
    expect(container.textContent).not.toMatch(/undefined/);
  });
});

/**
 * The card is a link, a checkbox and one kebab; every editor, the folder axis
 * and the supporting-file console live on this page (ADR 0013). So the
 * capability split is asserted HERE, against the controls the page really
 * renders: a role's surfaces, and what a demotion takes away mid-edit.
 */
describe("AssetPage role capability", () => {
  it("a viewer keeps the supporting files' read surfaces and loses every write one", async () => {
    const row = flatAsset({ creator: "Ada", notes: "Strong print", supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([supportingFile]);
    renderPage({ assetId: row.id, canContribute: false, canDelete: false });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // Reading a file and previewing it stays; reorder, relabel and remove do
    // not, and the console offers no upload entry.
    expect(await screen.findByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Move notes.pdf/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Rename" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add files" })).toBeNull();
    // The asset download and the per-file download are both anchors.
    expect(screen.getAllByRole("link", { name: "Download" })).toHaveLength(2);

    // The read-only creator/notes display survives; its editor does not.
    expect(screen.getAllByText("By Ada").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Strong print").length).toBeGreaterThan(0);
  });

  it("shows the read-only Not set / Add notes block on an undocumented asset", async () => {
    const row = flatAsset({ creator: null, notes: null });
    installServerRow(row);
    renderPage({ assetId: row.id, canContribute: false, canDelete: false });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // `Not set` is the one unknown-value rule, and FIVE blocks say it here: the
    // facts panel's Designer-or-source row, its Notes row, its Added by row, its
    // Added via row, and the read-only editor block. Exactly five is the
    // assertion - never `> 0` - because the count is what proves the editor block
    // rendered; `Add notes` appears in no other block at all.
    expect(screen.getAllByText("Not set")).toHaveLength(5);
    expect(screen.getByText("Add notes")).toBeTruthy();
  });

  it("an editor gets every write control a viewer loses", async () => {
    const row = flatAsset({ supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([supportingFile]);
    renderPage({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // The editors and the folder axis, interactive rather than merely visible.
    expect(screen.getByRole("button", { name: "Save name" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save tags" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save details" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Designer or source")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Folder:/ })).toBeTruthy();

    // The upload entry and every per-file mutation, `Remove` included: an
    // editor holds both capabilities.
    expect(screen.getByRole("button", { name: "Add files" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move notes.pdf down" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("drops the open tag editor when the role is demoted mid-edit", async () => {
    const row = flatAsset();
    installServerRow(row);
    const page = renderPage({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // The tag editor is open and holds a draft: its Save button is the marker.
    expect(screen.getByRole("button", { name: "Save tags" })).toBeTruthy();
    const tagBox = screen.getByPlaceholderText(
      "Type and press comma/Enter",
    ) as HTMLInputElement;
    fireEvent.change(tagBox, { target: { value: "draft" } });

    page.rerender(
      <AssetPage assetId={row.id} canContribute={false} canDelete={false} theme="light" />,
    );

    // The editor cannot outlive the capability that opened it, and the draft it
    // never saved reached no endpoint.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save tags" })).toBeNull());
    expect(screen.queryByDisplayValue("draft")).toBeNull();
    expect(api.setTags).not.toHaveBeenCalled();
    // A demotion removes the write surface, not the row it was editing.
    expect(screen.getByRole("heading", { level: 1, name: row.name })).toBeTruthy();
  });

  it("a contributor keeps the upload, tag, details and supporting-file controls", async () => {
    const row = flatAsset({ supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([supportingFile]);
    renderPage({ assetId: row.id, canContribute: true, canDelete: false });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // Contribute covers uploading, tagging, details and the file console's own
    // mutations (`PUT /asset/{id}/files/order`, `PATCH /asset/{id}/files/{id}`:
    // they rewrite a list order and a label, never the bytes).
    expect(screen.getByRole("button", { name: "Save tags" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save details" })).toBeTruthy();
    expect(screen.getByPlaceholderText("Designer or source")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add files" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move notes.pdf down" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename" })).toBeTruthy();
    // One Cancel per editor block (tags and details); the name editor is
    // delete-gated, so this is also the count that proves it is absent.
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Save name" })).toBeNull();
  });

  it("gives a contributor no folder axis, no Remove and no delete door", async () => {
    // Moving an asset between folders is asset-level and delete-gated, and
    // `DELETE /asset/{id}/files/{file_id}` is WRITE, so Remove goes even though
    // the reorder and rename buttons beside it stay.
    const row = flatAsset({ supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([supportingFile]);
    renderPage({ assetId: row.id, canContribute: true, canDelete: false });
    await screen.findByRole("heading", { level: 1, name: row.name });

    expect(await screen.findByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move notes.pdf up" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Folder:/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
  });

  it("reaches no destructive endpoint from the surface it is offered", async () => {
    // A removable prepared print is here on purpose: its Clear action is
    // delete-gated, so a contributor must lose it while keeping everything else.
    const row = flatAsset({
      supporting_file_count: 1,
      prepared_print: { printer: "X1C", removable: true },
    });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([supportingFile]);
    // Reorder is contribute; it must resolve like the server row it replaces.
    api.reorderAssetFiles.mockImplementation(async () => [supportingFile]);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    renderPage({ assetId: row.id, canContribute: true, canDelete: false });
    await screen.findByRole("heading", { level: 1, name: row.name });

    expect(screen.getByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();

    // Every control the contributor is actually offered, clicked once. The file
    // input is skipped: activating it opens the OS picker, never a request.
    for (const control of Array.from(
      document.querySelectorAll<HTMLElement>("button, select, input, a"),
    )) {
      if (control instanceof HTMLInputElement) {
        if (control.type === "file" || control.hidden) continue;
        fireEvent.click(control);
        continue;
      }
      if (control instanceof HTMLSelectElement) {
        const option = Array.from(control.options).find(
          entry => !entry.disabled && entry.value !== "",
        );
        if (option) fireEvent.change(control, { target: { value: option.value } });
        continue;
      }
      if (control instanceof HTMLAnchorElement) {
        // A download link is a read: assert the target instead of navigating.
        expect(control.getAttribute("href")).toBeTruthy();
        continue;
      }
      fireEvent.click(control);
    }

    // The upload entry opened a picker and no request; the contributed edits
    // (tags, details, reorder, rename) are allowed to fire. The destroy and
    // asset-level routes are not, and `updateAssetFolder` is the pair to
    // `deleteAsset` the API matrix keeps in WRITE.
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save tags" })).toBeTruthy());
    expect(uploadApi.uploadAssetFile).not.toHaveBeenCalled();
    expect(api.deleteAsset).not.toHaveBeenCalled();
    expect(api.deleteAssetFile).not.toHaveBeenCalled();
    expect(api.deletePreparedPrint).not.toHaveBeenCalled();
    expect(api.updateAssetFolder).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
