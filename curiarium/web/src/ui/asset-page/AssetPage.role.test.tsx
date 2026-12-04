// @vitest-environment jsdom
//
// What each capability may DO on one asset's page, and nothing about what an
// editor would find nice: a viewer's read-only surface, an editor's full one, a
// contributor's contribute-but-not-destroy split, and a demotion arriving while
// an edit is still open. The page is the only detail surface since the preview
// modal was deleted (ADR 0013), so this file, not the grid's, owns that split.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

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

/** The read-only Details section (`region` once the section has its name; the
 *  open form is a `<form>` and is NOT it). */
function details(): HTMLElement {
  return screen.getByRole("region", { name: "Details" });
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

    // Every write surface the page can offer, one by one: the Details form, the
    // title row's command menu, the supporting-file upload, the archive extract
    // and delete.
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Extract / })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete/ })).toBeNull();
    // The Name field is the WRITE-gated half of the form; a viewer never sees it.
    expect(screen.queryByLabelText("Name")).toBeNull();

    // Clicking everything that IS left must not smuggle a write through.
    for (const button of screen.getAllByRole("button")) {
      fireEvent.click(button);
    }
    await waitFor(() => expect(screen.queryByRole("button", { name: "Edit" })).toBeNull());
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

    // One Edit opens the one form; the title row's menu is the folder axis and
    // the delete door; the file console has its one upload entry.
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "More actions" })).toBeTruthy();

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
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    // No Details form verb and no title-row menu: both are writes.
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    // The asset download and the per-file download are both anchors.
    expect(screen.getAllByRole("link", { name: "Download" })).toHaveLength(2);

    // The read-only designer/notes rows survive; their editor does not.
    expect(within(details()).getByText("Ada")).toBeTruthy();
    expect(within(details()).getByText("Strong print")).toBeTruthy();
  });

  it("shows the read-only Not set rows on an undocumented asset", async () => {
    // `storage_path` is set so the parsed Path row is a real value: without it
    // the count below would include a fifth `Not set` that has nothing to do
    // with the claim (the row's bytes are not this test's subject).
    const row = flatAsset({
      creator: null,
      notes: null,
      storage_path: "calibration-cube.png",
    });
    installServerRow(row);
    renderPage({ assetId: row.id, canContribute: false, canDelete: false });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // `Not set` is the one unknown-value rule, and FOUR rows say it here: the
    // Details list's Designer and Notes rows, and the facts panel's Added by and
    // Added via rows. Exactly four is the assertion - never `> 0` - because the
    // count is what proves both halves rendered these rows. The fifth block the
    // old count included (the read-only editor block with its `Add notes`
    // affordance) retired with the three-form editor: its rows moved into
    // `AssetDetailsEditor`'s one list, which is where the first two live now.
    expect(screen.getAllByText("Not set")).toHaveLength(4);
    expect(screen.queryByText("Add notes")).toBeNull();
    // The Details list itself has no write verb for a viewer.
    expect(within(details()).queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("an editor gets every write control a viewer loses", async () => {
    const row = flatAsset({ supporting_file_count: 1 });
    installServerRow(row);
    api.listAssetFiles.mockResolvedValue([supportingFile]);
    renderPage({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // The one Details verb and the title row's menu: the folder axis lives
    // behind Move… now, so the menu IS the axis.
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "More actions" }));
    const menu = screen.getByRole("menu", { name: "More actions" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map(item => item.textContent),
    ).toEqual(["Move…", "Rename…", "Delete…"]);
    // Close it again: an open menu is a portal over the page the rest of this
    // case reads.
    fireEvent.keyDown(menu, { key: "Escape" });

    // AC-2: the three per-field save labels exist NOWHERE - not on the read-only
    // list and not inside the form that replaced them. One form has one Save, and
    // this asserts it in both states so a reintroduced `Save name` cannot hide
    // behind the form being open.
    const noFieldSaves = (): void => {
      expect(screen.queryByRole("button", { name: "Save name" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Save tags" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Save details" })).toBeNull();
    };
    noFieldSaves();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    noFieldSaves();
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);

    // The upload entry and every per-file mutation, `Remove` included: an
    // editor holds both capabilities.
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move notes.pdf down" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("drops the open Details form's fields and draft when the role is demoted mid-edit", async () => {
    const row = flatAsset();
    installServerRow(row);
    const page = renderPage({ assetId: row.id });
    await screen.findByRole("heading", { level: 1, name: row.name });

    // The one form is open and holds a tag draft.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    const tagBox = screen.getByPlaceholderText(
      "Type and press comma/Enter",
    ) as HTMLInputElement;
    fireEvent.change(tagBox, { target: { value: "draft" } });
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);

    page.rerender(
      <AssetPage assetId={row.id} canContribute={false} canDelete={false} theme="light" />,
    );

    // Every field the form held is gone - Name (WRITE) and the CONTRIBUTE three -
    // and the draft it never saved reached no endpoint.
    await waitFor(() =>
      expect(screen.queryByPlaceholderText("Type and press comma/Enter")).toBeNull(),
    );
    expect(screen.queryByLabelText("Name")).toBeNull();
    expect(screen.queryByPlaceholderText("Designer or source")).toBeNull();
    expect(screen.queryByDisplayValue("draft")).toBeNull();
    expect(api.setTags).not.toHaveBeenCalled();
    // A demotion removes the write surface, not the row it was editing: the
    // form closes rather than lingering as a shell with a Save that can write
    // nothing (the component drops `editing` when both capabilities go away).
    await waitFor(() => expect(screen.queryAllByRole("button", { name: "Save" })).toHaveLength(0));
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: row.name })).toBeTruthy();
    expect(api.updateAssetMeta).not.toHaveBeenCalled();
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
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
    // No WRITE means no Move…/Rename…/Delete… menu at all.
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(await screen.findByRole("button", { name: "Preview notes.pdf" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Move notes.pdf down" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rename" })).toBeTruthy();

    // ONE form means ONE Save and ONE Cancel...
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    // ...and the Name field is delete-gated, so this is also the assertion that
    // proves it is absent.
    expect(screen.queryByLabelText("Name")).toBeNull();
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
    // The folder axis is the title row's Move… item, and it goes with the menu.
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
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
    // The Details form is open (the loop pressed Edit) and nothing it can save
    // reached a destroy or asset-level route.
    await waitFor(() => expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1));
    expect(uploadApi.uploadAssetFile).not.toHaveBeenCalled();
    expect(api.deleteAsset).not.toHaveBeenCalled();
    expect(api.deleteAssetFile).not.toHaveBeenCalled();
    expect(api.deletePreparedPrint).not.toHaveBeenCalled();
    expect(api.updateAssetFolder).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
