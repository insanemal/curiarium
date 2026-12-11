// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { engineTriple, getCuratorStatus, measureScope } from "./api/curator";
import { storeToken } from "./auth";

type MockResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
  headers: Headers;
};

function respond(payload: unknown, init: { ok?: boolean; status?: number; body?: string } = {}): MockResponse {
  const body = init.body ?? JSON.stringify(payload);
  return {
    ok: init.ok ?? true,
    status: init.status ?? 200,
    json: async () => payload,
    text: async () => body,
    headers: new Headers(),
  };
}

type MockFetch = ReturnType<typeof vi.fn<(input: string, init?: RequestInit) => Promise<MockResponse>>>;

function installFetch(response: MockResponse): MockFetch {
  const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<MockResponse>>(
    async () => response,
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function installMemoryStorage(): void {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length(): number {
      return store.size;
    },
    clear(): void {
      store.clear();
    },
    getItem(key: string): string | null {
      return store.has(key) ? (store.get(key) as string) : null;
    },
    key(index: number): string | null {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string): void {
      store.delete(key);
    },
    setItem(key: string, value: string): void {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(window, "localStorage", { configurable: true, value: storage });
}

const STATUS = {
  curator_version: 3,
  doc_reader_version: 1,
  rule_set_stamp: "426f0e7865e3f3a4",
  vocab_revision: 0,
  pass_seconds: 300,
  pass_archives: 200,
  pass_peek_bytes: 1073741824,
  scopes: [],
  nightly_interval_seconds: 86400,
  post_scan_enabled: true,
  coverage: { opened: 0, archives_total: 0, message: "" },
  last_operation_id: null,
  last_finished_at: null,
  last_cost: null,
};

beforeEach(() => {
  installMemoryStorage();
  storeToken("test-token");
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the Curator status read", () => {
  it("reads GET /curator/status once and returns the payload verbatim", async () => {
    const fetchMock = installFetch(respond(STATUS));
    const status = await getCuratorStatus();

    expect(status).toEqual(STATUS);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8000/curator/status");
    expect(new Headers((init as RequestInit).headers).get("Authorization")).toBe("Bearer test-token");
  });

  it("throws UnauthorizedError on a 401", async () => {
    installFetch(respond({ detail: "Authentication required" }, { ok: false, status: 401 }));
    await expect(getCuratorStatus()).rejects.toMatchObject({ name: "UnauthorizedError" });
  });

  it("states the engine triple as separate facts, never as the product version", () => {
    expect(engineTriple(STATUS as never)).toBe("Curator 3 / reader 1 / rules 426f0e78");
    expect(engineTriple(null)).toBeNull();
  });
});

describe("the scoped Refresh", () => {
  it("posts the scope and returns the resolved operation", async () => {
    const fetchMock = installFetch(respond({ operation_id: "op-1", adopted: true, scope: "maker" }));
    const result = await measureScope("maker");

    expect(result).toEqual({ operation_id: "op-1", adopted: true, scope: "maker" });
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("http://localhost:8000/curator/measure");
    expect((init as RequestInit).method).toBe("POST");
    expect((init as RequestInit).body).toBe(JSON.stringify({ path: "maker" }));
  });

  it("surfaces the server's refusal sentence", async () => {
    installFetch(
      respond({ detail: "no folder 'x' in the library" }, { ok: false, status: 409, body: '{"detail":"no folder' }),
    );
    await expect(measureScope("x")).rejects.toThrow();
  });
});
