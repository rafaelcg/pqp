import { describe, expect, it } from "vitest";
import {
  YEAR_RECAP_GENRE_RULES,
  yearRecapGenre,
  yearRecapSchema,
  yearRecapSeason,
  type YearRecapGenreInput,
} from "./year-recap.js";

const hours = (spread: Record<number, number>): number[] =>
  Array.from({ length: 24 }, (_, hour) => spread[hour] ?? 0);

function year(overrides: Partial<YearRecapGenreInput> = {}): YearRecapGenreInput {
  return {
    messages: 0,
    messagesByHour: hours({}),
    callSeconds: 0,
    shareSeconds: 0,
    tracksQueued: 0,
    partiesHosted: 0,
    callSecondsP90: null,
    tracksQueuedP90: null,
    ...overrides,
  };
}

const H = 3600;

describe("yearRecapGenre", () => {
  it.each([
    ["night-owl", "night-messages-percent", 46, year({ messages: 100, messagesByHour: hours({ 23: 40, 4: 6, 5: 54 }) })],
    ["matinee", "afternoon-messages-percent", 50, year({ messages: 100, messagesByHour: hours({ 12: 25, 17: 25, 18: 30, 9: 20 }) })],
    ["prime-time", "evening-messages-percent", 54, year({ messages: 100, messagesByHour: hours({ 18: 14, 21: 40, 17: 23, 22: 23 }) })],
    ["marathon", "call-hours", 100, year({ callSeconds: 100 * H, callSecondsP90: 50 * H })],
    ["musical", "tracks-queued", 80, year({ tracksQueued: 80, tracksQueuedP90: 40 })],
    ["making-of", "share-percent", 50, year({ callSeconds: 10 * H, shareSeconds: 5 * H, callSecondsP90: 90 * H })],
    ["director", "parties-hosted", 3, year({ partiesHosted: 3 })],
    ["subtitled", "messages", 900, year({ messages: 900, messagesByHour: hours({ 9: 900 }), callSeconds: H })],
    ["feature-film", "messages", 4000, year({ messages: 4000, messagesByHour: hours({ 9: 4000 }), callSeconds: 60 * H })],
    ["short-film", "messages", 80, year({ messages: 80, messagesByHour: hours({ 9: 80 }) })],
  ] as const)("calls it %s, and says why", (genre, reason, value, input) => {
    expect(yearRecapGenre(input)).toEqual({ genre, because: { reason, value } });
  });

  it("picks the strongest match, not the first rule", () => {
    // Just over the line at night, four times the marathon line.
    const input = year({
      messages: 100,
      messagesByHour: hours({ 23: 41, 9: 59 }),
      callSeconds: 200 * H,
      callSecondsP90: 50 * H,
    });
    expect(yearRecapGenre(input).genre).toBe("marathon");
    // And the other way round.
    expect(
      yearRecapGenre({ ...input, messagesByHour: hours({ 23: 95, 9: 5 }), callSeconds: 51 * H }).genre,
    ).toBe("night-owl");
  });

  it("keeps the title honest on an instance where the top tenth is an hour", () => {
    expect(
      yearRecapGenre(year({ callSeconds: 2 * H, callSecondsP90: H, tracksQueued: 4, tracksQueuedP90: 1 })).genre,
    ).toBe("short-film");
  });

  it("does not read a habit into a handful of messages", () => {
    const messages = YEAR_RECAP_GENRE_RULES.hourMinMessages - 1;
    expect(yearRecapGenre(year({ messages, messagesByHour: hours({ 2: messages }) })).genre).toBe("short-film");
  });

  it("only asks about subtitles once nothing more particular fits", () => {
    expect(
      yearRecapGenre(year({ messages: 5000, messagesByHour: hours({ 1: 2050, 9: 2950 }) })).genre,
    ).toBe("night-owl");
  });

  it("never calls a big year short", () => {
    // Writes at every hour, calls a lot, and is in nobody's top tenth.
    const flat = year({
      messages: 2400,
      messagesByHour: hours(Object.fromEntries(Array.from({ length: 24 }, (_, hour) => [hour, 100]))),
      callSeconds: 60 * H,
      callSecondsP90: 120 * H,
      tracksQueued: 5,
      tracksQueuedP90: 60,
    });
    expect(yearRecapGenre(flat).genre).toBe("feature-film");
    // Talks and hardly writes: the hours are the reason, not the 80 messages.
    expect(
      yearRecapGenre({ ...flat, messages: 80, messagesByHour: hours({ 9: 80 }) }),
    ).toEqual({ genre: "feature-film", because: { reason: "call-hours", value: 60 } });
  });

  it("gives a reason only when there is a number worth printing", () => {
    expect(yearRecapGenre(year({ callSeconds: 9 * H }))).toEqual({
      genre: "short-film",
      because: { reason: "call-hours", value: 9 },
    });
    expect(yearRecapGenre(year({ messages: 3 }))).toEqual({ genre: "short-film", because: null });
  });
});

describe("a recap from a newer server", () => {
  it("still opens, as the plainest thing this build knows", () => {
    const parsed = yearRecapSchema.parse({
      year: 2027,
      final: true,
      length: "epic",
      opening: { joinedOn: null, messages: 100, firstMessage: null },
      calls: null,
      people: [],
      watchParties: null,
      music: null,
      share: null,
      habits: { server: null, hour: null, days: null, reaction: null },
      genre: { genre: "western", because: { reason: "duels", value: 3 } },
      soundtrack: { songs: 3 },
    });
    expect(parsed).toMatchObject({ length: "full", genre: { genre: "short-film", because: null } });
  });
});

describe("yearRecapSeason", () => {
  // São Paulo is UTC-3 all year.
  it.each([
    ["the last minute of November", "2026-12-01T02:59:00Z", 2025, false, true],
    ["December 1", "2026-12-01T03:00:00Z", 2026, true, false],
    ["the last minute of the year", "2027-01-01T02:59:00Z", 2026, true, false],
    ["the hour the last counts land in", "2027-01-01T03:59:00Z", 2026, true, false],
    ["one in the morning on January 1", "2027-01-01T04:00:00Z", 2026, true, true],
    ["the last minute of January", "2027-02-01T02:59:00Z", 2026, true, true],
    ["February", "2027-02-01T03:00:00Z", 2026, false, true],
  ])("%s", (_name, at, recapYear, open, final) => {
    expect(yearRecapSeason(new Date(at))).toEqual({
      year: recapYear,
      open,
      final,
      lastDay: `${recapYear + 1}-01-31`,
    });
  });
});
