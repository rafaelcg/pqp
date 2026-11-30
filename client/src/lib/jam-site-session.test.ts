// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ calls: [] as Array<(value: unknown) => void> }));
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(() => new Promise((resolve) => api.calls.push(resolve))),
}));

import { forgetSignedIn, readJamSiteToken } from "./jam-signed-in";
import { ensureJamSiteToken, resetJamSiteTokenAskForTests } from "./jam-site-session";

const tokenFor = (name: string) => ({
  token: `jst1.${name}.c2ln`,
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
});
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  localStorage.clear();
  api.calls.length = 0;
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
