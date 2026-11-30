#!/bin/sh
set -eu

# Regenerates /etc/nginx/security-headers.conf, and beside it
# /etc/nginx/frame-headers.conf, from SECURITY_HEADERS_* env vars. Runs from
# /docker-entrypoint.d as UID 101 before nginx starts.
#
# Two snippets exist because the web container serves two kinds of response:
# pages that must never be framed, and the two API file routes the asset detail
# page DOES frame (nginx.conf's single regex location). A location that declares
# any add_header drops every inherited one, so each snippet carries the full
# six-header set; they differ only in X-Frame-Options and frame-ancestors.

# The entrypoint never sets SECURITY_HEADERS_CONF_PATH; only the host-side CSP
# and frame tests do, so they can generate both snippets into a temporary
# directory instead of /etc. The frame snippet is derived from the main path's
# own directory on purpose: redirecting one variable redirects both, so no test
# and no throwaway run can write to /etc.
conf_path=${SECURITY_HEADERS_CONF_PATH:-/etc/nginx/security-headers.conf}
conf_dir=${conf_path%/*}
if [ "$conf_dir" = "$conf_path" ]; then
  # A bare filename carries no directory; resolve it the way the shell would.
  conf_dir=.
fi
frame_conf_path=${SECURITY_HEADERS_FRAME_CONF_PATH:-$conf_dir/frame-headers.conf}
conf_tmp="${conf_path}.tmp.$$"
frame_tmp="${frame_conf_path}.tmp.$$"

default_content_type_options='nosniff'
default_referrer_policy='strict-origin-when-cross-origin'
default_permissions_policy='camera=(), microphone=(), geolocation=()'
default_hsts='max-age=31536000'

# The only values that differ between the two snippets. A page is never framed.
# The two file routes are framed by our own origin only, so SAMEORIGIN plus
# frame-ancestors 'self' is the narrowest value that still renders a PDF; DENY
# is not an option there, because the reader would show an empty box while the
# response status stayed 2xx.
pages_frame_options='DENY'
pages_frame_ancestors="'none'"
framable_frame_options='SAMEORIGIN'
framable_frame_ancestors="'self'"

# Header values are interpolated verbatim into nginx configuration, so quotes,
# `$` (nginx variable interpolation) and control characters must never reach
# the emitted file. The trailing sentinel keeps `$( )` from swallowing a
# trailing newline before the comparison.
is_safe_value() {
  value=$1
  case "$value" in
    *'"'*) return 1 ;;
    *'$'*) return 1 ;;
    *'\'*) return 1 ;;
  esac
  stripped=$(printf '%sX' "$value" | LC_ALL=C tr -d '\000-\037\177')
  [ "$stripped" = "${value}X" ]
}

# The browser talks to the same origin by default. When an absolute API URL is
# configured (split-host deployment) that origin must be allowed by connect-src
# (fetch/XHR) and img-src (thumbnails and project covers served by the API),
# otherwise API calls and every image are blocked by the CSP. The derived origin
# is also interpolated into nginx config, so validate it before use.
api_url="${VITE_API_URL:-}"
if [ -z "$api_url" ] && [ -n "${PUBLIC_URL:-}" ]; then
  api_url="${PUBLIC_URL%/}/api"
fi
api_origin=""
case "$api_url" in
  http://* | https://*) api_origin=$(printf '%s' "$api_url" | sed 's#^\(https\?://[^/?]*\).*#\1#') ;;
esac
if [ -n "$api_origin" ] && ! is_safe_value "$api_origin"; then
  printf '[security-headers] WARNING: ignoring unsafe derived API origin for connect-src and img-src; using self only\n' >&2
  api_origin=""
fi

# The API origin is vetted once above and consumed by both directives, so
# connect-src and img-src cannot drift apart.
api_sources="'self'"
if [ -n "$api_origin" ] && [ "$api_origin" != "'self'" ]; then
  api_sources="$api_sources $api_origin"
fi

# default_csp <frame-ancestors source list>
#
# No media-src: nothing in curiarium/web/src renders <audio> or <video>. Adding
# it would force a matching edit to the serialised baked security-headers.conf.
default_csp() {
  printf "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src %s data: blob:; font-src 'self' data:; connect-src %s; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors %s" "$api_sources" "$api_sources" "$1"
}

lowercase() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

is_enabled() {
  case "$(lowercase "${1:-}")" in
    1 | true | yes | y | on) return 0 ;;
    *) return 1 ;;
  esac
}

is_off() {
  case "$(lowercase "${1:-}")" in
    off) return 0 ;;
    *) return 1 ;;
  esac
}

# emit_header <name> <configured value> <default value>
emit_header() {
  name=$1
  value=$2
  fallback=$3

  if [ -z "$value" ]; then
    value=$fallback
  fi

  if is_off "$value"; then
    return 0
  fi

  if ! is_safe_value "$value"; then
    printf '[security-headers] WARNING: ignoring unsafe %s value (quotes, $, backslash, or control characters); using default\n' "$name" >&2
    value=$fallback
  fi

  if [ -z "$value" ]; then
    return 0
  fi

  printf 'add_header %s "%s" always;\n' "$name" "$value"
}

# emit_security_headers <pages|frame>
#
# One body for both snippets, so the five shared headers cannot drift apart.
# POSIX sh has no `local`, so the assignments below are global and the body is
# written for one sequential run, exactly like emit_header's `name`/`value`.
# An explicit SECURITY_HEADERS_FRAME_OPTIONS or SECURITY_HEADERS_CSP is copied
# verbatim into BOTH snippets: emit_header only substitutes a variant default
# when the variable is empty, and `off` omits the header from both. That means
# an operator CSP carrying frame-ancestors 'none' re-blanks the frame. It is
# deliberate (an explicit policy is never rewritten), documented in
# docs/architecture/REVERSE_PROXY.md and pinned by a test.
emit_security_headers() {
  variant=$1
  if [ "$variant" = "frame" ]; then
    frame_options_default=$framable_frame_options
    frame_ancestors=$framable_frame_ancestors
  else
    frame_options_default=$pages_frame_options
    frame_ancestors=$pages_frame_ancestors
  fi

  printf '# Generated by 30-security-headers.sh; edits are overwritten on restart.\n'
  emit_header X-Content-Type-Options "${SECURITY_HEADERS_CONTENT_TYPE_OPTIONS:-}" "$default_content_type_options"
  emit_header Referrer-Policy "${SECURITY_HEADERS_REFERRER_POLICY:-}" "$default_referrer_policy"
  emit_header X-Frame-Options "${SECURITY_HEADERS_FRAME_OPTIONS:-}" "$frame_options_default"
  emit_header Permissions-Policy "${SECURITY_HEADERS_PERMISSIONS_POLICY:-}" "$default_permissions_policy"
  emit_header Strict-Transport-Security "${SECURITY_HEADERS_HSTS:-}" "$default_hsts"
  emit_header Content-Security-Policy "${SECURITY_HEADERS_CSP:-}" "$(default_csp "$frame_ancestors")"
}

trap 'rm -f "$conf_tmp" "$frame_tmp"' EXIT HUP INT TERM

if is_enabled "${SECURITY_HEADERS_ENABLED:-true}"; then
  emit_security_headers pages >"$conf_tmp"
  emit_security_headers frame >"$frame_tmp"
else
  # Comment-only on purpose: nginx.conf still includes both files, and a file
  # with no add_header line means none of the six headers is sent.
  printf '# Generated by 30-security-headers.sh; all security headers disabled by SECURITY_HEADERS_ENABLED.\n' >"$conf_tmp"
  printf '# Generated by 30-security-headers.sh; all security headers disabled by SECURITY_HEADERS_ENABLED.\n' >"$frame_tmp"
fi

chmod 644 "$conf_tmp" "$frame_tmp"
mv "$conf_tmp" "$conf_path"
mv "$frame_tmp" "$frame_conf_path"
