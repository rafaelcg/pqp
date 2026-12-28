import { describe, expect, it } from "vitest";
import { claimInviteSpot, inviteSpotShown } from "./invite-spot";

describe("one invite button at a time", () => {
  it("gives the button to the loudest spot on screen, and hands it on", () => {
    const chat = claimInviteSpot("chat");
    expect(inviteSpotShown("chat")).toBe(true);
    const stage = claimInviteSpot("stage");
    const banner = claimInviteSpot("banner");
    expect([inviteSpotShown("banner"), inviteSpotShown("stage"), inviteSpotShown("chat")]).toEqual([true, false, false]);
    banner();
    banner();
    expect([inviteSpotShown("stage"), inviteSpotShown("chat")]).toEqual([true, false]);
    stage();
    expect(inviteSpotShown("chat")).toBe(true);
    chat();
  });
});
