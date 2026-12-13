# Generated previews are PNG (Mf-97xo)

A generated model preview is a transparent canvas render, and this build stores
it as PNG always. PNG is not an encoder preference here; it is the only format
that keeps the transparency a canvas render starts with, so the card's own
surface shows through instead of a baked-in white square. There is one route for
every preview, old and new, and it serves whatever file the library actually
holds.

## What is stored

| Artifact | Written by | Served at |
|---|---|---|
| `THUMBS/<asset_id>.png` | `asset_service.save_thumb_image` — every image, 3MF, upload and browser render written by this build | `GET /thumb/{asset_id}.{ext}` |
| `THUMBS/<asset_id>.jpg` | a pre-PNG build only; never written now, and left untouched until the asset's next write | `GET /thumb/{asset_id}.{ext}` |

The writer encodes PNG with `THUMB_PNG_COMPRESS_LEVEL = 6` and
`optimize=False`, publishes it atomically — a temp file inside `THUMBS/`, then
`Path.replace` — and only then bumps the row's `thumb_version`. The legacy JPEG
is unlinked best-effort after the PNG is in place. A successful cleanup normally
leaves exactly one artifact; an unlink failure leaves two and never zero. The
`optimize=False` is deliberate: the second compression pass buys a few percent
on a file written once and read many times, at the cost of a slower writer.

`asset_urls.thumb_url()` stays pure format with no I/O, and now emits
`/thumb/<id>.png?v=<thumb_version>`. The `?v=` token is still the row's
`thumb_version`, so a write is a new URL and an old one stays cacheable.

## Why PNG

JPEG has no alpha channel. A canvas render is transparent around the model, so
the old writer had to composite it onto a colour before encoding — it chose
`(248, 250, 252)`, a light surface — and every card and cover then wore that
white square in the dark theme. Compositing the current theme's colour instead
was rejected outright: it bakes ONE theme into the stored file, and a library
offers five palettes, so a preview rendered for the light theme is wrong in the
other four. The alpha is preserved and the surface is decided at paint time,
which is the only place that knows the palette.

So: `RGBA` and `LA` (and a palette mode that declares `transparency`) stay
`RGBA`, `RGB` and `L` are already storable as PNG, and a mode PNG cannot carry
(CMYK and friends) becomes `RGB`. PNG always is the owner's decision, with no
JPEG fallback, no theme compositing and no size exception.

## The route

One route carries both suffixes:

```
GET /thumb/{asset_id}.{ext}
```

`ext` is a plain string, not an enum, and must be `png` or `jpg`; anything else
— `.webp`, an uppercase `.PNG`, or a bare `/thumb/<id>` — is a 404 rather than
a 422 about a request shape the client never meant to make. Resolution is
PNG-first **regardless of the requested extension**: the route probes
`THUMBS/<id>.png` then `THUMBS/<id>.jpg` and serves the file that exists. An old
client still asks for `.jpg` and gets the PNG this build writes, which is why
the request and the response are different questions.

Everything about the response comes from the file that was actually opened, via
an explicit suffix map (`.png` → `image/png`, `.jpg` → `image/jpeg`), never from
the requested extension and never from a byte sniff. A `.jpg` request answered
with PNG bytes must say `image/png`, or a browser decodes by the header and shows
nothing. `ETag` and `Last-Modified` follow the same file, and the route is
served year-immutable with `Cache-Control: private, max-age=31536000, immutable`,
so `?v=` is what invalidates it.

`ROUTE_PERMISSIONS` records it as `("GET", "/thumb/{asset_id}.{ext}"): READ`, and
the file-grant allow-list matches
`^/thumb/(?P<asset_id>[^/]+)\.(?:jpg|png)$` — a dotted id such as `a.b.png`
routes and grants, while a `.webp`, uppercase or bare mint call is a 400.

## The existing-JPEG story

A pre-PNG build's `THUMBS/<id>.jpg` is not renamed, not re-encoded and not
deleted on read. The route serves it as `image/jpeg`, so a restored library —
all JPEGs, no writer run yet — stays visible. A `GET` must never write; rewriting
or renaming behind a read would be exactly that.

The file goes away on the asset's **next write**, and only then: `save_thumb_image`
publishes `<id>.png`, unlinks the `.jpg` best-effort, and bumps the version. PNG
already wins the probe, so an unlink that fails leaves both files and the read
path still answers with the PNG. Two artifacts is the worst case; zero is not a
state a successful write can produce.

## Not a migration: JPEG → PNG cannot restore transparency

Re-encoding the stored JPEG as PNG would give a PNG with a white square still
baked into its pixels — the flattened background is unrecoverable, not merely
mis-encoded. So this release migrates nothing:

- an **image or 3MF preview** re-encodes from the SOURCE bytes, so it gains alpha
  the next time the preview is generated;
- a **browser-generated model preview** needs a fresh browser render. The stored
  JPEG's flattened white background is gone from the source; only a new canvas
  render can produce a transparent one.

Existing previews keep serving as they are until each asset's next write. Nothing
on disk is rewritten by the upgrade.

## What it costs

Measured on N=100 synthetic representative model previews: a transparent-background
RGBA canvas, a model-like silhouette with hard facets, soft feathered edges and a
drop shadow, downsampled once to the 1024 px ceiling with identical downsampled
pixels handed to both arms; mean subject coverage 58.3%.

| Arm | Encoding | Mean | Total |
|---|---|---|---|
| A — PNG | `compress_level=6`, `optimize=False`, alpha kept | 40.66 KiB | 4065.52 KiB = 3.97 MiB |
| B — legacy JPEG@90 | same pixels composited onto `(248, 250, 252)`, then RGB | 21.50 KiB | 2150.43 KiB = 2.10 MiB |

That is **1.89×**, a delta of **+89.1%** (+1915.1 KiB / +1.87 MiB per 100
previews). Mean encode time is **16.58 ms** for PNG against **1.73 ms** for JPEG,
+14.85 ms per preview. PNG files ranged from 12.33 KiB (301×169) to 71.51 KiB
(1280² → 1024²); by size band, large (≥1024, n=41) mean 51.10 KiB PNG / 27.83 KiB
JPEG, medium (512–1023, n=41) 39.85 / 20.85, small (<512, n=18) 18.69 / 8.59.

The ratio is sensitive to how smooth the render is. An earlier variant of the
same harness with smoother shading and shadow gradients measured 63.08 KiB PNG
mean / 24.03 KiB JPEG / 2.63×, so the ratio is about 1.9× on this mix and rises
toward about 2.6× with smoother gradients.

**These are synthetic renders, not the library.** A separate N=689 photographic
pairing against the recorded reference baseline was **not reproduced here**: this
checkout's `storage/thumbs/` is empty (0 files) and no library bytes are present,
so the 689-row pairing cannot be re-derived. For the record, the recorded
baseline is 512/q88 = 19.14 MiB total / mean 28.4 KiB → 1024/q90 = 40.55 MiB /
mean 60.3 KiB. That baseline is a JPEG → JPEG comparison and is therefore **not**
comparable to PNG vs JPEG; the N=100 figures above are the synthetic measurement.

## Where the suffix order lives

There is one probe order and one list of suffixes, `asset_service.THUMB_SUFFIXES`
(PNG first), and nothing writes its own literal list. Every sweep is PNG-first and
both-extension, deduped by asset id: `ensure_model_thumbnail`,
`backfill_embedded_thumbnails`, `reconcile_thumb_versions`,
`thumb_regenerate.thumb_path` / `thumb_exists` / `stored_thumbs`, both
`trash_service` delete paths, `cleanup_asset`, and
`routers/uploads.py::delete_asset_row_only`. A sweep therefore cannot decide "no
thumbnail" for a file another sweep would find, and a cleanup cannot leave a JPEG
behind as the only copy.
