import { describe, expect, it } from "vitest";

import {
  AUDIT_PATH,
  HOME_PATH,
  REVIEW_QUEUE_KEYS,
  assetHref,
  folderHref,
  libraryHref,
  parseRoute,
  projectHref,
  projectsHref,
  redirectFor,
  reviewHref,
  routeKey,
  settingsHref,
  unfiledHref,
  type ReviewQueueKey,
  type Route,
} from "./route";

/** The eight queue keys spelled out, so the parser's data and this list are
 *  compared rather than one being read off the other. */
const QUEUE_KEYS: ReviewQueueKey[] = [
  "bundles",
  "imports",
  "missing",
  "trash",
  "operations",
  "vocabulary",
  "placement",
  "adoptions",
];

/** One row of the URL map: a path and the destination it names. */
type MapRow = [pathname: string, route: Route];

function parsesAs(rows: MapRow[]): void {
  for (const [pathname, route] of rows) expect(parseRoute(pathname)).toEqual(route);
}

describe("parseRoute", () => {
  it("parses the root and its empty spelling as the Library's all scope", () => {
    parsesAs([
      ["/", { name: "library", scope: "all" }],
      ["", { name: "library", scope: "all" }],
    ]);
  });

  it("parses every Library address", () => {
    parsesAs([
      ["/library", { name: "library", scope: "all" }],
      ["/library/unfiled", { name: "library", scope: "unfiled" }],
      ["/library/folders/12", { name: "library", scope: "folder", folderId: "12" }],
    ]);
  });

  it("parses the Projects root and a project id", () => {
    parsesAs([
      ["/projects", { name: "projects", projectId: null }],
      ["/projects/abc", { name: "projects", projectId: "abc" }],
    ]);
  });

  it("parses a known review queue, the bare Review destination and an unknown queue token", () => {
    // An unknown queue is still a request for Review: the set of queues a
    // session may open is a permission question the URL cannot answer, so the
    // token collapses to "the role's first visible queue" instead of notFound.
    parsesAs([
      ["/review/operations", { name: "review", queue: "operations" }],
      ["/review/placement", { name: "review", queue: "placement" }],
      ["/review/adoptions", { name: "review", queue: "adoptions" }],
      ["/review", { name: "review", queue: null }],
      ["/review/bogus", { name: "review", queue: null }],
    ]);
  });

  it("parses the Settings root and a section token", () => {
    parsesAs([
      ["/settings", { name: "settings", section: null }],
      ["/settings/theme", { name: "settings", section: "theme" }],
    ]);
  });

  it("parses the Audit destination", () => {
    parsesAs([["/audit", { name: "audit" }]]);
  });

  it("returns notFound for a path the map does not name", () => {
    for (const pathname of [
      "/nope",
      // A folder scope with no id is not a folder, and no neighbour either.
      "/library/folders",
      "/library/unfiled/extra",
      "/settings/a/b",
      "/projects/a/b",
      "/audit/x",
    ]) {
      expect(parseRoute(pathname)).toEqual({ name: "notFound", pathname });
    }
  });

  it("decodes a formatted id back to the id it was formatted from", () => {
    // The `%2F` round trip: a folder id may contain the separator.
    expect(parseRoute(folderHref("a/b"))).toEqual({
      name: "library",
      scope: "folder",
      folderId: "a/b",
    });
  });

  it("keeps a malformed escape raw instead of throwing", () => {
    // A hostile URL must produce a route, never an exception that would take
    // the whole render down.
    expect(() => parseRoute("/library/folders/%E0%A4%A")).not.toThrow();
    expect(parseRoute("/library/folders/%E0%A4%A")).toEqual({
      name: "library",
      scope: "folder",
      folderId: "%E0%A4%A",
    });
  });

  it("parses trailing and doubled separators like the canonical path", () => {
    expect(parseRoute("/library/")).toEqual(parseRoute("/library"));
    expect(parseRoute("/library//unfiled")).toEqual(parseRoute("/library/unfiled"));
  });
});

describe("href formatters", () => {
  it("round-trips every href back to the route it formats", () => {
    expect(HOME_PATH).toBe("/library");
    expect(AUDIT_PATH).toBe("/audit");

    const rows: MapRow[] = [
      [libraryHref(), { name: "library", scope: "all" }],
      [unfiledHref(), { name: "library", scope: "unfiled" }],
      [folderHref("12"), { name: "library", scope: "folder", folderId: "12" }],
      [folderHref("my folder"), { name: "library", scope: "folder", folderId: "my folder" }],
      [folderHref("a/b"), { name: "library", scope: "folder", folderId: "a/b" }],
      [projectsHref(), { name: "projects", projectId: null }],
      [projectHref("abc"), { name: "projects", projectId: "abc" }],
      [settingsHref(), { name: "settings", section: null }],
      [settingsHref("theme"), { name: "settings", section: "theme" }],
      [assetHref("abc"), { name: "asset", assetId: "abc" }],
      // An id may contain the separator, the same way a folder id may.
      [assetHref("a/b"), { name: "asset", assetId: "a/b" }],
      [AUDIT_PATH, { name: "audit" }],
    ];
    for (const key of QUEUE_KEYS) rows.push([reviewHref(key), { name: "review", queue: key }]);

    // Settings' root formatting is also what a null section must produce.
    expect(settingsHref(null)).toBe(settingsHref());
    parsesAs(rows);
  });

  it("covers exactly the eight review queues", () => {
    expect(REVIEW_QUEUE_KEYS).toEqual(QUEUE_KEYS);
    for (const key of QUEUE_KEYS) expect(reviewHref(key)).toBe(`/review/${key}`);
    expect(reviewHref("placement")).toBe("/review/placement");
    expect(reviewHref("adoptions")).toBe("/review/adoptions");
    expect(parseRoute("/review/placement")).toEqual({ name: "review", queue: "placement" });
  });

  it("the asset href round-trips and the bundle prefix is not a page", () => {
    // The detail page lives under the SINGULAR prefix: `/assets/` is nginx's
    // `location /assets/` for the hashed bundle, so `/assets/<id>` would answer
    // 404 outside the app (see `assetHref` and ADR 0013).
    expect(assetHref("abc")).toBe("/asset/abc");
    expect(parseRoute(assetHref("abc"))).toEqual({ name: "asset", assetId: "abc" });

    // `/assets/...` and a page with no id or a second segment are all notFound.
    for (const pathname of ["/assets/abc", "/asset", "/asset/a/b"]) {
      expect(parseRoute(pathname)).toEqual({ name: "notFound", pathname });
    }

    // Two asset pages are one destination: jumping between rows must not
    // remount the screen that shows them.
    expect(routeKey(parseRoute("/asset/abc"))).toBe(routeKey(parseRoute("/asset/xyz")));
  });
});

describe("routeKey", () => {
  it("is one key per destination, whatever the destination is showing", () => {
    const library = routeKey(parseRoute("/library"));
    expect(routeKey(parseRoute("/library/folders/12"))).toBe(library);
    expect(routeKey(parseRoute("/library/unfiled"))).toBe(library);

    const projects = routeKey(parseRoute("/projects"));
    expect(routeKey(parseRoute("/projects/abc"))).toBe(projects);

    const review = routeKey(parseRoute("/review"));
    expect(routeKey(parseRoute("/review/trash"))).toBe(review);

    const settings = routeKey(parseRoute("/settings"));
    expect(routeKey(parseRoute("/settings/theme"))).toBe(settings);
    expect(routeKey(parseRoute("/settings/users"))).toBe(settings);

    const asset = routeKey(parseRoute("/asset/abc"));
    expect(routeKey(parseRoute("/asset/xyz"))).toBe(asset);
  });

  it("gives every destination a key of its own", () => {
    const keys = ["/library", "/projects", "/review", "/settings", "/audit", "/asset/abc"].map(
      pathname => routeKey(parseRoute(pathname)),
    );
    expect(keys).toEqual(["library", "projects", "review", "settings", "audit", "asset"]);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("keys notFound per pathname", () => {
    const one = routeKey(parseRoute("/nope"));
    const other = routeKey(parseRoute("/audit/x"));
    expect(one).not.toBe(other);
    // The same pathname is the same key, so a re-render of one broken URL does
    // not remount the boundary that is already showing it.
    expect(routeKey(parseRoute("/nope"))).toBe(one);
  });
});

describe("redirectFor", () => {
  it("sends the root to the Library home", () => {
    expect(redirectFor("/")).toBe(HOME_PATH);
  });

  it("canonicalises repeated and trailing separators", () => {
    expect(redirectFor("/library/")).toBe("/library");
    expect(redirectFor("/library//unfiled")).toBe("/library/unfiled");
  });

  it("returns null for a path that already is canonical", () => {
    // No redirect means no history entry: the address bar is left alone.
    expect(redirectFor("/library")).toBeNull();
    expect(redirectFor("/review/operations")).toBeNull();
    expect(redirectFor("/audit")).toBeNull();
  });
});
