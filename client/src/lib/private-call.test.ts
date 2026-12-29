import { describe, expect, it } from "vitest";
import { absentNote, privateCallPhase } from "./private-call";

const ringing = {
  joining: false,
  others: 0,
  ringOpen: true,
  rang: true,
  invited: ["bia"],
  declined: [] as string[],
  met: [] as string[],
};
const over = { ...ringing, ringOpen: false };
const trio = { ...ringing, invited: ["bia", "dudu", "lu"] };

describe("privateCallPhase", () => {
  it("goes from connecting to calling to talking", () => {
    expect(privateCallPhase({ ...ringing, joining: true, rang: false, ringOpen: false })).toBe("connecting");
    expect(privateCallPhase(ringing)).toBe("calling");
    expect(privateCallPhase({ ...ringing, others: 1, met: ["bia"] })).toBe("talking");
  });

  it("tells no, nobody and gone apart from a phone still ringing", () => {
    expect(privateCallPhase({ ...ringing, declined: ["bia"] })).toBe("declined");
    expect(privateCallPhase(over)).toBe("unanswered");
    expect(privateCallPhase({ ...ringing, met: ["bia"] })).toBe("left");
  });

  it("takes an answer that comes after the ring, or after a no", () => {
    expect(privateCallPhase({ ...over, others: 1, met: ["bia"] })).toBe("talking");
    expect(privateCallPhase({ ...over, declined: ["bia"], met: ["bia"] })).toBe("left");
  });

  it("does not claim to be calling when this seat never rang", () => {
    const quiet = { ...over, rang: false };
    expect(privateCallPhase(quiet)).toBe("alone");
    expect(privateCallPhase({ ...quiet, met: ["bia"] })).toBe("left");
  });

  it("keeps calling a group while one phone still rings", () => {
    expect(privateCallPhase({ ...trio, declined: ["bia"], met: ["dudu"] })).toBe("calling");
    expect(privateCallPhase({ ...trio, declined: ["bia", "lu"], met: ["dudu"] })).toBe("left");
    expect(privateCallPhase({ ...trio, declined: trio.invited })).toBe("declined");
    expect(privateCallPhase({ ...trio, ringOpen: false, declined: ["bia"] })).toBe("unanswered");
  });
});

describe("absentNote", () => {
  const nobody = { declined: false, met: false };

  it("says of each person what is true of them", () => {
    expect(absentNote({ ...nobody, phase: "calling" })).toBe("call.panel.calling");
    expect(absentNote({ ...nobody, phase: "talking" })).toBe("call.panel.calling");
    expect(absentNote({ ...nobody, phase: "calling", declined: true })).toBe("call.phone.declined");
    expect(absentNote({ ...nobody, phase: "calling", met: true })).toBe("call.phone.left");
    expect(absentNote({ ...nobody, phase: "unanswered" })).toBe("call.phone.unanswered");
  });

  it("does not say somebody left who never came", () => {
    expect(absentNote({ ...nobody, phase: "left" })).toBe("call.phone.away");
    expect(absentNote({ ...nobody, phase: "alone" })).toBe("call.phone.away");
  });
});
