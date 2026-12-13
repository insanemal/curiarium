// A freshly fetched list is primed before it renders: `collectFilePaths` decides
// which rels the server can sign and `primeListGrants` mints them, so the first
// `<img src>` for a generated preview is already a signed PNG URL
// (`/thumb/<id>.png?v=<thumb_version>&sig=<grant>`) instead of a plain one that
// 401s. The transport is stubbed here, the same way `fileGrants.test.ts` does
// it, so the filter and the cache are the real ones.
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  configureGrantMinter,
  grantedFileUrl,
  rememberGrants,
  resetFileGrants,
  type Grant,
} from "../fileGrants";

import { collectFilePaths, primeListGrants } from "./grantPriming";

const GRANT_TTL_SECONDS = 60;

/** A server-shaped grant: the path, plus the `sig` a render carries in `?`. */
function grantFor(rel: string): Grant {
  return {
    path: rel,
    url: `${rel}${rel.includes("?") ? "&" : "?"}sig=signed-grant`,
    expires_at: Math.floor(Date.now() / 1000) + GRANT_TTL_SECONDS,
  };
}

/** Everything the minter was asked for, one entry per batch. */
let minterCalls: string[][];

/** Installs a minter that records its batches and signs everything it is given. */
function installGrantMinter(): void {
  configureGrantMinter(async paths => {
    minterCalls.push([...paths]);
    rememberGrants(paths.map(grantFor));
  });
}

beforeEach(() => {
  resetFileGrants();
  minterCalls = [];
  installGrantMinter();
});

afterEach(() => {
  configureGrantMinter(null);
  resetFileGrants();
});

/** A list row shaped like the API's asset/project summary. */
function row(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "a1",
    url: "/file/a1/model.stl",
    thumb_url: "/thumb/a1.png?v=3",
    ...overrides,
  };
}

describe("collectFilePaths", () => {
  it("keeps a generated PNG thumbnail, its cache-buster query intact", () => {
    expect(collectFilePaths([row()])).toEqual(["/file/a1/model.stl", "/thumb/a1.png?v=3"]);
  });

  it("keeps a PNG cover thumb and a prepared-print url", () => {
    expect(
      collectFilePaths([
        row({
          thumb_url: null,
          cover_thumb_url: "/thumb/cover.png",
          prepared_print: { url: "/asset/a1/prepared-print" },
        }),
      ]),
    ).toEqual(["/file/a1/model.stl", "/thumb/cover.png", "/asset/a1/prepared-print"]);
  });

  it("drops a foreign url and any shape the server will not sign", () => {
    expect(
      collectFilePaths([
        row({
          url: "https://example.com/x.png",
          thumb_url: "/thumb/a1.webp",
          slicer_url: "/asset/a1/download",
          cover_thumb_url: "/thumb/a1.png",
        }),
      ]),
    ).toEqual(["/thumb/a1.png"]);
  });

  it("returns nothing for a non-list payload", () => {
    expect(collectFilePaths(null)).toEqual([]);
    expect(collectFilePaths({ items: [row()] })).toEqual([]);
    expect(collectFilePaths(["not a row"])).toEqual([]);
  });
});

describe("primeListGrants", () => {
  it("mints a grant for every PNG thumb before the list renders, and the primed url carries its sig", async () => {
    await primeListGrants([
      row({ id: "a1", url: "/file/a1/model.stl", thumb_url: "/thumb/a1.png?v=6" }),
      row({ id: "a2", url: "/file/a2/model.stl", thumb_url: "/thumb/a2.png?v=1" }),
    ]);

    expect(minterCalls).toEqual([
      [
        "/file/a1/model.stl",
        "/thumb/a1.png?v=6",
        "/file/a2/model.stl",
        "/thumb/a2.png?v=1",
      ],
    ]);

    // What the `<img src>` resolves to once the grant lands: the PNG path, its
    // `v` cache-buster, plus the grant in `?sig=`.
    expect(grantedFileUrl("/thumb/a1.png?v=6")).toBe("/thumb/a1.png?v=6&sig=signed-grant");
    expect(grantedFileUrl("/thumb/a2.png?v=1")).toBe("/thumb/a2.png?v=1&sig=signed-grant");
  });

  it("keeps the legacy JPEG thumb signable for a card the PNG pipeline never covered", async () => {
    await primeListGrants([row({ thumb_url: "/thumb/a1.jpg?v=2" })]);

    expect(minterCalls).toEqual([["/file/a1/model.stl", "/thumb/a1.jpg?v=2"]]);
    expect(grantedFileUrl("/thumb/a1.jpg?v=2")).toBe("/thumb/a1.jpg?v=2&sig=signed-grant");
  });

  it("mints nothing for a list with no grantable field", async () => {
    await expect(primeListGrants([])).resolves.toBeUndefined();
    await expect(
      primeListGrants([{ id: "a1", thumb_url: "https://example.com/x.png", url: null }]),
    ).resolves.toBeUndefined();

    expect(minterCalls).toEqual([]);
  });

  it("mints nothing when no minter is configured", async () => {
    configureGrantMinter(null);

    await expect(primeListGrants([row()])).resolves.toBeUndefined();

    expect(minterCalls).toEqual([]);
    expect(grantedFileUrl("/thumb/a1.png?v=3")).toBeNull();
  });
});
