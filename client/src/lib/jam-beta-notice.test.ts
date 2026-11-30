import { beforeEach, describe, expect, it, vi } from "vitest";
import { winningCornerHint } from "./corner-hints";
import {
  isJamBetaNoticeSeen,
  jamBetaNoticeAction,
  jamBetaNoticeKey,
  openJamBetaChannel,
  rememberJamBetaNotice,
  resetJamBetaNoticeForTests,
  type JamBetaNoticeFacts,
} from "./jam-beta-notice";

/**
 * A member of a server in the beta, idle, on its #geral, with a jam channel to
 * open and the public launch not on.
 */
const base: JamBetaNoticeFacts = {
  betaNotice: true,
  jamEnabled: true,
  publicReady: true,
  publicAnnounce: false,
  member: true,
  jamChannelId: "jam-1",
  canCreate: false,
  viewingJam: false,
  seen: false,
  automated: false,
  inCall: false,
  sharing: false,
  appRunning: false,
  campaignsYield: false,
  arriving: false,
  approvalPending: false,
  typing: false,
  showing: false,
};

function memoryStorage(): Pick<Storage, "getItem" | "setItem"> & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => void data.set(key, value),
  };
}

beforeEach(() => {
  resetJamBetaNoticeForTests();
});

describe("the three actions", () => {
  it("a jam channel the person can see: open it, whatever they may create", () => {
    expect(jamBetaNoticeAction(base)).toEqual({ kind: "open", channelId: "jam-1" });
    expect(jamBetaNoticeAction({ ...base, canCreate: true })).toEqual({
      kind: "open",
      channelId: "jam-1",
    });
  });

  it("no jam channel and the right to create one: the create confirmation", () => {
    expect(jamBetaNoticeAction({ ...base, jamChannelId: null, canCreate: true })).toEqual({
      kind: "create",
    });
  });

  it("no jam channel and no right to create one: no card yet", () => {
    expect(jamBetaNoticeAction({ ...base, jamChannelId: null, canCreate: false })).toBeNull();
  });

  it("it appears for that person once a jam channel exists", () => {
    const facts = { ...base, jamChannelId: null, canCreate: false };
    expect(jamBetaNoticeAction(facts)).toBeNull();
    expect(jamBetaNoticeAction({ ...facts, jamChannelId: "jam-9" })).toEqual({
      kind: "open",
      channelId: "jam-9",
    });
  });
});

describe("both flags", () => {
  it("the beta flag off shows nothing, wherever the person is", () => {
    expect(jamBetaNoticeAction({ ...base, betaNotice: false })).toBeNull();
  });

  it("jam channels off shows nothing, even with the beta flag on", () => {
    expect(jamBetaNoticeAction({ ...base, jamEnabled: false })).toBeNull();
    expect(
      jamBetaNoticeAction({ ...base, jamEnabled: false, jamChannelId: null, canCreate: true }),
    ).toBeNull();
  });
});

describe("the public launch's card owns the moment", () => {
  it("jam_announcement on: nothing, for anybody, whatever else is true", () => {
    expect(jamBetaNoticeAction({ ...base, publicAnnounce: true })).toBeNull();
    expect(
      jamBetaNoticeAction({
        ...base,
        publicAnnounce: true,
        jamChannelId: null,
        canCreate: true,
      }),
    ).toBeNull();
  });

  it("waits for the public answer: a card must not paint and be taken back", () => {
    expect(jamBetaNoticeAction({ ...base, publicReady: false })).toBeNull();
  });

  it("jam_announcement off (or not beside jam_public): the beta card shows", () => {
    expect(jamBetaNoticeAction({ ...base, publicReady: true, publicAnnounce: false })).not.toBeNull();
  });

  it("the two are never both wanted: flipping the public flag on withdraws this one", () => {
    const wanting = (publicAnnounce: boolean) => ({
      jamBeta: jamBetaNoticeAction({ ...base, publicAnnounce }) !== null,
      // The public card's own gate (`jamAnnouncementWanted`) is `announce` itself.
      jamNews: publicAnnounce,
    });
    expect(winningCornerHint(wanting(false))).toBe("jamBeta");
    expect(winningCornerHint(wanting(true))).toBe("jamNews");
    const both = wanting(true);
    expect(both.jamBeta && both.jamNews).toBe(false);
  });
});

describe("who is offered it", () => {
  it("only a member of the open server", () => {
    expect(jamBetaNoticeAction({ ...base, member: false })).toBeNull();
  });

  it("not somebody already in the Jam", () => {
    expect(jamBetaNoticeAction({ ...base, viewingJam: true })).toBeNull();
  });

  it("never for an automated browser", () => {
    expect(jamBetaNoticeAction({ ...base, automated: true })).toBeNull();
  });
});

describe("the quiet contexts", () => {
  it("not in a call, not sharing, not in an app", () => {
    expect(jamBetaNoticeAction({ ...base, inCall: true })).toBeNull();
    expect(jamBetaNoticeAction({ ...base, sharing: true })).toBeNull();
    expect(jamBetaNoticeAction({ ...base, appRunning: true })).toBeNull();
  });

  it("not over a live party or the watch-now strip", () => {
    expect(jamBetaNoticeAction({ ...base, campaignsYield: true })).toBeNull();
  });

  it("not while the arrival strip is up for that server", () => {
    expect(jamBetaNoticeAction({ ...base, arriving: true })).toBeNull();
  });

  it("not while the owner's own 'A Jam chegou' notice for that server is still unanswered", () => {
    // Two cards for one message, side by side, was the leftover found in QA.
    expect(jamBetaNoticeAction({ ...base, approvalPending: true })).toBeNull();
    expect(jamBetaNoticeAction({ ...base, jamChannelId: null, canCreate: true, approvalPending: true })).toBeNull();
    // Answered (the card is gone): the corner card is allowed again, where it is otherwise due.
    expect(jamBetaNoticeAction({ ...base, jamChannelId: null, canCreate: true, approvalPending: false })).toEqual({
      kind: "create",
    });
  });

  it("typing holds the entrance only: a card already up stays", () => {
    expect(jamBetaNoticeAction({ ...base, typing: true })).toBeNull();
    expect(jamBetaNoticeAction({ ...base, typing: true, showing: true })).toEqual({
      kind: "open",
      channelId: "jam-1",
    });
  });
});

describe("once per person per server", () => {
  it("a stamped server never shows it again, and another server still does", () => {
    const storage = memoryStorage();
    expect(isJamBetaNoticeSeen("server-a", storage, true)).toBe(false);
    rememberJamBetaNotice("server-a", storage, true);
    expect(isJamBetaNoticeSeen("server-a", storage, true)).toBe(true);
    expect(isJamBetaNoticeSeen("server-b", storage, true)).toBe(false);
    expect(jamBetaNoticeAction({ ...base, seen: isJamBetaNoticeSeen("server-a", storage, true) })).toBeNull();
    expect(jamBetaNoticeAction({ ...base, seen: isJamBetaNoticeSeen("server-b", storage, true) })).not.toBeNull();
  });

  it("is written under a key of its own, per server", () => {
    const storage = memoryStorage();
    rememberJamBetaNotice("server-a", storage, true);
    expect([...storage.data.keys()]).toEqual([jamBetaNoticeKey("server-a")]);
    expect(jamBetaNoticeKey("server-a")).toBe("pqp:jam-beta-notice-2026-11:server-a");
  });

  it("stays closed for the rest of the load even where nothing is remembered (localhost)", () => {
    const storage = memoryStorage();
    rememberJamBetaNotice("server-a", storage, false);
    expect(storage.data.size).toBe(0);
    expect(isJamBetaNoticeSeen("server-a", storage, false)).toBe(true);
    expect(isJamBetaNoticeSeen("server-b", storage, false)).toBe(false);
  });

  it("storage that throws reads as seen, so a card that cannot remember never nags", () => {
    const hostile = {
      getItem: () => {
        throw new Error("denied");
      },
    };
    expect(isJamBetaNoticeSeen("server-a", hostile, true)).toBe(true);
  });
});

describe("its place in the corner queue", () => {
  it("a Baú post and the notify offer go first", () => {
    for (const first of ["communityHomePost", "notifyOffer"] as const) {
      expect(winningCornerHint({ [first]: true, jamBeta: true })).toBe(first);
    }
  });

  it("it outranks the QG invite, the listing nudge and the forum news", () => {
    for (const later of ["qg", "listingNudge", "forumNews"] as const) {
      expect(winningCornerHint({ [later]: true, jamBeta: true })).toBe("jamBeta");
      expect(winningCornerHint({ [later]: true, jamBeta: true }, { newcomer: true })).toBe(
        "jamBeta",
      );
    }
  });

  it("it goes before the year-round campaigns", () => {
    expect(
      winningCornerHint({
        jamBeta: true,
        seasonalLook: true,
        mobileBeta: true,
        whatsNew: true,
        appsNews: true,
        cargos: true,
        shortcuts: true,
      }),
    ).toBe("jamBeta");
  });

  it("a quiet context (hint_budget) holds it like any campaign", () => {
    expect(winningCornerHint({ jamBeta: true }, { quiet: true })).toBeNull();
  });
});

describe("Abrir a Jam", () => {
  it("stamps the server once the channel opened", async () => {
    const stamp = vi.fn();
    expect(await openJamBetaChannel(async () => {}, stamp)).toBe(true);
    expect(stamp).toHaveBeenCalledTimes(1);
  });

  it("a failed open stamps nothing and swallows the rejection, so the card stays for a retry", async () => {
    const stamp = vi.fn();
    expect(
      await openJamBetaChannel(async () => {
        throw new Error("channel request failed");
      }, stamp),
    ).toBe(false);
    expect(stamp).not.toHaveBeenCalled();
  });

  it("does not stamp before the open has settled", async () => {
    const stamp = vi.fn();
    let finish: () => void = () => {};
    const pending = openJamBetaChannel(() => new Promise<void>((done) => (finish = done)), stamp);
    expect(stamp).not.toHaveBeenCalled();
    finish();
    await pending;
    expect(stamp).toHaveBeenCalledTimes(1);
  });
});
