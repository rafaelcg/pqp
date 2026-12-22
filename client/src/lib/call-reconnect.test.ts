import { describe, expect, it } from "vitest";
import { callReconnect, socketIsDown } from "./call-reconnect";

const base = {
  connection: "reconnecting" as const,
  voiceStatus: "connected" as const,
  dropped: true,
  peerStates: ["connected"],
  usingSfu: false,
  online: true,
};

describe("callReconnect", () => {
  it("says nothing while the socket is up or there is no call", () => {
    expect(callReconnect({ ...base, connection: "online" })).toBeNull();
    expect(callReconnect({ ...base, voiceStatus: "idle" })).toBeNull();
    // A refused session has its own banner, with the sign-in button.
    expect(callReconnect({ ...base, connection: "unauthorized" })).toBeNull();
  });

  it("says the others can still hear only while a peer is connected", () => {
    expect(callReconnect(base)).toBe("held");
    expect(callReconnect({ ...base, peerStates: ["failed", "connected"] })).toBe("held");
    expect(callReconnect({ ...base, peerStates: ["reconnecting"] })).toBe("lost");
    expect(callReconnect({ ...base, online: false })).toBe("lost");
    expect(callReconnect({ ...base, peerStates: [] })).toBe("alone");
  });

  it("claims nothing on the media server, whose peers only say subscribed", () => {
    expect(callReconnect({ ...base, usingSfu: true })).toBe("unsure");
    expect(callReconnect({ ...base, usingSfu: true, online: false })).toBe("lost");
  });

  it("tells a call taken down from one being joined for the first time", () => {
    const joining = { ...base, voiceStatus: "joining" as const, peerStates: [] };
    expect(callReconnect(joining)).toBe("away");
    // Still away once the socket is back and the seat is being taken again.
    expect(callReconnect({ ...joining, connection: "online" })).toBe("away");
    expect(callReconnect({ ...joining, dropped: false })).toBeNull();
  });

  it("counts an attempt on the way back as still down", () => {
    expect(socketIsDown("connecting")).toBe(true);
    expect(socketIsDown("reconnecting")).toBe(true);
    expect(socketIsDown("online")).toBe(false);
  });
});
