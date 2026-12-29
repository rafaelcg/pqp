import { YEAR_RECAP_TIMEZONE, type YearRecap } from "@pqp/shared";

/**
 * What the story decides before it draws anything. Pure, so that "which slides
 * does this person get" and "how is this number said" are unit tests.
 */

export type SlideId =
  | "opening"
  | "debut"
  | "runtime"
  | "cast"
  | "shelf"
  | "soundtrack"
  | "backstage"
  | "genre";

/** The slides this year has something to say on, in order. */
export function recapSlides(recap: YearRecap): SlideId[] {
  const { opening, habits } = recap;
  const has: Record<SlideId, boolean> = {
    opening: true,
    debut:
      opening.joinedOn !== null || opening.firstMessage !== null || opening.messages !== null,
    runtime: recap.calls !== null,
    cast: recap.people.length > 0,
    shelf: recap.watchParties !== null && recap.watchParties.total > 0,
    soundtrack: recap.music !== null || recap.share !== null,
    backstage:
      habits.server !== null ||
      habits.hour !== null ||
      habits.days !== null ||
      habits.reaction !== null,
    genre: true,
  };
  return (Object.keys(has) as SlideId[]).filter((id) => has[id]);
}

export interface CardStat {
  kind: "calls" | "parties" | "songs" | "screen" | "messages";
  /** Seconds for `calls` and `screen`, a count for the rest. */
  value: number;
  since: string | null;
}

/** Less than this is a fine thing to be told, and a sad one to post. Seconds for time. */
export const CARD_FLOORS: Record<CardStat["kind"], number> = {
  calls: 5 * 3600,
  parties: 3,
  songs: 10,
  screen: 5 * 3600,
  messages: 200,
};

/**
 * The numbers on the card people share: the first three this year has that are
 * worth showing off, in this order. None at all is an answer: the card says
 * something else then.
 */
export function cardStats(recap: YearRecap): CardStat[] {
  const { calls, watchParties, music, share, opening } = recap;
  const all: (CardStat | null)[] = [
    calls && { kind: "calls", value: calls.seconds, since: calls.since },
    watchParties && { kind: "parties", value: watchParties.total, since: watchParties.since },
    music && { kind: "songs", value: music.tracks, since: music.since },
    share && { kind: "screen", value: share.seconds, since: share.since },
    opening.messages === null
      ? null
      : { kind: "messages", value: opening.messages, since: null },
  ];
  return all.filter((stat): stat is CardStat => stat !== null && stat.value >= CARD_FLOORS[stat.kind]).slice(0, 3);
}

/** A length of time as one number and its unit: whole hours, or minutes under one hour. Nothing is 0 h. */
export function spanOf(seconds: number): { value: number; unit: "hours" | "minutes" } {
  return seconds >= 3600 || seconds < 60
    ? { value: Math.floor(seconds / 3600), unit: "hours" }
    : { value: Math.floor(seconds / 60), unit: "minutes" };
}

export type Comparison =
  | { kind: "days"; count: number; edge: "almost" | "exactly" | "over" }
  | { kind: "films"; count: number };

/** The hours said as something a person can picture. Null when they are too few to compare. */
export function compareHours(seconds: number): Comparison | null {
  const hours = seconds / 3600;
  if (hours >= 24) {
    const days = hours / 24;
    const near = Math.round(days);
    if (Math.abs(near - days) <= 0.05) {
      return { kind: "days", count: near, edge: "exactly" };
    }
    // "Almost" only for the last stretch of a day: two and a half is not almost three.
    const next = Math.ceil(days);
    return next - days <= Math.max(0.3, days * 0.02)
      ? { kind: "days", count: next, edge: "almost" }
      : { kind: "days", count: next - 1, edge: "over" };
  }
  return hours >= 4 ? { kind: "films", count: Math.floor(hours / 2) } : null;
}

/** The counter on a video recorder: always four wheels, more only if the number needs them. */
export function counterDigits(value: number): string[] {
  return Array.from(String(value).padStart(4, "0"));
}

export const SONG_TAPES_MAX = 63;

/** One little tape per song, until there are too many to draw: then each stands for several. */
export function songTapes(tracks: number): { count: number; each: number } {
  const each = Math.max(1, Math.ceil(tracks / SONG_TAPES_MAX));
  return { count: Math.ceil(tracks / each), each };
}

/**
 * The biggest size, up to `base`, at which `text` fits one line of `width`.
 * All three in the slide's own unit. An estimate from the letter count: names
 * are the only text it sizes, and a wrong guess wraps instead of overflowing.
 */
export function fitText(text: string, base: number, width: number, min: number): number {
  const letters = Array.from(text).length || 1;
  return Math.round(Math.max(min, Math.min(base, width / (letters * 0.64))));
}

/** `fitText` for a name: it may wrap between words, but a word too long for a line shrinks instead. */
export function fitName(name: string, base: number, width: number): number {
  const longest = name.split(/\s+/).reduce((a, b) => (Array.from(b).length > Array.from(a).length ? b : a), "");
  return Math.min(fitText(name, base, width, 24), fitText(longest, base, width, 18));
}

/** How many reels share a row: never one left over on a row of its own. */
export function reelColumns(months: number): number {
  return months <= 6 ? months : Math.ceil(months / 2);
}

/** A few songs get big cassettes, a lot get small ones. */
export function cassetteColumns(tapes: number): number {
  return tapes <= 6 ? 3 : tapes <= 20 ? 5 : 9;
}

/** Cut by what a reader sees as letters, so an emoji is never halved. */
export function shorten(text: string, max: number): string {
  const letters = Array.from(text);
  return letters.length <= max ? text : `${letters.slice(0, max - 1).join("").trimEnd()}…`;
}

/** A `YYYY-MM-DD` or `YYYY-MM` calendar day, held still in UTC so no device moves it. */
function calendarDay(day: string): Date {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, date, 12));
}

export function dayParts(day: string, locale: string): { day: string; month: string } {
  const date = calendarDay(day);
  return {
    day: String(date.getUTCDate()),
    month: new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" }).format(date),
  };
}

/** "13 de outubro", "October 13". */
export function dayAndMonth(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  }).format(calendarDay(day));
}

export function monthName(month: string, locale: string, style: "long" | "short"): string {
  const name = new Intl.DateTimeFormat(locale, { month: style, timeZone: "UTC" })
    .format(calendarDay(month))
    .replace(/\.$/, "");
  return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
}

/** The São Paulo calendar day of a moment, as `YYYY-MM-DD`. */
export function recapDayOf(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: YEAR_RECAP_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

export function recapClock(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone: YEAR_RECAP_TIMEZONE,
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));
}

/** An hour of the day the way the reader's language writes one: "23h", "11 PM". */
export function hourLabel(hour: number, locale: string): string {
  return locale === "en"
    ? new Intl.DateTimeFormat("en", { hour: "numeric", hour12: true, timeZone: "UTC" }).format(
        new Date(Date.UTC(2026, 0, 1, hour)),
      )
    : `${hour}h`;
}

/** Whether this device's clock shows something else than São Paulo's right now. */
export function clockIsElsewhere(
  now: Date = new Date(),
  zone: string = Intl.DateTimeFormat().resolvedOptions().timeZone,
): boolean {
  const read = (timeZone: string) =>
    new Intl.DateTimeFormat("en-GB", { timeZone, dateStyle: "short", timeStyle: "short" }).format(
      now,
    );
  try {
    return read(zone) !== read(YEAR_RECAP_TIMEZONE);
  } catch {
    return false;
  }
}
