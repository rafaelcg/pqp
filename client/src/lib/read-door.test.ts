import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/utils", async (real) => ({
  ...(await real<typeof import("@/lib/utils")>()),
  getApiBaseUrl: () => "https://api.example",
}));

import { apiFetch, setAuthTokenProvider } from "@/lib/api";
import { applyOnePreflight, resetReadDoorForTests } from "@/lib/read-door";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
const net = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const sent = () =>
  net.mock.calls.map(([url, init]) => {
    const door = (init.headers as Record<string, string>)["X-Pqp-Read"];
    return `${init.method ?? "GET"} ${url.replace("https://api.example", "")}${door ? ` ${door}` : ""}`;
  });

const kept = new Map<string, string>();
beforeEach(() => {
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  });
  vi.stubGlobal("location", new URL("https://web.example/app"));
  vi.stubGlobal("window", globalThis);
  vi.stubGlobal("fetch", net);
  net.mockReset().mockImplementation(async () => json({ ok: true }));
  setAuthTokenProvider(async () => "t");
});
afterEach(() => {
  kept.clear();
  resetReadDoorForTests();
  vi.unstubAllGlobals();
});

describe("one address for signed-in reads", () => {
  it("is not used until the flag says so", async () => {
    await apiFetch("/api/me");
    expect(sent()).toEqual(["GET /api/me"]);
  });

  it("carries reads and the read cursor, and leaves other writes, public reads and proxy-routed reads alone", async () => {
    applyOnePreflight({ onePreflight: true });
    await apiFetch("/api/channels/a/messages?limit=50");
    await apiFetch("/api/channels/a/read", { method: "POST" });
    await apiFetch("/api/channels/a/pins/b", { method: "POST" });
    await apiFetch("/api/voice/config");
    await apiFetch("/api/servers/a/roles");
    setAuthTokenProvider(async () => null);
    await apiFetch("/api/public/profiles/a");
    expect(sent()).toEqual([
      "POST /api/read /api/channels/a/messages?limit=50",
      "POST /api/read POST /api/channels/a/read",
      "POST /api/channels/a/pins/b",
      "GET /api/voice/config",
      "GET /api/servers/a/roles",
      "GET /api/public/profiles/a",
    ]);
  });

  it("is remembered for the next start, and forgotten when the flag goes off", async () => {
    applyOnePreflight({ onePreflight: true });
    resetReadDoorForTests();
    await apiFetch("/api/me");
    applyOnePreflight({});
    resetReadDoorForTests();
    await apiFetch("/api/me");
    expect(sent()).toEqual(["POST /api/read /api/me", "GET /api/me"]);
  });

  it.each([
    ["answers 404", async () => json({ error: "Not found" }, 404)],
    ["refuses the header", async () => Promise.reject(new TypeError("Failed to fetch"))],
  ])("an API without the address (%s) costs one retry, then the old way", async (_, answer) => {
    applyOnePreflight({ onePreflight: true });
    net.mockImplementation(async (url) => (url.endsWith("/api/read") ? answer() : json({ ok: 1 })));
    expect(await apiFetch("/api/me")).toEqual({ ok: 1 });
    await apiFetch("/api/me");
    expect(sent()).toEqual(["POST /api/read /api/me", "GET /api/me", "GET /api/me"]);
  });

  it("once it has worked, a 404 is the answer and a dropped connection is asked again", async () => {
    applyOnePreflight({ onePreflight: true });
    await apiFetch("/api/me");
    net.mockResolvedValueOnce(json({ error: "Not found" }, 404));
    await expect(apiFetch("/api/channels/gone")).rejects.toMatchObject({ status: 404 });
    net.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await apiFetch("/api/me");
    await apiFetch("/api/me");
    expect(sent().slice(1)).toEqual([
      "POST /api/read /api/channels/gone",
      "POST /api/read /api/me",
      "GET /api/me",
      "POST /api/read /api/me",
    ]);
  });
});
