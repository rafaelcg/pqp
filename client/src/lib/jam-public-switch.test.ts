// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  jamIsCover,
  jamPublishOnStart,
  jamSwitchInitial,
  readJamSwitchChoice,
  writeJamSwitchChoice,
} from "./jam-public-switch";

/**
 * The default rule of the start sheet's switch (`docs/JAM_PUBLIC.md`, "The start sheet's switch"): the
 * server says where it is offered and where it starts on; the person's last choice per server wins over
 * the default; a cover is never published, whatever else is true.
 */

const offered = (defaultOn: boolean) => ({ offered: true, defaultOn });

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
    expect(jamSwitchInitial({ offered: false, defaultOn: false }, true)).toBe(false);
    expect(jamSwitchInitial(null, true)).toBe(false);
  });
});

describe("what is remembered", () => {
  it("is one answer per server", () => {
    expect(readJamSwitchChoice("a")).toBeNull();
    writeJamSwitchChoice("a", false);
    writeJamSwitchChoice("b", true);
    expect(readJamSwitchChoice("a")).toBe(false);
    expect(readJamSwitchChoice("b")).toBe(true);
    expect(readJamSwitchChoice("c")).toBeNull();
  });

  it("survives a storage that throws", () => {
    const real = Storage.prototype.getItem;
    Storage.prototype.getItem = () => {
      throw new Error("blocked");
    };
    try {
      expect(readJamSwitchChoice("a")).toBeNull();
    } finally {
      Storage.prototype.getItem = real;
    }
  });
});

describe("covers", () => {
  it("a song with an artist is a cover, blanks are not", () => {
    expect(jamIsCover("The Strokes")).toBe(true);
    expect(jamIsCover("  ")).toBe(false);
    expect(jamIsCover("")).toBe(false);
    expect(jamIsCover(null)).toBe(false);
    expect(jamIsCover(undefined)).toBe(false);
  });

  it("the song is published on start only when it is offered, on, and an original", () => {
    expect(jamPublishOnStart({ offer: offered(true), on: true, artist: null })).toBe(true);
    expect(jamPublishOnStart({ offer: offered(true), on: false, artist: null })).toBe(false);
    expect(jamPublishOnStart({ offer: offered(true), on: true, artist: "The Strokes" })).toBe(false);
    expect(jamPublishOnStart({ offer: { offered: false, defaultOn: false }, on: true, artist: null })).toBe(false);
    expect(jamPublishOnStart({ offer: null, on: true, artist: null })).toBe(false);
  });
});
