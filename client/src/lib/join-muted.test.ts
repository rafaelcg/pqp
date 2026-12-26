import { describe, expect, it } from "vitest";
import { LARGE_ROOM_JOIN_MUTED_THRESHOLD, joinMic, shouldJoinMuted } from "./join-muted";

describe("shouldJoinMuted", () => {
  it("honours the user's mute-on-join preference in any room", () => {
    expect(shouldJoinMuted(true, 0)).toBe(true);
    expect(shouldJoinMuted(true, 3)).toBe(true);
  });

  it("joins a small room with the mic open when the preference is off", () => {
    expect(shouldJoinMuted(false, 0)).toBe(false);
    expect(shouldJoinMuted(false, LARGE_ROOM_JOIN_MUTED_THRESHOLD - 1)).toBe(false);
  });

  it("joins a crowded room muted even when the preference is off", () => {
    expect(shouldJoinMuted(false, LARGE_ROOM_JOIN_MUTED_THRESHOLD)).toBe(true);
    expect(shouldJoinMuted(false, 100)).toBe(true);
  });
});

describe("joinMic", () => {
  const plain = {
    startMuted: false,
    canSpeak: true,
    mayBeAudience: false,
    mayBeBlocked: false,
    pushToTalk: false,
  };

  it("says what the join will do", () => {
    expect(joinMic(plain)).toBe("open");
    expect(joinMic({ ...plain, startMuted: true })).toBe("muted");
    expect(joinMic({ ...plain, pushToTalk: true })).toBe("hold");
  });

  it("says a channel without permission to speak is for listening, muted or not", () => {
    expect(joinMic({ ...plain, canSpeak: false })).toBe("listen");
    expect(joinMic({ ...plain, canSpeak: false, startMuted: true })).toBe("listen");
  });

  it("never promises an open mic it cannot be sure of", () => {
    expect(joinMic({ ...plain, canSpeak: null })).toBeNull();
    expect(joinMic({ ...plain, mayBeAudience: true })).toBeNull();
    expect(joinMic({ ...plain, mayBeBlocked: true })).toBeNull();
    // Muted either way.
    expect(joinMic({ ...plain, mayBeAudience: true, startMuted: true })).toBe("muted");
  });
});
