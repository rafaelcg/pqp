import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, apiFetch, fetchMe, isApiUnreachableMessage, setAuthTokenProvider, setMemberVoiceMuted } from "./api";
import { START_SPREAD_KEY } from "./reconnect-jitter";

/**
 * Regression coverage for the moderator "cannot un-mute" report: a server
 * owner server-muted a member as a joke, then every unmute attempt showed
 * "Network error reaching API." even though pqp's API was healthy the whole
 * time.
 *
 * `apiFetch` used to call Clerk's `getToken` (the token provider) inside the
 * same `try` block that turns a `TypeError` into "Network error reaching
 * API.". Clerk's own token refresh is a network call in its own right (a
 * session JWT lives about a minute), so a one-off blip reaching *Clerk*
 * threw the same `TypeError` a blip reaching *pqp* would, and got the same
 * misleading message — which is exactly what let a mute (issued on a still-
 * cached token) succeed and an unmute moments later (needing a refresh) fail
 * with a message that named the wrong service and gave the moderator nothing
 * to act on.
 */

let fetchSpy: ReturnType<typeof vi.fn>;

function okResponse(body: unknown) {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
  } as unknown as Response;
}

beforeEach(() => {
  fetchSpy = vi.fn(async () => okResponse({ ok: true }));
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("window", {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("apiFetch token-provider resilience", () => {
  it("retries a token fetch that throws once, and the unmute request still succeeds", async () => {
    const getToken = vi
      .fn()
      // The first call (mirrors Clerk's getToken during a live refresh)
      // throws a TypeError, same shape as a real network failure.
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce("fresh-token");
    setAuthTokenProvider(getToken);

    await expect(
      setMemberVoiceMuted("server-1", "user-1", false),
    ).resolves.toEqual({ ok: true });

    // One failed attempt, one retry that supplied a token, one actual
    // request to pqp's API carrying it.
    expect(getToken).toHaveBeenCalledTimes(2);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it("names the session, not the API, when the token provider keeps failing", async () => {
    setAuthTokenProvider(async () => {
      throw new TypeError("Failed to fetch");
    });

    let caught: unknown;
    try {
      await setMemberVoiceMuted("server-1", "user-1", false);
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).message).toContain("session");
    expect((caught as ApiError).message).not.toContain("Network error reaching API");
    // Never blamed on the API: the actual request never had to go out.
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("still reports a real network failure honestly once the token is fine", async () => {
    setAuthTokenProvider(async () => "fresh-token");
    fetchSpy.mockRejectedValue(new TypeError("Failed to fetch"));

    let caught: unknown;
    try {
      await setMemberVoiceMuted("server-1", "user-1", false);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).message).toContain("Network error reaching API");
    // The boot failure screen recognises it, and nothing else.
    expect(isApiUnreachableMessage((caught as ApiError).message)).toBe(true);
    expect(isApiUnreachableMessage("Not found")).toBe(false);
  });

  it("recognises the timeout line too", async () => {
    setAuthTokenProvider(async () => "fresh-token");
    fetchSpy.mockRejectedValue(new DOMException("The operation was aborted.", "AbortError"));

    let caught: unknown;
    try {
      await setMemberVoiceMuted("server-1", "user-1", false);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).message).toBe("API request timed out.");
    expect(isApiUnreachableMessage((caught as ApiError).message)).toBe(true);
  });
});

/** Which answers leave the "a crowd may reload" note (`reconnect-jitter.ts`). */
describe("apiFetch crowd note", () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    setAuthTokenProvider(async () => "token");
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    });
  });

  const answer = (status: number, body: unknown) => ({
    ok: false,
    status,
    headers: new Headers({ "content-type": "application/json" }),
    json: async () => body,
  });

  it.each([
    [503, { error: "database_unavailable" }, true],
    [502, {}, true],
    [504, {}, true],
    [503, { error: "GIF search is not configured on this server" }, false],
    [403, { error: "no" }, false],
    [429, { error: "slow down" }, false],
  ])("status %i %o notes: %s", async (status, body, noted) => {
    fetchSpy.mockResolvedValue(answer(status, body));
    await expect(setMemberVoiceMuted("s", "u", false)).rejects.toThrow();
    expect(stored.has("pqp:crowd-seen-at")).toBe(noted);
  });

  it("does not note a read the caller cancelled", async () => {
    fetchSpy.mockRejectedValue(new DOMException("aborted", "AbortError"));
    const controller = new AbortController();
    controller.abort();
    await expect(
      apiFetch("/api/stories/friends", { signal: controller.signal }),
    ).rejects.toThrow();
    expect(stored.has("pqp:crowd-seen-at")).toBe(false);
  });

  it("notes a request that timed out", async () => {
    fetchSpy.mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(apiFetch("/api/me")).rejects.toThrow();
    expect(stored.has("pqp:crowd-seen-at")).toBe(true);
  });

  it("notes a server that cannot be reached", async () => {
    fetchSpy.mockRejectedValue(new TypeError("Failed to fetch"));
    await expect(setMemberVoiceMuted("s", "u", false)).rejects.toThrow();
    expect(stored.has("pqp:crowd-seen-at")).toBe(true);
  });
});

describe("fetchMe and the start spread", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("remembers the flag, and an answer without it clears it", async () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    });
    const answer = (body: object) =>
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          new Response(JSON.stringify(body), {
            headers: { "content-type": "application/json" },
          }),
        ),
      );
    answer({ id: "u", startSpread: true });
    await fetchMe();
    expect(stored.get(START_SPREAD_KEY)).toBe("1");
    // An API from before the flag, or with it off, sends no field.
    answer({ id: "u" });
    await fetchMe();
    expect(stored.has(START_SPREAD_KEY)).toBe(false);
  });
});
