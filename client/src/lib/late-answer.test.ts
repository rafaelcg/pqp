import { describe, expect, it } from "vitest";
import { createAskedPlace } from "./late-answer";

describe("the place asked for last", () => {
  it("makes a slow server's answer late once another one was asked for", async () => {
    const asked = createAskedPlace();
    const shown: string[] = [];
    const open = async (serverId: string, ms: number) => {
      asked.ask(serverId);
      await new Promise((done) => setTimeout(done, ms));
      if (asked.is(serverId)) {
        shown.push(serverId);
      }
    };
    await Promise.all([open("slow", 20), open("quick", 1)]);
    expect(shown).toEqual(["quick"]);
  });

  it("knows a place outside every server, and a second ask for the same one", () => {
    const asked = createAskedPlace();
    asked.ask("a");
    const before = asked.mark();
    asked.ask("a");
    expect(asked.is("a")).toBe(true);
    expect(asked.mark()).not.toBe(before);
    asked.ask(null);
    expect(asked.is("a")).toBe(false);
  });
});
