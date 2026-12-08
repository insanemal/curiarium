// GENERATED FILE - do not edit by hand.
//
// Rendered from curiarium/api/extension_policy.py by
// `curiarium/scripts/gen_extension_table.py`; `make verify-version` runs it with
// `--check` and refuses a stale copy. `.ts` and not `.json` because the web
// tsconfig has no `resolveJsonModule` and the tree has no `@types/node` - nothing
// here reads a file at build time. The table is the single vocabulary: a role, a
// media type and four capabilities per suffix, from which `lib/extensionTable.ts`
// derives every set this app uses. `suffix` carries its leading dot.

export type ExtensionRole = "model" | "image" | "text" | "archive" | "other";

export interface ExtensionRow {
  readonly suffix: string;
  readonly role: ExtensionRole;
  readonly mediaType: string | null;
  readonly viewer: boolean;
  readonly coverPreview: boolean;
  readonly thumb: boolean;
  readonly inline: boolean;
  readonly importable: boolean;
  readonly mimeOverride: boolean;
  readonly wireRank: number | null;
}

export const EXTENSION_ROWS: readonly ExtensionRow[] = [
  { "suffix": ".3dm", "role": "model", "mediaType": "application/octet-stream", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": true, "wireRank": 5 },
  { "suffix": ".3mf", "role": "model", "mediaType": "model/3mf", "viewer": true, "coverPreview": true, "thumb": true, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 0 },
  { "suffix": ".bmp", "role": "image", "mediaType": "image/bmp", "viewer": false, "coverPreview": false, "thumb": true, "inline": true, "importable": true, "mimeOverride": false, "wireRank": 21 },
  { "suffix": ".css", "role": "other", "mediaType": "text/css", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".ctb", "role": "model", "mediaType": null, "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 8 },
  { "suffix": ".eot", "role": "other", "mediaType": "application/vnd.ms-fontobject", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".gif", "role": "image", "mediaType": "image/gif", "viewer": false, "coverPreview": false, "thumb": true, "inline": true, "importable": true, "mimeOverride": false, "wireRank": 20 },
  { "suffix": ".htm", "role": "text", "mediaType": "text/html", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".html", "role": "text", "mediaType": "text/html", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".ico", "role": "other", "mediaType": "image/vnd.microsoft.icon", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".jfif", "role": "other", "mediaType": "image/jpeg", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".jpeg", "role": "image", "mediaType": "image/jpeg", "viewer": false, "coverPreview": false, "thumb": true, "inline": true, "importable": true, "mimeOverride": false, "wireRank": 18 },
  { "suffix": ".jpg", "role": "image", "mediaType": "image/jpeg", "viewer": false, "coverPreview": false, "thumb": true, "inline": true, "importable": true, "mimeOverride": false, "wireRank": 17 },
  { "suffix": ".js", "role": "other", "mediaType": "text/javascript", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".json", "role": "other", "mediaType": "application/json", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".lbrn", "role": "model", "mediaType": null, "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 7 },
  { "suffix": ".lbrn2", "role": "model", "mediaType": null, "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 6 },
  { "suffix": ".lys", "role": "model", "mediaType": null, "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 11 },
  { "suffix": ".map", "role": "other", "mediaType": "application/json", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".md", "role": "text", "mediaType": "text/markdown", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".mjs", "role": "other", "mediaType": "text/javascript", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".obj", "role": "model", "mediaType": "model/obj", "viewer": true, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 2 },
  { "suffix": ".pdf", "role": "text", "mediaType": "application/pdf", "viewer": false, "coverPreview": false, "thumb": false, "inline": true, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".png", "role": "image", "mediaType": "image/png", "viewer": false, "coverPreview": false, "thumb": true, "inline": true, "importable": true, "mimeOverride": false, "wireRank": 16 },
  { "suffix": ".pwma", "role": "model", "mediaType": null, "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 10 },
  { "suffix": ".pwmx", "role": "model", "mediaType": null, "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 9 },
  { "suffix": ".rtf", "role": "text", "mediaType": "application/rtf", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".scad", "role": "model", "mediaType": null, "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 14 },
  { "suffix": ".sl1", "role": "model", "mediaType": null, "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 12 },
  { "suffix": ".sl1s", "role": "model", "mediaType": null, "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 13 },
  { "suffix": ".step", "role": "model", "mediaType": "model/step", "viewer": true, "coverPreview": true, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 3 },
  { "suffix": ".stl", "role": "model", "mediaType": "model/stl", "viewer": true, "coverPreview": true, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 1 },
  { "suffix": ".stp", "role": "model", "mediaType": "model/step", "viewer": true, "coverPreview": true, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 4 },
  { "suffix": ".svg", "role": "image", "mediaType": "image/svg+xml", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 24 },
  { "suffix": ".tif", "role": "image", "mediaType": "image/tiff", "viewer": false, "coverPreview": false, "thumb": true, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 22 },
  { "suffix": ".tiff", "role": "image", "mediaType": "image/tiff", "viewer": false, "coverPreview": false, "thumb": true, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 23 },
  { "suffix": ".ttf", "role": "other", "mediaType": "font/ttf", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".txt", "role": "text", "mediaType": "text/plain", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".webp", "role": "image", "mediaType": "image/webp", "viewer": false, "coverPreview": false, "thumb": true, "inline": true, "importable": true, "mimeOverride": false, "wireRank": 19 },
  { "suffix": ".woff", "role": "other", "mediaType": "font/woff", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".woff2", "role": "other", "mediaType": "font/woff2", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": false, "mimeOverride": false, "wireRank": null },
  { "suffix": ".zip", "role": "archive", "mediaType": "application/zip", "viewer": false, "coverPreview": false, "thumb": false, "inline": false, "importable": true, "mimeOverride": false, "wireRank": 15 },
];

/** `model/*` rows, the table `zipUtils` writes into an archive. Emitted rather
 *  than derived so `check_model_table.py` can pin the VALUES without a JS runtime. */
export const MODEL_MIME_BY_SUFFIX: Readonly<Record<string, string>> = {
  ".3mf": "model/3mf",
  ".obj": "model/obj",
  ".step": "model/step",
  ".stl": "model/stl",
  ".stp": "model/step",
};

/** The image rows' media types, for the same reason. */
export const IMAGE_MIME_BY_SUFFIX: Readonly<Record<string, string>> = {
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".webp": "image/webp",
};
