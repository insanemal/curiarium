// @vitest-environment jsdom
import { useState, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import type {
  VocabularyAddListReport,
  VocabularyDecision,
  VocabularyDecisionResult,
  VocabularyKind,
} from "../../lib/api/vocabulary";
import VocabularyAddListDialog from "./VocabularyAddListDialog";

/** The AC-1 fixture: a five-line paste that ended every way one paste can. */
const AC1: VocabularyAddListReport = {
  lines: 5,
  added: 2,
  already_exist: 1,
  duplicates_in_paste: 1,
  blanks: 1,
  invalid: [],
};

const CLEAN: VocabularyAddListReport = {
  lines: 3,
  added: 3,
  already_exist: 0,
  duplicates_in_paste: 0,
  blanks: 0,
  invalid: [],
};

function resultWith(report: VocabularyAddListReport): VocabularyDecisionResult {
  return { batch: "batch-1", changed: [], add_list: report };
}

/**
 * The dialog reads `actionError` from the hook and keeps its own `attempted`
 * flag; this harness plays the hook, so a `decide` that answers null sets the
 * sentence the operator would see and nothing else touches it.
 */
function Harness({
  kind = "maker",
  decide,
  onClose = () => {},
}: {
  kind?: VocabularyKind;
  decide: (decision: VocabularyDecision) => Promise<VocabularyDecisionResult | null>;
  onClose?: () => void;
}): ReactElement {
  const [actionError, setActionError] = useState<string | null>(null);
  return (
    <VocabularyAddListDialog
      kind={kind}
      actionError={actionError}
      onDecide={async decision => {
        const outcome = await decide(decision);
        setActionError(outcome === null ? "Failed to record the decision." : null);
        return outcome;
      }}
      onClose={onClose}
    />
  );
}

/** The paste box, by the label the dialog gives it. */
function pasteBox(): HTMLElement {
  return screen.getByRole("textbox", { name: "Names, one per line" });
}

function submitButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: "Add names" }) as HTMLButtonElement;
}

afterEach(cleanup);

describe("VocabularyAddListDialog", () => {
  it("heads the dialog with the kind it is adding", () => {
    render(<Harness decide={async () => resultWith(CLEAN)} />);
    expect(screen.getByRole("dialog", { name: "Add a list of makers" })).toBeTruthy();
    cleanup();

    render(<Harness kind="system" decide={async () => resultWith(CLEAN)} />);
    expect(screen.getByRole("dialog", { name: "Add a list of systems" })).toBeTruthy();
  });

  it("asks for the maker on the systems queue only", () => {
    render(<Harness decide={async () => resultWith(CLEAN)} />);
    expect(screen.queryByRole("textbox", { name: "Maker (optional)" })).toBeNull();
    cleanup();

    render(<Harness kind="system" decide={async () => resultWith(CLEAN)} />);
    expect(screen.getByRole("textbox", { name: "Maker (optional)" })).toBeTruthy();
  });

  it("posts one raw line per name for a makers paste and never a maker", async () => {
    const posted: VocabularyDecision[] = [];
    render(
      <Harness
        decide={async decision => {
          posted.push(decision);
          return resultWith(CLEAN);
        }}
      />,
    );

    fireEvent.change(pasteBox(), {
      target: { value: "  Grimhollow Forge  \nKestrel Works\nMoth Studio\n" },
    });
    fireEvent.click(submitButton());

    await waitFor(() => expect(posted).toHaveLength(1));
    // The web is not a normaliser: the raw line goes on the wire and the server
    // strips it. One trailing newline terminates the third line and adds no fourth.
    expect(posted[0]).toEqual({
      action: "add_list",
      kind: "maker",
      names: ["  Grimhollow Forge  ", "Kestrel Works", "Moth Studio"],
    });
    expect("maker" in posted[0]).toBe(false);
  });

  it("posts the maker with a systems paste, and omits it when the box is blank", async () => {
    const posted: VocabularyDecision[] = [];
    render(
      <Harness
        kind="system"
        decide={async decision => {
          posted.push(decision);
          return resultWith(CLEAN);
        }}
      />,
    );

    fireEvent.change(pasteBox(), { target: { value: "Forge MK2\nForge MK3" } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]).toEqual({
      action: "add_list",
      kind: "system",
      names: ["Forge MK2", "Forge MK3"],
    });
    expect("maker" in posted[0]).toBe(false);

    fireEvent.change(screen.getByRole("textbox", { name: "Maker (optional)" }), {
      target: { value: "Grimhollow Forge" },
    });
    fireEvent.click(submitButton());
    await waitFor(() => expect(posted).toHaveLength(2));
    expect(posted[1]).toEqual({
      action: "add_list",
      kind: "system",
      names: ["Forge MK2", "Forge MK3"],
      maker: "Grimhollow Forge",
    });
  });

  it("refuses a paste above the cap in the server's own words and never posts it", () => {
    const decide = vi.fn(async () => resultWith(CLEAN));
    render(<Harness decide={decide} />);

    const text = Array.from({ length: 501 }, (_, index) => `Name ${index + 1}`).join("\n");
    fireEvent.change(pasteBox(), { target: { value: text } });

    // The sentence is on screen, not only in a tooltip, and it is the one the
    // server would answer with - so the operator reads the same refusal either way.
    expect(screen.getByText("one paste can name at most 500 lines; this one named 501")).toBeTruthy();
    expect(submitButton().disabled).toBe(true);
    expect(submitButton().getAttribute("title")).toContain(
      "one paste can name at most 500 lines",
    );

    fireEvent.click(submitButton());
    expect(decide).not.toHaveBeenCalled();
  });

  it("refuses an empty paste and says why", () => {
    const decide = vi.fn(async () => resultWith(CLEAN));
    render(<Harness decide={decide} />);

    expect(screen.getByText("Enter at least one name first")).toBeTruthy();
    expect(submitButton().disabled).toBe(true);
    fireEvent.click(submitButton());
    expect(decide).not.toHaveBeenCalled();
  });

  it("says a failed paste inside the dialog, never behind the scrim", async () => {
    render(<Harness decide={async () => null} />);

    fireEvent.change(pasteBox(), { target: { value: "Kestrel Works" } });
    fireEvent.click(submitButton());

    const dialog = screen.getByRole("dialog", { name: "Add a list of makers" });
    await waitFor(() => expect(within(dialog).getByRole("alert")).toBeTruthy());
    expect(within(dialog).getByRole("alert").textContent).toBe("Failed to record the decision.");
  });

  it("reports the counts the paste produced and stays open", async () => {
    render(<Harness decide={async () => resultWith(AC1)} />);

    fireEvent.change(pasteBox(), {
      target: { value: "Grimhollow Forge\nKestrel Works\nKestrel Works\n\nMoth Studio" },
    });
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe(
        "Added 2 names \u00b7 1 already exists \u00b7 1 duplicate in this paste \u00b7 1 blank line ignored",
      ),
    );
    expect(screen.getByRole("dialog", { name: "Add a list of makers" })).toBeTruthy();
  });

  it("lists each refused line by number only, never by name", async () => {
    const report: VocabularyAddListReport = {
      lines: 3,
      added: 1,
      already_exist: 0,
      duplicates_in_paste: 0,
      blanks: 0,
      invalid: [
        { line: 2, reason: "too_long" },
        { line: 3, reason: "control_character" },
      ],
    };
    render(<Harness decide={async () => resultWith(report)} />);

    fireEvent.change(pasteBox(), { target: { value: "Kestrel Works\nlong\nbad" } });
    fireEvent.click(submitButton());

    await waitFor(() =>
      expect(screen.getAllByRole("listitem").map(item => item.textContent)).toEqual([
        "Line 2: longer than 200 characters",
        "Line 3: contains a control character",
      ]),
    );
  });

  it("refuses Done and Escape while a paste is in flight, then reports and closes", async () => {
    // The hook has no in-flight lock, so a dismiss mid-paste would lose the report
    // and a reopened dialog could post a second paste concurrently.
    const onClose = vi.fn();
    const answers: Array<(result: VocabularyDecisionResult | null) => void> = [];
    render(
      <Harness
        onClose={onClose}
        decide={() =>
          new Promise<VocabularyDecisionResult | null>(resolve => {
            answers.push(resolve);
          })
        }
      />,
    );

    fireEvent.change(pasteBox(), { target: { value: "Kestrel Works" } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(answers).toHaveLength(1));

    // Both close doors are locked while the paste is out: Done says why it cannot
    // act, and Escape is consumed by the Dialog and ignored.
    const done = screen.getByRole("button", { name: "Done" }) as HTMLButtonElement;
    expect(done.disabled).toBe(true);
    expect(done.getAttribute("title")).toContain("Wait for this paste to finish");
    expect(submitButton().disabled).toBe(true);
    fireEvent.click(done);
    fireEvent.keyDown(document.querySelector<HTMLElement>(".scrim") ?? done, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "Add a list of makers" })).toBeTruthy();

    // The answer lands: the report shows, the doors open again, and Done closes.
    await act(async () => {
      answers[0]?.(resultWith(CLEAN));
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Added 3 names"));
    const doneAfter = screen.getByRole("button", { name: "Done" }) as HTMLButtonElement;
    expect(doneAfter.disabled).toBe(false);
    fireEvent.click(doneAfter);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes from its Done door", () => {
    const onClose = vi.fn();
    render(<Harness decide={async () => resultWith(CLEAN)} onClose={onClose} />);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
