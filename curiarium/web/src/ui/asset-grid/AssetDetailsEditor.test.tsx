// @vitest-environment jsdom
//
// The page's one Details surface, unit-tested against its own props: a
// read-only list and, behind one Edit, a single form that writes every field it
// is allowed to write. The claim these cases share is "only what changed, and
// only what this role may write" - the API gates a rename behind WRITE while
// designer/notes/tags ride CONTRIBUTE - so the writers are `vi.fn()`s and the
// call counts ARE the assertions.
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

import type { Asset } from "../../lib/api/assets";
import AssetDetailsEditor from "./AssetDetailsEditor";

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "a1",
    name: "Calibration cube",
    filename: "calibration-cube.stl",
    mime: "model/stl",
    size: 2048,
    tags: [],
    url: "/file/a1/calibration-cube.stl",
    creator: null,
    notes: null,
    supporting_file_count: 0,
    ...overrides,
  };
}

type Writers = {
  onSaveTags: Mock<(id: string, tags: string[]) => Promise<void>>;
  onSaveDetails: Mock<(id: string, payload: { notes: string; creator: string }) => Promise<void>>;
  onRename: Mock<(id: string, name: string) => Promise<void>>;
};

function makeWriters(): Writers {
  return {
    onSaveTags: vi.fn<(id: string, tags: string[]) => Promise<void>>(async () => {}),
    onSaveDetails:
      vi.fn<(id: string, payload: { notes: string; creator: string }) => Promise<void>>(
        async () => {},
      ),
    onRename: vi.fn<(id: string, name: string) => Promise<void>>(async () => {}),
  };
}

function renderEditor(
  overrides: Partial<ComponentProps<typeof AssetDetailsEditor>> = {},
  writers: Writers = makeWriters(),
) {
  const props = {
    asset: makeAsset(),
    canContribute: true,
    canDelete: true,
    ...writers,
    ...overrides,
  } satisfies ComponentProps<typeof AssetDetailsEditor>;
  const view = render(<AssetDetailsEditor {...props} />);
  return { view, writers, props, container: view.container };
}

/** The tag textbox: with an empty tag list it is the field carrying the
 *  `TagInput` placeholder (the designer and notes fields have their own). */
function tagTextbox(): HTMLInputElement {
  return screen.getByPlaceholderText("Type and press comma/Enter") as HTMLInputElement;
}

afterEach(cleanup);

describe("AssetDetailsEditor read-only list", () => {
  it("shows Name, Designer, Notes and Tags as the human facts, with the unknown rule", () => {
    const { container } = renderEditor({
      asset: makeAsset({ creator: null, notes: null, tags: [] }),
    });

    const facts = Array.from(container.querySelectorAll("dd[data-asset-fact]"));
    // EXACTLY the four human facts: the parsed half is `AssetFacts`, and a fifth
    // `dd` here would mean this component grew a fact it cannot edit.
    expect(facts).toHaveLength(4);
    expect(facts.map(fact => fact.textContent)).toEqual([
      "Calibration cube",
      "Not set",
      "Not set",
      "None",
    ]);
    // An empty tag list and an unknown value have their own one spellings: `None`
    // for a list that is empty, `Not set` for a value nobody knows.
    expect(screen.getAllByText("Not set")).toHaveLength(2);

    // Read-only means no write verb on the surface at all.
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("shows the stored designer, notes and tags when they exist", () => {
    renderEditor({
      asset: makeAsset({ creator: "Ada", notes: "Print at 0.2 mm.", tags: ["calibration"] }),
    });

    expect(screen.getByText("Ada")).toBeTruthy();
    expect(screen.getByText("Print at 0.2 mm.")).toBeTruthy();
    expect(screen.getByText("calibration")).toBeTruthy();
    expect(screen.queryByText("None")).toBeNull();
  });
});

describe("AssetDetailsEditor one form", () => {
  it("opens on Edit as exactly one form with one Save and one Cancel", () => {
    renderEditor();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    // ONE verb pair for every field. The three-form editor's per-field saves are
    // gone, and their labels are absent - not renamed, absent.
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Save name" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save tags" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save details" })).toBeNull();
    // The editable fields are the row's own facts: Name (WRITE) plus the
    // CONTRIBUTE fields.
    expect(screen.getByLabelText("Name")).toBeTruthy();
    expect(screen.getByPlaceholderText("Designer or source")).toBeTruthy();
    expect(screen.getByPlaceholderText("Add some details about this asset")).toBeTruthy();
    expect(screen.getByPlaceholderText("Type and press comma/Enter")).toBeTruthy();
  });

  it("Save with nothing changed sends no request and closes", async () => {
    const { writers } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).toBeNull());
    // Comparing before sending is the whole point: an untouched form must cost
    // zero requests, not three no-ops.
    expect(writers.onRename).not.toHaveBeenCalled();
    expect(writers.onSaveTags).not.toHaveBeenCalled();
    expect(writers.onSaveDetails).not.toHaveBeenCalled();
    // Back to the read-only list, which still heads the section.
    expect(screen.getByRole("button", { name: "Edit" })).toBeTruthy();
    expect(screen.getByText("Calibration cube")).toBeTruthy();
  });

  it("a name-only change calls onRename once and nothing else", async () => {
    const { writers } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed cube" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(writers.onRename).toHaveBeenCalledWith("a1", "Renamed cube"),
    );
    expect(writers.onRename).toHaveBeenCalledTimes(1);
    // The untouched fields cost nothing: a save is not a rewrite of the row.
    expect(writers.onSaveTags).not.toHaveBeenCalled();
    expect(writers.onSaveDetails).not.toHaveBeenCalled();
  });

  it("a tags-only change calls onSaveTags once and nothing else", async () => {
    const { writers } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(tagTextbox(), { target: { value: "pla" } });
    fireEvent.keyDown(tagTextbox(), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(writers.onSaveTags).toHaveBeenCalledWith("a1", ["pla"]));
    expect(writers.onSaveTags).toHaveBeenCalledTimes(1);
    expect(writers.onRename).not.toHaveBeenCalled();
    expect(writers.onSaveDetails).not.toHaveBeenCalled();
  });

  it("a designer-or-notes change sends ONE payload carrying both fields", async () => {
    const { writers } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByPlaceholderText("Designer or source"), {
      target: { value: "Ada" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    // One endpoint holds both columns, so one request states both values -
    // including the one that did not change. Two requests would race.
    await waitFor(() =>
      expect(writers.onSaveDetails).toHaveBeenCalledWith("a1", { creator: "Ada", notes: "" }),
    );
    expect(writers.onSaveDetails).toHaveBeenCalledTimes(1);
    expect(writers.onRename).not.toHaveBeenCalled();
    expect(writers.onSaveTags).not.toHaveBeenCalled();
  });

  it("two changed fields are two calls, never a third", async () => {
    const { writers } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed cube" } });
    fireEvent.change(tagTextbox(), { target: { value: "pla" } });
    fireEvent.keyDown(tagTextbox(), { key: "Enter" });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(writers.onRename).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(writers.onSaveTags).toHaveBeenCalledTimes(1));
    // Two changed fields, two writers: the untouched details half must not be
    // rewritten just because the form was open.
    expect(writers.onSaveDetails).not.toHaveBeenCalled();
  });

  it("a name with a path separator shows the inline alert and sends nothing", async () => {
    const { writers } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "a/b" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    // The name becomes a path component, so the refusal is explained beside the
    // field rather than sent and 422'd.
    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Name must not contain path separators.",
    );
    expect(writers.onRename).not.toHaveBeenCalled();
    expect(writers.onSaveTags).not.toHaveBeenCalled();
    expect(writers.onSaveDetails).not.toHaveBeenCalled();
    // The form stays open so the draft is still there to fix.
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("a/b");
  });

  it("an all-blank name errors and sends nothing", async () => {
    const { writers } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveProperty(
      "textContent",
      "Name must not be empty.",
    );
    expect(writers.onRename).not.toHaveBeenCalled();
    expect(writers.onSaveTags).not.toHaveBeenCalled();
    expect(writers.onSaveDetails).not.toHaveBeenCalled();
  });

  it("Cancel restores the row's values and sends nothing", async () => {
    const { writers } = renderEditor({ asset: makeAsset({ name: "Calibration cube" }) });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Draft name" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    // The read-only list shows the row, not the draft...
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText("Calibration cube")).toBeTruthy();
    expect(screen.queryByText("Draft name")).toBeNull();

    // ...and the next Edit starts from the row, so a cancelled draft cannot
    // leak into a later save.
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Calibration cube");
    expect(writers.onRename).not.toHaveBeenCalled();
  });

  it("Escape cancels the form", () => {
    const { writers } = renderEditor();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Draft name" } });
    fireEvent.keyDown(name, { key: "Escape" });

    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText("Calibration cube")).toBeTruthy();
    expect(writers.onRename).not.toHaveBeenCalled();
  });

  it("keeps the form open with the draft when a writer rejects", async () => {
    const writers = makeWriters();
    writers.onRename.mockRejectedValueOnce(new Error("server says no"));
    // `useAssetActions` already toasted the failure once; closing here would
    // throw away a draft the operator can still retry.
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    renderEditor({}, writers);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Renamed cube" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(writers.onRename).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save" })).not.toBeNull());
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Renamed cube");
    consoleError.mockRestore();
  });

  it("a contributor with no WRITE gets no Name field and saves contribute fields only", async () => {
    const { writers } = renderEditor({ canContribute: true, canDelete: false });
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    // Renaming is a WRITE, so the field is not offered at all rather than
    // offered and refused.
    expect(screen.queryByLabelText("Name")).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("Designer or source"), {
      target: { value: "Ada" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(writers.onSaveDetails).toHaveBeenCalledWith("a1", { creator: "Ada", notes: "" }),
    );
    expect(writers.onRename).not.toHaveBeenCalled();
  });

  it("a viewer has no Edit at all, only the read-only list", () => {
    renderEditor({ canContribute: false, canDelete: false });

    // `canDelete || canContribute` gates the one write verb: with neither, the
    // surface is a list and nothing opens.
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.getByText("Calibration cube")).toBeTruthy();
    expect(document.querySelectorAll("dd[data-asset-fact]")).toHaveLength(4);
  });

  it("bumping renameSignal opens the form and moves focus to Name", async () => {
    // The title row's Rename… cannot reach into this form, so it bumps a counter
    // and the form opens on the change - and a person who asked for Rename… must
    // land in the field they asked for, not at the top of the section.
    const { view, props } = renderEditor({ renameSignal: 0 });
    expect(screen.queryByLabelText("Name")).toBeNull();

    view.rerender(<AssetDetailsEditor {...props} renameSignal={1} />);

    expect(await screen.findByLabelText("Name")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Name")));
  });
});
