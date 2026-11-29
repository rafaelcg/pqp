// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import type { JamHandover } from "@/lib/jam-handover";
import { jamBornHere, jamModeState, rememberJamBorn, type JamModeInput } from "./jam-mode";

const handover: JamHandover = { target: "11111111-1111-4111-8111-111111111111", record: false, instrument: null, title: null, at: 1 };

const base: JamModeInput = {
  configLoaded: true,
  siteInbox: true,
  siteOrigin: true,
  bornHere: false,
  handover,
  route: null,
  gaveUp: false,
};

describe("jam mode", () => {
  it("is on for an account that came from the site, through a Jam link", () => {
    expect(jamModeState(base)).toBe("on");
    // The route alone is a Jam link too (a reload on /app/jam/<id>, or the intent already acted on).
    expect(jamModeState({ ...base, handover: null, route: { kind: "song", songId: handover.target } })).toBe("on");
    expect(jamModeState({ ...base, handover: null, route: { kind: "mine" } })).toBe("on");
  });

  it("is off with no Jam link: a jam-born account that opens the app on its own gets the app", () => {
    expect(jamModeState({ ...base, handover: null, route: null })).toBe("off");
  });

  it("is off for everybody else: a member of a server, whatever link they followed", () => {
    expect(jamModeState({ ...base, siteOrigin: false })).toBe("off");
  });

  it("is off with the flag off, however the account got here (nothing changes until a row says so)", () => {
    expect(jamModeState({ ...base, siteInbox: false })).toBe("off");
    expect(jamModeState({ ...base, siteInbox: false, siteOrigin: false, bornHere: true })).toBe("off");
  });

  it("trusts this browser's own marker for the seconds before the config can say so", () => {
    expect(jamModeState({ ...base, siteOrigin: false, bornHere: true })).toBe("on");
  });

  it("holds while the config is on its way rather than draw the chat app, and gives up so a dead network does not hold for good", () => {
    expect(jamModeState({ ...base, configLoaded: false })).toBe("wait");
    expect(jamModeState({ ...base, configLoaded: false, gaveUp: true })).toBe("off");
    // Nothing to decide, nothing to hold: the app opens as it always did.
    expect(jamModeState({ ...base, configLoaded: false, handover: null, route: null })).toBe("off");
  });
});

describe("this browser's marker", () => {
  beforeEach(() => localStorage.clear());

  it("is scoped to ONE account: another account signing in on the same browser is not a jam visitor", () => {
    expect(jamBornHere("a")).toBe(false);
    rememberJamBorn("a");
    expect(jamBornHere("a")).toBe(true);
    expect(jamBornHere("b")).toBe(false);
    expect(jamBornHere(null)).toBe(false);
  });
});
