// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import Select from "./Select";

afterEach(() => cleanup());

const ROLES = (
  <>
    <option value="">Any</option>
    <option value="viewer">Viewer</option>
    <option value="editor">Editor</option>
  </>
);

describe("Select", () => {
  it("is a combobox named by its label, with its options rendered", () => {
    render(
      <Select label="Role" value="" onChange={() => {}}>
        {ROLES}
      </Select>,
    );

    const select = screen.getByRole("combobox", { name: "Role" }) as HTMLSelectElement;
    expect(select.tagName).toBe("SELECT");
    expect(select.options).toHaveLength(3);
    expect(screen.getByText("Role").className).toBe("select-k");
  });

  it("lets the aria-label win over the visible setting name", () => {
    render(
      <Select label="Role" ariaLabel="Role for bill" value="editor" onChange={() => {}}>
        {ROLES}
      </Select>,
    );

    expect(screen.getByRole("combobox", { name: "Role for bill" })).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Role" })).toBeNull();
    // The visible name stays on screen; only the accessible name moves.
    expect(screen.getByText("Role").className).toBe("select-k");
  });

  it("changes value through the native select", () => {
    const onChange = vi.fn();
    render(
      <Select label="Role" value="" onChange={onChange}>
        {ROLES}
      </Select>,
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Role" }), { target: { value: "editor" } });
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("disables the control and explains itself on the wrapper", () => {
    render(
      <Select label="Role" value="" disabled reason="Only an admin can change roles" onChange={() => {}}>
        {ROLES}
      </Select>,
    );

    const select = screen.getByRole("combobox", { name: "Role" }) as HTMLSelectElement;
    expect(select.disabled).toBe(true);
    expect(select.closest("label")?.title).toBe("Only an admin can change roles");
  });
});
