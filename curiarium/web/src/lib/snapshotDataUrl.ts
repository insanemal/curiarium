/**
 * Decodes the renderer's `data:` URL into the `Blob` the thumbnail endpoint
 * accepts, in-process.
 *
 * `fetch(dataUrl).then(response => response.blob())` is the obvious way to turn
 * a snapshot into bytes, and it is the one way the shipped policy forbids: the
 * web container serves `connect-src 'self'`, so a request to a `data:` URL is
 * refused before it starts, the rejection is swallowed by the persist `catch`,
 * and the render is never stored. Decoding here is the same bytes without a
 * transport, so no policy has to be widened.
 *
 * The input is always a base64 PNG. `generateModelSnapshot` returns exactly what
 * three's `toDataURL` produces, and `toDataURL` always emits `;base64`; a
 * percent-encoded data URL is therefore REJECTED rather than supported, because
 * nothing on the render path can produce one and a lenient decoder would hide a
 * real change in the producer. If the renderer ever moves to `canvas.toBlob`,
 * `SnapshotJob` stops returning a string and this contract must be revisited in
 * the same commit - the two cannot drift apart.
 *
 * The `image/png` type is load-bearing, not decoration: `POST
 * /asset/<id>/thumbnail-generated` answers 415 to any part whose Content-Type
 * falls outside `image/png`, `image/jpeg`, `image/webp`, and an untyped `Blob`
 * arrives as `application/octet-stream`.
 *
 * Memory is a non-issue at this size - a 1024-device-edge PNG is about 43.5 KB,
 * held twice for the length of the decode - and that is precisely why this
 * helper must not be reused for the multi-MB upload paths, which stream.
 */

const PNG_MIME = "image/png";
const BASE64_MARKER = "base64";

/** Exactly the whitespace the base64 decoder ignores - TAB, LF, FORM FEED, CR
 *  and SPACE - and nothing else. Form feed is easy to miss but `atob` strips it
 *  like the rest, so leaving it out turns a form-feed-only payload into a
 *  zero-byte decode. `\s` is not a substitute: in JavaScript it also matches
 *  `\v` and the Unicode spaces, which `atob` does NOT ignore, so `\s` would
 *  silently accept payloads this helper must reject. */
const ASCII_WHITESPACE = /[\t\n\f\r ]/g;

export function snapshotDataUrlToBlob(dataUrl: string): Blob {
  if (!/^data:/i.test(dataUrl)) {
    throw new Error('Snapshot data URL must start with "data:"');
  }
  const comma = dataUrl.indexOf(",");
  if (comma < 0) {
    throw new Error('Snapshot data URL has no "," between the media type and the payload');
  }
  const [mime, ...parameters] = dataUrl.slice("data:".length, comma).split(";");
  if (mime.toLowerCase() !== PNG_MIME) {
    throw new Error(`Snapshot data URL must carry ${PNG_MIME}, got "${mime}"`);
  }
  if (!parameters.some(parameter => parameter.toLowerCase() === BASE64_MARKER)) {
    throw new Error('Snapshot data URL is not base64: the renderer always emits a ";base64" payload');
  }
  const payload = dataUrl.slice(comma + 1).replace(ASCII_WHITESPACE, "");
  if (payload.length === 0) {
    throw new Error("Snapshot data URL carries an empty payload");
  }
  let binary: string;
  try {
    // `atob` accepts legally unpadded base64, so `AA` needs no `==` appended.
    binary = atob(payload);
  } catch {
    throw new Error("Snapshot data URL payload is not valid base64");
  }
  // Belt and braces for the length check above: whatever the stripping set
  // becomes, a decode that produced no bytes must never yield a zero-byte Blob.
  if (binary.length === 0) {
    throw new Error("Snapshot data URL carries an empty payload");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: PNG_MIME });
}
