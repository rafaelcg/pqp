// @vitest-environment jsdom
// @vitest-environment-options { "url": "https://pqp.gg/app" }
import type { JamBetaEntry } from "@pqp/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Jam beta list's rules, with no DOM to draw (`lib/jam-beta.ts`): when the
 * corner card wants the corner and every stop condition that ends it, what the
 * chips do, what the popup needs before it may send, the stash that carries the
 * popup through sign-up, and the order of the queue.
 */

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiFetch }));

const store = await import("./jam-beta");
const { cornerOrder, winningCornerHint, CORNER_HINT_ORDER } = await import("./corner-hints");
const intents = await import("./handle-intent");
const { jamBetaIntentHref, JAM_BETA_SITE_REF } = await import("./jam-intent");
const listed = await import("./jam-beta-listed");
const { isNewcomerAccount } = await import("./party-newcomer");

const WANTING: Parameters<typeof store.jamTeaserWanted>[0] = {
  teaser: true,
  ready: true,
  listAnswered: true,
  listed: false,
  inBetaServer: false,
  announced: false,
  seen: false,
  closed: false,
  automated: false,
  campaignsYield: false,
  newAccount: false,
  firstRunOnScreen: false,
};

describe("when the teaser card wants the corner", () => {
  it("does, for a ready account that nothing has stopped", () => {
    expect(store.jamTeaserWanted(WANTING)).toBe(true);
  });

  // Every stop condition of the campaign doc, one at a time: each alone ends it.
  const STOPS: ReadonlyArray<[string, Partial<typeof WANTING>]> = [
    ["the flag is off", { teaser: false }],
    ["the account is not ready (no onboarding, the age gate)", { ready: false }],
    ["the list has not answered yet, or says it is closed", { listAnswered: false }],
    ["the account is already on the list", { listed: true }],
    ["the account is in a server where the beta is on", { inBetaServer: true }],
    ["the launch card took over (jam_announcement)", { announced: true }],
    ["it painted for this account before, on any device", { seen: true }],
    ["Agora não or the X was pressed", { closed: true }],
    ["a driver is controlling the browser", { automated: true }],
    ["a live party or the watch-now strip owns the moment", { campaignsYield: true }],
    ["the account is brand new (first run under 24 h ago, or this session)", { newAccount: true }],
    ["the first-run checklist or a first-run sheet is on screen", { firstRunOnScreen: true }],
  ];
  it.each(STOPS)("not when %s", (_name, patch) => {
    expect(store.jamTeaserWanted({ ...WANTING, ...patch })).toBe(false);
  });

  it("stops AT ONCE: the same facts, one flipped, and the card is gone", () => {
    expect(store.jamTeaserWanted(WANTING)).toBe(true);
    expect(store.jamTeaserWanted({ ...WANTING, listed: true })).toBe(false);
    expect(store.jamTeaserWanted({ ...WANTING, inBetaServer: true })).toBe(false);
    expect(store.jamTeaserWanted({ ...WANTING, announced: true })).toBe(false);
  });

  it("writes the account's stamp as the preference the server keeps", () => {
    expect(store.jamTeaserSeenPatch(new Date("2026-11-28T12:00:00Z"))).toEqual({
      jamTeaserAt: "2026-11-28T12:00:00.000Z",
    });
  });

  it("asks for the list only with the flag on and an account to answer", () => {
    expect(store.shouldLoadJamBeta({ teaser: true, ready: true })).toBe(true);
    expect(store.shouldLoadJamBeta({ teaser: false, ready: true })).toBe(false);
    expect(store.shouldLoadJamBeta({ teaser: true, ready: false })).toBe(false);
  });
});

describe("not for a brand-new account", () => {
  const NOW = Date.parse("2026-11-28T12:00:00Z");
  const hoursAgo = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
  const wanted = (onboardedAt: string | undefined) =>
    store.jamTeaserWanted({
      ...WANTING,
      newAccount: isNewcomerAccount(onboardedAt, NOW),
    });

  it("an account onboarded 1 hour ago gets no teaser", () => {
    expect(wanted(hoursAgo(1))).toBe(false);
  });

  it("an account onboarded 23 hours ago still gets none", () => {
    expect(wanted(hoursAgo(23))).toBe(false);
  });

  it("an account onboarded 25 hours ago gets it", () => {
    expect(wanted(hoursAgo(25))).toBe(true);
  });

  it("an account with no onboardedAt (an old one) gets it", () => {
    expect(wanted(undefined)).toBe(true);
  });
});

describe("where the card sits in the corner queue", () => {
  it("is after notifyOffer and before qg, for a member and for a newcomer", () => {
    for (const newcomer of [false, true]) {
      const order = cornerOrder(newcomer);
      expect(order.indexOf("jamTeaser")).toBe(order.indexOf("notifyOffer") + 1);
      expect(order.indexOf("jamTeaser")).toBeLessThan(order.indexOf("qg"));
    }
    expect(CORNER_HINT_ORDER.filter((id) => id === "jamTeaser")).toHaveLength(1);
  });

  it("beats the QG invite and the launch card, and loses to a Baú post and a notify offer", () => {
    expect(winningCornerHint({ jamTeaser: true, qg: true, jamNews: true })).toBe("jamTeaser");
    expect(winningCornerHint({ jamTeaser: true, notifyOffer: true })).toBe("notifyOffer");
    expect(winningCornerHint({ jamTeaser: true, communityHomePost: true })).toBe("communityHomePost");
  });

  it("never shows beside the beta card: the one wins in a server with Jam, the other is retired there", () => {
    // jamBeta is ahead of qg and the rest; the teaser retires on `inBetaServer`.
    expect(winningCornerHint({ jamTeaser: true, jamBeta: true })).toBe("jamTeaser");
    expect(store.jamTeaserWanted({ ...WANTING, inBetaServer: true })).toBe(false);
    expect(winningCornerHint({ jamTeaser: false, jamBeta: true, qg: true })).toBe("jamBeta");
  });

  it("is a campaign: a quiet context holds it, nothing is stored for it", () => {
    expect(winningCornerHint({ jamTeaser: true }, { quiet: true })).toBeNull();
    expect(winningCornerHint({ jamTeaser: true, qg: true }, { quiet: true })).toBeNull();
  });
});

describe("the chips", () => {
  it("pick and unpick, in the order tapped, as many as apply", () => {
    let picked: Parameters<typeof store.toggleJamBetaInstrument>[0] = [];
    picked = store.toggleJamBetaInstrument(picked, "bass");
    picked = store.toggleJamBetaInstrument(picked, "guitar");
    expect(picked).toEqual(["bass", "guitar"]);
    picked = store.toggleJamBetaInstrument(picked, "bass");
    expect(picked).toEqual(["guitar"]);
  });

  it("'Não toco, quero ouvir' clears the instruments, and an instrument clears it", () => {
    expect(store.toggleJamBetaInstrument(["bass", "keys"], "listen")).toEqual(["listen"]);
    expect(store.toggleJamBetaInstrument(["listen"], "drums")).toEqual(["drums"]);
    expect(store.toggleJamBetaInstrument(["listen"], "listen")).toEqual([]);
  });

  it("the fourth lane takes the first one picked, and stays dashed for 'listen'", () => {
    expect(store.laneInstrument([])).toBeNull();
    expect(store.laneInstrument(["bass", "guitar"])).toBe("bass");
    expect(store.laneInstrument(["listen"])).toBeNull();
    expect(store.firstPlayed(["guitar", "bass"])).toBe("guitar");
    expect(store.firstPlayed(["listen"])).toBeNull();
  });
});

describe("what the popup needs before it may send", () => {
  const SERVERS = [
    { id: "s1", name: "Garagem" },
    { id: "s2", name: "Sessão" },
  ];

  it("question one is required, always", () => {
    expect(
      store.jamBetaAnswersComplete({ instruments: [], asksServer: false, wantsServer: null, serverId: null }),
    ).toBe(false);
    expect(
      store.jamBetaAnswersComplete({ instruments: ["listen"], asksServer: false, wantsServer: null, serverId: null }),
    ).toBe(true);
  });

  it("question two is required only when it is shown, and 'Sim' needs a server", () => {
    const base = { instruments: ["bass"] as const, asksServer: true };
    expect(store.jamBetaAnswersComplete({ ...base, wantsServer: null, serverId: "s1" })).toBe(false);
    expect(store.jamBetaAnswersComplete({ ...base, wantsServer: true, serverId: null })).toBe(false);
    expect(store.jamBetaAnswersComplete({ ...base, wantsServer: true, serverId: "s1" })).toBe(true);
    expect(store.jamBetaAnswersComplete({ ...base, wantsServer: false, serverId: "s1" })).toBe(true);
  });

  it("sends a server only for 'Sim', and 'Não' (or no question) sends none: an interest for the QG", () => {
    const answers = { instruments: ["bass", "keys"] as const, asksServer: true, serverId: "s1" };
    expect(store.jamBetaRequestFor({ ...answers, wantsServer: true }, "jam-card")).toEqual({
      instruments: ["bass", "keys"],
      serverId: "s1",
      ref: "jam-card",
    });
    expect(store.jamBetaRequestFor({ ...answers, wantsServer: false }, null).serverId).toBeNull();
    expect(
      store.jamBetaRequestFor({ instruments: ["listen"], asksServer: false, wantsServer: null, serverId: "s1" }, null)
        .serverId,
    ).toBeNull();
  });

  it("the select starts on the open server when it is one of them, else the first", () => {
    expect(store.prefilledServerId(SERVERS, "s2")).toBe("s2");
    expect(store.prefilledServerId(SERVERS, "not-mine")).toBe("s1");
    expect(store.prefilledServerId(SERVERS, null)).toBe("s1");
    expect(store.prefilledServerId([], "s1")).toBeNull();
  });
});

describe("the list store", () => {
  const ENTRY: JamBetaEntry = {
    kind: "interest",
    instruments: ["bass"],
    serverId: null,
    serverName: null,
    ref: "jam-teaser",
    createdAt: "2026-11-28T10:00:00.000Z",
    updatedAt: "2026-11-28T10:00:00.000Z",
  };

  beforeEach(() => {
    apiFetch.mockReset();
    store.resetJamBeta();
    window.localStorage.clear();
  });
  afterEach(() => {
    store.resetJamBeta();
  });

  it("holds the answer, and writes the hint the closed site reads when the account is on the list", async () => {
    apiFetch.mockResolvedValue({ enabled: true, entry: ENTRY, servers: [], inBetaServer: false });
    await store.loadJamBeta();
    expect(store.readJamBetaForTests()).toMatchObject({ loaded: true, enabled: true, entry: ENTRY });
    expect(listed.readJamBetaListed()).toBe(true);
  });

  it("an account that is not on the list takes the hint away", async () => {
    listed.markJamBetaListed();
    apiFetch.mockResolvedValue({ enabled: true, entry: null, servers: [], inBetaServer: false });
    await store.loadJamBeta();
    expect(listed.readJamBetaListed()).toBe(false);
  });

  it("a closed list (flag off) never writes the hint either way", async () => {
    listed.markJamBetaListed();
    apiFetch.mockResolvedValue({ enabled: false, entry: null, servers: [], inBetaServer: false });
    await store.loadJamBeta();
    expect(listed.readJamBetaListed()).toBe(true);
    expect(store.readJamBetaForTests().enabled).toBe(false);
  });

  it("an API without the route reads as off, and a blip is a failure, not an answer", async () => {
    apiFetch.mockRejectedValueOnce(Object.assign(new Error("nope"), { status: 404 }));
    await store.loadJamBeta();
    expect(store.readJamBetaForTests()).toMatchObject({ loaded: true, enabled: false, failed: false });

    store.resetJamBeta();
    apiFetch.mockRejectedValueOnce(new Error("offline"));
    await store.loadJamBeta();
    expect(store.readJamBetaForTests()).toMatchObject({ loaded: false, failed: true });
  });

  it("an auth that has not settled (401, 403) is a failure to retry, never cached as 'off'", async () => {
    for (const code of [401, 403]) {
      store.resetJamBeta();
      apiFetch.mockRejectedValueOnce(Object.assign(new Error("auth"), { status: code }));
      await store.loadJamBeta();
      expect(store.readJamBetaForTests()).toMatchObject({ loaded: false, failed: true });
      apiFetch.mockResolvedValueOnce({ enabled: true, entry: null, servers: [], inBetaServer: false });
      await store.loadJamBeta();
      expect(store.readJamBetaForTests()).toMatchObject({ loaded: true, enabled: true, failed: false });
    }
  });

  it("a join the popup made is the truth at once, and another account empties it", async () => {
    store.setJamBetaOwner("alice");
    store.rememberJamBetaEntry(ENTRY);
    expect(store.readJamBetaForTests().entry).toEqual(ENTRY);
    store.setJamBetaOwner("bob");
    expect(store.readJamBetaForTests()).toMatchObject({ loaded: false, entry: null });
  });
});

describe("the intent that carries the popup through sign-up", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
  };

  it("reads the intent and its tag from the address, and a tag that is not a short one is no tag", () => {
    expect(intents.jamBetaIntentFromSearch("?intent=jam-beta&ref=jam-teaser")).toBe(true);
    expect(intents.jamBetaIntentFromSearch("?intent=watch-party-waitlist")).toBe(false);
    expect(intents.jamBetaRefFromSearch("?intent=jam-beta&ref=jam-teaser")).toBe("jam-teaser");
    expect(intents.jamBetaRefFromSearch("?intent=jam-beta&ref=not%20a%20tag")).toBeNull();
    expect(intents.jamBetaRefFromSearch("?ref=jam-teaser")).toBeNull();
  });

  it("is stashed with its tag and spent exactly once", () => {
    const storage = memory();
    intents.rememberJamBetaIntentFromLocation(storage, { search: "?intent=jam-beta&ref=clip-teaser" });
    expect(intents.takeJamBetaIntentWithRef(storage)).toEqual({ ref: "clip-teaser" });
    expect(intents.takeJamBetaIntentWithRef(storage)).toBeNull();
    intents.stashJamBetaIntent(storage);
    expect(intents.takeJamBetaIntent(storage)).toBe(true);
    expect(intents.takeJamBetaIntent(storage)).toBe(false);
  });

  it("an address with no intent stashes nothing", () => {
    const storage = memory();
    intents.rememberJamBetaIntentFromLocation(storage, { search: "?ref=clip-teaser" });
    expect(intents.takeJamBetaIntent(storage)).toBe(false);
  });

  it("an intent in the address is the whole answer; only an address without one reads the stash", () => {
    expect(intents.jamBetaRefFor("?intent=jam-beta", { ref: "clip-teaser" })).toBeNull();
    expect(intents.jamBetaRefFor("?intent=jam-beta&ref=jam-teaser", { ref: "clip-teaser" })).toBe("jam-teaser");
    expect(intents.jamBetaRefFor("", { ref: "clip-teaser" })).toBe("clip-teaser");
    expect(intents.jamBetaRefFor("", null)).toBeNull();
  });

  it("is not the waitlist's intent, and does not spend it", () => {
    const storage = memory();
    intents.stashWaitlistIntent(storage);
    intents.stashJamBetaIntent(storage, Date.now(), "jam-teaser");
    expect(intents.takeJamBetaIntent(storage)).toBe(true);
    expect(intents.takeWaitlistIntent(storage)).toBe(true);
  });

  it("the site's button goes to the app with the intent, the site's tag by default and the clip's when it has one", () => {
    expect(jamBetaIntentHref("https://pqp.gg", null)).toBe(
      `https://pqp.gg/app?intent=jam-beta&ref=${JAM_BETA_SITE_REF}&site=jam`,
    );
    expect(JAM_BETA_SITE_REF).toBe("jam-teaser");
    const url = new URL(jamBetaIntentHref("https://pqp.gg", { ref: "clip-teaser", utm_source: "x" }));
    expect(url.pathname).toBe("/app");
    expect(url.searchParams.get("intent")).toBe("jam-beta");
    expect(url.searchParams.get("ref")).toBe("clip-teaser");
    expect(url.searchParams.get("utm_source")).toBe("x");
  });
});

describe("the hint the closed site reads", () => {
  it("is a cookie on the shared domain of the hosted instance, and host-only elsewhere", () => {
    expect(listed.listedCookie("pqp.gg", true)).toContain("Domain=.pqp.gg");
    expect(listed.listedCookie("pqp.gg", true)).toContain("Secure");
    expect(listed.listedCookie("localhost", false)).not.toContain("Domain");
    expect(listed.clearedListedCookie("jam.pqp.gg", true)).toContain("Max-Age=0");
  });

  it("is read from a cookie header, and only for its own name and value", () => {
    expect(listed.listedInCookieHeader("a=1; pqp_jam_beta=1; b=2")).toBe(true);
    expect(listed.listedInCookieHeader("pqp_jam_beta=")).toBe(false);
    expect(listed.listedInCookieHeader("not_pqp_jam_beta=1")).toBe(false);
    expect(listed.listedInCookieHeader(null)).toBe(false);
  });

  it("is written with the stored copy and taken away with it", () => {
    listed.forgetJamBetaListed();
    expect(listed.readJamBetaListed()).toBe(false);
    listed.markJamBetaListed();
    expect(listed.readJamBetaListed()).toBe(true);
    listed.forgetJamBetaListed();
    expect(listed.readJamBetaListed()).toBe(false);
  });

  it("a stored copy older than thirty days is nothing", () => {
    listed.forgetJamBetaListed();
    window.localStorage.setItem(listed.JAM_BETA_LISTED_KEY, String(Date.now()));
    expect(listed.readJamBetaListed()).toBe(true);
    expect(listed.readJamBetaListed(Date.now() + 31 * 24 * 60 * 60 * 1000)).toBe(false);
  });
});
