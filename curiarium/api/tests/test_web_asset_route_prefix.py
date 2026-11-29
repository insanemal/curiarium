"""Guard the `/asset/<id>` page's serving prefix against config drift (Mf-yj5s).

This is a HOST-ONLY config guard, not a behaviour test: it cannot start nginx or
the Vite dev server, so it pins the two static files that make the page work at
all. The page lives at `/asset/<id>` (singular), while the built bundle lives
under `/assets/` (plural) and `nginx.conf` matches `location /assets/` FIRST,
answering 404 for anything under it that is not a real file. A page URL that
drifted into the plural prefix would 404 in production while still answering 200
under Vite: the dev server answers its SPA fallback for ANY unknown path, so a
dev-server 200 for `/assets/abc` is not evidence that the real proxy serves the
page. Only the two files below decide that, which is what this module pins.

The other half is the absence of a location line: `/asset/<id>` falls through to
`location /` (the SPA fallback), so adding a `location /asset/` block - even one
that 404s like its plural neighbour - would break the page without any test that
drives a browser noticing. The guard therefore asserts BOTH that no such prefix
exists and that the fallback it relies on is still there.

Pure pathlib with no imports from the API, consistent with the other config and
docs guards. `curiarium/web/` is outside the API build context, so the module
skips itself inside the image; requiring every host-only path to be missing
keeps a half-deleted checkout failing loudly instead of skipping.
"""

import re
from pathlib import Path

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
CURIARIUM_ROOT = API_ROOT.parent

NGINX_CONF_PATH = CURIARIUM_ROOT / "web" / "nginx.conf"
ROUTE_TS_PATH = CURIARIUM_ROOT / "web" / "src" / "lib" / "route.ts"

# The host-only half of the guard: neither path can exist inside the API image,
# because the image builds from `curiarium/api` alone.
HOST_ONLY_PATHS = (NGINX_CONF_PATH, ROUTE_TS_PATH)

if not any(path.exists() for path in HOST_ONLY_PATHS):
    pytest.skip(
        "the asset page's serving prefix is host-only (the API image builds from "
        "curiarium/api, so curiarium/web/ is absent)",
        allow_module_level=True,
    )

# `location /assets/ {`, `location = /runtime-config.js {`, `location ~ ^/x {`.
# The modifier is captured separately so the prefix tests below compare paths,
# not the whole directive.
LOCATION_RE = re.compile(r"^\s*location\s+(?:(=|\^~|~|~\*)\s+)?([^\s{]+)\s*\{", re.MULTILINE)
BLOCK_COMMENT_RE = re.compile(r"/\*.*?\*/", re.DOTALL)
LINE_COMMENT_RE = re.compile(r"^\s*//.*$", re.MULTILINE)


def _read_guarded(path: Path) -> str:
    """Read a guarded file, failing loudly if it was renamed or removed."""
    assert path.exists(), f"guarded file {path} is missing; this guard must not pass silently"
    return path.read_text(encoding="utf-8")


def _without_comments(text: str) -> str:
    """A JavaScript source with its comments removed.

    Comments are documentation, not code: the web half explains this very
    decision in a comment that has to name `/assets/` to be intelligible, and a
    comment builds no URL. Only shipped statements are scanned.
    """
    return LINE_COMMENT_RE.sub("", BLOCK_COMMENT_RE.sub("", text))


def _locations(text: str) -> list[tuple[str, str, str]]:
    """Every `location` block as `(modifier, path, body)`, braces balanced by hand.

    One regex cannot describe a block and its body, and a line-based scan would
    stop at the first nested `include` or `if`; the depth walk below ends each
    block at its own closing brace.
    """
    stripped = "\n".join(line.split("#", 1)[0] if line.lstrip().startswith("#") else line for line in text.splitlines())
    blocks: list[tuple[str, str, str]] = []
    for match in LOCATION_RE.finditer(stripped):
        open_brace = match.end() - 1
        depth = 0
        for index in range(open_brace, len(stripped)):
            character = stripped[index]
            if character == "{":
                depth += 1
            elif character == "}":
                depth -= 1
                if depth == 0:
                    blocks.append((match.group(1) or "", match.group(2), stripped[open_brace + 1 : index]))
                    break
    return blocks


def _body_of(blocks: list[tuple[str, str, str]], path: str) -> str:
    bodies = [body for _modifier, block_path, body in blocks if block_path == path]
    assert len(bodies) == 1, f"nginx.conf must declare exactly one `location {path}` block, found {len(bodies)}"
    return bodies[0]


def test_nginx_serves_the_asset_page_prefix_and_still_shadows_the_bundle_prefix() -> None:
    """`/assets/` shadows the bundle and 404s outside it; `/asset/` must not exist.

    The two are prefixes of each other's plural/singular neighbours, so an nginx
    line added for the new page would silently capture it: `location /assets/`
    answers 404 for anything that is not a built file, and a matching block for
    `/asset/` would do the same to every deep link. The page needs no nginx line
    at all - `location /` sends it `/index.html` with a no-cache header - and
    this test fails the moment somebody adds one.
    """
    text = _read_guarded(NGINX_CONF_PATH)
    blocks = _locations(text)

    # (i) the bundle prefix: real files only, immutable caching.
    assets_body = _body_of(blocks, "/assets/")
    assert "try_files $uri =404" in assets_body, (
        "`location /assets/` must answer 404 for a path that is not a built file; it is "
        f"what shadows /assets/... from the SPA fallback: {assets_body}"
    )
    assert 'Cache-Control "public, max-age=31536000, immutable"' in assets_body, (
        "`location /assets/` must keep the immutable cache header the hashed bundle names rely on"
    )

    # (ii) no singular prefix: `/asset/<id>` must reach the SPA fallback.
    singular = [path for _modifier, path, _body in blocks if path in ("/asset", "/asset/") or path.startswith("/asset/")]
    assert singular == [], (
        f"nginx.conf declares a location for the singular page prefix {singular}; the page is a "
        "client route served by `location /`, and any such block (even a 404 one) would break "
        "every /asset/<id> deep link"
    )

    # (iii) the fallback that actually serves the page.
    fallback_body = _body_of(blocks, "/")
    assert "try_files $uri $uri/ /index.html" in fallback_body, (
        "`location /` must fall back to /index.html, which is what serves the asset page"
    )
    assert 'Cache-Control "no-cache"' in fallback_body, (
        "`location /` must keep the no-cache header, so a redeployed page is not served stale"
    )


def test_the_client_only_builds_asset_hrefs_under_the_singular_prefix() -> None:
    """One href formatter, one prefix: the page URL never lands under `/assets/`.

    A template that formatted `/assets/<id>` would be shadowed by nginx's bundle
    location (404 for a built file that does not exist) while still working under
    the Vite dev server's SPA fallback - a bug that only shows up in production.
    The scan is over every shipped statement in the file, not just the formatter,
    because a second href spelled inline elsewhere would drift the same way;
    comments are excluded because they build no URL and this decision cannot be
    documented without naming the prefix it forbids.
    """
    code = _without_comments(_read_guarded(ROUTE_TS_PATH))

    declaration = re.search(r"export function assetHref\b[^{]*\{(?P<body>[^}]*)\}", code)
    assert declaration is not None, "route.ts declares no `export function assetHref`; the asset page has no URL"
    assert "/asset/${" in declaration.group("body"), (
        "assetHref must format the singular `/asset/<id>` prefix, which nginx lets fall through "
        f"to the SPA fallback: {declaration.group('body').strip()}"
    )
    assert "/assets/" not in code, (
        "route.ts builds an href under `/assets/`, the bundle prefix nginx serves with "
        "`try_files $uri =404`; the asset page must stay on `/asset/`"
    )
