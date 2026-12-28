// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { readBootLanding, rememberBootLanding } from "./boot-landing";

const landing = { serverId: "s1", channelId: "c1" };

beforeEach(() => localStorage.clear());

describe("boot landing", () => {
  it("is read back for the bare app address only", () => {
    rememberBootLanding("alice", landing);
    expect(readBootLanding("/app", "alice")).toEqual(landing);
    expect(readBootLanding("/app/", "alice")).toEqual(landing);
    expect(readBootLanding("/app/dm", "alice")).toBeNull();
    expect(readBootLanding("/app/server/s2", "alice")).toBeNull();
    expect(readBootLanding("/", "alice")).toBeNull();
  });

  it("is not used by another account", () => {
    rememberBootLanding("alice", landing);
    expect(readBootLanding("/app", "bob")).toBeNull();
    expect(readBootLanding("/app", null)).toBeNull();
  });

  it("is forgotten when the boot lands nowhere", () => {
    rememberBootLanding("alice", landing);
    rememberBootLanding("alice", null);
    expect(readBootLanding("/app", "alice")).toBeNull();
  });

  it("ignores a stored value it cannot read", () => {
    localStorage.setItem("pqp:boot-landing", "{not json");
    expect(readBootLanding("/app", null)).toBeNull();
    localStorage.setItem("pqp:boot-landing", '{"accountId":null,"serverId":4}');
    expect(readBootLanding("/app", null)).toBeNull();
  });
});
