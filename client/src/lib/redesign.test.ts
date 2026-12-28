// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./preferences", () => ({
  queuePreferenceSync: vi.fn(),
  isPreferencePending: vi.fn(() => false),
  preferenceWrittenSince: vi.fn(() => false),
}));

import { adoptAppearancePreference, getLook, setRetroLook } from "./appearance";
import { chooseLook } from "./choose-look";
import {
  REDESIGN_FLAG_KEY,
  REDESIGN_STORAGE_KEY,
  answerRedesignFlag,
  enterRedesignScope,
  isRedesignOffered,
  isRedesignOn,
  isRedesignUnsettled,
  markRedesignAppDrawn,
  redesignFromConfig,
  redesignSwitchKind,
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
    setRetroLook(false);
    adoptAppearancePreference("signal");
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

  it("lets the person's choice win over the flag, and back", () => {
    setRedesignFlag(true);
    setRedesignChoice(false);
    expect(localStorage.getItem(REDESIGN_STORAGE_KEY)).toBe("off");
    expect(attr()).toBe(false);
    setRedesignChoice(true);
    expect(attr()).toBe(true);
    // The flag gave the layout to this look, so the look stays.
    expect(getLook()).toBe("signal");
  });

  it("ignores a choice stored by an older build once the flag is off", () => {
    localStorage.setItem(REDESIGN_STORAGE_KEY, "on");
    expect(isRedesignOn()).toBe(false);
  });

  it("lets the URL win over the choice, for one page", () => {
    setRedesignChoice(true);
    setUrl("?redesign=0");
    expect(isRedesignOn()).toBe(false);
    expect(getLook()).toBe("pqp");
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

    it("never leaves a half look behind, whatever an older build stored", () => {
      for (const stored of ["on", "off"]) {
        localStorage.setItem(REDESIGN_STORAGE_KEY, stored);
        chooseLook("pqp");
        expect(attr()).toBe(true);
        chooseLook("ocean");
        expect(attr()).toBe(false);
      }
    });

    it("the switch goes to pqp (novo) and back to the look before it", () => {
      chooseLook("ocean");
      setRedesignChoice(true);
      expect([getLook(), attr()]).toEqual(["pqp", true]);
      setRedesignChoice(false);
      expect([getLook(), attr()]).toEqual(["ocean", false]);
      setRedesignChoice(true);
      expect([getLook(), attr()]).toEqual(["pqp", true]);
      // Off in the switch, then the look picked in Aparência: the whole thing.
      setRedesignChoice(false);
      chooseLook("pqp");
      expect(attr()).toBe(true);
    });

    it("goes back to Modo 2005, and to the default look with nothing noted", () => {
      setRetroLook(true);
      setRedesignChoice(true);
      expect(getLook()).toBe("pqp");
      setRedesignChoice(false);
      expect([getLook(), attr()]).toEqual(["retro", false]);
      setRetroLook(false);
      adoptAppearancePreference("pqp");
      localStorage.removeItem("pqp:look-before-pqp");
      setRedesignChoice(false);
      expect([getLook(), attr()]).toEqual(["signal", false]);
    });

    it("with the flag on too, off is off and on is on", () => {
      setRedesignFlag(true);
      chooseLook("ocean");
      chooseLook("pqp");
      setRedesignChoice(false);
      expect([getLook(), attr()]).toEqual(["ocean", false]);
      setRedesignChoice(true);
      expect([getLook(), attr()]).toEqual(["ocean", true]);
    });

    it("names itself for what a click does", () => {
      expect(redesignSwitchKind()).toBe("look");
      chooseLook("pqp");
      expect(redesignSwitchKind()).toBe("look");
      setRedesignFlag(true);
      expect(redesignSwitchKind()).toBe("layout-of-pqp");
      // Off from the green look: the old layout and the colours before it.
      setRedesignChoice(false);
      expect([getLook(), attr(), redesignSwitchKind()]).toEqual(["signal", false, "layout"]);
      // On again is the layout alone, which is what "layout" promises.
      setRedesignChoice(true);
      expect([getLook(), attr(), redesignSwitchKind()]).toEqual(["signal", true, "layout"]);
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
      ["pqp", "off", "", true],
      ["pqp", "on", "", true],
      ["pqp", null, "?redesign=0", false],
      ["signal", null, "", false],
      ["signal", "on", "", false],
      ["signal", null, "?redesign=1", true],
    ])("boots %s with choice %s and %s the same way", (look, choice, search, on) => {
      const html = readFileSync("index.html", "utf8");
      const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)]
        .map((match) => match[1])
        .find((body) => body.includes("dataset.redesign"));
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

  describe("the flag's answer, kept for the next load", () => {
    it("draws with the kept answer before anything is asked", () => {
      localStorage.setItem(REDESIGN_FLAG_KEY, "1");
      enterRedesignScope();
      expect(attr()).toBe(true);
      expect(isRedesignUnsettled()).toBe(false);
    });

    it("applies a new answer while the app is still loading", () => {
      localStorage.setItem(REDESIGN_FLAG_KEY, "0");
      enterRedesignScope();
      answerRedesignFlag(true);
      expect(attr()).toBe(true);
    });

    it("never moves an app that is on screen, and has the answer next load", () => {
      localStorage.setItem(REDESIGN_FLAG_KEY, "1");
      const leave = enterRedesignScope();
      markRedesignAppDrawn();
      answerRedesignFlag(false);
      expect(attr()).toBe(true);
      leave();
      enterRedesignScope();
      expect(attr()).toBe(false);
    });

    it("keeps the person's own choice above it", () => {
      localStorage.setItem(REDESIGN_FLAG_KEY, "1");
      localStorage.setItem(REDESIGN_STORAGE_KEY, "off");
      enterRedesignScope();
      expect(attr()).toBe(false);
    });

    it("is unsettled only on a device that was never told", () => {
      enterRedesignScope();
      expect(isRedesignUnsettled()).toBe(true);
      window.history.replaceState(null, "", "/c/mesa");
      expect(isRedesignUnsettled()).toBe(false);
      window.history.replaceState(null, "", "/app");
      answerRedesignFlag(false);
      expect(isRedesignUnsettled()).toBe(false);
    });

    it("stays out of public pages", () => {
      localStorage.setItem(REDESIGN_FLAG_KEY, "1");
      enterRedesignScope()();
      expect(attr()).toBe(false);
    });

    it("has the boot script read the same keys", () => {
      const html = readFileSync("index.html", "utf8");
      expect(html).toContain(`localStorage.getItem("${REDESIGN_FLAG_KEY}")`);
      expect(html).toContain(`localStorage.getItem("${REDESIGN_STORAGE_KEY}")`);
    });
  });
});
