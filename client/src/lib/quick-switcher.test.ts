import { describe, expect, it } from "vitest";
import type { DmSummary } from "@pqp/shared";
import { matchRank, quickSwitcherItems, type SwitcherSources } from "@/lib/quick-switcher";

function dm(channelId: string, people: { id: string; displayName: string }[], at: string): DmSummary {
  return {
    channelId,
    kind: people.length > 1 ? "group" : "dm",
    participants: people.map((p) => ({ ...p, avatarUrl: null })),
    lastMessageAt: at,
    unread: { count: 0, mentions: 0 },
    lastMessage: null,
  } as DmSummary;
}

const sources: SwitcherSources = {
  viewerId: "me",
  friends: [
    { id: "u-caio", displayName: "Caio", avatarUrl: null, username: "caio", tag: "caio#1", customStatus: null, status: "online" },
    { id: "u-carla", displayName: "Carla", avatarUrl: null, username: "carla", tag: "carla#2", customStatus: null, status: "offline" },
  ],
  conversations: [
    dm("c-caio", [{ id: "u-caio", displayName: "Caio" }], "2026-10-11T20:00:00Z"),
    dm("c-group", [
      { id: "u-caio", displayName: "Caio" },
      { id: "u-kata", displayName: "Kata" },
    ], "2026-10-11T19:00:00Z"),
    dm("c-zeca", [{ id: "u-zeca", displayName: "Zeca" }], "2026-10-11T21:00:00Z"),
  ],
  unread: { "c-caio": { count: 2 } },
  members: [
    { id: "me", displayName: "Me" },
    { id: "u-oscar", displayName: "Oscar Ca" },
  ],
  servers: [
    { id: "s1", name: "Casa do Caio" },
    { id: "s2", name: "MoonKase" },
  ],
  channels: [
    { id: "ch1", name: "call-do-caio", type: "voice" },
    { id: "ch2", name: "general", type: "text" },
    { id: "ch3", name: "Cat", type: "category" },
  ],
  openServerName: "MoonKase",
};

describe("matchRank", () => {
  it("prefers a start, then a word start, then anywhere", () => {
    expect(matchRank("Caio", "ca")).toBe(0);
    expect(matchRank("Oscar Ca", "ca")).toBe(1);
    expect(matchRank("Moonkase", "ka")).toBe(2);
    expect(matchRank("Bia", "ca")).toBe(-1);
  });
});

describe("quickSwitcherItems", () => {
  it("ranks people first, friends before members, then conversations, servers, channels", () => {
    const ids = quickSwitcherItems("ca", sources).map((item) => item.id);
    expect(ids).toEqual([
      "person:u-caio",
      "person:u-carla",
      "person:u-oscar",
      // "zeCA" only contains the words, so it comes after a word that starts with them.
      "person:u-zeca",
      "conversation:c-group",
      "server:s1",
      "channel:ch1",
    ]);
  });

  it("carries the existing 1:1 and its unread on a person, and never offers the viewer", () => {
    const items = quickSwitcherItems("caio", sources);
    const caio = items.find((item) => item.id === "person:u-caio");
    expect(caio).toMatchObject({ channelId: "c-caio", unread: 2, friend: true });
    expect(quickSwitcherItems("me", sources).some((item) => item.id === "person:me")).toBe(false);
  });

  it("with nothing typed, offers recent 1:1s and friends who are around, no members or servers", () => {
    const ids = quickSwitcherItems("", sources).map((item) => item.id);
    expect(ids).toEqual(["person:u-zeca", "person:u-caio", "conversation:c-group"]);
  });

  it("finds a channel with or without the #", () => {
    expect(quickSwitcherItems("#gen", sources).map((item) => item.id)).toContain("channel:ch2");
  });

  it("lists the Jam's songs the server matched, last, by title and artist, accent-blind", () => {
    const songs = [
      { id: "s-b", title: "Bloom do Caio", artist: null, channelId: "ch-jam", serverId: "s2", coverUrl: null },
      { id: "s-a", title: "In Bloom", artist: "Nirvana", channelId: "ch-jam", serverId: "s2", coverUrl: null },
      { id: "s-c", title: "Cazuza", artist: "Bloomberg", channelId: "ch-jam", serverId: "s2", coverUrl: null },
      { id: "s-x", title: "Outra", artist: null, channelId: "ch-jam", serverId: "s2", coverUrl: null },
    ];
    const items = quickSwitcherItems("blóom", { ...sources, songs });
    expect(items.filter((item) => item.kind === "song").map((item) => item.id)).toEqual([
      "song:s-b",
      "song:s-c",
      "song:s-a",
    ]);
    // after every other kind of row
    expect(items.at(-1)?.kind).toBe("song");
  });

  it("offers no song with nothing typed, and none the viewer was not handed", () => {
    const songs = [{ id: "s-a", title: "In Bloom", artist: null, channelId: "ch-jam", serverId: "s2", coverUrl: null }];
    expect(quickSwitcherItems("", { ...sources, songs }).some((item) => item.kind === "song")).toBe(false);
    expect(quickSwitcherItems("bloom", sources).some((item) => item.kind === "song")).toBe(false);
  });
});

describe("the Jam door", () => {
  const withDoor: SwitcherSources = { ...sources, jamDoor: true };
  const doors = (query: string, from: SwitcherSources) =>
    quickSwitcherItems(query, from).filter((item) => item.kind === "jam");

  it("typing jam offers the public jams, first, even in a server with no Jam channel", () => {
    // `sources` has no jam channel: the production default.
    expect(sources.channels.some((channel) => channel.type === "jam")).toBe(false);
    const items = quickSwitcherItems("jam", withDoor);
    expect(items[0]).toEqual({ kind: "jam", id: "jam:door" });
    expect(items[1]).toEqual({ kind: "jam-start", id: "jam:start" });
  });

  it("finds it by música, with or without the accent, and by a start of the word", () => {
    for (const query of ["música", "musica", "ja", "Jam", "mus"]) {
      expect(doors(query, withDoor), query).toHaveLength(1);
    }
  });

  it("is not offered for other words, for an empty box, or while jam_public is off", () => {
    expect(doors("caio", withDoor)).toHaveLength(0);
    expect(doors("", withDoor)).toHaveLength(0);
    expect(doors("jam", sources)).toHaveLength(0);
    expect(doors("jam", { ...sources, jamDoor: false })).toHaveLength(0);
  });
});

describe("the Jam beta row", () => {
  const beta = (query: string, from: SwitcherSources) =>
    quickSwitcherItems(query, from).filter((item) => item.kind === "jam-beta");

  it("typing jam offers the way into the list, first, whether or not public jams are open", () => {
    const closed = quickSwitcherItems("jam", { ...sources, jamBeta: "join" });
    expect(closed[0]).toEqual({ kind: "jam-beta", id: "jam:beta", listed: false });
    const open = quickSwitcherItems("jam", { ...sources, jamBeta: "join", jamDoor: true });
    expect(open[0]?.kind).toBe("jam-beta");
    expect(open[1]).toEqual({ kind: "jam", id: "jam:door" });
  });

  it("says the account is already on the list instead of offering to join", () => {
    expect(beta("jam", { ...sources, jamBeta: "listed" })).toEqual([
      { kind: "jam-beta", id: "jam:beta", listed: true },
    ]);
  });

  it("is absent with the flag off, for an empty box and for other words", () => {
    expect(beta("jam", sources)).toHaveLength(0);
    expect(beta("", { ...sources, jamBeta: "join" })).toHaveLength(0);
    expect(beta("caio", { ...sources, jamBeta: "join" })).toHaveLength(0);
  });
});
