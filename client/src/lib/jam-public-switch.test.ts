// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  jamPublishOnStart,
  jamSwitchInitial,
  readJamSwitchChoice,
  writeJamSwitchChoice,
} from "./jam-public-switch";

/**
 * The default rule of the start sheet's switch (`docs/JAM_PUBLIC.md`, "The start sheet's switch"): the
 * server says where it is offered and where it starts on; the person's last choice per server wins over
 * the default; a song with an artist is treated exactly like an original (covers are allowed).
 */

const offered = (defaultOn: boolean) => ({ offered: true, defaultOn, showOriginDefault: false });

beforeEach(() => window.localStorage.clear());

describe("where the switch starts", () => {
  it("is the server's default when the person never chose", () => {
    expect(jamSwitchInitial(offered(true), null)).toBe(true);
    expect(jamSwitchInitial(offered(false), null)).toBe(false);
  });

  it("is the person's last choice when there is one, either way", () => {
    expect(jamSwitchInitial(offered(true), false)).toBe(false);
    expect(jamSwitchInitial(offered(false), true)).toBe(true);
  });

  it("is off whenever it is not offered, whatever was remembered, and with no answer at all", () => {
    expect(jamSwitchInitial({ offered: false, defaultOn: false, showOriginDefault: false }, true)).toBe(false);
    expect(jamSwitchInitial(null, true)).toBe(false);
  });
});

describe("what is remembered", () => {
  it("is one answer per server", () => {
    expect(readJamSwitchChoice("me", "a")).toBeNull();
    writeJamSwitchChoice("me", "a", false);
    writeJamSwitchChoice("me", "b", true);
    expect(readJamSwitchChoice("me", "a")).toBe(false);
    expect(readJamSwitchChoice("me", "b")).toBe(true);
    expect(readJamSwitchChoice("me", "c")).toBeNull();
  });

  it("is one answer per account too: two accounts in one browser never share it", () => {
    writeJamSwitchChoice("ana", "qg", false);
    expect(readJamSwitchChoice("ana", "qg")).toBe(false);
    expect(readJamSwitchChoice("bia", "qg")).toBeNull();
    writeJamSwitchChoice("bia", "qg", true);
    expect(readJamSwitchChoice("ana", "qg")).toBe(false);
    expect(readJamSwitchChoice("bia", "qg")).toBe(true);
  });

  it("survives a storage that throws", () => {
    const real = Storage.prototype.getItem;
    Storage.prototype.getItem = () => {
      throw new Error("blocked");
    };
    try {
      expect(readJamSwitchChoice("me", "a")).toBeNull();
    } finally {
      Storage.prototype.getItem = real;
    }
  });
});

describe("whether the song is published on start", () => {
  it("only when the switch is offered and on, whatever the song is called or by whom", () => {
    expect(jamPublishOnStart({ offer: offered(true), on: true })).toBe(true);
    expect(jamPublishOnStart({ offer: offered(true), on: false })).toBe(false);
    expect(jamPublishOnStart({ offer: { offered: false, defaultOn: false, showOriginDefault: false }, on: true })).toBe(false);
    expect(jamPublishOnStart({ offer: null, on: true })).toBe(false);
  });
});
