// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  JAM_SIGNED_IN_COOKIE,
  JAM_SIGNED_IN_KEY,
  JAM_SIGNED_IN_TTL_MS,
  JAM_SITE_TOKEN_COOKIE,
  JAM_SITE_TOKEN_KEY,
  adoptSignedParam,
  clearedTokenCookie,
  forgetJamSiteToken,
  isJamSiteToken,
  readJamSiteToken,
  readStoredToken,
  rememberJamSiteToken,
  tokenCookie,
  tokenFromCookieHeader,
  clearedHintCookie,
  decodeHint,
  encodeHint,
  forgetSignedIn,
  hintCookie,
  hintCookieDomain,
  hintFromCookieHeader,
  hintName,
  readSignedIn,
  readStoredHint,
  rememberSignedIn,
  signedParamIn,
  withSignedParam,
  withoutSignedParam,
  writeStoredHint,
} from "./jam-signed-in";

function clearCookie() {
  document.cookie = `${JAM_SIGNED_IN_COOKIE}=; Path=/; Max-Age=0`;
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  clearCookie();
  window.history.replaceState(null, "", "/");
});
afterEach(() => {
  clearCookie();
});

describe("the display hint", () => {
  it("keeps the first word, without control characters, cut short", () => {
    expect(hintName("Rafael Cammarano")).toBe("Rafael");
    expect(hintName("  ‮Ana\u0007  Souza ")).toBe("Ana");
    expect(hintName("a".repeat(60))).toBe("a".repeat(20));
    expect(hintName("   ")).toBeNull();
    expect(hintName(null)).toBeNull();
    expect(hintName(undefined)).toBeNull();
  });

  it("round-trips a name, an accent and a boolean", () => {
    expect(decodeHint(encodeHint("Zoé"))).toEqual({ name: "Zoé" });
    expect(decodeHint(encodeHint(null))).toEqual({ name: null });
    expect(encodeHint(null)).toBe("1");
  });

  it("reads nothing from anything that is not ours", () => {
    expect(decodeHint("")).toBeNull();
    expect(decodeHint("0")).toBeNull();
    expect(decodeHint("true")).toBeNull();
    expect(decodeHint("2.x")).toBeNull();
    expect(decodeHint(null)).toBeNull();
    // a broken escape is a signed-in hint with no name, not an exception
    expect(decodeHint("1.%E0%A4%A")).toEqual({ name: null });
  });
});

describe("the cookie", () => {
  it("is scoped to .pqp.gg on the hosted instance and nowhere else", () => {
    expect(hintCookieDomain("pqp.gg")).toBe(".pqp.gg");
    expect(hintCookieDomain("jam.pqp.gg")).toBe(".pqp.gg");
    expect(hintCookieDomain("www.pqp.gg")).toBe(".pqp.gg");
    expect(hintCookieDomain("evilpqp.gg")).toBeNull();
    expect(hintCookieDomain("pqp.gg.example.com")).toBeNull();
    expect(hintCookieDomain("localhost")).toBeNull();
    expect(hintCookieDomain("staging.pqp-3yr.pages.dev")).toBeNull();
  });

  it("is Secure and SameSite=Lax on https, with the thirty days", () => {
    const value = hintCookie("Rafa", "pqp.gg", true);
    expect(value).toContain(`${JAM_SIGNED_IN_COOKIE}=1.Rafa`);
    expect(value).toContain("Domain=.pqp.gg");
    expect(value).toContain("Secure");
    expect(value).toContain("SameSite=Lax");
    expect(value).toContain("Path=/");
    expect(value).toContain(`Max-Age=${JAM_SIGNED_IN_TTL_MS / 1000}`);
    expect(value).not.toMatch(/HttpOnly/i);
  });

  it("is host-only and not Secure on http localhost", () => {
    const value = hintCookie(null, "localhost", false);
    expect(value).not.toContain("Domain=");
    expect(value).not.toContain("Secure");
  });

  it("is removed with the same scope it was written with", () => {
    const value = clearedHintCookie("jam.pqp.gg", true);
    expect(value).toContain("Max-Age=0");
    expect(value).toContain("Domain=.pqp.gg");
    expect(value.startsWith(`${JAM_SIGNED_IN_COOKIE}=;`)).toBe(true);
  });

  it("is found among others, and ignores a lookalike", () => {
    expect(hintFromCookieHeader(`a=1; ${JAM_SIGNED_IN_COOKIE}=1.Ana; b=2`)).toEqual({ name: "Ana" });
    expect(hintFromCookieHeader(`x${JAM_SIGNED_IN_COOKIE}=1; b=2`)).toBeNull();
    expect(hintFromCookieHeader("")).toBeNull();
    expect(hintFromCookieHeader(null)).toBeNull();
  });
});

describe("the stored copy", () => {
  it("expires after thirty days and is not read from the future", () => {
    writeStoredHint(localStorage, "Ana", 1_000);
    expect(readStoredHint(localStorage, 1_000 + JAM_SIGNED_IN_TTL_MS)).toEqual({ name: "Ana" });
    expect(readStoredHint(localStorage, 1_000 + JAM_SIGNED_IN_TTL_MS + 1)).toBeNull();
    expect(readStoredHint(localStorage, 1_000 - 120_000)).toBeNull();
  });

  it("treats a hand-edited record as nobody", () => {
    for (const raw of ["", "nope", "{}", '{"value":1,"at":"x"}', '{"value":"zzz","at":1}', "null"]) {
      localStorage.setItem(JAM_SIGNED_IN_KEY, raw);
      expect(readStoredHint(localStorage)).toBeNull();
    }
    expect(readStoredHint(null)).toBeNull();
  });

  it("tolerates storage that throws", () => {
    const hostile = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    expect(readStoredHint(hostile)).toBeNull();
    expect(() => writeStoredHint(hostile, "x")).not.toThrow();
  });
});

describe("the address", () => {
  it("marks a link and unmarks it, keeping the rest", () => {
    expect(withSignedParam("https://jam.pqp.gg/")).toBe("https://jam.pqp.gg/?signed=1");
    expect(withSignedParam("http://localhost:5173/jam?lang=es")).toBe("http://localhost:5173/jam?lang=es&signed=1");
    expect(withSignedParam("https://jam.pqp.gg/m/x#a")).toBe("https://jam.pqp.gg/m/x?signed=1#a");
    expect(withoutSignedParam("https://jam.pqp.gg/m/x?signed=1&ref=clip#a")).toBe("https://jam.pqp.gg/m/x?ref=clip#a");
  });

  it("says only an explicit 1 means signed in", () => {
    expect(signedParamIn("?signed=1")).toBe(true);
    expect(signedParamIn("?signed=0")).toBe(false);
    expect(signedParamIn("?signed=true")).toBe(false);
    expect(signedParamIn("")).toBe(false);
  });
});

describe("in the browser", () => {
  it("is nobody until the app says so, then somebody, then nobody again", () => {
    expect(readSignedIn()).toBeNull();
    rememberSignedIn("Rafael Cammarano");
    expect(readSignedIn()).toEqual({ name: "Rafael" });
    expect(document.cookie).toContain(JAM_SIGNED_IN_COOKIE);
    forgetSignedIn();
    expect(readSignedIn()).toBeNull();
    expect(document.cookie).not.toContain(JAM_SIGNED_IN_COOKIE);
    expect(localStorage.getItem(JAM_SIGNED_IN_KEY)).toBeNull();
  });

  it("keeps a visit's marker in this tab only, and takes it off the address", () => {
    window.history.replaceState(null, "", "/jam/m/abc?signed=1&ref=clip");
    adoptSignedParam();
    expect(window.location.search).toBe("?ref=clip");
    expect(readSignedIn()).toEqual({ name: null });
    expect(localStorage.getItem(JAM_SIGNED_IN_KEY)).toBeNull();
    expect(sessionStorage.getItem(JAM_SIGNED_IN_KEY)).not.toBeNull();
  });

  it("keeps the name the app already left when the marker arrives", () => {
    rememberSignedIn("Ana");
    window.history.replaceState(null, "", "/jam?signed=1");
    adoptSignedParam();
    expect(readSignedIn()).toEqual({ name: "Ana" });
  });

  it("does nothing without the marker", () => {
    window.history.replaceState(null, "", "/jam?ref=x");
    adoptSignedParam();
    expect(readSignedIn()).toBeNull();
    expect(window.location.search).toBe("?ref=x");
  });

  it("drops the visit's copy when the cookie that was there at arrival is gone (a sign-out on the other origin)", () => {
    // the app wrote the shared cookie, then handed the visitor over with the marker
    document.cookie = `${JAM_SIGNED_IN_COOKIE}=1.Ana; Path=/`;
    window.history.replaceState(null, "", "/jam?signed=1");
    adoptSignedParam();
    expect(readSignedIn()).toEqual({ name: "Ana" });
    // sessionStorage is this origin's own: the app's sign-out cannot reach it, but it removes the cookie
    clearCookie();
    expect(readSignedIn()).toBeNull();
  });

  it("keeps the visit's copy when there was no cookie at arrival (a browser that refuses it)", () => {
    window.history.replaceState(null, "", "/jam?signed=1");
    adoptSignedParam();
    expect(readSignedIn()).toEqual({ name: null });
    expect(readSignedIn()).toEqual({ name: null });
  });

  it("does not trust a visit record that never said whether the cookie was there", () => {
    writeStoredHint(sessionStorage, "Ana");
    expect(readSignedIn()).toBeNull();
  });

  it("forgetting clears the visit's copy too", () => {
    window.history.replaceState(null, "", "/jam?signed=1");
    adoptSignedParam();
    forgetSignedIn();
    expect(readSignedIn()).toBeNull();
  });
});

describe("the site's read-only token", () => {
  const TOKEN = "jst1.eyJ1IjoieCIsImUiOjF9.c2ln";

  function clearTokenCookie() {
    document.cookie = `${JAM_SITE_TOKEN_COOKIE}=; Path=/; Max-Age=0`;
  }
  beforeEach(clearTokenCookie);
  afterEach(clearTokenCookie);

  it("is only what the server mints: a shape, never an arbitrary string", () => {
    expect(isJamSiteToken(TOKEN)).toBe(true);
    for (const bad of ["", "1", "jst1.x", "jst2.a.b", "Bearer jst1.a.b", `${TOKEN};x=1`, `${TOKEN} `, null, 3]) {
      expect(isJamSiteToken(bad)).toBe(false);
    }
  });

  it("is scoped like the hint: .pqp.gg and Secure on the hosted instance, host-only on localhost, and never past seven days", () => {
    const now = 1_000_000;
    const hosted = tokenCookie(TOKEN, now + 90 * 24 * 60 * 60 * 1000, now, "jam.pqp.gg", true);
    expect(hosted).toContain(`${JAM_SITE_TOKEN_COOKIE}=${TOKEN}`);
    expect(hosted).toContain("Domain=.pqp.gg");
    expect(hosted).toContain("Secure");
    // The token is read from script and never has to be sent on a cross-site navigation: Strict (the hint beside it is Lax).
    expect(hosted).toContain("SameSite=Strict");
    expect(hosted).not.toContain("SameSite=Lax");
    expect(hosted).toContain("Path=/;");
    expect(hosted).toContain(`Max-Age=${7 * 24 * 60 * 60}`);
    expect(hintCookie("Ana", "jam.pqp.gg", true)).toContain("SameSite=Lax");
    const local = tokenCookie(TOKEN, now + 60_000, now, "localhost", false);
    expect(local).not.toContain("Domain=");
    expect(local).not.toContain("Secure");
    expect(local).toContain("Max-Age=60");
    // The one that removes it has the scope it was written with.
    expect(clearedTokenCookie("jam.pqp.gg", true)).toContain("Domain=.pqp.gg");
    expect(clearedTokenCookie("jam.pqp.gg", true)).toContain("Max-Age=0");
  });

  it("is found among other cookies, and a lookalike or a hand-written value is nobody", () => {
    expect(tokenFromCookieHeader(`a=1; ${JAM_SITE_TOKEN_COOKIE}=${TOKEN}; b=2`)).toBe(TOKEN);
    expect(tokenFromCookieHeader(`x${JAM_SITE_TOKEN_COOKIE}=${TOKEN}`)).toBeNull();
    expect(tokenFromCookieHeader(`${JAM_SITE_TOKEN_COOKIE}=not-a-token`)).toBeNull();
    expect(tokenFromCookieHeader(null)).toBeNull();
  });

  it("is kept in the app's storage until it ends, and a hand-edited record is nobody", () => {
    const now = 5_000;
    const store = new Map<string, string>();
    const storage = { getItem: (key: string) => store.get(key) ?? null };
    store.set(JAM_SITE_TOKEN_KEY, JSON.stringify({ token: TOKEN, until: now + 1 }));
    expect(readStoredToken(storage, now)).toBe(TOKEN);
    expect(readStoredToken(storage, now + 1)).toBeNull();
    store.set(JAM_SITE_TOKEN_KEY, JSON.stringify({ token: "nope", until: now + 1 }));
    expect(readStoredToken(storage, now)).toBeNull();
    store.set(JAM_SITE_TOKEN_KEY, "{broken");
    expect(readStoredToken(storage, now)).toBeNull();
  });

  it("is written where the site reads it, and goes with the hint when the session ends", () => {
    expect(readJamSiteToken()).toBeNull();
    rememberJamSiteToken(TOKEN, Date.now() + 60_000);
    expect(readJamSiteToken()).toBe(TOKEN);
    expect(document.cookie).toContain(JAM_SITE_TOKEN_COOKIE);
    // A value that is not a token is never written.
    forgetJamSiteToken();
    rememberJamSiteToken("<script>", Date.now() + 60_000);
    expect(readJamSiteToken()).toBeNull();
    // Sign-out takes it away with the hint: nobody inherits a person's inbox on a shared browser.
    rememberSignedIn("Ana");
    rememberJamSiteToken(TOKEN, Date.now() + 60_000);
    forgetSignedIn();
    expect(readJamSiteToken()).toBeNull();
    expect(localStorage.getItem(JAM_SITE_TOKEN_KEY)).toBeNull();
    expect(document.cookie).not.toContain(JAM_SITE_TOKEN_COOKIE);
  });
});
