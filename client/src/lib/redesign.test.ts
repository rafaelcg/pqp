// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./preferences", () => ({
  queuePreferenceSync: vi.fn(),
  isPreferencePending: vi.fn(() => false),
  preferenceWrittenSince: vi.fn(() => false),
}));

import { adoptAppearancePreference, setRetroLook } from "./appearance";
import { chooseLook } from "./choose-look";
import {
  REDESIGN_STORAGE_KEY,
  isRedesignOffered,
  isRedesignOn,
  redesignFromConfig,
  resetRedesignForTests,
  setRedesignChoice,
  setRedesignFlag,
} from "./redesign";

const attr = () => document.documentElement.hasAttribute("data-redesign");

function setUrl(search: string) {
  window.history.replaceState(null, "", `/app${search}`);
}

describe("the redesign toggle", () => {
  beforeEach(() => {
    localStorage.clear();
    setUrl("");
    delete document.documentElement.dataset.redesign;
    resetRedesignForTests();
  });
  afterEach(() => {
    setUrl("");
  });

  it("is off with no choice and the flag off, and draws nothing", () => {
    expect(isRedesignOn()).toBe(false);
    expect(attr()).toBe(false);
  });

  it("follows the flag when the person never chose", () => {
    setRedesignFlag(true);
    expect(isRedesignOn()).toBe(true);
    expect(attr()).toBe(true);
    setRedesignFlag(false);
    expect(attr()).toBe(false);
  });

  it("lets the person's choice win over the flag in both directions", () => {
    setRedesignFlag(true);
    setRedesignChoice(false);
    expect(localStorage.getItem(REDESIGN_STORAGE_KEY)).toBe("off");
    expect(attr()).toBe(false);
    setRedesignFlag(false);
    setRedesignChoice(true);
    expect(attr()).toBe(true);
  });

  it("lets the URL win over the choice, for one page", () => {
    setRedesignChoice(true);
    setUrl("?redesign=0");
    expect(isRedesignOn()).toBe(false);
    setRedesignChoice(false);
    setUrl("?redesign=1");
    expect(isRedesignOn()).toBe(true);
  });

  it("keeps the URL's answer while the app moves around, until a choice", () => {
    setUrl("?redesign=1");
    expect(isRedesignOn()).toBe(true);
    setUrl("");
    expect(isRedesignOn()).toBe(true);
    setRedesignChoice(false);
    expect(isRedesignOn()).toBe(false);
  });

  it("offers the switch to nobody by default", () => {
    expect(isRedesignOffered()).toBe(false);
    setUrl("?redesign=0");
    expect(isRedesignOffered()).toBe(false);
  });

  it("offers it with the flag, the unlock key or ?redesign=1", () => {
    setRedesignFlag(true);
    expect(isRedesignOffered()).toBe(true);
    setRedesignFlag(false);
    expect(isRedesignOffered()).toBe(false);
    localStorage.setItem("pqp:look-preview", "1");
    expect(isRedesignOffered()).toBe(true);
    localStorage.removeItem("pqp:look-preview");
    setUrl("?redesign=1");
    expect(isRedesignOffered()).toBe(true);
  });

  it("keeps offering it to somebody who chose, on or off", () => {
    setRedesignChoice(true);
    expect(isRedesignOffered()).toBe(true);
    setRedesignChoice(false);
    expect(isRedesignOffered()).toBe(true);
  });

  describe("with the pqp look", () => {
    afterEach(() => {
      setRetroLook(false);
      adoptAppearancePreference("signal");
    });

    it("comes on with the look and goes back with any other", () => {
      chooseLook("pqp");
      expect(attr()).toBe(true);
      expect(isRedesignOffered()).toBe(true);
      expect(localStorage.getItem(REDESIGN_STORAGE_KEY)).toBeNull();
      chooseLook("ocean");
      expect(attr()).toBe(false);
      expect(isRedesignOffered()).toBe(false);
    });

    it("leaves the redesign on for somebody who had it before", () => {
      setRedesignChoice(true);
      chooseLook("pqp");
      chooseLook("signal");
      expect(attr()).toBe(true);
    });

    it("lets the switch win over the look", () => {
      chooseLook("pqp");
      setRedesignChoice(false);
      expect(attr()).toBe(false);
      chooseLook("signal");
      chooseLook("pqp");
      expect(attr()).toBe(false);
    });

    it("follows the look the account brings to another device", () => {
      adoptAppearancePreference("pqp");
      expect(attr()).toBe(true);
    });

    it("goes with the look that is painted, not the one under Modo 2005", () => {
      chooseLook("pqp");
      setRetroLook(true);
      expect(attr()).toBe(false);
      setRetroLook(false);
      expect(attr()).toBe(true);
    });

    // The boot script cannot import the rule, so run the copy it carries.
    it.each([
      ["pqp", null, "", true],
      ["pqp", "off", "", false],
      ["pqp", "on", "", true],
      ["pqp", null, "?redesign=0", false],
      ["signal", null, "", false],
      ["signal", "on", "", true],
    ])("boots %s with choice %s and %s the same way", (look, choice, search, on) => {
      const html = readFileSync("index.html", "utf8");
      const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map((match) => match[1])
        .find((body) => body.includes("pqp-redesign"));
      expect(script).toBeTruthy();
      localStorage.clear();
      if (choice) localStorage.setItem(REDESIGN_STORAGE_KEY, choice);
      setUrl(search);
      document.documentElement.dataset.appearance = look;
      delete document.documentElement.dataset.redesign;
      new Function(script ?? "")();
      expect(attr()).toBe(on);
    });
  });

  it("reads only an explicit true from the config", () => {
    expect(redesignFromConfig({ redesign: true })).toBe(true);
    expect(redesignFromConfig({ redesign: "true" })).toBe(false);
    expect(redesignFromConfig({})).toBe(false);
  });
});
