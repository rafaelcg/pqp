import { yearRecapSchema, type YearRecap } from "@pqp/shared";
import { describe, expect, it } from "vitest";
import {
  cardStats,
  cassetteColumns,
  clockIsElsewhere,
  compareHours,
  counterDigits,
  dayAndMonth,
  dayParts,
  fitName,
  fitText,
  hourLabel,
  monthName,
  recapClock,
  recapDayOf,
  recapSlides,
  reelColumns,
  shorten,
  songTapes,
  spanOf,
} from "./model";
import { EMPTY_RECAP, FULL_RECAP } from "./recap-fixture";

const HOUR = 3600;

describe("which slides a year gets", () => {
  it("tells all eight when there is something for each, in order", () => {
    expect(recapSlides(FULL_RECAP)).toEqual([
      "opening",
      "debut",
      "runtime",
      "cast",
      "shelf",
      "soundtrack",
      "backstage",
      "genre",
    ]);
  });

  it("skips every slide with nothing on it, and never draws a zero", () => {
    expect(recapSlides(EMPTY_RECAP)).toEqual(["opening", "genre"]);
  });

  it("keeps a slide that has any one of its parts", () => {
    const only = (part: Partial<YearRecap>) => recapSlides({ ...EMPTY_RECAP, ...part });
    expect(only({ share: { seconds: HOUR, since: null } })).toContain("soundtrack");
    expect(only({ habits: { ...EMPTY_RECAP.habits, hour: 0 } })).toContain("backstage");
    expect(only({ opening: { ...EMPTY_RECAP.opening, messages: 57 } })).toContain("debut");
  });

  it("draws fixtures the contract accepts", () => {
    expect(yearRecapSchema.parse(FULL_RECAP)).toEqual(FULL_RECAP);
    expect(yearRecapSchema.parse(EMPTY_RECAP)).toEqual(EMPTY_RECAP);
  });
});

describe("saying a number", () => {
  it("says minutes only under an hour, and nothing as 0 h", () => {
    expect(spanOf(45 * 60)).toEqual({ value: 45, unit: "minutes" });
    expect(spanOf(HOUR * 186.9)).toEqual({ value: 186, unit: "hours" });
    expect(spanOf(0)).toEqual({ value: 0, unit: "hours" });
  });

  it("compares with days honestly on both sides of the number", () => {
    expect(compareHours(186 * HOUR)).toEqual({ kind: "days", count: 8, edge: "almost" });
    expect(compareHours(48 * HOUR)).toEqual({ kind: "days", count: 2, edge: "exactly" });
    expect(compareHours(55 * HOUR)).toEqual({ kind: "days", count: 2, edge: "over" });
    // Two and a half days is not "almost three".
    expect(compareHours(60 * HOUR)).toEqual({ kind: "days", count: 2, edge: "over" });
    expect(compareHours(36 * HOUR)).toEqual({ kind: "days", count: 1, edge: "over" });
    expect(compareHours(4310 * HOUR)).toEqual({ kind: "days", count: 180, edge: "almost" });
  });

  it("compares a short total with films, and a very short one with nothing", () => {
    expect(compareHours(9 * HOUR)).toEqual({ kind: "films", count: 4 });
    expect(compareHours(2 * HOUR)).toBeNull();
  });

  it("fills four wheels and grows past them", () => {
    expect(counterDigits(186)).toEqual(["0", "1", "8", "6"]);
    expect(counterDigits(12345)).toHaveLength(5);
  });

  it("draws one tape per song until there are too many", () => {
    expect(songTapes(63)).toEqual({ count: 63, each: 1 });
    expect(songTapes(64)).toEqual({ count: 32, each: 2 });
    expect(songTapes(1284)).toEqual({ count: 62, each: 21 });
  });
});

describe("filling a slide", () => {
  it("never leaves one reel on a row of its own", () => {
    expect([1, 5, 6, 7, 9, 12].map(reelColumns)).toEqual([1, 5, 6, 4, 5, 6]);
  });

  it("draws a few songs big and many small", () => {
    expect([3, 12, 63].map(cassetteColumns)).toEqual([3, 5, 9]);
  });
});

describe("names", () => {
  it("shrinks a long one to fit and leaves a short one alone", () => {
    expect(fitText("Bia", 60, 240, 24)).toBe(60);
    expect(fitText("xXx_DestruidorDeMundos_xXx", 60, 240, 24)).toBe(24);
  });

  it("lets a long name wrap between words, and shrinks a word no line can hold", () => {
    expect(fitName("Bia", 60, 240)).toBe(60);
    expect(fitName("Maria Fernanda dos Santos Oliveira", 60, 240)).toBe(24);
    expect(fitName("Wolfeschlegelsteinhausen", 36, 268)).toBeLessThan(24);
  });

  it("never cuts an emoji in half", () => {
    expect(shorten("Duda", 15)).toBe("Duda");
    expect(shorten("🎮🎮🎮🎮", 3)).toBe("🎮🎮…");
  });
});

describe("days and hours are São Paulo's", () => {
  it("puts a message on the evening it was written there", () => {
    expect(recapDayOf("2026-08-15T00:40:00.000Z")).toBe("2026-08-14");
    expect(recapClock("2026-08-15T00:40:00.000Z", "pt-BR")).toBe("21:40");
  });

  it("does not move a calendar day on any device", () => {
    expect(dayParts("2026-08-14", "pt-BR")).toEqual({ day: "14", month: "agosto" });
    expect(dayAndMonth("2026-10-01", "en")).toBe("October 1");
    expect(monthName("2026-10", "pt-BR", "long")).toBe("Outubro");
    expect(monthName("2026-10", "pt-BR", "short")).toBe("Out");
  });

  it("writes an hour the reader's way", () => {
    expect(hourLabel(23, "pt-BR")).toBe("23h");
    expect(hourLabel(0, "en")).toMatch(/^12\sAM$/);
  });

  it("knows when the device's clock says something else", () => {
    const now = new Date("2026-12-27T15:00:00.000Z");
    expect(clockIsElsewhere(now, "America/Bahia")).toBe(false);
    expect(clockIsElsewhere(now, "Europe/Lisbon")).toBe(true);
  });
});

describe("the numbers on the card", () => {
  it("takes the first three there are, and fills in from the next ones", () => {
    const kinds = (recap: YearRecap) => cardStats(recap).map((stat) => stat.kind);
    expect(kinds(FULL_RECAP)).toEqual(["calls", "parties", "songs"]);
    expect(kinds({ ...FULL_RECAP, calls: null, music: null })).toEqual([
      "parties",
      "screen",
      "messages",
    ]);
    expect(kinds(EMPTY_RECAP)).toEqual([]);
  });

  it("leaves a small number off, and all of them if they all are", () => {
    const few = {
      ...FULL_RECAP,
      calls: { ...FULL_RECAP.calls!, seconds: 4 * HOUR },
      share: null,
      watchParties: { ...FULL_RECAP.watchParties!, total: 2 },
      music: { tracks: 3, since: null },
      opening: { ...FULL_RECAP.opening, messages: 55 },
    };
    expect(cardStats(few)).toEqual([]);
    const wrote = { ...few, opening: { ...few.opening, messages: 200 } };
    expect(cardStats(wrote).map((stat) => stat.kind)).toEqual(["messages"]);
  });

  it("never prints a zero", () => {
    const none = { ...FULL_RECAP.watchParties!, total: 0 };
    expect(cardStats({ ...FULL_RECAP, watchParties: none }).map((stat) => stat.kind)).toEqual([
      "calls",
      "songs",
      "screen",
    ]);
  });
});
