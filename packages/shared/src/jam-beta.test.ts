import { describe, expect, it } from "vitest";
import { joinJamBetaSchema, normalizeJamBetaInstruments } from "./jam-beta.js";

describe("the Jam beta join body", () => {
  it("puts the answers in one order, once each, with `listen` alone", () => {
    expect(normalizeJamBetaInstruments(["keys", "guitar", "keys"])).toEqual(["guitar", "keys"]);
    expect(normalizeJamBetaInstruments(["bass", "listen"])).toEqual(["listen"]);
    expect(joinJamBetaSchema.parse({ instruments: ["drums", "bass"] }).instruments).toEqual(["bass", "drums"]);
  });

  it("needs at least one known answer", () => {
    expect(joinJamBetaSchema.safeParse({ instruments: [] }).success).toBe(false);
    expect(joinJamBetaSchema.safeParse({ instruments: ["kazoo"] }).success).toBe(false);
    expect(joinJamBetaSchema.safeParse({}).success).toBe(false);
  });

  it("takes a server id or none, and a short tag or none, never an error for a bad tag", () => {
    const server = "11111111-1111-4111-8111-111111111111";
    expect(joinJamBetaSchema.parse({ instruments: ["bass"], serverId: server })).toMatchObject({ serverId: server });
    expect(joinJamBetaSchema.parse({ instruments: ["bass"], serverId: null }).serverId).toBeNull();
    expect(joinJamBetaSchema.safeParse({ instruments: ["bass"], serverId: "not-a-guid" }).success).toBe(false);
    expect(joinJamBetaSchema.parse({ instruments: ["bass"], ref: " Clip-Teaser " }).ref).toBe("clip-teaser");
    expect(joinJamBetaSchema.parse({ instruments: ["bass"], ref: "a b c" }).ref).toBeNull();
    expect(joinJamBetaSchema.parse({ instruments: ["bass"] }).ref).toBeNull();
  });
});
