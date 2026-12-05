// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

vi.mock("../lib/api", () => ({
  UnauthorizedError: class UnauthorizedError extends Error {},
  listAuditEvents: vi.fn(),
}));

import AuditLog from "./AuditLog";
import { UnauthorizedError, listAuditEvents, type AuditEvent } from "../lib/api";
import css from "../index.css?raw";

const listMock = vi.mocked(listAuditEvents);

const baseEvent: AuditEvent = {
  id: "e1",
  created_at: "2026-10-27T13:51:22.123456+00:00",
  actor: "root",
  actor_user_id: "u1",
  actor_role: "admin",
  actor_kind: "password",
  action: "asset.delete",
  target: "asset-1",
  detail: { count: 1 },
  request_id: "3f2a1b2c3d4e5f60",
  method: "DELETE",
  path: "/asset/asset-1",
};

function makeEvents(count: number, start = 0): AuditEvent[] {
  return Array.from({ length: count }, (_, index) => {
    const number = start + index + 1;
    return {
      ...baseEvent,
      id: `e${number}`,
      target: `asset-${number}`,
      request_id: `request-${number}`,
      detail: null,
    };
  });
}

function page(events: AuditEvent[], total: number, offset = 0) {
  return { events, total, limit: 50, offset };
}

/** The last query the component sent, without the unset filter keys. */
function lastParams() {
  const calls = listMock.mock.calls;
  const params = calls.length ? calls[calls.length - 1][0] ?? {} : {};
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== undefined));
}

/** Commit a free-text filter the way the page expects it (blur, not debounce). */
function commitFilter(label: string, value: string) {
  const input = screen.getByLabelText(label);
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input);
}

/** The row that holds `text`, so a cell assertion never depends on row order. */
function rowOf(text: string): HTMLElement {
  const cell = within(screen.getByRole("table")).getByText(text);
  const row = cell.closest("tr");
  if (row === null) throw new Error(`no row holds ${text}`);
  return row;
}

/** A row's Actor cell, found from the name line rather than a column index. */
function actorCellOf(row: HTMLElement): HTMLElement {
  const cell = row.querySelector(".audit-actor")?.closest("td") ?? null;
  if (cell === null) throw new Error("the row has no Actor cell");
  return cell;
}

describe("AuditLog", () => {
  beforeEach(() => {
    listMock.mockReset();
    listMock.mockResolvedValue(page([baseEvent], 1));
  });

  afterEach(() => {
    cleanup();
  });

  it("renders a row from the API response in the screen's own words", async () => {
    render(<AuditLog />);

    await screen.findByText("root");
    const table = within(screen.getByRole("table"));
    // The action is the human label; the code lives in the cell's title (§11).
    const actionCell = table.getByText("Deleted an asset");
    expect(actionCell.getAttribute("title")).toBe("asset.delete");
    // The actor's name leads; its role and kind ride UNDER it in subtle text,
    // and the cell's title keeps the full triple the two lines clip (§11).
    const actorCell = actorCellOf(rowOf("root"));
    expect(actorCell.querySelector(".audit-actor")?.textContent).toBe("root");
    expect(actorCell.querySelector(".audit-actor-meta")?.textContent).toBe("admin · password");
    expect(actorCell.getAttribute("title")).toBe("root · admin · password");
    expect(table.getByText("asset-1")).toBeTruthy();
    expect(table.getByText("3f2a1b2c")).toBeTruthy();
    expect(table.getByText("count 1")).toBeTruthy();
    expect(screen.getByText(new Date(baseEvent.created_at).toLocaleString())).toBeTruthy();
    expect(screen.getByText("Showing 1–1 of 1")).toBeTruthy();
  });

  it("says the role once when the kind repeats it, and keeps the full triple in the title", async () => {
    // "system system · system" said one fact three times and still clipped.
    listMock.mockResolvedValue(
      page([{ ...baseEvent, actor: "system", actor_role: "system", actor_kind: "system" }], 1)
    );

    render(<AuditLog />);

    await screen.findByText("Deleted an asset");
    const cell = actorCellOf(rowOf("Deleted an asset"));
    expect(cell.querySelector(".audit-actor")?.textContent).toBe("system");
    expect(cell.querySelector(".audit-actor-meta")?.textContent).toBe("system");
    expect(cell.textContent, "the kind adds nothing, so it is not said twice").not.toContain(
      " · "
    );
    expect(cell.getAttribute("title"), "the title keeps what the lines drop").toBe(
      "system · system · system"
    );
  });

  it("keeps the kind in the subtle line when it differs from the role", async () => {
    listMock.mockResolvedValue(
      page(
        [{ ...baseEvent, actor: "local", actor_role: "auth-disabled", actor_kind: "local" }],
        1
      )
    );

    render(<AuditLog />);

    await screen.findByText("Deleted an asset");
    const cell = actorCellOf(rowOf("Deleted an asset"));
    expect(cell.querySelector(".audit-actor-meta")?.textContent).toBe("auth-disabled · local");
    expect(cell.getAttribute("title")).toBe("local · auth-disabled · local");
  });

  it("prints the role alone when the kind is blank, never a dangling separator", async () => {
    listMock.mockResolvedValue(
      page([{ ...baseEvent, actor: "root", actor_role: "admin", actor_kind: "" }], 1)
    );

    render(<AuditLog />);

    await screen.findByText("Deleted an asset");
    const cell = actorCellOf(rowOf("Deleted an asset"));
    expect(cell.querySelector(".audit-actor-meta")?.textContent).toBe("admin");
  });

  it("gives each column an explicit width and leaves Detail the remainder", async () => {
    // Catches the auto table layout handing all its spare width to the Detail
    // cell: the three columns that answer "what happened, to what, by whom"
    // were the ones ellipsised ("system sys…", "Pruned expir…",
    // "20261106T…") while Detail grew to 600px.
    const { container } = render(<AuditLog />);

    await screen.findByText("root");

    const cols = container.querySelectorAll('[aria-label="Audit log"] colgroup > col');
    expect(cols, "one <col> per column").toHaveLength(6);

    const widths = Array.from(cols, col => (col as HTMLElement).style.width);
    expect(widths, "When, Actor, Action, Target, Request, then Detail's remainder").toEqual([
      "160px",
      "160px",
      "230px",
      "200px",
      "90px",
      "",
    ]);

    // The widths are only right if they line up with the header order, so a
    // reordered column breaks the test instead of silently mis-assigning a
    // width.
    const headers = within(screen.getByRole("table")).getAllByRole("columnheader");
    expect(headers, "the header order the widths are assigned against").toHaveLength(6);
    expect(headers.map(header => header.textContent), "column names in DOM order").toEqual([
      "When",
      "Actor",
      "Action",
      "Target",
      "Request",
      "Detail",
    ]);
  });

  it("prints the code itself when the table has never heard of it", async () => {
    // An unknown code is honest, not a guess and never a blank cell.
    listMock.mockResolvedValue(page([{ ...baseEvent, action: "widget.frobnicate" }], 1));

    render(<AuditLog />);

    const cell = await screen.findByText("widget.frobnicate");
    expect(cell.getAttribute("title")).toBe("widget.frobnicate");
  });

  it("puts the page heading above the filters, with no trail at depth 1", async () => {
    render(<AuditLog />);

    await screen.findByText("root");

    // DESIGN-SYSTEM 6.6: a trail is rendered only at depth >= 2, so a one-crumb
    // trail that repeats the page's own name is gone (and with it a self-link).
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).toBeNull();

    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0].textContent).toBe("Audit log");
    expect(headings[0].getAttribute("tabindex")).toBe("-1");
    expect(headings[0].hasAttribute("data-page-heading")).toBe(true);

    // No card around the title (§11): the meta line is the header's own.
    expect(screen.getByText("Every recorded action, newest first.")).toBeTruthy();

    // F22: the sentence about where access is enforced is gone. The 403 notice
    // is the page's one statement about permissions, and it is a notice.
    expect(screen.queryByText(/enforced by the API/)).toBeNull();
  });

  it("refetches with the query string of each filter and keeps offset at 0", async () => {
    listMock.mockImplementation(async params =>
      page(makeEvents(50), 123, params?.offset ?? 0)
    );
    render(<AuditLog />);

    await screen.findByText("asset-1");

    // Move off the first page, so every filter below has to reset it.
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(lastParams()).toEqual({ limit: 50, offset: 50 }));

    commitFilter("Actor", "root");
    await waitFor(() => expect(lastParams()).toEqual({ actor: "root", limit: 50, offset: 0 }));

    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "asset.delete" } });
    await waitFor(() =>
      expect(lastParams()).toEqual({ actor: "root", action: "asset.delete", limit: 50, offset: 0 })
    );

    commitFilter("Target", "cube");
    await waitFor(() =>
      expect(lastParams()).toEqual({
        actor: "root",
        action: "asset.delete",
        target: "cube",
        limit: 50,
        offset: 0,
      })
    );

    fireEvent.change(screen.getByLabelText("Since"), { target: { value: "2026-10-01" } });
    await waitFor(() =>
      expect(lastParams()).toEqual({
        actor: "root",
        action: "asset.delete",
        target: "cube",
        since: "2026-10-01",
        limit: 50,
        offset: 0,
      })
    );

    fireEvent.change(screen.getByLabelText("Until"), { target: { value: "2026-10-31" } });
    await waitFor(() =>
      expect(lastParams()).toEqual({
        actor: "root",
        action: "asset.delete",
        target: "cube",
        since: "2026-10-01",
        until: "2026-10-31",
        limit: 50,
        offset: 0,
      })
    );

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    await waitFor(() => expect(lastParams()).toEqual({ limit: 50, offset: 0 }));
  });

  it("offers the whole action vocabulary, labelled, and filters by the code", async () => {
    render(<AuditLog />);
    await screen.findByText("root");

    const action = screen.getByLabelText("Action") as HTMLSelectElement;
    // The option list is the label table's keys: the most common action on the
    // reference library is nameable at last, and the label is what a person reads.
    const option = within(action).getByRole("option", {
      name: "Created a project from a bundle",
    }) as HTMLOptionElement;
    expect(option.value).toBe("bundle.create");

    fireEvent.change(action, { target: { value: "bundle.create" } });
    await waitFor(() =>
      expect(lastParams()).toEqual({ action: "bundle.create", limit: 50, offset: 0 })
    );
  });

  it("pages with Previous/Next and labels the visible range", async () => {
    const total = 123;
    listMock.mockImplementation(async params => {
      const offset = params?.offset ?? 0;
      return page(makeEvents(Math.min(50, total - offset), offset), total, offset);
    });
    render(<AuditLog />);

    await screen.findByText("asset-1");
    expect(screen.getByText("Showing 1–50 of 123")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Showing 51–100 of 123");
    expect(lastParams()).toEqual({ limit: 50, offset: 50 });
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText("Showing 101–123 of 123");
    expect(lastParams()).toEqual({ limit: 50, offset: 100 });
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await screen.findByText("Showing 51–100 of 123");
    expect(lastParams()).toEqual({ limit: 50, offset: 50 });
  });

  it("says No entries for a loaded, empty log instead of a 0–0 range", async () => {
    listMock.mockResolvedValue(page([], 0));

    render(<AuditLog />);

    await screen.findByText("The audit log is empty");
    expect(screen.getByText("No entries")).toBeTruthy();
    // Nothing is filtered, so the empty state must not claim anything matches.
    expect(screen.queryByText(/match these filters/)).toBeNull();
    expect(screen.queryByText(/Filtered by/)).toBeNull();
  });

  it("names the filters when they are what emptied the table", async () => {
    listMock.mockImplementation(async params =>
      params?.actor ? page([], 0) : page([baseEvent], 1)
    );
    render(<AuditLog />);

    await screen.findByText("root");
    commitFilter("Actor", "nobody");

    await screen.findByText("No entries match these filters");
    expect(screen.getByText('Filtered by actor "nobody".')).toBeTruthy();
    expect(screen.getByText("No entries")).toBeTruthy();

    // The empty state's own way out clears the same filters the toolbar does.
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(lastParams()).toEqual({ limit: 50, offset: 0 }));
  });

  it("renders an unknown range while the first page is still loading", async () => {
    listMock.mockImplementation(() => new Promise<never>(() => {}));

    render(<AuditLog />);

    // "Showing 0–0 of 0" claimed a range the table did not hold; the en dash
    // says the range is not known yet.
    expect(screen.getByText("–")).toBeTruthy();
    expect(screen.queryByText(/Showing/)).toBeNull();
    expect((screen.getByRole("button", { name: "Previous" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Next" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("renders an admin notice for a 403 instead of the raw error", async () => {
    listMock.mockRejectedValue(new Error("Your role does not allow this action."));

    render(<AuditLog />);

    await screen.findByText("Administrator access required.");
    expect(screen.queryByText(/Your role does not allow this action/)).toBeNull();
    // A permission answer is not a failure: there is nothing to retry.
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    // ...and the range is still unknown, never 0–0 of 0.
    expect(screen.getByText("–")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("renders the message of any other failure, and offers Retry", async () => {
    listMock.mockRejectedValue(new Error("Audit store unavailable"));

    render(<AuditLog />);

    await screen.findByText("Audit store unavailable");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByText("–")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("keeps the last good page under the failure, and Retry re-runs the query", async () => {
    listMock.mockResolvedValueOnce(page([baseEvent], 1));
    listMock.mockRejectedValueOnce(new Error("Audit store unavailable"));
    render(<AuditLog />);

    await screen.findByText("root");

    fireEvent.change(screen.getByLabelText("Action"), { target: { value: "asset.create" } });
    await screen.findByText(/Audit store unavailable/);

    // The row is still on screen: a failed refresh is not an empty log.
    expect(screen.getByText("root")).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();
    expect(screen.getByText("Showing 1–1 of 1")).toBeTruthy();

    listMock.mockResolvedValueOnce(page([baseEvent], 1));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await waitFor(() => expect(screen.queryByText(/Audit store unavailable/)).toBeNull());
    expect(lastParams()).toEqual({ action: "asset.create", limit: 50, offset: 0 });
    expect(screen.getByText("root")).toBeTruthy();
  });

  it("renders an en dash for an empty Request cell, never a blank or a hyphen", async () => {
    // 56 of 455 rows on the reference library are written by a background task
    // and carry no request id at all (F23).
    listMock.mockResolvedValue(
      page([{ ...baseEvent, request_id: "", detail: null, action: "session.prune" }], 1)
    );

    render(<AuditLog />);

    const row = await waitFor(() => rowOf("Pruned expired sessions"));
    // Two unknown cells in this row: the Request and the Detail (no detail at all).
    expect(within(row).getAllByText("–")).toHaveLength(2);
    expect(within(row).queryByText("-")).toBeNull();
  });

  it("expands one row's detail to its pretty JSON, from one control", async () => {
    listMock.mockResolvedValue(page([{ ...baseEvent, detail: { count: 10 } }], 1));

    render(<AuditLog />);

    const show = await screen.findByRole("button", { name: "Show details: count 10" });
    expect(show.getAttribute("aria-expanded")).toBe("false");

    // The facts ARE the control, so the row carries exactly one tab stop.
    const row = show.closest("tr");
    if (row === null) throw new Error("the disclosure is not in a row");
    expect(within(row).getAllByRole("button")).toHaveLength(1);

    fireEvent.click(show);

    const hide = screen.getByRole("button", { name: "Hide details: count 10" });
    expect(hide.getAttribute("aria-expanded")).toBe("true");
    const detailId = hide.getAttribute("aria-controls");
    if (detailId === null) throw new Error("the disclosure controls nothing");
    expect(document.getElementById(detailId)?.textContent).toBe('{\n  "count": 10\n}');

    fireEvent.click(hide);
    expect(screen.getByRole("button", { name: "Show details: count 10" })).toBeTruthy();
    expect(screen.queryByText(/"count": 10/)).toBeNull();
  });

  it("reports an expired session through onUnauthorized", async () => {
    const onUnauthorized = vi.fn();
    listMock.mockRejectedValue(new UnauthorizedError());

    render(<AuditLog onUnauthorized={onUnauthorized} />);

    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
  });
});

/**
 * Source guard for the audit table's Detail cell: `index.css` must not give
 * `.table td.audit-detail-cell` its own `max-width`.
 *
 * The defect it catches: a px cap raised that cell's preferred width above the
 * remainder the colgroup leaves it, so `table-layout: auto` paid the deficit
 * out of the five declared columns and the ellipsised "what happened" columns
 * came back. The colgroup is now the only thing that sizes the column; a px cap
 * on the cell is that shave returning.
 *
 * SCOPE, stated so nobody assumes more than it checks: this scans the *source
 * text* of `index.css` and cannot see a cascade, specificity or a media query.
 * The real proof of the layout is the browser capture; this guard only keeps
 * the declaration from coming back unnoticed.
 */

/** The raw source with comments removed, so a comment's braces and examples
 *  cannot be mistaken for CSS. */
function withoutComments(sheet: string): string {
  return sheet.replace(/\/\*[\s\S]*?\*\//g, "");
}

/** The declaration body of the rule whose selector is exactly `selector`, or
 *  `null` when no such rule exists. Nested rules are matched by the same loop. */
function declarationsOf(sheet: string, selector: string): string | null {
  const text = withoutComments(sheet);
  for (const match of text.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    if (match[1].trim() === selector) return match[2];
  }
  return null;
}

/** The value a declaration body gives `property`, or `null` when it declares
 *  none. A missing rule is also `null`: it declares nothing. */
function declaredValue(declarations: string | null, property: string): string | null {
  if (declarations === null) return null;
  const match = declarations.match(new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`));
  return match === null ? null : match[1].trim();
}

describe("The audit Detail cell is sized by the colgroup, not a max-width", () => {
  const SELECTOR = ".table td.audit-detail-cell";

  it("declares no max-width on .table td.audit-detail-cell", () => {
    const body = declarationsOf(css, SELECTOR);
    // A parser that silently matched nothing would make the assertion below
    // pass forever, so an existing rule must carry declarations.
    if (body !== null) {
      expect(body.trim(), "the rule exists, so it declares something").not.toBe("");
    }
    expect(
      declaredValue(body, "max-width"),
      "a px max-width on the Detail cell lifts its preferred width above the colgroup's remainder, and table-layout: auto pays that deficit by shaving the five declared columns"
    ).toBeNull();
  });

  it("detects the cap wherever it is declared (the parser cannot rot)", () => {
    const withCap = `${SELECTOR} { max-width: 20rem; }`;
    expect(
      declaredValue(declarationsOf(withCap, SELECTOR), "max-width"),
      "the synthetic sheet is the exact defect this guard exists to catch"
    ).toBe("20rem");

    const withoutCap = `${SELECTOR} { overflow: hidden; }`;
    expect(declaredValue(declarationsOf(withoutCap, SELECTOR), "max-width")).toBeNull();
  });
});
