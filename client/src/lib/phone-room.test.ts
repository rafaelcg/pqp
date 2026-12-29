import { describe, expect, it } from "vitest";
import {
  onePerPerson,
  phoneRoomCollapsed,
  phoneRoomOf,
  seatRank,
  unseenMessages,
} from "./phone-room";

const room = {
  redesign: true,
  phone: true,
  voiceRoom: true,
  appOnScreen: false,
  seated: false,
  watchable: false,
};

describe("phoneRoomOf", () => {
  it("is the lobby before joining and the call once seated", () => {
    expect(phoneRoomOf(room)).toBe("lobby");
    expect(phoneRoomOf({ ...room, seated: true })).toBe("call");
  });

  it("is nothing with the redesign off, on a wide window, elsewhere, or beside an app", () => {
    expect(phoneRoomOf({ ...room, redesign: false })).toBeNull();
    expect(phoneRoomOf({ ...room, phone: false })).toBeNull();
    expect(phoneRoomOf({ ...room, voiceRoom: false })).toBeNull();
    expect(phoneRoomOf({ ...room, appOnScreen: true })).toBeNull();
  });

  it("leaves a stream anybody can watch its page, until they join", () => {
    expect(phoneRoomOf({ ...room, watchable: true })).toBeNull();
    expect(phoneRoomOf({ ...room, watchable: true, seated: true })).toBe("call");
  });
});

describe("a private conversation", () => {
  const dm = { ...room, voiceRoom: false, conversation: true };

  it("has the call's page while we are in the call, and is the chat otherwise", () => {
    expect(phoneRoomOf({ ...dm, seated: true })).toBe("call");
    expect(phoneRoomOf(dm)).toBeNull();
    expect(phoneRoomOf({ ...dm, watchable: true })).toBeNull();
  });

  it("is nothing in the old look or on a wide window", () => {
    expect(phoneRoomOf({ ...dm, seated: true, redesign: false })).toBeNull();
    expect(phoneRoomOf({ ...dm, seated: true, phone: false })).toBeNull();
  });
});

describe("phoneRoomCollapsed", () => {
  const closed = {
    chatOpen: false,
    shareLeads: false,
    sideways: false,
    besideFits: false,
    shareRoom: 300,
  };

  it("puts the chat away until it is asked for, share or not", () => {
    expect(phoneRoomCollapsed(closed)).toBe("chat");
    expect(phoneRoomCollapsed({ ...closed, shareLeads: true })).toBe("chat");
  });

  it("gives the chat the page, and keeps a shared screen over it", () => {
    const open = { ...closed, chatOpen: true };
    expect(phoneRoomCollapsed(open)).toBe("stage");
    expect(phoneRoomCollapsed({ ...open, shareLeads: true })).toBe("none");
  });

  it("drops the picture when the keyboard leaves it a stripe", () => {
    expect(
      phoneRoomCollapsed({
        ...closed,
        chatOpen: true,
        shareLeads: true,
        shareRoom: 140,
      }),
    ).toBe("stage");
  });

  it("folds the picture while somebody types on a 360x640 phone", () => {
    // The window under the keyboard is about 400 px: the page's header, the
    // chat's own and the message box leave this.
    expect(
      phoneRoomCollapsed({ ...closed, chatOpen: true, shareLeads: true, shareRoom: 224 }),
    ).toBe("stage");
  });

  it("goes side by side held sideways, when both fit", () => {
    const sideways = { ...closed, chatOpen: true, sideways: true };
    expect(phoneRoomCollapsed({ ...sideways, besideFits: true })).toBe("none");
    expect(phoneRoomCollapsed(sideways)).toBe("stage");
  });
});

describe("unseenMessages", () => {
  const at = (minute: number, authorId: string) => ({
    authorId,
    createdAt: `2026-12-26T12:0${minute}:00.000Z`,
  });
  const messages = [at(1, "ana"), at(2, "me"), at(3, "bia"), at(4, "troll")];

  it("counts other people's messages after the last one seen", () => {
    const input = { selfId: "me", blocked: new Set(["troll"]) };
    expect(
      unseenMessages(messages, { ...input, since: messages[0]!.createdAt }),
    ).toEqual([messages[2]]);
    expect(unseenMessages(messages, { ...input, since: null })).toEqual([
      messages[0],
      messages[2],
    ]);
  });
});

describe("onePerPerson", () => {
  it("draws an account once however many seats it holds", () => {
    const seats = [
      { userId: "a", peerId: "1" },
      { userId: "b", peerId: "2" },
      { userId: "a", peerId: "3" },
    ];
    expect(onePerPerson(seats).map((seat) => seat.peerId)).toEqual(["3", "2"]);
  });

  it("draws the seat that is live, whichever came first", () => {
    const seat = (peerId: string, connecting: boolean, failed = false) => ({
      userId: "a",
      peerId,
      connecting,
      failed,
    });
    const drawn = (...seats: ReturnType<typeof seat>[]) =>
      onePerPerson(seats, seatRank).map((one) => one.peerId);
    expect(drawn(seat("dead", true), seat("live", false))).toEqual(["live"]);
    expect(drawn(seat("live", false), seat("dead", true))).toEqual(["live"]);
    // Both still read as connected; the dead one has its last camera frame up.
    const dead = { ...seat("dead", false), camera: true };
    const back = seat("live", false);
    expect(onePerPerson([{ ...dead, badLink: true }, back], seatRank)[0]).toBe(back);
    expect(drawn(seat("dead", false, true), seat("new", true))).toEqual(["new"]);
  });
});
