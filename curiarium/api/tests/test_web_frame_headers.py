"""Guard the framable /api/ file routes and the frame-header snippet (Mf-cn1w).

The bug this module pins: the asset detail page embeds a PDF in an `<iframe>`
pointed at `/api/file/<id>/<name>?inline=1`, and its supporting-file console does
the same for `/api/asset/<id>/files/<fid>`. On a same-origin deployment the
browser asked our own nginx for that URL, and `location /api/` included the pages
snippet - `X-Frame-Options: DENY` plus `frame-ancestors 'none'` - so the viewer
showed an empty box. Nothing looked broken from the outside: the response was a
2xx, and the client's probe counted the file as available. Two things have to
stay true for the frame to render: `nginx.conf` declares exactly one regex
location for those two route shapes, above `location /api/`, including the
framable snippet instead of the pages one; and the generator emits that framable
snippet with SAMEORIGIN / `frame-ancestors 'self'` while every other header stays
byte-identical to the pages snippet.

HOST-ONLY: `curiarium/web/` sits above the API build context (the image builds
from `curiarium/api` alone), so inside the container every test here skips. The
guards for the image are the host `make verify-fast` run plus the
`container-smoke.sh` step that starts the real web container and frames a file.

The generator is executed through `sh` into a temporary directory rather than
parsed as source, so a rewrite of the script cannot pass these tests while
leaving stale header text behind, and no test writes to /etc. A guarded file
that has gone missing must fail loudly rather than skip: a half-deleted checkout
is a bug, not an absent in-image context - which is why the skip predicate below
asks only for the two files that are always absent in-image, and every read goes
through `_read_guarded`.
"""

import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

API_ROOT = Path(__file__).resolve().parents[1]
CURIARIUM_ROOT = API_ROOT.parent
SCRIPT_PATH = CURIARIUM_ROOT / "web" / "30-security-headers.sh"
BAKED_PAGES_PATH = CURIARIUM_ROOT / "web" / "security-headers.conf"
BAKED_FRAME_PATH = CURIARIUM_ROOT / "web" / "frame-headers.conf"
NGINX_CONF_PATH = CURIARIUM_ROOT / "web" / "nginx.conf"

requires_web = pytest.mark.skipif(
    not SCRIPT_PATH.exists() or not BAKED_FRAME_PATH.exists(),
    reason="web header generator is outside the API image build context",
)
requires_sh = pytest.mark.skipif(
    shutil.which("sh") is None, reason="sh is required to run the header generator"
)

# The extracted pattern must be exactly this. It appears here and nowhere else:
# the path table below compiles what `nginx.conf` actually says, so a rewrite of
# the location (or a typo in this constant) cannot make both sides agree by
# accident.
FRAMABLE_PATTERN = r"^/api/(?:file/|asset/[^/]+/files/(?!limits(?:/|$)|order(?:/|$)))"

REGEX_LOCATION_MODIFIERS = {"~", "~*"}

# `location /assets/ {`, `location = /runtime-config.js {`, `location ~ ^/x {`.
# The modifier is captured separately so the regex-location test reads the
# pattern without the modifier.
LOCATION_RE = re.compile(r"^\s*location\s+(?:(=|\^~|~|~\*)\s+)?([^\s{]+)\s*\{", re.MULTILINE)
HEADER_LINE_RE = re.compile(r'^add_header (?P<name>\S+) "(?P<value>[^"]*)" always;$', re.MULTILINE)
CSP_LINE_RE = re.compile(r'^add_header Content-Security-Policy "(?P<policy>[^"]*)" always;$', re.MULTILINE)

# The two headers the snippets are allowed to disagree about. Everything else is
# shared verbatim, because a location that declares any add_header drops every
# inherited one - so a snippet that omitted a header would silently drop it.
FRAME_HEADER_NAMES = {"X-Frame-Options", "Content-Security-Policy"}

# The headers the two snippets share verbatim. A frame snippet must still carry
# all of them next to its frame-ancestors value: an omission there means the
# browser loses the header on exactly those responses. The CSP is the fifth and
# is appended wherever a presence check needs it, because it differs between the
# snippets while still having to be present in both.
SHARED_HEADER_NAMES = ("X-Content-Type-Options", "Referrer-Policy", "Permissions-Policy", "Strict-Transport-Security")

# The four headers that are identical in both snippets, with their defaults.
SHARED_DEFAULTS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    "Strict-Transport-Security": "max-age=31536000",
}

ALL_HEADER_NAMES = (
    "X-Content-Type-Options",
    "Referrer-Policy",
    "X-Frame-Options",
    "Permissions-Policy",
    "Strict-Transport-Security",
    "Content-Security-Policy",
)

# Sources that are never a derived API origin.
NON_ORIGIN_SOURCES = {"'self'", "data:", "blob:"}

# The env cases exercised by the acceptance test, with the origin each must add.
ORIGIN_CASES = [
    pytest.param({}, [], id="no-origin"),
    pytest.param({"VITE_API_URL": "http://127.0.0.1:18000"}, ["http://127.0.0.1:18000"], id="vite-api-url"),
    pytest.param(
        {"VITE_API_URL": "", "PUBLIC_URL": "http://127.0.0.1:18000/"},
        ["http://127.0.0.1:18000"],
        id="public-url",
    ),
    pytest.param({"VITE_API_URL": "http://evil$host/api"}, [], id="unsafe-origin"),
]

EXPLICIT_CSP = "default-src 'self'; frame-ancestors 'none'"

# An explicit operator value is copied verbatim into BOTH snippets, never
# rewritten - including a policy that re-blanks the frame on purpose.
EXPLICIT_POLICY_CASES = [
    pytest.param({"SECURITY_HEADERS_FRAME_OPTIONS": "DENY"}, "X-Frame-Options", "DENY", id="frame-options-deny"),
    pytest.param({"SECURITY_HEADERS_FRAME_OPTIONS": "SAMEORIGIN"}, "X-Frame-Options", "SAMEORIGIN", id="frame-options-sameorigin"),
    pytest.param({"SECURITY_HEADERS_CSP": EXPLICIT_CSP}, "Content-Security-Policy", EXPLICIT_CSP, id="explicit-csp"),
]

# `off` omits a header from both snippets at once.
OFF_CASES = [
    pytest.param({"SECURITY_HEADERS_FRAME_OPTIONS": "off"}, "X-Frame-Options", id="frame-options-off"),
    pytest.param({"SECURITY_HEADERS_CSP": "off"}, "Content-Security-Policy", id="csp-off"),
]

FRAMABLE_PATHS = [
    "/api/file/1e1bbd54-0000-4000-8000-000000000001/prusa-manual.pdf",
    "/api/file/1e1bbd54-0000-4000-8000-000000000001/1",
    "/api/asset/1e1bbd54-0000-4000-8000-000000000001/files/9f0c2f7a-0000-4000-8000-000000000002",
]
DENY_PATHS = [
    "/api/asset/1e1bbd54-0000-4000-8000-000000000001/files/limits",
    "/api/asset/1e1bbd54-0000-4000-8000-000000000001/files/order",
    "/api/asset/1e1bbd54-0000-4000-8000-000000000001/files",
    "/api/asset/1e1bbd54-0000-4000-8000-000000000001",
    "/api/asset/1e1bbd54-0000-4000-8000-000000000001/prepared-print",
    "/api/thumb/1e1bbd54-0000-4000-8000-000000000001.jpg",
    "/api/file-grants",
    "/api/health",
    "/api/assets",
    "/",
    "/assets/x.js",
    "/img/x.png",
    "/runtime-config.js",
    "/auth/oidc/status",
]
ROUTE_CASES = [pytest.param(path, True, id=f"framable:{path}") for path in FRAMABLE_PATHS] + [
    pytest.param(path, False, id=f"deny:{path}") for path in DENY_PATHS
]


def _read_guarded(path: Path) -> str:
    """Read a guarded file, failing loudly if it was renamed or removed."""
    assert path.exists(), f"guarded file {path} is missing; this guard must not pass silently"
    return path.read_text(encoding="utf-8")


def _run(extra_env: dict[str, str]) -> tuple[str, str]:
    """Run the generator with a from-scratch environment; return (pages, frame) snippets.

    The frame snippet path is DERIVED by the script from the directory of
    SECURITY_HEADERS_CONF_PATH, so redirecting that one variable redirects both
    outputs into the temporary directory. SECURITY_HEADERS_FRAME_CONF_PATH is
    deliberately left unset: a test that had to set it would stop exercising the
    derivation the entrypoint relies on.
    """
    with tempfile.TemporaryDirectory() as directory:
        conf = Path(directory) / "security-headers.conf"
        frame_conf = Path(directory) / "frame-headers.conf"
        # From scratch on purpose: an inherited SECURITY_HEADERS_CSP or
        # SECURITY_HEADERS_FRAME_OPTIONS from the surrounding shell would
        # silently change the snippet under test.
        env = {
            "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
            "SECURITY_HEADERS_CONF_PATH": str(conf),
        }
        env.update(extra_env)
        subprocess.run(["sh", str(SCRIPT_PATH)], capture_output=True, text=True, check=True, env=env)
        return conf.read_text(encoding="utf-8"), frame_conf.read_text(encoding="utf-8")


def _policy(text: str) -> str:
    matches = list(CSP_LINE_RE.finditer(text))
    assert len(matches) == 1, f"expected exactly one CSP header line, found {len(matches)}"
    return matches[0].group("policy")


def _directives(policy: str) -> dict[str, list[str]]:
    directives: dict[str, list[str]] = {}
    for segment in policy.split(";"):
        segment = segment.strip()
        if not segment:
            continue
        name, _, sources = segment.partition(" ")
        directives[name] = sources.split()
    return directives


def _api_origins(sources: list[str]) -> list[str]:
    return [source for source in sources if source not in NON_ORIGIN_SOURCES]


def _header(text: str, name: str) -> str:
    """The interpolated value of the single `add_header <name> "..." always;` line."""
    values = [match.group("value") for match in HEADER_LINE_RE.finditer(text) if match.group("name") == name]
    assert len(values) == 1, f"expected exactly one `add_header {name} \"...\" always;` line, found {len(values)}"
    return values[0]


def _has_header(text: str, name: str) -> bool:
    return any(match.group("name") == name for match in HEADER_LINE_RE.finditer(text))


def _header_name(line: str) -> str | None:
    match = HEADER_LINE_RE.match(line)
    return match.group("name") if match is not None else None


def _without_comment_lines(text: str) -> str:
    """nginx configuration with its whole-line comments removed.

    Comments here have to name the directives they explain (`location /api/`,
    `rewrite ^/api/(.*)$`), so an index lookup or a location scan over the raw
    text would match documentation instead of configuration.
    """
    return "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))


def _locations(text: str) -> list[tuple[str, str, str]]:
    """Every `location` block as `(modifier, path, body)`, braces balanced by hand.

    One regex cannot describe a block and its body, and a line-based scan would
    stop at the first nested `include` or `if`; the depth walk below ends each
    block at its own closing brace.
    """
    stripped = _without_comment_lines(text)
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


def _location_regex(text: str) -> str:
    """The single regex location's pattern.

    A second regex location would be evaluated in source order against the same
    request, so it could shadow the framable one - and `nginx -t` would still be
    green, because both blocks are individually valid.
    """
    patterns = [path for modifier, path, _body in _locations(text) if modifier in REGEX_LOCATION_MODIFIERS]
    assert len(patterns) == 1, (
        "nginx.conf must declare exactly one regex location (the two framable /api/ file routes) and it "
        f"declares {len(patterns)}: {patterns}. A second regex location is evaluated in source order and "
        "could shadow the framable one while `nginx -t` still reports a valid configuration"
    )
    return patterns[0]


@requires_web
@requires_sh
def test_the_guarded_files_exist() -> None:
    """A missing guarded file is a broken checkout, not a context to skip.

    The generator test below can only be skipped when the whole `curiarium/web`
    tree is absent (the in-image case); a checkout that lost one file has to
    fail instead, or a half-deleted tree would report green.
    """
    for path in (NGINX_CONF_PATH, BAKED_PAGES_PATH, BAKED_FRAME_PATH, SCRIPT_PATH):
        assert path.exists(), f"guarded file {path} is missing; this guard must not pass silently"


@requires_web
@requires_sh
def test_nginx_declares_exactly_one_regex_location_and_it_is_the_framable_routes() -> None:
    """The exception is one narrow regex location, above `location /api/`, using the frame snippet.

    Anything wider re-opens framing for data responses; anything that includes
    the pages snippet re-DENYs the frame it exists to allow. The pattern itself
    must carry no capturing group: `$1` inside the rewrite has to be the
    rewrite's own capture, not a capture from the location pattern.
    """
    text = _read_guarded(NGINX_CONF_PATH)
    pattern = _location_regex(text)
    directives = _without_comment_lines(text)

    assert pattern == FRAMABLE_PATTERN, (
        f"the single regex location matches {pattern!r}, but the framable routes are described by "
        f"{FRAMABLE_PATTERN!r}; a wider pattern frames data responses, a narrower one blanks the PDF viewer"
    )

    location_at = directives.index(f"location ~ {pattern}")
    api_at = directives.index("location /api/")
    assert location_at < api_at, (
        "the framable regex location must be declared before `location /api/`; nginx evaluates regex "
        "locations before prefix locations, but source order is what a reader checks and what decides "
        "between two regex locations"
    )

    body = _body_of(_locations(text), pattern)
    assert "rewrite ^/api/(.*)$ /$1 break;" in body, (
        f"the framable location must strip the /api prefix exactly like `location /api/` does: {body}"
    )
    assert "/etc/nginx/frame-headers.conf" in body, (
        "the framable location must include the frame snippet; without it the upstream headers reach the "
        f"browser unchanged and the frame is DENYed wherever the API sets it: {body}"
    )
    assert "/etc/nginx/security-headers.conf" not in body, (
        "the framable location also includes the pages snippet, which carries X-Frame-Options: DENY and "
        "frame-ancestors 'none' - the exact combination that blanked the PDF viewer. One location cannot "
        f"emit both, so including both leaves the frame blocked: {body}"
    )

    groups = re.compile(pattern).groups
    assert groups == 0, (
        f"the location pattern {pattern!r} has {groups} capturing group(s); a positional capture would be "
        "available as $1 before the rewrite rebinds it, so the upstream URI would be built from the "
        "location match instead of the rewrite's own capture"
    )


@requires_web
@requires_sh
@pytest.mark.parametrize(("path", "should_match"), ROUTE_CASES)
def test_the_extracted_pattern_separates_the_framable_routes_from_every_other_path(path: str, should_match: bool) -> None:
    """Frame exactly the two file route shapes, and nothing else.

    The pattern is read from `nginx.conf` and searched the way nginx does
    (`.search()`, with the pattern's own `^` anchoring it), so a path table that
    drifts from the shipped configuration fails here.
    """
    pattern_text = _location_regex(_read_guarded(NGINX_CONF_PATH))
    matched = re.compile(pattern_text).search(path) is not None

    assert matched is should_match, (
        f"{path!r} {'must' if should_match else 'must not'} match the framable location pattern {pattern_text!r}, "
        f"but .search() {'matched' if matched else 'did not match'}. Framing a data route weakens every API "
        "response; not framing a file route blanks the asset page's PDF viewer while the status stays 2xx"
    )


@requires_web
@requires_sh
def test_the_frame_snippet_is_the_pages_snippet_except_the_two_frame_headers() -> None:
    """One body, two variants: only the two frame headers may differ.

    A location that declares any add_header drops every inherited one, so the
    framable snippet has to re-emit the full set. If it grew a separate body, a
    header added to the pages snippet later would silently stop being sent on the
    framed routes.
    """
    pages, frame = _run({})
    pages_lines = pages.splitlines()
    frame_lines = frame.splitlines()

    assert len(pages_lines) == len(frame_lines), (
        f"the snippets have different line counts ({len(pages_lines)} pages vs {len(frame_lines)} frame); they are "
        f"one body with two variants.\npages:\n{pages}\nframe:\n{frame}"
    )
    for index, (pages_line, frame_line) in enumerate(zip(pages_lines, frame_lines, strict=True)):
        if pages_line == frame_line:
            continue
        pages_header = _header_name(pages_line)
        assert pages_header == _header_name(frame_line), (
            f"line {index + 1} of the two snippets differs but is not the same header line: "
            f"pages={pages_line!r}, frame={frame_line!r}"
        )
        assert pages_header in FRAME_HEADER_NAMES, (
            f"line {index + 1} carries {pages_header!r} and differs between the snippets; only "
            f"X-Frame-Options and Content-Security-Policy may differ, everything else must be identical so a "
            f"header cannot go missing on one kind of response: pages={pages_line!r}, frame={frame_line!r}"
        )

    frame_options = _header(frame, "X-Frame-Options")
    pages_frame_options = _header(pages, "X-Frame-Options")
    assert frame_options == "SAMEORIGIN", f"the frame snippet must allow our own origin to frame it, found {frame_options!r}"
    assert pages_frame_options == "DENY", f"the pages snippet must refuse framing entirely, found {pages_frame_options!r}"
    assert frame_options != pages_frame_options, "the two snippets must not agree on X-Frame-Options"

    frame_ancestors = _directives(_policy(frame))["frame-ancestors"]
    pages_frame_ancestors = _directives(_policy(pages))["frame-ancestors"]
    assert "'self'" in frame_ancestors, f"the frame snippet's CSP must allow frame-ancestors 'self', found {frame_ancestors}"
    assert pages_frame_ancestors == ["'none'"], f"the pages snippet's CSP must refuse every ancestor, found {pages_frame_ancestors}"
    assert frame_ancestors != pages_frame_ancestors, "the two snippets must not agree on frame-ancestors"

    for name in SHARED_HEADER_NAMES + ("Content-Security-Policy",):
        assert _has_header(frame, name), (
            f"the frame snippet lost {name}; a location with any add_header inherits none, so omitting one here "
            f"silently drops it from every framed response:\n{frame}"
        )


@requires_web
@requires_sh
def test_the_baked_frame_snippet_is_the_generator_no_origin_output() -> None:
    """The baked copy is the fallback for nginx without the entrypoint; it must match.

    `curiarium/web/frame-headers.conf` is copied into the image and included by
    the framable location, so a drift here frames the wrong routes on any run
    that skips `/docker-entrypoint.d`.
    """
    _pages, frame = _run({})
    baked = _read_guarded(BAKED_FRAME_PATH)

    assert frame == baked, (
        "the baked frame-headers.conf drifted from what 30-security-headers.sh emits for a no-origin "
        "environment. The baked copy is the fallback when nginx runs without the entrypoint, so it must be "
        f"regenerated rather than hand-edited.\ngenerated:\n{frame}\nbaked:\n{baked}"
    )


@requires_web
@requires_sh
@pytest.mark.parametrize(("extra_env", "expected_origins"), ORIGIN_CASES)
def test_the_derived_api_origin_reaches_connect_src_and_img_src_in_the_frame_snippet(
    extra_env: dict[str, str],
    expected_origins: list[str],
) -> None:
    """Both snippets come from one script, so both must agree about the origin.

    A split-host deployment frames a PDF from another origin: the frame snippet
    needs the derived API origin in `img-src` exactly where the pages snippet has
    it, or the framed routes lose images the pages keep.
    """
    pages, frame = _run(extra_env)

    frame_directives = _directives(_policy(frame))
    assert _api_origins(frame_directives["img-src"]) == expected_origins, (
        f"the frame snippet's img-src must carry the derived API origin {expected_origins}, found {frame_directives['img-src']}"
    )
    assert _api_origins(frame_directives["connect-src"]) == expected_origins, (
        f"the frame snippet's connect-src must carry the derived API origin {expected_origins}, "
        f"found {frame_directives['connect-src']}"
    )

    pages_directives = _directives(_policy(pages))
    assert _api_origins(pages_directives["img-src"]) == _api_origins(frame_directives["img-src"]), (
        "the pages and frame snippets disagree about the derived API origin in img-src; one script writes both: "
        f"pages={pages_directives['img-src']}, frame={frame_directives['img-src']}"
    )
    assert _api_origins(pages_directives["connect-src"]) == _api_origins(frame_directives["connect-src"]), (
        "the pages and frame snippets disagree about the derived API origin in connect-src; one script writes both: "
        f"pages={pages_directives['connect-src']}, frame={frame_directives['connect-src']}"
    )


@requires_web
@requires_sh
def test_the_page_locations_still_deny_framing() -> None:
    """Every page location keeps the pages snippet, and none picks up the frame one.

    `location /` at the top of the server block does not cover the locations that
    declare their own add_header, so each one includes a snippet explicitly. A
    page location that included the frame snippet would let any origin that our
    CSP allowed frame the SPA.
    """
    blocks = _locations(_read_guarded(NGINX_CONF_PATH))

    for path in ("/", "/assets/", "/img/", "/runtime-config.js", "/auth/", "/api/"):
        body = _body_of(blocks, path)
        assert "include /etc/nginx/security-headers.conf;" in body, (
            f"`location {path}` must include the pages snippet; declaring its own add_header drops the "
            f"server-level include, so omitting it here sends no security headers at all: {body}"
        )
        assert "/etc/nginx/frame-headers.conf" not in body, (
            f"`location {path}` includes the framable snippet; a page response would then be framed by our own "
            f"origin instead of refused: {body}"
        )


@requires_web
@requires_sh
def test_disabling_the_generator_empties_both_snippets() -> None:
    """`SECURITY_HEADERS_ENABLED=false` must empty both files, not just the pages one.

    Both files are still included by `nginx.conf`, so a leftover add_header in
    either one silently re-enables a header the operator switched off.
    """
    pages, frame = _run({"SECURITY_HEADERS_ENABLED": "false"})

    for label, text in (("pages", pages), ("frame", frame)):
        assert "add_header" not in text, f"the {label} snippet still emits a header with the generator disabled:\n{text}"
        for line in text.splitlines():
            if line.strip():
                assert line.lstrip().startswith("#"), (
                    f"the {label} snippet has a non-comment line with the generator disabled: {line!r}"
                )


@requires_web
@requires_sh
@pytest.mark.parametrize(("extra_env", "header_name", "expected_value"), EXPLICIT_POLICY_CASES)
def test_an_explicit_frame_policy_is_copied_verbatim_to_both_snippets(
    extra_env: dict[str, str],
    header_name: str,
    expected_value: str,
) -> None:
    """An explicit operator value lands in both snippets unchanged.

    Documented trap: an explicit `SECURITY_HEADERS_CSP` carrying
    `frame-ancestors 'none'` is never rewritten, so it re-blanks the PDF viewer
    on purpose. `docs/architecture/REVERSE_PROXY.md` documents it; honoring the
    operator means keeping this behaviour, so the test pins the copying rather
    than "fixing" it.
    """
    pages, frame = _run(extra_env)

    pages_value = _header(pages, header_name)
    frame_value = _header(frame, header_name)
    assert pages_value == expected_value, (
        f"the pages snippet must carry the explicit {header_name} verbatim ({expected_value!r}), found {pages_value!r}"
    )
    assert frame_value == expected_value, (
        f"the frame snippet must carry the explicit {header_name} verbatim ({expected_value!r}), found {frame_value!r}. "
        "An explicit policy is never rewritten: one carrying frame-ancestors 'none' re-blanks the frame by design "
        "(see docs/architecture/REVERSE_PROXY.md)"
    )

    # The remaining shared headers stay at their defaults in both snippets.
    for name in SHARED_HEADER_NAMES:
        if name == header_name:
            continue
        default = SHARED_DEFAULTS[name]
        pages_shared = _header(pages, name)
        frame_shared = _header(frame, name)
        assert pages_shared == default, (
            f"the pages snippet changed {name} while only {header_name} was configured: {pages_shared!r} != {default!r}"
        )
        assert frame_shared == default, (
            f"the frame snippet changed {name} while only {header_name} was configured: {frame_shared!r} != {default!r}"
        )
    if header_name != "Content-Security-Policy":
        # Only X-Frame-Options was configured, so each snippet's generated CSP
        # has to keep its own frame-ancestors value.
        assert _directives(_policy(pages))["frame-ancestors"] == ["'none'"], (
            "configuring X-Frame-Options must not disturb the pages snippet's generated CSP"
        )
        assert "'self'" in _directives(_policy(frame))["frame-ancestors"], (
            "configuring X-Frame-Options must not disturb the frame snippet's generated CSP"
        )


@requires_web
@requires_sh
@pytest.mark.parametrize(("extra_env", "header_name"), OFF_CASES)
def test_off_omits_the_header_from_both_snippets(extra_env: dict[str, str], header_name: str) -> None:
    """`off` removes the header from both files; the other five survive.

    The framed routes are served by a different location, so a value that only
    reached one snippet would leave the browser with a header the operator asked
    to drop - or, worse, with only one of the two snippets missing the header it
    must agree on.
    """
    pages, frame = _run(extra_env)

    for label, text in (("pages", pages), ("frame", frame)):
        assert not _has_header(text, header_name), (
            f"the {label} snippet still declares {header_name} although it is configured as off:\n{text}"
        )
        for name in ALL_HEADER_NAMES:
            if name == header_name:
                continue
            assert _has_header(text, name), (
                f"the {label} snippet lost {name} while {header_name} was switched off; `off` must omit exactly "
                f"one header, and a location that declares any add_header inherits none:\n{text}"
            )
