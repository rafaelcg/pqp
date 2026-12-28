// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ calls: [] as Array<(value: unknown) => void>, paths: [] as string[] }));
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn((path: string) => {
    api.paths.push(path);
    return new Promise((resolve) => api.calls.push(resolve));
  }),
}));

import { JAM_SIGNED_IN_KEY, forgetSignedIn, readJamSiteToken, rememberSignedIn } from "./jam-signed-in";
import { ensureJamSiteToken, resetJamSiteTokenAskForTests, signOutOfJam } from "./jam-site-session";

const tokenFor = (name: string) => ({
  token: `jst1.${name}.c2ln`,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  localStorage.clear();
  api.calls.length = 0;
  api.paths.length = 0;
  resetJamSiteTokenAskForTests();
  forgetSignedIn();
});

describe("the site's token request", () => {
  it("writes the answer where the site reads it", async () => {
    ensureJamSiteToken("a");
    api.calls[0]!(tokenFor("a"));
    await flush();
    expect(readJamSiteToken()).toBe("jst1.a.c2ln");
  });

  it("a late answer after sign-out is dropped: nobody inherits a person's inbox on a shared browser", async () => {
    ensureJamSiteToken("a");
    forgetSignedIn();
    api.calls[0]!(tokenFor("a"));
    await flush();
    expect(readJamSiteToken()).toBeNull();
  });

  it("a late answer for the account that left never replaces the one now signed in", async () => {
    ensureJamSiteToken("a");
    ensureJamSiteToken("b");
    expect(api.calls).toHaveLength(2);
    api.calls[1]!(tokenFor("b"));
    await flush();
    api.calls[0]!(tokenFor("a"));
    await flush();
    expect(readJamSiteToken()).toBe("jst1.b.c2ln");
  });
});

describe("signing out of the Jam, on the app's origin", () => {
  function stubLocation() {
    const replaced: string[] = [];
    vi.stubGlobal("location", { ...window.location, hostname: "pqp.gg", host: "pqp.gg", protocol: "https:", replace: (href: string) => void replaced.push(href) });
    return replaced;
  }

  it("ends the site's tokens with the session, takes every local copy, signs out of Clerk and lands on the site signed out", async () => {
    const replaced = stubLocation();
    const clerk = vi.fn(async () => undefined);
    vi.stubGlobal("Clerk", { signOut: clerk });
    (window as unknown as { Clerk: unknown }).Clerk = { signOut: clerk };
    rememberSignedIn("Ana");
    const done = signOutOfJam("pt-BR");
    expect(api.paths).toEqual(["/api/jam-site/revoke"]);
    // The copies go only once the revoke has had its say, and Clerk is asked last, with the site as where to land.
    expect(localStorage.getItem(JAM_SIGNED_IN_KEY)).not.toBeNull();
    api.calls[0]!({ ok: true });
    await done;
    expect(localStorage.getItem(JAM_SIGNED_IN_KEY)).toBeNull();
    expect(clerk).toHaveBeenCalledWith({ redirectUrl: "https://jam.pqp.gg/?lang=pt-BR" });
    expect(replaced).toEqual([]);
    delete (window as unknown as { Clerk?: unknown }).Clerk;
    vi.unstubAllGlobals();
  });

  it("lands on the site when Clerk's sign-out never finishes", async () => {
    vi.useFakeTimers();
    const replaced = stubLocation();
    (window as unknown as { Clerk: unknown }).Clerk = { signOut: () => new Promise(() => undefined) };
    const done = signOutOfJam("en");
    api.calls[0]!({ ok: true });
    await vi.advanceTimersByTimeAsync(5100);
    await done;
    expect(replaced).toEqual(["https://jam.pqp.gg/?lang=en"]);
    delete (window as unknown as { Clerk?: unknown }).Clerk;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("still leaves when the revoke never answers, and without Clerk goes straight to the site", async () => {
    vi.useFakeTimers();
    const replaced = stubLocation();
    delete (window as unknown as { Clerk?: unknown }).Clerk;
    const done = signOutOfJam("en");
    await vi.advanceTimersByTimeAsync(3100);
    await done;
    expect(replaced).toEqual(["https://jam.pqp.gg/?lang=en"]);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
});
