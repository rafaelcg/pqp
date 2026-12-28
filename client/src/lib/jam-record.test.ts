import { describe, expect, it } from "vitest";
import { cannotRecordReason, pickInstrument, preselectInstrument } from "./jam-record";
import { song } from "./jam-test-fixtures";

describe("the instrument the studio pre-selects", () => {
  it("takes the one the song is looking for", () => {
    const s = song({ joinMode: "wanted", wantedInstruments: ["vocals", "bass"], instruments: ["guitar"] });
    expect(pickInstrument(s, ["vocals", "bass"])).toBe("vocals");
  });

  it("takes the first wanted one the viewer may add when the first is not theirs", () => {
    const s = song({ joinMode: "wanted", wantedInstruments: ["vocals", "bass"], instruments: ["guitar"] });
    expect(pickInstrument(s, ["bass"])).toBe("bass");
  });

  it("takes something the song does not have yet on an open song", () => {
    const s = song({ joinMode: "open", instruments: ["guitar", "vocals"] });
    expect(pickInstrument(s, ["guitar", "bass", "drums", "vocals", "keys", "other"])).toBe("bass");
  });

  it("avoids an instrument the viewer already recorded when something else is open", () => {
    const s = song({ joinMode: "open", instruments: ["guitar", "bass", "drums", "vocals", "keys", "other"] });
    expect(pickInstrument(s, ["guitar", "bass"], [{ instrument: "bass" }])).toBe("guitar");
  });

  it("still answers when every instrument is taken by the viewer", () => {
    const s = song({ joinMode: "open", instruments: ["guitar"] });
    expect(pickInstrument(s, ["guitar"], [{ instrument: "guitar" }])).toBe("guitar");
  });

  it("answers nothing when the viewer may add nothing", () => {
    expect(pickInstrument(song(), [])).toBeNull();
  });
});

describe("why there is no record button", () => {
  const base = { enabled: true, uploads: true, addable: ["guitar" as const], joinMode: "open" as const };
  it("is none when the viewer may record", () => {
    expect(cannotRecordReason(base)).toBeNull();
  });
  it("says paused when the flag is off, before anything else", () => {
    expect(cannotRecordReason({ ...base, enabled: false, addable: [] })).toBe("off");
  });
  it("says there is no storage when uploads are off", () => {
    expect(cannotRecordReason({ ...base, uploads: false })).toBe("uploadsOff");
  });
  it("says closed for a closed song, other for anything else", () => {
    expect(cannotRecordReason({ ...base, addable: [], joinMode: "closed" })).toBe("closed");
    expect(cannotRecordReason({ ...base, addable: [], joinMode: "wanted" })).toBe("other");
  });
});

describe("preselectInstrument: what the beta sign-up said they play", () => {
  const all = ["guitar", "bass", "drums", "vocals", "keys", "other"] as const;

  it("takes the first instrument they answered, in the list's order", () => {
    expect(preselectInstrument({ played: ["bass", "vocals"], addable: all, fallback: "guitar" })).toBe("bass");
    expect(preselectInstrument({ played: ["drums", "vocals"], addable: all, fallback: "guitar" })).toBe("drums");
    expect(preselectInstrument({ played: ["other"], addable: all, fallback: "guitar" })).toBe("other");
  });

  it("listen, nothing, or an empty answer leaves today's default", () => {
    expect(preselectInstrument({ played: ["listen"], addable: all, fallback: "guitar" })).toBe("guitar");
    expect(preselectInstrument({ played: [], addable: all, fallback: "drums" })).toBe("drums");
    expect(preselectInstrument({ played: null, addable: all, fallback: "keys" })).toBe("keys");
    expect(preselectInstrument({ played: undefined, addable: all, fallback: "vocals" })).toBe("vocals");
  });

  it("never an instrument the person may not add on this song", () => {
    expect(preselectInstrument({ played: ["guitar", "bass"], addable: ["bass", "vocals"], fallback: "vocals" })).toBe("bass");
    expect(preselectInstrument({ played: ["guitar"], addable: ["vocals"], fallback: "vocals" })).toBe("vocals");
  });

  it("when the song asks for one they play, that one wins", () => {
    expect(
      preselectInstrument({ played: ["guitar", "bass"], addable: all, fallback: "guitar", needed: ["bass", "vocals"] }),
    ).toBe("bass");
    // Asking for something they do not play changes nothing.
    expect(preselectInstrument({ played: ["guitar"], addable: all, fallback: "vocals", needed: ["vocals"] })).toBe("guitar");
  });
});
