import { describe, expect, it } from "vitest";

import { formatCount, formatUnknown } from "./unknown";

describe("formatUnknown", () => {
  it("keeps a known value, trimmed", () => {
    expect(formatUnknown("Ada")).toBe("Ada");
    expect(formatUnknown("  Ada Lovelace \n")).toBe("Ada Lovelace");
  });

  it("says Not set for a blank, null or absent value", () => {
    expect(formatUnknown("  ")).toBe("Not set");
    expect(formatUnknown("")).toBe("Not set");
    expect(formatUnknown(null)).toBe("Not set");
    expect(formatUnknown(undefined)).toBe("Not set");
  });

  it("is the only spelling of an unknown string", () => {
    const retired = ["Not recorded", "No notes yet", "No preview", "-"];

    for (const value of ["Ada", "", "  ", null, undefined]) {
      expect(retired).not.toContain(formatUnknown(value));
    }
  });
});

describe("formatCount", () => {
  it("prints a finite number, zero included, because zero is a fact", () => {
    expect(formatCount(0)).toBe("0");
    expect(formatCount(7)).toBe("7");
  });

  it("prints an en dash for an unknown count, never 0 and never a blank", () => {
    expect(formatCount(null)).toBe("\u2013");
    expect(formatCount(undefined)).toBe("\u2013");
    expect(formatCount(Number.NaN)).toBe("\u2013");
    expect(formatCount(Number.POSITIVE_INFINITY)).toBe("\u2013");
  });

  it("never produces one of the retired spellings", () => {
    const retired = ["Not recorded", "No notes yet", "No preview", "-", ""];

    for (const value of [0, 7, null, undefined]) {
      expect(retired).not.toContain(formatCount(value));
    }
  });
});
