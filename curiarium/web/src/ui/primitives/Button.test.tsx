// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import Button from "./Button";
import { disabledWithReason } from "./disabled";

afterEach(() => cleanup());

describe("Button", () => {
  it("is a button named by its label, secondary by default", () => {
    render(<Button onClick={() => {}}>Save</Button>);

    const button = screen.getByRole("button", { name: "Save" });
    expect(button.getAttribute("type")).toBe("button");
    expect(button.className).toBe("btn btn-secondary");
  });

  it("renders the primary variant with className appended", () => {
    render(
      <Button variant="primary" className="shrink-0">
        Add files
      </Button>,
    );

    expect(screen.getByRole("button", { name: "Add files" }).className).toBe("btn btn-primary shrink-0");
  });

  it("renders the small size as btn-sm", () => {
    render(<Button size="sm">Extract</Button>);

    expect(screen.getByRole("button", { name: "Extract" }).className).toBe("btn btn-secondary btn-sm");
  });

  it("forwards an explicit submit type", () => {
    render(
      <form onSubmit={event => event.preventDefault()}>
        <Button type="submit">Sign in</Button>
      </form>,
    );

    expect(screen.getByRole("button", { name: "Sign in" }).getAttribute("type")).toBe("submit");
  });

  it("carries a disabled button's reason as its title", () => {
    render(
      <Button disabled reason="Select at least one row to dismiss">
        Dismiss
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Dismiss" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Select at least one row to dismiss");
  });

  it("does not fire a click while disabled", () => {
    const onClick = vi.fn();
    render(
      <Button disabled reason="No changes to save" onClick={onClick}>
        Save
      </Button>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("keeps its label while loading, natively disabled and busy", () => {
    render(<Button loading>Saving</Button>);

    const button = screen.getByRole("button", { name: "Saving" }) as HTMLButtonElement;
    // The 116 existing `disabled` assertions read the DOM property, so a busy
    // button has to keep the attribute, and it needs no reason.
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-busy")).toBe("true");
    expect(button.textContent).toBe("Saving");
    expect(button.title).toBe("");
    const spinner = button.querySelector(".spinner");
    expect(spinner).not.toBeNull();
    expect(spinner?.getAttribute("aria-hidden")).toBe("true");
  });

  it("lets an enabled button carry its own tooltip", () => {
    render(<Button title="Adds to the current project">Add</Button>);

    expect(screen.getByRole("button", { name: "Add" }).title).toBe("Adds to the current project");
  });

  it("takes a disabled state and its reason from disabledWithReason", () => {
    render(<Button {...disabledWithReason("Select at least one row to dismiss")}>Dismiss</Button>);

    const button = screen.getByRole("button", { name: "Dismiss" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Select at least one row to dismiss");
  });

  it("stays enabled when disabledWithReason has nothing to say", () => {
    render(<Button {...disabledWithReason(null)}>Dismiss</Button>);

    expect(screen.getByRole("button", { name: "Dismiss" })).toHaveProperty("disabled", false);
  });
});
