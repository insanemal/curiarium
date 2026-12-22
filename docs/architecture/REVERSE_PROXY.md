# Curiarium Reverse-Proxy Topology

## Recommended: one public hostname

Curiarium still runs two containers:

```text
Browser
  |
  | https://curiarium.example
  v
External reverse proxy
  |
  | all paths
  v
web:5173 (Nginx)
  +-- /, /assets/* -> static Curiarium UI
  `-- /api/*       -> api:8000 over the private Compose network
```

The external proxy needs one host rule only. Target the published web port or the
`web:5173` service when the proxy shares its Docker network.

Recommended environment:

```dotenv
PUBLIC_URL=https://curiarium.example
VITE_API_URL=
CORS_ORIGINS=https://curiarium.example
```

Leaving `VITE_API_URL` empty is intentional. The web container writes
`https://curiarium.example/api` into runtime configuration, and its Nginx
configuration removes `/api` before forwarding the request to FastAPI.

The external proxy should preserve `Host`, `X-Forwarded-For`, and
`X-Forwarded-Proto`. TLS terminates at the external proxy in this topology.

## Optional: separate UI and API hostnames

The following remains supported for direct access or an existing deployment:

```text
https://curiarium.example    -> web:5173
https://curiariumapi.example -> api:8000
```

It requires explicit browser-visible API and CORS configuration:

```dotenv
PUBLIC_URL=https://curiarium.example
VITE_API_URL=https://curiariumapi.example
CORS_ORIGINS=https://curiarium.example
```

This topology has two certificates/routes and a cross-origin browser boundary. It
is no longer the recommended default because the web container can provide the
same-origin gateway itself.

## Security headers

The bundled Nginx sends these headers on every response (UI, assets, runtime
configuration, and the proxied `/api/*` route) with one deliberate exception:
by default the two file routes the asset detail page frames carry `SAMEORIGIN`
and `frame-ancestors 'self'` instead of the page values below. See
[The two framable file routes](#the-two-framable-file-routes).

| Header | Default |
|---|---|
| `Strict-Transport-Security` | `max-age=31536000` (no `includeSubDomains`, no `preload`) |
| `Content-Security-Policy` | `default-src 'self'` policy with `frame-ancestors 'none'` on pages and `frame-ancestors 'self'` on the two framed file routes |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `X-Frame-Options` | `DENY`; `SAMEORIGIN` on the two framed file routes |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` |

The default CSP allows `'self'` plus the origin of the configured absolute API
URL in both `connect-src` (fetch/XHR) and `img-src` (thumbnails and project
covers served by the API). In the recommended single-host topology that origin is
the same host, so nothing extra is needed; with a split-host `VITE_API_URL` (for
example `https://curiariumapi.example`) the API origin is added to both
directives automatically, so images render. An origin chosen in the browser-side
network override stored in local storage is not known to the container, so
pointing the UI at a third origin from the browser requires overriding
`SECURITY_HEADERS_CSP` with an explicit policy carrying both `connect-src` and
`img-src`.

### The two framable file routes

The asset detail page frames two API routes from our own origin: the PDF viewer
is an `<iframe>` on `/api/file/<id>/<name>?inline=1`, and a supporting file is
framed from `/api/asset/<id>/files/<fid>`. In the recommended single-host
topology those requests come back through this Nginx, so a blanket
`X-Frame-Options: DENY` blanked the viewer while the response status stayed `2xx`
and the page's availability probe read it as success: the frame failed silently
and the file looked present.

The exception is exactly those two URI shapes, served by one regex location
above `location /api/` that includes `/etc/nginx/frame-headers.conf` instead of
the page snippet. `X-Frame-Options: SAMEORIGIN` plus `frame-ancestors 'self'` is
the narrowest pair that still renders the PDF from our own origin. Everything
else keeps `DENY`:

- `/api/health`, `/api/assets`, `/api/file-grants`, `/api/thumb/…`,
  `/api/asset/<id>` and `/api/asset/<id>/prepared-print` — data and images,
  nothing a page should embed;
- the supporting-file paging route `/api/asset/<id>/files/limits` and the reorder
  route `/api/asset/<id>/files/order`, which return JSON rather than a file and are
  both excluded from the regex by name;
- every static response and the SPA fallback.

An operator's outer reverse proxy may still emit its own
`X-Frame-Options: DENY` or `frame-ancestors 'none'`, and nothing in this
container can relax a policy already on the response — the browser enforces the
intersection. A blank viewer behind such a proxy is a proxy problem: narrow the
proxy's policy for those two paths, or drop its header there and let this
container own it.

Overriding `SECURITY_HEADERS_CSP` does not relax the frame either. An explicit
policy is copied verbatim into both emitted header files, so a custom policy that
still carries `frame-ancestors 'none'` refuses the frame on the two file routes
too. If you override the CSP, keep `frame-ancestors 'self'` in it.

### Overriding or disabling

| Goal | Setting |
|---|---|
| Change one header value | `SECURITY_HEADERS_HSTS`, `SECURITY_HEADERS_CSP`, `SECURITY_HEADERS_REFERRER_POLICY`, `SECURITY_HEADERS_FRAME_OPTIONS`, `SECURITY_HEADERS_PERMISSIONS_POLICY`, `SECURITY_HEADERS_CONTENT_TYPE_OPTIONS` |
| Omit a single header | set that variable to the literal value `off` |
| Send no security headers at all | `SECURITY_HEADERS_ENABLED=false` |
| Keep a default | leave the variable empty (`VAR=`) |

`SECURITY_HEADERS_FRAME_OPTIONS` and `SECURITY_HEADERS_CSP` are written verbatim
into both emitted header files: `/etc/nginx/security-headers.conf` (pages) and
`/etc/nginx/frame-headers.conf` (the two framed file routes), regenerated by the
same script at container start. Each variable therefore controls the pages and
the framed routes together — `DENY` in `SECURITY_HEADERS_FRAME_OPTIONS` also
blocks the asset page's PDF viewer, and `off` omits the header from both files.

Header values are written into Nginx configuration, so values containing a
double quote, `$`, a backslash, or control characters are rejected with a
`[security-headers]` warning in the container log and replaced by the default.

### Duplicate headers behind an external proxy

An external proxy may also emit HSTS, CSP, or the other headers. Browsers handle
that by AND-ing the two policies, which is usually stricter than either one:

- Duplicate `Strict-Transport-Security` is ignored beyond the first valid value;
browsers do not fail, but the result is unpredictable, so pick one owner.
- Duplicate `Content-Security-Policy` is enforced as the intersection of both
policies and can silently break the UI (for example if the proxy's policy omits
`wasm-unsafe-eval` or `blob:` workers).

If the external proxy already sets a stricter policy, set
`SECURITY_HEADERS_ENABLED=false` on the web service so only the proxy's headers
are sent, or set the individual `SECURITY_HEADERS_*` variables to `off` and let
the proxy own those headers. Keep `Cache-Control` behavior untouched: the runtime
configuration endpoint still responds with `no-store`.

## Troubleshooting

- If the UI loads but requests go to the old API hostname, clear the browser's
  Curiarium network override and leave `VITE_API_URL` empty.
- If `/api/health` returns the UI HTML, the external proxy is rewriting paths
  incorrectly. Forward all paths unchanged to the web container.
- If the external proxy shares the Compose network, attach it to the Curiarium
  network and target service `web` on port `5173`; otherwise target the host's
  published web port.
- Do not expose the current beta directly to the Internet. Gate 1 must complete
  secure first-run, dependency, request-limit, and handoff hardening first.
