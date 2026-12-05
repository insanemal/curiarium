import { describe, expect, it } from "vitest";

import { detailFacts, detailJson } from "./auditDetail";

describe("detailFacts", () => {
  it("renders a one-key detail as `key value`", () => {
    expect(detailFacts({ count: 10 })).toBe("count 10");
    expect(detailFacts({ steps: 1 })).toBe("steps 1");
  });

  it("joins the measured shapes' keys with a middot, in the API's order", () => {
    // The four shapes the reference library actually holds.
    expect(detailFacts({ client_ip: "10.0.0.5", kind: "break-glass" })).toBe(
      "client_ip 10.0.0.5 · kind break-glass"
    );
    expect(
      detailFacts({ method: "cephfs_snapdir", pruned: 0, reason: "scheduled" })
    ).toBe("method cephfs_snapdir · pruned 0 · reason scheduled");
    expect(
      detailFacts({ steps: 1, target: "import", workflow: "library-scan" })
    ).toBe("steps 1 · target import · workflow library-scan");
  });

  it("keeps a zero, which is a fact, and prints booleans as words-free values", () => {
    // `pruned: 0` means the retention removed nothing - never drop it, never
    // turn it into an unknown.
    expect(detailFacts({ pruned: 0, reused: false })).toBe("pruned 0 · reused false");
  });

  it("says nothing when there is no detail, and leaves the dash to the caller", () => {
    // The Audit log renders its one en dash (F23); inventing a second spelling
    // here is how a cell starts saying "none" and "–" in the same table.
    expect(detailFacts(null)).toBe("");
    expect(detailFacts(undefined)).toBe("");
    expect(detailFacts({})).toBe("");
  });

  it("summarises an array by its length and an object by its JSON", () => {
    expect(detailFacts({ steps: [1, 2, 3] })).toBe("steps 3 items");
    expect(detailFacts({ steps: [1] })).toBe("steps 1 item");
    expect(detailFacts({ steps: [] })).toBe("steps 0 items");
    expect(detailFacts({ nested: { a: 1 } })).toBe('nested {"a":1}');
  });

  it("names a null value instead of dropping the key", () => {
    // `destructive.snapshot_missed` carries `error: null` on a clean miss.
    expect(detailFacts({ error: null })).toBe("error null");
  });

  it("prints a string value verbatim, spaces and all", () => {
    expect(detailFacts({ name: "pre-delete 2026-11-30" })).toBe(
      "name pre-delete 2026-11-30"
    );
  });
});

describe("detailJson", () => {
  it("pretty-prints the whole detail for the expanded row", () => {
    // Two-space indent, stable key order: the same bytes the API sent, readable.
    expect(detailJson({ count: 2, reason: "scheduled" })).toBe(
      '{\n  "count": 2,\n  "reason": "scheduled"\n}'
    );
  });

  it("has nothing to print when there is no detail", () => {
    expect(detailJson(null)).toBe("");
    expect(detailJson(undefined)).toBe("");
  });

  it("keeps a nested shape whole, unlike the one-line summary", () => {
    expect(detailJson({ steps: [1, 2] })).toBe('{\n  "steps": [\n    1,\n    2\n  ]\n}');
  });
});
