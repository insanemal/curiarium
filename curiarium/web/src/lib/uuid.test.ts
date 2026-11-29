// @vitest-environment jsdom
//
// `crypto.randomUUID` is secure-context-only: a LAN deployment served over plain
// http has no such method at all, which is exactly the state these cases set up.
// jsdom ships `randomUUID`, so a test that does not shadow it proves nothing -
// the shadowing helper below is how plain http is reproduced faithfully.
import { afterEach, describe, expect, it, vi } from "vitest";

import { newIdempotencyKey } from "./uuid";

/** Every key is a v4 UUID: version nibble 4, RFC 4122 variant, lowercase hex. */
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * Plain-http looks exactly like this: the API is absent, so `typeof
 * crypto.randomUUID === "function"` is false and a bare call throws TypeError.
 * jsdom ships randomUUID, so a test that does not shadow it proves nothing.
 */
function withoutRandomUUID(): void {
  Object.defineProperty(globalThis.crypto, "randomUUID", {
    configurable: true,
    value: undefined,
  });
}

function restoreRandomUUID(): void {
  Reflect.deleteProperty(globalThis.crypto, "randomUUID");
}

afterEach(() => {
  restoreRandomUUID();
  vi.restoreAllMocks();
});

describe("newIdempotencyKey", () => {
  it("uses crypto.randomUUID where the browser has it", () => {
    const randomUUID = vi
      .spyOn(globalThis.crypto, "randomUUID")
      .mockReturnValue("sentinel-key" as ReturnType<Crypto["randomUUID"]>);

    expect(newIdempotencyKey()).toBe("sentinel-key");
    expect(randomUUID).toHaveBeenCalledTimes(1);
  });

  it("hand-builds a v4 UUID where randomUUID is missing", () => {
    withoutRandomUUID();

    // The method really is gone: a helper that quietly used jsdom's own would
    // pass the assertion below while proving nothing about plain http.
    expect(typeof (globalThis.crypto as { randomUUID?: unknown }).randomUUID).toBe("undefined");

    expect(newIdempotencyKey()).toMatch(V4);
  });

  it("asks getRandomValues for the 16 bytes the v4 shape is built from", () => {
    withoutRandomUUID();
    const getRandomValues = vi.spyOn(globalThis.crypto, "getRandomValues");

    newIdempotencyKey();

    expect(getRandomValues).toHaveBeenCalledTimes(1);
    const [bytes] = getRandomValues.mock.calls[0];
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect((bytes as Uint8Array).length).toBe(16);
  });

  it("sets the version and variant nibbles, never the random ones", () => {
    withoutRandomUUID();
    // All-zero and all-ones entropy: the two draws where a missing mask would
    // show up as a `0` version nibble or a variant outside `[89ab]`.
    const draws = [new Uint8Array(16), new Uint8Array(16).fill(0xff)];
    const getRandomValues = vi.spyOn(globalThis.crypto, "getRandomValues");
    for (const draw of draws) {
      getRandomValues.mockImplementationOnce(<T extends ArrayBufferView | null>(array: T): T => {
        (array as unknown as Uint8Array).set(draw);
        return array;
      });

      const key = newIdempotencyKey();

      expect(key).toMatch(V4);
      expect(key[14]).toBe("4");
      expect("89ab").toContain(key[19]);
    }
  });

  it("mints 1000 distinct keys under the shadow", () => {
    withoutRandomUUID();

    const keys = new Set<string>();
    for (let index = 0; index < 1000; index += 1) {
      const key = newIdempotencyKey();
      expect(key).toMatch(V4);
      keys.add(key);
    }

    expect(keys.size).toBe(1000);
  });

  it("leaves the runtime's own randomUUID in place between cases", () => {
    // The shadow is an own property; deleting it uncovers jsdom's prototype
    // method again. A suite that left the API dead would poison every suite
    // sharing this worker, so the restoration is asserted rather than assumed.
    expect(typeof globalThis.crypto.randomUUID).toBe("function");
    withoutRandomUUID();
    expect(typeof globalThis.crypto.randomUUID).toBe("undefined");
    restoreRandomUUID();
    expect(typeof globalThis.crypto.randomUUID).toBe("function");
    expect(newIdempotencyKey()).not.toBe("");
  });
});
