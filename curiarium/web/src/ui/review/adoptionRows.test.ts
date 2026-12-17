import { describe, expect, it } from "vitest";
import {
  adoptDoorLabel,
  adoptionFileSummary,
  bulkAdoptLabel,
  unreadableFootnote,
} from "./adoptionRows";

describe("adoptDoorLabel", () => {
  it("is singular for one file and plural otherwise", () => {
    expect(adoptDoorLabel(0)).toBe("Add 0 files");
    expect(adoptDoorLabel(1)).toBe("Add 1 file");
    expect(adoptDoorLabel(2)).toBe("Add 2 files");
    expect(adoptDoorLabel(3)).toBe("Add 3 files");
  });
});

describe("bulkAdoptLabel", () => {
  it("is singular for one project and plural otherwise", () => {
    expect(bulkAdoptLabel(0)).toBe("Add files in 0 projects");
    expect(bulkAdoptLabel(1)).toBe("Add files in 1 project");
    expect(bulkAdoptLabel(2)).toBe("Add files in 2 projects");
    expect(bulkAdoptLabel(3)).toBe("Add files in 3 projects");
  });
});

describe("adoptionFileSummary", () => {
  it("counts the files waiting in singular and plural", () => {
    expect(adoptionFileSummary(0)).toBe("0 files waiting to be adopted");
    expect(adoptionFileSummary(1)).toBe("1 file waiting to be adopted");
    expect(adoptionFileSummary(2)).toBe("2 files waiting to be adopted");
    expect(adoptionFileSummary(12)).toBe("12 files waiting to be adopted");
  });
});

describe("unreadableFootnote", () => {
  it("is null when no project's folder is unmeasurable", () => {
    expect(unreadableFootnote(0)).toBeNull();
  });

  it("is singular for one project", () => {
    expect(unreadableFootnote(1)).toBe("1 project's folder cannot be measured");
  });

  it("is plural for more than one project", () => {
    expect(unreadableFootnote(2)).toBe("2 projects' folders cannot be measured");
    expect(unreadableFootnote(3)).toBe("3 projects' folders cannot be measured");
  });
});
