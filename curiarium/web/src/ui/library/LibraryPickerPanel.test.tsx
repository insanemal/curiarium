// @vitest-environment jsdom
//
// The library door of the ONE Add files dialog: a tick list over `GET /assets`
// that reports a selection up and owns no submit. Only the network layer is
// mocked, so the panel's own paging, error and busy behaviour runs as shipped.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState, type ReactElement } from "react";

import type { Asset } from "../../lib/api";

vi.mock("../../lib/api", () => ({
  listAssets: vi.fn(),
}));

import { listAssets } from "../../lib/api";
import LibraryPickerPanel from "./LibraryPickerPanel";

const listAssetsMock = vi.mocked(listAssets);

/** The page size the panel asks for; also the offset of its second page. */
const PAGE_SIZE = 100;

function makeAsset(overrides: Partial<Asset> = {}): Asset {
  return {
    id: "a1",
    name: "Body",
    filename: "body.stl",
    mime: "model/stl",
    size: 2048,
    tags: [],
    url: "/file/a1/body.stl",
    thumb_url: "/thumb/a1.jpg",
    supporting_file_count: 0,
    ...overrides,
  };
}

const BODY = makeAsset({ id: "a1", name: "Body" });
const BOLT = makeAsset({ id: "a2", name: "Bolt" });

/** One `listAssets` answer, in the shape `ListAssetsResult` really has. */
function page(
  items: Asset[],
  hasMore = false,
  nextOffset?: number,
): { items: Asset[]; hasMore: boolean; nextOffset?: number } {
  return nextOffset === undefined ? { items, hasMore } : { items, hasMore, nextOffset };
}

/**
 * The panel is CONTROLLED: a tick only moves if the owner hands the new ids
 * back as `selected`. This harness is that owner, and it records what it was
 * told so a case can assert the reported set as well as the rendered one.
 */
function Harness({
  initialSelected = [],
  memberIds = new Set<string>(),
  busy = false,
  onSelectedChange = vi.fn(),
  onUnauthorized,
}: {
  initialSelected?: string[];
  memberIds?: ReadonlySet<string>;
  busy?: boolean;
  onSelectedChange?: (ids: string[]) => void;
  onUnauthorized?: () => void;
}): ReactElement {
  const [selected, setSelected] = useState<string[]>(initialSelected);
  return (
    <LibraryPickerPanel
      projectId="p1"
      memberIds={memberIds}
      selected={selected}
      onSelectedChange={ids => {
        onSelectedChange(ids);
        setSelected(ids);
      }}
      onUnauthorized={onUnauthorized}
      busy={busy}
    />
  );
}

function picker(): HTMLElement {
  const panel = document.querySelector<HTMLElement>("[data-library-picker]");
  if (!panel) throw new Error("the library picker is not rendered");
  return panel;
}

/** Press the panel's one loader. */
function search(): void {
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
}

function typeQuery(value: string): void {
  fireEvent.change(screen.getByRole("searchbox", { name: "Search the library" }), {
    target: { value },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  listAssetsMock.mockResolvedValue(page([BODY, BOLT]));
});

afterEach(cleanup);

describe("LibraryPickerPanel loading", () => {
  it("fetches nothing on mount: the search is the only loader", async () => {
    render(<Harness />);

    expect(listAssetsMock).not.toHaveBeenCalled();
    // And the panel says what to do instead of pretending the library is empty.
    expect(
      within(picker()).getByText("No files found. Search the library to pick files."),
    ).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("asks for the first page with the typed query, and with none for an empty box", async () => {
    render(<Harness />);

    search();
    await waitFor(() =>
      expect(listAssetsMock).toHaveBeenCalledWith({ q: undefined, limit: PAGE_SIZE, offset: 0 }),
    );
    expect(await screen.findByRole("checkbox", { name: "Select Body" })).toBeTruthy();

    typeQuery("bolt");
    search();
    await waitFor(() =>
      expect(listAssetsMock).toHaveBeenLastCalledWith({ q: "bolt", limit: PAGE_SIZE, offset: 0 }),
    );
  });
});

describe("LibraryPickerPanel selection", () => {
  it("toggles a file in and out through onSelectedChange", async () => {
    const onSelectedChange = vi.fn();
    render(<Harness onSelectedChange={onSelectedChange} />);
    search();

    const body = (await screen.findByRole("checkbox", {
      name: "Select Body",
    })) as HTMLInputElement;
    expect(body.checked).toBe(false);

    fireEvent.click(body);
    expect(onSelectedChange).toHaveBeenLastCalledWith(["a1"]);
    expect(body.checked).toBe(true);

    fireEvent.click(body);
    expect(onSelectedChange).toHaveBeenLastCalledWith([]);
    expect(body.checked).toBe(false);
  });

  it("shows a file the project already holds as disabled, and says why", async () => {
    render(<Harness memberIds={new Set(["a1"])} />);
    search();

    const member = (await screen.findByRole("checkbox", {
      name: "Body (already in project)",
    })) as HTMLInputElement;
    expect(member.disabled).toBe(true);
    // Ticked, because the project holds it - but not the operator's to untick.
    expect(member.checked).toBe(true);
    const row = screen.getByText("Body").closest("li") as HTMLElement;
    expect(within(row).getByText("In project")).toBeTruthy();

    // The files the project does not hold stay pickable.
    const other = screen.getByRole("checkbox", { name: "Select Bolt" }) as HTMLInputElement;
    expect(other.disabled).toBe(false);
    expect(other.checked).toBe(false);
  });
});

describe("LibraryPickerPanel paging", () => {
  it("appends the next page at the server's own offset", async () => {
    listAssetsMock
      .mockResolvedValueOnce(page([BODY], true, PAGE_SIZE))
      .mockResolvedValueOnce(page([BOLT]));
    render(<Harness />);

    search();
    await screen.findByRole("checkbox", { name: "Select Body" });

    fireEvent.click(screen.getByRole("button", { name: "Load more" }));

    await waitFor(() =>
      expect(listAssetsMock).toHaveBeenLastCalledWith({
        q: undefined,
        limit: PAGE_SIZE,
        offset: PAGE_SIZE,
      }),
    );
    // Both pages are in the list: "Load more" appends, it does not replace.
    expect(await screen.findByRole("checkbox", { name: "Select Bolt" })).toBeTruthy();
    expect(
      within(document.querySelector("[data-library-picker-list]") as HTMLElement).getAllByRole(
        "listitem",
      ),
    ).toHaveLength(2);
    // The last page says so, so the control that would fetch nothing is gone.
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });
});

describe("LibraryPickerPanel failures", () => {
  it("reports a failed search as an alert and keeps the panel usable", async () => {
    listAssetsMock.mockRejectedValueOnce(new Error("The library is unreachable."));
    render(<Harness />);

    search();

    const alert = await within(picker()).findByRole("alert");
    expect(alert.textContent).toBe("The library is unreachable.");
    // Not a dead panel: the search box is still there to retry from.
    expect(screen.getByRole("searchbox", { name: "Search the library" })).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("treats a 401 as a session expiry: onUnauthorized, and no error line", async () => {
    const unauthorized = Object.assign(new Error("Unauthorized"), {
      name: "UnauthorizedError",
    });
    listAssetsMock.mockRejectedValueOnce(unauthorized);
    const onUnauthorized = vi.fn();
    render(<Harness onUnauthorized={onUnauthorized} />);

    search();

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    // A re-login is not the operator's mistake, so nothing blames them for it.
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("LibraryPickerPanel busy", () => {
  it("stops taking new ticks while a pick is being written", async () => {
    render(<Harness busy memberIds={new Set(["a1"])} />);
    search();

    await screen.findByRole("checkbox", { name: "Body (already in project)" });
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    // One member and one candidate: EVERY tick is disabled, including the
    // already-disabled one, so a write in flight cannot pick up a second batch.
    for (const box of screen.getAllByRole("checkbox") as HTMLInputElement[]) {
      expect(box.disabled).toBe(true);
    }
  });
});
