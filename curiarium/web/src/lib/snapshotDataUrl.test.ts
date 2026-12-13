import { describe, expect, it } from "vitest";

import { snapshotDataUrlToBlob } from "./snapshotDataUrl";

/** A real 1x1 PNG (69 bytes): the server's image check accepts these bytes, so
 *  a byte-exact assertion is meaningful where a size check would not be. */
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR42mP4z8AAAAMBAQD3A0FDAAAAAElFTkSuQmCC";

/** The fixture's bytes, derived from the same constant rather than retyped. */
function decode(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Length and every byte, so a truncated or padded decode cannot pass. */
function expectBytes(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.length).toBe(expected.length);
  for (let i = 0; i < expected.length; i += 1) {
    expect(actual[i]).toBe(expected[i]);
  }
}

async function bytesOf(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

describe("snapshotDataUrlToBlob", () => {
  it("returns an image/png blob whose bytes are exactly the decoded payload", async () => {
    const blob = snapshotDataUrlToBlob(`data:image/png;base64,${PNG_1X1_BASE64}`);

    expect(blob.type).toBe("image/png");
    expectBytes(await bytesOf(blob), decode(PNG_1X1_BASE64));
  });

  it("accepts padded and legally unpadded base64 alike", async () => {
    const padded = snapshotDataUrlToBlob("data:image/png;base64,AA==");
    const unpadded = snapshotDataUrlToBlob("data:image/png;base64,AA");

    expectBytes(await bytesOf(padded), new Uint8Array([0]));
    expectBytes(await bytesOf(unpadded), new Uint8Array([0]));
  });

  it("tolerates the ASCII whitespace a wrapped payload carries, form feed included", async () => {
    const payload = `${PNG_1X1_BASE64.slice(0, 10)}\n ${PNG_1X1_BASE64.slice(10, 30)}\r\n\f${PNG_1X1_BASE64.slice(30, 50)}\t ${PNG_1X1_BASE64.slice(50)}`;

    const blob = snapshotDataUrlToBlob(`data:image/png;base64,${payload}`);

    expectBytes(await bytesOf(blob), decode(PNG_1X1_BASE64));
  });

  it("reads the scheme, media type and base64 marker case-insensitively", async () => {
    const blob = snapshotDataUrlToBlob(`DATA:IMAGE/PNG;BASE64,${PNG_1X1_BASE64}`);

    expect(blob.type).toBe("image/png");
    expectBytes(await bytesOf(blob), decode(PNG_1X1_BASE64));
  });

  it("refuses a value that is not a data URL", () => {
    expect(() => snapshotDataUrlToBlob("image.png")).toThrow(/must start with "data:"/);
  });

  it("refuses a media type that is not image/png", () => {
    expect(() => snapshotDataUrlToBlob(`data:image/jpeg;base64,${PNG_1X1_BASE64}`)).toThrow(
      /must carry image\/png, got "image\/jpeg"/,
    );
  });

  it("refuses a data URL with no media type at all", () => {
    expect(() => snapshotDataUrlToBlob("data:;base64,AA==")).toThrow(/must carry image\/png, got ""/);
  });

  it("refuses a percent-encoded payload instead of guessing at a decoder", () => {
    expect(() => snapshotDataUrlToBlob("data:image/png,iVBORw0KGgo")).toThrow(/not base64/);
  });

  it("refuses payload text that is not base64", () => {
    expect(() => snapshotDataUrlToBlob("data:image/png;base64,****")).toThrow(/not valid base64/);
  });

  it("refuses an empty payload rather than returning a zero-byte blob", () => {
    expect(() => snapshotDataUrlToBlob("data:image/png;base64,")).toThrow(/empty payload/);
  });

  it("refuses a payload that is only ASCII whitespace rather than returning a zero-byte blob", () => {
    for (const whitespaceOnly of ["\f", " \f\n", "\t\n\r "]) {
      expect(() => snapshotDataUrlToBlob(`data:image/png;base64,${whitespaceOnly}`)).toThrow(
        /empty payload/,
      );
    }
  });
});
