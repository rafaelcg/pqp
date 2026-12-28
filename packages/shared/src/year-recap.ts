import { z } from "zod";
import { publicUserSchema } from "./api.js";

/**
 * The Retrospectiva: one person's year on pqp, told as a rental tape
 * (`docs/plans/RETROSPECTIVA.md`). This file is the wire contract and the one
 * piece of judgment in it, which genre a year was.
 *
 * EVERY SECTION IS NULLABLE, AND NULL MEANS "SKIP THE SLIDE". The server
 * decides whether there is enough to tell (`YEAR_RECAP_FLOORS`), so web, iOS
 * and Android never disagree about which slides a person gets, and no client
 * ever draws "0 horas em call".
 *
 * A COUNT THAT STARTED MID-YEAR SAYS SO. pqp.gg has counted active days since
 * September 2026, and calls, shares, music and watch parties since October.
 * Those sections carry `since`, the first day this instance has any such
 * record, or null when the whole year is covered. A client that shows the
 * number must show the date beside it.
 *
 * EVERY DAY AND HOUR IS SÃO PAULO TIME, for everybody, so that a year means
 * the same thing on every device. A client whose own clock is elsewhere says
 * so ("horário de Brasília") beside `habits.hour` and the two reasons that are
 * about hours, and formats `firstMessage.sentAt` in `YEAR_RECAP_TIMEZONE` too.
 *
 * IT CAN GROW WITHOUT BREAKING AN OLD CLIENT. A genre, a reason or a length
 * this build has never heard of parses as the plainest one it knows (Curta,
 * no reason, a full tape) instead of failing the whole recap. Native clients
 * do the same. A new section is a new key, which older clients ignore.
 *
 * NOTHING HERE IS FOR ANYBODY ELSE. The payload names friends and a server,
 * and goes only to the person it is about. The share card is drawn from
 * `genre`, `calls`, `watchParties.total` and `music` alone.
 */

/** The timezone every day, month and hour in a recap is counted in. */
export const YEAR_RECAP_TIMEZONE = "America/Sao_Paulo";

/** `YYYY-MM-DD`, a São Paulo calendar day. */
const daySchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const countSchema = z.number().int().nonnegative();

/**
 * The film genre a year was. Slugs, not copy: the names on the covers
 * (Corujão, Matinê, Maratona...) belong to each client's own strings.
 */
export const YEAR_RECAP_GENRES = [
  /** Corujão: writes late at night. */
  "night-owl",
  /** Matinê: writes in the afternoon. */
  "matinee",
  /** Horário nobre: writes in the evening, home from work or school. */
  "prime-time",
  /** Maratona: more hours in calls than almost anybody. */
  "marathon",
  /** Musical: queues more music than almost anybody. */
  "musical",
  /** Making of: a good part of their call time is their own screen. */
  "making-of",
  /** Direção: hosts the watch parties. */
  "director",
  /** Legendado: writes a lot, hardly ever in a call. */
  "subtitled",
  /** Longa: a big year with no one habit standing out. */
  "feature-film",
  /** Curta: a year that really was short. */
  "short-film",
] as const;
export type YearRecapGenre = (typeof YEAR_RECAP_GENRES)[number];
export const yearRecapGenreSchema = z.enum(YEAR_RECAP_GENRES);

/**
 * The number behind the genre, so the screen can say why ("46% das tuas
 * mensagens saíram entre 22h e 5h") instead of asking to be believed.
 */
export const YEAR_RECAP_REASONS = [
  /** Percent of the year's messages sent 22h to 5h. */
  "night-messages-percent",
  /** Percent of the year's messages sent 12h to 18h. */
  "afternoon-messages-percent",
  /** Percent of the year's messages sent 18h to 22h. */
  "evening-messages-percent",
  /** Whole hours in calls. */
  "call-hours",
  "tracks-queued",
  /** Percent of call time spent sharing a screen. */
  "share-percent",
  "parties-hosted",
  "messages",
] as const;
export type YearRecapReason = (typeof YEAR_RECAP_REASONS)[number];

export const yearRecapGenreResultSchema = z.object({
  genre: yearRecapGenreSchema,
  /** Null when no number about this year is worth putting on a cover. */
  because: z.object({ reason: z.enum(YEAR_RECAP_REASONS), value: countSchema }).nullable(),
});
export type YearRecapGenreResult = z.infer<typeof yearRecapGenreResultSchema>;

/** What the genre is decided from. Seconds and counts for the whole year. */
export interface YearRecapGenreInput {
  messages: number;
  /** Messages per São Paulo hour, index 0 to 23. */
  messagesByHour: readonly number[];
  callSeconds: number;
  shareSeconds: number;
  tracksQueued: number;
  partiesHosted: number;
  /** The 90th percentile among people with any, or null when nobody has. */
  callSecondsP90: number | null;
  tracksQueuedP90: number | null;
}

/** First guesses, to be tuned on the QG's real numbers before everybody sees them. */
export const YEAR_RECAP_GENRE_RULES = {
  /** Share of messages inside the window, and how many messages make it mean anything. */
  hourShare: 0.4,
  hourMinMessages: 50,
  nightHours: [22, 23, 0, 1, 2, 3, 4],
  afternoonHours: [12, 13, 14, 15, 16, 17],
  eveningHours: [18, 19, 20, 21],
  /** A small instance's top 10% can be an hour. These keep the title honest. */
  marathonMinSeconds: 20 * 3600,
  musicalMinTracks: 20,
  shareOfCalls: 0.25,
  shareMinCallSeconds: 5 * 3600,
  directorMinParties: 3,
  subtitledMinMessages: 500,
  subtitledMaxCallSeconds: 5 * 3600,
  /** Either one is a Longa. Calls are only counted since October 2026. */
  featureMinMessages: 500,
  featureMinCallSeconds: 10 * 3600,
} as const;

function sumHours(byHour: readonly number[], hours: readonly number[]): number {
  return hours.reduce((sum, hour) => sum + (byHour[hour] ?? 0), 0);
}

/**
 * One genre per person: the strongest match, never the first.
 *
 * Every rule answers 0 at its own threshold and approaches 1 the further past
 * it somebody is, which is what lets a share of messages be compared with a
 * number of hours. Ties go to the order below. Legendado is only asked when
 * nothing else matched, because "writes and does not call" is what is left of
 * a heavy writer once every more particular thing about them has been ruled
 * out. Longa is next, for anybody else whose year was a big one: Curta says
 * the year was short, so it goes only to a year that was.
 */
export function yearRecapGenre(input: YearRecapGenreInput): YearRecapGenreResult {
  const rules = YEAR_RECAP_GENRE_RULES;
  const matches: Array<{
    genre: YearRecapGenre;
    reason: YearRecapReason;
    value: number;
    strength: number;
  }> = [];

  const byShare = (
    genre: YearRecapGenre,
    reason: YearRecapReason,
    share: number,
    threshold: number,
  ) => {
    if (share >= threshold) {
      matches.push({
        genre,
        reason,
        value: Math.min(100, Math.round(share * 100)),
        strength: (Math.min(1, share) - threshold) / (1 - threshold),
      });
    }
  };
  const byCount = (
    genre: YearRecapGenre,
    reason: YearRecapReason,
    amount: number,
    threshold: number,
    value: number,
  ) => {
    if (amount >= threshold) {
      matches.push({ genre, reason, value, strength: 1 - threshold / amount });
    }
  };

  if (input.messages >= rules.hourMinMessages) {
    byShare(
      "night-owl",
      "night-messages-percent",
      sumHours(input.messagesByHour, rules.nightHours) / input.messages,
      rules.hourShare,
    );
    byShare(
      "matinee",
      "afternoon-messages-percent",
      sumHours(input.messagesByHour, rules.afternoonHours) / input.messages,
      rules.hourShare,
    );
    byShare(
      "prime-time",
      "evening-messages-percent",
      sumHours(input.messagesByHour, rules.eveningHours) / input.messages,
      rules.hourShare,
    );
  }
  if (input.callSecondsP90 !== null) {
    byCount(
      "marathon",
      "call-hours",
      input.callSeconds,
      Math.max(input.callSecondsP90, rules.marathonMinSeconds),
      Math.floor(input.callSeconds / 3600),
    );
  }
  if (input.tracksQueuedP90 !== null) {
    byCount(
      "musical",
      "tracks-queued",
      input.tracksQueued,
      Math.max(input.tracksQueuedP90, rules.musicalMinTracks),
      input.tracksQueued,
    );
  }
  if (input.callSeconds >= rules.shareMinCallSeconds) {
    byShare(
      "making-of",
      "share-percent",
      input.shareSeconds / input.callSeconds,
      rules.shareOfCalls,
    );
  }
  byCount(
    "director",
    "parties-hosted",
    input.partiesHosted,
    rules.directorMinParties,
    input.partiesHosted,
  );

  let best: (typeof matches)[number] | null = null;
  for (const match of matches) {
    if (!best || match.strength > best.strength) {
      best = match;
    }
  }
  if (best) {
    return { genre: best.genre, because: { reason: best.reason, value: best.value } };
  }
  const messages = { reason: "messages", value: input.messages } as const;
  const callHours = {
    reason: "call-hours",
    value: Math.floor(input.callSeconds / 3600),
  } as const;
  if (
    input.messages >= rules.subtitledMinMessages &&
    input.callSeconds < rules.subtitledMaxCallSeconds
  ) {
    return { genre: "subtitled", because: messages };
  }
  // The reason is the number that made it a Longa, not the other one.
  if (input.messages >= rules.featureMinMessages) {
    return { genre: "feature-film", because: messages };
  }
  if (input.callSeconds >= rules.featureMinCallSeconds) {
    return { genre: "feature-film", because: callHours };
  }
  const { full } = YEAR_RECAP_FLOORS;
  return {
    genre: "short-film",
    because:
      input.messages >= full.messages
        ? messages
        : input.callSeconds >= full.callSeconds
          ? callHours
          : null,
  };
}

/**
 * Below these a section is null: a number this small reads as a scolding, not
 * a souvenir. `full` is any ONE of its lines; under all of them the tape is
 * `short` and the client shows the "mal começou" screen alone.
 */
export const YEAR_RECAP_FLOORS = {
  callSeconds: 30 * 60,
  shareSeconds: 30 * 60,
  tracksQueued: 3,
  messages: 10,
  messagesForHour: 20,
  serverMessages: 20,
  reactions: 5,
  activeDays: 3,
  /** Both sides counted, and the person must have written some of them. */
  personMessages: 10,
  personOwnMessages: 3,
  full: { messages: 50, callSeconds: 2 * 3600, watchParties: 2 },
} as const;

/** How many people, and how many tapes, a client is handed. */
export const YEAR_RECAP_MAX_PEOPLE = 3;
export const YEAR_RECAP_MAX_TAPES = 12;
export const YEAR_RECAP_FIRST_MESSAGE_MAX = 280;

export const yearRecapSchema = z.object({
  year: z.number().int(),
  /**
   * False while the year is still running: the numbers move, and so may the
   * genre. True means these are the ones that were saved, and they are the
   * same every time the tape is opened.
   */
  final: z.boolean(),
  /** `short` when there is not enough of a year to tell. */
  length: z.enum(["full", "short"]).catch("full"),
  opening: z.object({
    /** The day they arrived, or null when that was before this year. */
    joinedOn: daySchema.nullable(),
    /** Everything they wrote, direct messages included. */
    messages: countSchema.nullable(),
    /**
     * The first thing they wrote on a server this year that still exists and
     * they can still open. Never a direct message.
     */
    firstMessage: z
      .object({
        text: z.string().min(1),
        sentAt: z.string().datetime(),
        channelName: z.string(),
        serverName: z.string(),
      })
      .nullable(),
  }),
  calls: z
    .object({
      seconds: countSchema,
      since: daySchema.nullable(),
      /** Every month from the first counted one to the last, oldest first, zeros included. */
      months: z.array(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/), seconds: countSchema })),
    })
    .nullable(),
  /** Who they wrote with most, one to one. For their eyes only: never on a card. */
  people: z
    .array(z.object({ user: publicUserSchema, messages: countSchema }))
    .max(YEAR_RECAP_MAX_PEOPLE),
  watchParties: z
    .object({
      total: countSchema,
      since: daySchema.nullable(),
      /** Newest first. `title` is null when the party has no name they may still read. */
      tapes: z
        .array(z.object({ title: z.string().nullable(), watchedOn: daySchema }))
        .max(YEAR_RECAP_MAX_TAPES),
      /** The fullest one that still has a title: how many watched at the same time. */
      fullest: z.object({ title: z.string(), viewers: countSchema }).nullable(),
    })
    .nullable(),
  music: z.object({ tracks: countSchema, since: daySchema.nullable() }).nullable(),
  share: z.object({ seconds: countSchema, since: daySchema.nullable() }).nullable(),
  habits: z.object({
    server: z
      .object({
        id: z.string().guid(),
        name: z.string(),
        messages: countSchema,
        /** Where most of those were, when that channel is still theirs to open. */
        channelName: z.string().nullable(),
      })
      .nullable(),
    /** The hour they write most in, 0 to 23. From messages, never from calls. */
    hour: z.number().int().min(0).max(23).nullable(),
    days: z.object({ count: countSchema, since: daySchema.nullable() }).nullable(),
    reaction: z.object({ emoji: z.string().min(1), count: countSchema }).nullable(),
  }),
  genre: z.object({
    genre: yearRecapGenreSchema.catch("short-film"),
    because: yearRecapGenreResultSchema.shape.because.catch(null),
  }),
});
export type YearRecap = z.infer<typeof yearRecapSchema>;

/** `GET /api/me/year-recap/config`: whether to offer the tape, and until when. */
export const yearRecapConfigSchema = z.object({
  /** Flag on for this person, inside the season, here that year, and not opted out. */
  available: z.boolean(),
  /** The year on the label. */
  year: z.number().int(),
  /** The last São Paulo day it can be opened. */
  lastDay: daySchema,
  /**
   * The person turned the Retrospectiva off: nothing is shown, and calls,
   * shares, music and watch parties are no longer counted for them. (Days
   * active still are: that count is the operator's, not the recap's.) Answered
   * whether or not the season is on, for the switch in Privacidade.
   */
  optedOut: z.boolean(),
});
export type YearRecapConfig = z.infer<typeof yearRecapConfigSchema>;

/** `PUT /api/me/year-recap/settings`. Answers the config as it now stands. */
export const updateYearRecapSettingsSchema = z.object({ optedOut: z.boolean() }).strict();
export type UpdateYearRecapSettings = z.infer<typeof updateYearRecapSettingsSchema>;

export interface YearRecapSeason {
  year: number;
  open: boolean;
  /** The year is over and its last writes have landed: the numbers may be saved. */
  final: boolean;
  lastDay: string;
}

/**
 * The season runs from December 1 to January 31, São Paulo time. In December
 * it is about the year still running; in January, about the one that ended.
 *
 * `final` waits an hour past midnight on January 1. A minute of call time is
 * retried for five minutes, queued tracks are flushed once a minute and watched
 * parties copied every fifteen, so an hour covers all three.
 */
export function yearRecapSeason(now: Date = new Date()): YearRecapSeason {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: YEAR_RECAP_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const calendarYear = part("year");
  const month = part("month");
  const year = month === 12 ? calendarYear : calendarYear - 1;
  return {
    year,
    open: month === 12 || month === 1,
    final: month !== 12 && !(month === 1 && part("day") === 1 && part("hour") < 1),
    lastDay: `${year + 1}-01-31`,
  };
}
