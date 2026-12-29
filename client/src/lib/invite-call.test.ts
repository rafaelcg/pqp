import type { VoiceParticipant } from "@pqp/shared";
import { describe, expect, it } from "vitest";
import {
  noteInviteCall,
  peopleInCall,
  readInviteArrival,
  takeInviteCall,
  writeInviteArrival,
} from "./invite-call";

function memory(initial?: string) {
  let value = initial ?? null;
  return {
    getItem: () => value,
    setItem: (_key: string, next: string) => void (value = next),
    removeItem: () => void (value = null),
  };
}

describe("the call an invite was made in", () => {
  it("is handed over once, per server", () => {
    noteInviteCall("s1", "c1");
    expect(takeInviteCall("s2")).toBeNull();
    expect(takeInviteCall("s1")).toBe("c1");
    expect(takeInviteCall("s1")).toBeNull();
  });

  it("is forgotten when a later invite to the server has none", () => {
    noteInviteCall("s1", "c1");
    noteInviteCall("s1", undefined);
    expect(takeInviteCall("s1")).toBeNull();
  });
});

describe("what the tab walked in on", () => {
  it("survives a reload, for the same account only", () => {
    const storage = memory();
    writeInviteArrival({ userId: "u1", serverId: "s1", channelId: "c1" }, storage);
    expect(readInviteArrival("u1", storage)).toEqual({
      userId: "u1",
      serverId: "s1",
      channelId: "c1",
    });
    expect(readInviteArrival("u2", storage)).toBeNull();
  });

  it("reads junk and no storage as nothing", () => {
    expect(readInviteArrival("u1", memory("{not json"))).toBeNull();
    expect(readInviteArrival("u1", memory('{"userId":"u1"}'))).toBeNull();
    expect(readInviteArrival("u1", null)).toBeNull();
  });
});

describe("peopleInCall", () => {
  const seat = (userId: string, peerId: string) =>
    ({ userId, peerId }) as VoiceParticipant;

  it("counts a person once and never the reader", () => {
    const people = peopleInCall([seat("a", "1"), seat("me", "2"), seat("a", "3"), seat("b", "4")], "me");
    expect(people.map((one) => one.peerId)).toEqual(["1", "4"]);
    expect(peopleInCall(undefined, "me")).toEqual([]);
  });
});
