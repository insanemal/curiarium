// @vitest-environment jsdom
import type { HTMLAttributes, TableHTMLAttributes } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { VirtualRowsResult } from "../useVirtualRows";
import VirtualTable, { type VirtualTableColumn } from "./VirtualTable";

afterEach(cleanup);

/** A literal virtualiser result: this suite tests the shell's contract, not the
 *  hook's geometry. */
function makeVirtual(overrides: Partial<VirtualRowsResult> = {}): VirtualRowsResult {
  return {
    cols: 1,
    rowCount: 50,
    startRow: 0,
    endRow: 4,
    gap: 0,
    topSpacer: 0,
    bottomSpacer: 1200,
    setGridWrapRef: vi.fn(),
    setRowRef: vi.fn(() => vi.fn()),
    ...overrides,
  };
}

const COLUMNS: readonly VirtualTableColumn[] = [
  { key: "name", label: "Name", sortKey: "name" },
  { key: "kind", label: "Kind" },
  { key: "size", label: "Size", className: "num fit", sortKey: "size" },
];

const ITEMS = ["a", "b", "c"];

/** Paints one plain `<tr>` per item so the shell's indexes are observable. */
function renderRows(
  item: string,
  rowIndex: number,
  rowRef: (element: HTMLElement | null) => void,
) {
  return (
    <tr data-row-index={rowIndex} ref={rowRef}>
      <td>{item}</td>
    </tr>
  );
}

describe("VirtualTable header", () => {
  it("draws one scoped header cell per column", () => {
    render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        sort={{ key: "name", dir: "asc", onSort: vi.fn() }}
        renderRow={renderRows}
      />,
    );

    const headers = Array.from(document.querySelectorAll("th"));
    expect(headers.map(th => th.textContent)).toEqual(["Name \u2191", "Kind", "Size"]);
    for (const header of headers) expect(header.getAttribute("scope")).toBe("col");
    expect(headers[2].className).toBe("num fit");
  });

  it("makes only the sortable columns buttons, with the arrow and the label", () => {
    const onSort = vi.fn();
    const view = render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        sort={{ key: "name", dir: "asc", onSort }}
        renderRow={renderRows}
      />,
    );

    const name = screen.getByRole("button", { name: "Sort by Name" });
    expect(name.textContent).toBe("Name \u2191");
    fireEvent.click(name);
    expect(onSort).toHaveBeenCalledWith("name");

    expect(screen.getByRole("button", { name: "Sort by Size" }).textContent).toBe("Size");
    expect(screen.queryByRole("button", { name: "Sort by Kind" })).toBeNull();

    view.unmount();
    render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        sort={{ key: "size", dir: "desc", onSort }}
        renderRow={renderRows}
      />,
    );
    expect(screen.getByRole("button", { name: "Sort by Size" }).textContent).toBe("Size \u2193");
    expect(screen.getByRole("button", { name: "Sort by Name" }).textContent).toBe("Name");
  });

  it("lets a node label name itself through sortLabel", () => {
    const columns: VirtualTableColumn[] = [
      {
        key: "select",
        label: <input type="checkbox" aria-label="Select all" readOnly />,
        sortKey: "select",
        sortLabel: "selection",
      },
    ];
    render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={columns}
        sort={{ key: "select", dir: "asc", onSort: vi.fn() }}
        renderRow={renderRows}
      />,
    );

    expect(screen.getByRole("button", { name: "Sort by selection" })).toBeTruthy();
    expect(screen.getByRole("checkbox", { name: "Select all" })).toBeTruthy();
  });
});

describe("VirtualTable spacers", () => {
  it("reserves the unseen height with aria-hidden rows spanning cellCount cells", () => {
    render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        cellCount={5}
        renderRow={renderRows}
      />,
    );

    // At the top there is nothing above, so only the bottom spacer exists.
    expect(document.querySelector('[data-virtual-spacer="top"]')).toBeNull();
    const bottom = document.querySelector<HTMLElement>('[data-virtual-spacer="bottom"]');
    expect(bottom).not.toBeNull();
    expect(bottom!.getAttribute("aria-hidden")).toBe("true");
    expect(bottom!.querySelector("td")!.getAttribute("colspan")).toBe("5");
    expect(Number.parseFloat(bottom!.querySelector("td")!.style.height)).toBe(1200);
  });

  it("puts the top spacer above a mid-list window and no bottom at the list's end", () => {
    render(
      <VirtualTable
        virtual={makeVirtual({
          startRow: 45,
          endRow: 49,
          rowCount: 50,
          topSpacer: 2400,
          bottomSpacer: 0,
        })}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        renderRow={renderRows}
      />,
    );

    const top = document.querySelector<HTMLElement>('[data-virtual-spacer="top"]');
    expect(top).not.toBeNull();
    expect(top!.getAttribute("aria-hidden")).toBe("true");
    expect(top!.querySelector("td")!.getAttribute("colspan")).toBe("3");
    expect(Number.parseFloat(top!.querySelector("td")!.style.height)).toBe(2400);
    expect(document.querySelector('[data-virtual-spacer="bottom"]')).toBeNull();
  });

  it("draws no spacers for an empty window", () => {
    render(
      <VirtualTable
        virtual={makeVirtual({ rowCount: 0, startRow: 0, endRow: -1 })}
        rows={[]}
        rowKey={item => item}
        columns={COLUMNS}
        renderRow={renderRows}
      />,
    );

    expect(document.querySelector('[data-virtual-spacer="top"]')).toBeNull();
    expect(document.querySelector('[data-virtual-spacer="bottom"]')).toBeNull();
  });
});

describe("VirtualTable rows", () => {
  it("gives renderRow the virtual index and a row ref per row", () => {
    const refs = new Map<number, (element: HTMLElement | null) => void>();
    const setRowRef = vi.fn((rowIndex: number) => {
      const ref = vi.fn();
      refs.set(rowIndex, ref);
      return ref;
    });
    const renderRow = vi.fn(renderRows);

    render(
      <VirtualTable
        virtual={makeVirtual({
          startRow: 10,
          endRow: 12,
          rowCount: 50,
          topSpacer: 800,
          setRowRef,
        })}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        renderRow={renderRow}
      />,
    );

    expect(renderRow.mock.calls.map(call => call[1])).toEqual([10, 11, 12]);
    expect(renderRow.mock.calls.map(call => call[0])).toEqual(ITEMS);
    // The third argument is the setter for THAT row's index, not a shared one.
    renderRow.mock.calls.forEach((call, offset) => {
      expect(call[2]).toBe(refs.get(10 + offset));
    });
    expect(setRowRef.mock.calls.map(call => call[0])).toEqual([10, 11, 12]);
    expect(document.querySelectorAll("tr[data-row-index]")).toHaveLength(3);
  });
});

describe("VirtualTable table shell", () => {
  it("renders a colgroup only when widths are given", () => {
    const view = render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        renderRow={renderRows}
      />,
    );
    expect(document.querySelector("colgroup")).toBeNull();
    view.unmount();

    render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        colWidths={["48px", "80px", "120px"]}
        renderRow={renderRows}
      />,
    );
    const cols = Array.from(document.querySelectorAll("col"));
    expect(cols.map(col => col.style.width)).toEqual(["48px", "80px", "120px"]);
  });

  it("carries role=grid and the accessible name only when asked", () => {
    const view = render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        renderRow={renderRows}
      />,
    );
    const plain = document.querySelector("table")!;
    expect(plain.getAttribute("role")).toBeNull();
    expect(plain.getAttribute("aria-label")).toBeNull();
    view.unmount();

    render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        role="grid"
        ariaLabel="Bundles"
        renderRow={renderRows}
      />,
    );
    const grid = screen.getByRole("grid", { name: "Bundles" });
    expect(grid.tagName).toBe("TABLE");
  });

  it("passes wrapper and table attributes through, keeping the shell's own", () => {
    render(
      <VirtualTable
        virtual={makeVirtual()}
        rows={ITEMS}
        rowKey={item => item}
        columns={COLUMNS}
        wrapperProps={{ "data-queue-grid": "yes" } as HTMLAttributes<HTMLDivElement>}
        tableProps={
          { "data-asset-table": true, "data-asset-table-variant": "library" } as TableHTMLAttributes<HTMLTableElement>
        }
        renderRow={renderRows}
      />,
    );

    const wrapper = document.querySelector<HTMLElement>("[data-virtual-list]")!;
    expect(wrapper.hasAttribute("data-virtual-grid")).toBe(true);
    expect(wrapper.getAttribute("data-queue-grid")).toBe("yes");

    const table = document.querySelector<HTMLTableElement>("table")!;
    expect(table.className).toBe("table");
    expect(table.dataset.assetTable).toBe("true");
    expect(table.dataset.assetTableVariant).toBe("library");
  });
});
