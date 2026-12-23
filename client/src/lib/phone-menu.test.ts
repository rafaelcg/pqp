import type { DmSummary } from "@pqp/shared";
import { describe, expect, it } from "vitest";
import { menuWaiting, swipeMenu } from "./phone-menu";

const base = {
  serverIds: ["a", "b", "c"],
  openServerId: "a",
  serverUnread: {},
  serverBauUnread: {},
  isServerMuted: () => false,
  conversations: [] as DmSummary[],
  conversationUnread: {},
  openConversationId: null,
  isConversationMuted: () => false,
  requests: 0,
};

describe("what the menu button says is waiting", () => {
  it("counts mentions in the other servers and never in the open one", () => {
    expect(
      menuWaiting({
        ...base,
        serverUnread: {
          a: { count: 9, mentions: 5 },
          b: { count: 3, mentions: 2 },
          c: { count: 1, mentions: 1 },
        },
      }).count,
    ).toBe(3);
  });

  it("is a dot for plain unread, and for a new Baú post", () => {
    expect(
      menuWaiting({ ...base, serverUnread: { b: { count: 4, mentions: 0 } } }),
    ).toEqual({ count: 0, dot: true });
    expect(menuWaiting({ ...base, serverBauUnread: { c: 1 } }).dot).toBe(true);
  });

  it("says nothing for a muted server's chatter", () => {
    expect(
      menuWaiting({
        ...base,
        isServerMuted: (id) => id === "b",
        serverUnread: { b: { count: 4, mentions: 0 } },
      }),
    ).toEqual({ count: 0, dot: false });
  });

  it("counts a friend request", () => {
    expect(menuWaiting({ ...base, requests: 2 }).count).toBe(2);
  });
});

describe("the menu's swipe", () => {
  it("opens from the left edge only", () => {
    expect(swipeMenu({ open: false, startX: 10, dx: 80, dy: 4 })).toBe("open");
    expect(swipeMenu({ open: false, startX: 120, dx: 80, dy: 4 })).toBeNull();
  });

  it("closes from anywhere on it, to the left", () => {
    expect(swipeMenu({ open: true, startX: 200, dx: -80, dy: 4 })).toBe("close");
    expect(swipeMenu({ open: true, startX: 200, dx: 80, dy: 4 })).toBeNull();
  });

  it("leaves a scroll that drifts alone", () => {
    expect(swipeMenu({ open: false, startX: 10, dx: 60, dy: 90 })).toBeNull();
  });
});
