import { describe, expect, it } from "vitest";
import {
  hasJamBetaApprovalCard,
  jamBetaApprovalGo,
  jamBetaApprovedFrame,
  withJamBetaApprovalCard,
} from "./jam-beta-approval";

const SERVER = "11111111-1111-4111-8111-111111111111";

describe("jam beta approval (the notice an owner gets when their server gets the Jam)", () => {
  it("recognises its own frame and nothing else", () => {
    expect(jamBetaApprovedFrame({ type: "jam-beta-approved", serverId: SERVER, serverName: "Garagem" })).toEqual({
      type: "jam-beta-approved",
      serverId: SERVER,
      serverName: "Garagem",
    });
    expect(jamBetaApprovedFrame({ type: "jam-beta-approved", serverId: SERVER })).toBeNull();
    expect(
      jamBetaApprovedFrame({ type: "watch-party-waitlist-approved", serverId: SERVER, serverName: "x" }),
    ).toBeNull();
    expect(jamBetaApprovedFrame(null)).toBeNull();
  });

  it("one card per server, however many times it is told", () => {
    const card = { serverId: SERVER, serverName: "Garagem" };
    const once = withJamBetaApprovalCard([], card);
    expect(withJamBetaApprovalCard(once, card)).toEqual([card]);
    expect(withJamBetaApprovalCard(once, { serverId: "other", serverName: "Outro" })).toHaveLength(2);
  });

  it("knows whether a notice is up for a server, so the corner card can wait", () => {
    const cards = [{ serverId: SERVER, serverName: "Garagem" }];
    expect(hasJamBetaApprovalCard(cards, SERVER)).toBe(true);
    expect(hasJamBetaApprovalCard(cards, "other")).toBe(false);
    expect(hasJamBetaApprovalCard(cards, null)).toBe(false);
    expect(hasJamBetaApprovalCard([], SERVER)).toBe(false);
  });

  it("opens the jam channel when the server has one, else creates it and records", () => {
    expect(
      jamBetaApprovalGo([
        { id: "t1", type: "text" },
        { id: "j1", type: "jam" },
      ]),
    ).toEqual({ kind: "open", channelId: "j1" });
    expect(jamBetaApprovalGo([{ id: "t1", type: "text" }])).toEqual({ kind: "create" });
    expect(jamBetaApprovalGo([])).toEqual({ kind: "create" });
  });
});
