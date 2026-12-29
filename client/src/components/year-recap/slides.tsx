import {
  CUSTOM_EMOJI_TOKEN_PATTERN,
  customEmojiTokensAsText,
  yearRecapSeason,
  type YearRecap,
} from "@pqp/shared";
import { Lock, Rewind, Share } from "lucide-react";
import { type CSSProperties, type ReactNode } from "react";
import { Breu } from "@/components/breu/breu";
import { CustomEmojiImage } from "@/components/chat/custom-emoji";
import { UserAvatar } from "@/components/user/user-avatar";
import { useTranslation, type MessageKey, type Translator } from "@/lib/i18n";
import {
  Bands,
  Cassette,
  ClapperBar,
  GenreArt,
  HUES,
  Reel,
  Screens,
  Stripes,
  Tape,
} from "./art";
import {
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
  reelColumns,
  songTapes,
  spanOf,
  type SlideId,
} from "./model";

export interface RecapViewer {
  displayName: string;
  avatarUrl: string | null;
  handle: string | null;
}

export interface SlideProps {
  recap: YearRecap;
  me: RecapViewer;
  /** The opening button: the tape rewinds, then the story starts. */
  onStart: () => void;
  onReplay: () => void;
  onShare: () => void;
  /** The tape is racing back. */
  rewinding: boolean;
}

/** Slide paint: which hue the ground is, and whether ink or paper is written on it. */
export const SLIDE_HUE: Record<SlideId, "ink" | "sky" | "coral" | "grape" | "sun" | "mint"> = {
  opening: "ink",
  debut: "sky",
  runtime: "coral",
  cast: "grape",
  shelf: "sun",
  soundtrack: "mint",
  backstage: "ink",
  genre: "ink",
};

export function slideName(id: SlideId, recap: YearRecap, t: Translator["t"]): string {
  // With no music counted, this slide is about their screen alone.
  if (id === "soundtrack" && recap.music === null) {
    return t("yearRecap.name.makingOf");
  }
  // They were here before this year, so there is no debut to tell: only what they wrote.
  if (id === "debut" && !recap.opening.joinedOn) {
    return t("yearRecap.name.script");
  }
  return t(`yearRecap.name.${id}`);
}

/** A size in the slide's own unit (`--u`, year-recap.css). */
export function size(units: number): CSSProperties {
  return { fontSize: `calc(var(--u) * ${units})` };
}

/** Width a line of text has on a slide, in the slide's unit: 390 less the margins. */
const LINE = 340;

export function useNumbers() {
  const { t, locale } = useTranslation();
  const format = new Intl.NumberFormat(locale);
  const n = (value: number) => format.format(value);
  const span = (seconds: number) => {
    const { value, unit } = spanOf(seconds);
    return t(`yearRecap.${unit}`, { n: n(value) });
  };
  return { t, locale, n, span };
}

function Eyebrow({ children }: { children: ReactNode }) {
  return <p className="yr-eyebrow">{children}</p>;
}

function OpeningSlide({ recap, me, onStart, rewinding }: SlideProps) {
  const { t } = useTranslation();
  return (
    <>
      <Bands />
      <div className="yr-hero">
        <Breu mood="hello" className="yr-hero-breu" />
        <div className="yr-hero-tape">
          <Tape name={me.displayName} year={recap.year} wound={0.2} fast={rewinding} />
        </div>
      </div>
      <div className="yr-gap" />
      <h2 className="yr-title" style={size(46)}>
        {t("yearRecap.opening.title", { year: recap.year })}
      </h2>
      <p className="yr-body yr-soft">
        {t(recap.final ? "yearRecap.opening.body" : "yearRecap.opening.bodyRunning")}
      </p>
      <button type="button" className="yr-button yr-button-main" onClick={onStart}>
        <Rewind aria-hidden="true" fill="currentColor" />
        {t("yearRecap.opening.action")}
      </button>
    </>
  );
}

/** What they said, as it looked in the chat. `shown` is the day already on the screen: another one is said here. */
function FirstMessage({
  message,
  me,
  shown,
}: {
  message: NonNullable<YearRecap["opening"]["firstMessage"]>;
  me: RecapViewer;
  shown: string | null;
}) {
  const { locale } = useTranslation();
  const wroteOn = recapDayOf(message.sentAt);
  const otherDay = wroteOn === shown ? null : wroteOn;
  return (
    <figure className="yr-bubble">
      <UserAvatar
        name={me.displayName}
        avatarUrl={me.avatarUrl}
        rounded="full"
        className="yr-bubble-avatar"
        fallbackClassName="yr-monogram yr-hue-sun"
        ownPalette
      />
      <div>
        <figcaption>
          <strong>{me.displayName}</strong>
          <span>
            {otherDay && `${dayAndMonth(otherDay, locale)}, `}
            {recapClock(message.sentAt, locale)}, #{message.channelName}
          </span>
        </figcaption>
        <blockquote>{customEmojiTokensAsText(message.text)}</blockquote>
      </div>
    </figure>
  );
}

function DebutSlide({ recap, me }: SlideProps) {
  const { t, locale, n } = useNumbers();
  const { joinedOn, firstMessage, messages } = recap.opening;
  const wroteOn = firstMessage ? recapDayOf(firstMessage.sentAt) : null;
  // The big thing is the day they arrived, or for somebody from before this
  // year how much they wrote. The day of a message is big only with neither.
  const day = joinedOn ?? (messages === null ? wroteOn : null);
  const date = day ? dayParts(day, locale) : null;
  const month = date && t("yearRecap.debut.month", { month: date.month });
  const lead = joinedOn
    ? firstMessage
      ? t("yearRecap.debut.joinedFirst")
      : t("yearRecap.debut.joined")
    : firstMessage
      ? t("yearRecap.debut.first", { year: recap.year })
      : null;
  const total = messages === null ? null : n(messages);
  const written = t("yearRecap.debut.count", { count: messages ?? 0, year: recap.year });
  return (
    <>
      <Eyebrow>{slideName("debut", recap, t)}</Eyebrow>
      {date ? (
        <h2 className="yr-date" data-month-first={locale === "en" || undefined}>
          {locale !== "en" && <span className="yr-date-day yr-rise">{date.day}</span>}
          <span className="yr-date-month" style={size(fitText(month ?? "", 64, LINE, 44))}>
            {month}
          </span>
          {locale === "en" && <span className="yr-date-day yr-rise">{date.day}</span>}
        </h2>
      ) : (
        total !== null &&
        messages !== null && (
          <h2 className="yr-date">
            <span className="yr-date-day yr-rise" style={size(fitText(total, 190, LINE, 80))}>
              {total}
            </span>
            <span className="yr-date-month" style={size(fitText(written, 44, LINE, 32))}>
              {written}
            </span>
          </h2>
        )
      )}
      {lead && <p className="yr-body yr-lead">{lead}</p>}
      {firstMessage && <FirstMessage message={firstMessage} me={me} shown={day} />}
      <div className="yr-gap" />
      {date && total !== null && messages !== null && (
        <p className="yr-tally">
          <strong>{total}</strong> {t("yearRecap.debut.sinceThen", { count: messages })}
        </p>
      )}
    </>
  );
}

function RuntimeSlide({ recap }: SlideProps) {
  const { t, locale, span } = useNumbers();
  const calls = recap.calls!;
  const total = spanOf(calls.seconds);
  const comparison = compareHours(calls.seconds);
  const longest = Math.max(...calls.months.map((month) => month.seconds), 1);
  const digits = counterDigits(total.value);
  const padding = digits.length - String(total.value).length;
  // Three months of tape get the whole width; twelve share two rows.
  const many = calls.months.length > 4;
  const full = many ? 25 : calls.months.length === 4 ? 42 : 58;
  const hub = many ? 9 : 17;
  return (
    <>
      <Eyebrow>{t("yearRecap.name.runtime")}</Eyebrow>
      <div className="yr-counter" role="img" aria-label={span(calls.seconds)}>
        {digits.map((digit, at) => (
          <span key={at} className="yr-wheel" data-padding={at < padding || undefined} aria-hidden="true">
            <b style={{ animationDuration: `${0.6 + at * 0.25}s` }}>{digit}</b>
          </span>
        ))}
        <span className="yr-counter-unit" aria-hidden="true">
          {t(`yearRecap.unit.${total.unit}`)}
        </span>
      </div>
      <h2 className="yr-title" style={size(39)}>
        {t("yearRecap.runtime.title")}
      </h2>
      {comparison && (
        <p className="yr-body">
          {comparison.kind === "films"
            ? t("yearRecap.runtime.films", { count: comparison.count })
            : t(
                (
                  {
                    almost: "yearRecap.runtime.daysAlmost",
                    exactly: "yearRecap.runtime.daysExactly",
                    over: "yearRecap.runtime.daysOver",
                  } as const
                )[comparison.edge],
                { count: comparison.count },
              )}
        </p>
      )}
      <div className="yr-gap yr-gap-small" />
      <ul
        className="yr-reels"
        data-many={many || undefined}
        style={{ "--yr-columns": reelColumns(calls.months.length) } as CSSProperties}
      >
        {calls.months.map(({ month, seconds }) => {
          const r = Math.max(hub + 2, full * Math.sqrt(seconds / longest));
          return (
            <li key={month}>
              <svg aria-hidden="true" viewBox={`0 0 ${2 * r} ${2 * r}`} style={{ width: `calc(var(--u) * ${2 * r})` }}>
                <Reel cx={r} cy={r} r={r} hub={hub} fill="var(--yr-ink)" spin={seconds > 0 ? 14 : 0} />
              </svg>
              {/* An empty reel says it. The line stays, so the names keep level. */}
              <strong>
                {seconds >= 60 ? span(seconds) : <span className="sr-only">{span(0)}</span>}
                {"\u200b"}
              </strong>
              <span>{monthName(month, locale, many ? "short" : "long")}</span>
            </li>
          );
        })}
      </ul>
      <div className="yr-gap" />
      {calls.since && (
        <p className="yr-note">
          {t("yearRecap.runtime.since", { date: dayAndMonth(calls.since, locale) })}
        </p>
      )}
    </>
  );
}

const ROLES = ["yearRecap.cast.lead", "yearRecap.cast.support", "yearRecap.cast.guest"] as const;
const CAST_HUES = ["yr-hue-coral", "yr-hue-mint", "yr-hue-sky"] as const;

function CastSlide({ recap }: SlideProps) {
  const { t, n } = useNumbers();
  const alone = recap.people.length === 1;
  return (
    <>
      <Eyebrow>{t("yearRecap.name.cast")}</Eyebrow>
      <h2 className="yr-title" style={size(33)}>
        {t("yearRecap.cast.title")}
      </h2>
      <div className="yr-gap" />
      <ol className="yr-cast" data-alone={recap.people.length === 1 || undefined}>
        {recap.people.map(({ user, messages }, at) => {
          const lead = at === 0;
          return (
            // The credits run from the bottom up: the leading role comes last.
            <li
              key={user.id}
              data-lead={lead || undefined}
              style={{ animationDelay: `${0.15 + (recap.people.length - 1 - at) * 0.3}s` }}
            >
              <UserAvatar
                name={user.displayName}
                avatarUrl={user.avatarUrl}
                rounded="full"
                className="yr-cast-avatar"
                fallbackClassName={`yr-monogram ${CAST_HUES[at] ?? CAST_HUES[0]}`}
                ownPalette
              />
              <div>
                <span>{t(ROLES[at] ?? ROLES[2])}</span>
                <strong style={size(fitName(user.displayName, lead ? 60 : 36, alone ? LINE : lead ? 240 : 268))}>
                  {user.displayName}
                </strong>
                <span>{t("yearRecap.cast.messages", { count: messages, n: n(messages) })}</span>
              </div>
            </li>
          );
        })}
      </ol>
      <div className="yr-gap" />
      <p className="yr-private">
        <Lock aria-hidden="true" />
        {t("yearRecap.cast.private")}
      </p>
    </>
  );
}

/** Tapes are never the same height on a real shelf. */
const SPINE_HEIGHTS = [206, 190, 214, 184, 222, 196, 208, 212, 188, 218, 200, 192];
const SPINE_HUES = ["coral", "paper", "mint", "grape", "sky"] as const;
/** So few would look like a shelf that fell over: they lie flat, one on the other. */
const FLAT_MAX = 4;
const FLAT_WIDTHS = [300, 276, 312, 288];

function ShelfSlide({ recap }: SlideProps) {
  const { t, locale, n } = useNumbers();
  const parties = recap.watchParties!;
  const total = n(parties.total);
  const date = parties.since ? dayAndMonth(parties.since, locale) : null;
  const flat = parties.tapes.length <= FLAT_MAX;
  // The fullest one stands out only among others, and only if it is there.
  const star = parties.fullest && !flat
    ? parties.tapes.findIndex((tape) => tape.title === parties.fullest?.title)
    : -1;
  return (
    <>
      <Eyebrow>{t("yearRecap.name.shelf")}</Eyebrow>
      <h2 className="yr-big">
        <span className="yr-big-number yr-rise" style={size(fitText(total, 190, LINE, 80))}>
          {total}
        </span>
        <span className="yr-title" style={size(39)}>
          {t("yearRecap.shelf.unit", { count: parties.total })}
        </span>
      </h2>
      <p className="yr-body">
        {date
          ? t("yearRecap.shelf.since", { count: parties.total, n: total, date })
          : t("yearRecap.shelf.year", { count: parties.total, n: total })}
        {parties.tapes.length > 0 &&
          parties.tapes.length < parties.total &&
          ` ${t("yearRecap.shelf.latest", { count: parties.tapes.length })}`}
      </p>
      <div className="yr-gap" />
      {parties.tapes.length > 0 && (
        <ul className="yr-shelf" data-flat={flat || undefined}>
          {parties.tapes.map((tape, at) => (
            <li
              key={at}
              data-star={at === star || undefined}
              className={at === star ? "yr-hue-ink" : `yr-hue-${SPINE_HUES[at % SPINE_HUES.length]}`}
              style={
                flat
                  ? { width: `calc(var(--u) * ${FLAT_WIDTHS[at % FLAT_WIDTHS.length]})` }
                  : {
                      height: `calc(var(--u) * ${at === star ? 238 : SPINE_HEIGHTS[at % SPINE_HEIGHTS.length]})`,
                    }
              }
            >
              <span>{tape.title ?? dayAndMonth(tape.watchedOn, locale)}</span>
            </li>
          ))}
        </ul>
      )}
      {parties.fullest && (
        <div className="yr-fullest">
          <p>
            {t("yearRecap.shelf.fullest", {
              count: parties.fullest.viewers,
              n: n(parties.fullest.viewers),
            })}
          </p>
          <strong>{parties.fullest.title}</strong>
        </div>
      )}
    </>
  );
}

function SoundtrackSlide({ recap }: SlideProps) {
  const { t, locale, n, span } = useNumbers();
  const { music, share } = recap;
  const since = music?.since ?? share?.since ?? null;
  const note = since && (
    <p className="yr-note">{t("yearRecap.countingSince", { date: dayAndMonth(since, locale) })}</p>
  );

  if (!music) {
    const time = span(share?.seconds ?? 0);
    return (
      <>
        <Eyebrow>{t("yearRecap.name.makingOf")}</Eyebrow>
        <h2 className="yr-big">
          <span className="yr-big-number yr-rise" style={size(fitText(time, 150, LINE, 72))}>
            {time}
          </span>
          <span className="yr-title" style={size(39)}>
            {t("yearRecap.soundtrack.screen")}
          </span>
        </h2>
        <div className="yr-gap" />
        <div className="yr-screens-big">
          <Screens />
        </div>
        <div className="yr-gap" />
        {note}
      </>
    );
  }

  const tapes = songTapes(music.tracks);
  const columns = cassetteColumns(tapes.count);
  return (
    <>
      <Eyebrow>{t("yearRecap.name.soundtrack")}</Eyebrow>
      <h2 className="yr-title" style={size(42)}>
        {t("yearRecap.soundtrack.title", { count: music.tracks, n: n(music.tracks) })}
      </h2>
      <p className="yr-body">{t("yearRecap.soundtrack.each", { count: tapes.each })}</p>
      <div
        className="yr-cassettes"
        style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        aria-hidden="true"
      >
        {Array.from({ length: tapes.count }, (_, at) => (
          <span key={at} style={{ animationDelay: `${0.2 + at * 0.012}s` }}>
            <Cassette hue={HUES[(Math.floor(at / columns) + at) % HUES.length]!} />
          </span>
        ))}
      </div>
      <div className="yr-gap" />
      {share && (
        <div className="yr-making">
          <Screens />
          <div>
            <p>{t("yearRecap.name.makingOf")}</p>
            <strong>{t("yearRecap.soundtrack.screenLine", { span: span(share.seconds) })}</strong>
          </div>
        </div>
      )}
      {note}
    </>
  );
}

/** A reaction as it looks in a chat: the emoji itself, or a server's own picture. */
function reactionMark(emoji: string): { mark: ReactNode; text: string } {
  const [token] = emoji.matchAll(CUSTOM_EMOJI_TOKEN_PATTERN);
  const [, name, id] = token ?? [];
  if (!name || !id) {
    return { mark: emoji, text: emoji };
  }
  return { mark: <CustomEmojiImage emoji={{ name, url: `/api/emoji/${id}` }} />, text: "00" };
}

function Field({
  label,
  mark,
  value,
  body,
  wide,
}: {
  label: string;
  /** Drawn before the value. `text` is what it measures like. */
  mark?: { mark: ReactNode; text: string };
  value: string;
  body: string;
  wide?: boolean;
}) {
  return (
    <div data-wide={wide || undefined}>
      <dt>{label}</dt>
      <dd>
        <strong style={size(fitText(mark ? `${mark.text} ${value}` : value, 40, wide ? 310 : 140, 22))}>
          {mark && <>{mark.mark} </>}
          {value}
        </strong>
        <span>{body}</span>
      </dd>
    </div>
  );
}

function BackstageSlide({ recap }: SlideProps) {
  const { t, locale, n } = useNumbers();
  const { server, hour, days, reaction } = recap.habits;
  // The hour and the days share a row; one of them alone takes all of it.
  const alone = (hour === null) !== (days === null);
  return (
    <>
      <Eyebrow>{t("yearRecap.name.backstage")}</Eyebrow>
      <h2 className="yr-title" style={size(39)}>
        {t("yearRecap.backstage.title")}
      </h2>
      <div className="yr-gap" />
      <div className="yr-clapper">
        <ClapperBar arm />
        <div className="yr-slate">
          <ClapperBar />
          <dl>
            {server && (
              <Field
                wide
                label={t("yearRecap.backstage.place")}
                value={server.name}
                body={
                  server.channelName
                    ? t("yearRecap.backstage.placeChannel", {
                        count: server.messages,
                        n: n(server.messages),
                        channel: server.channelName,
                      })
                    : t("yearRecap.backstage.placeBody", {
                        count: server.messages,
                        n: n(server.messages),
                      })
                }
              />
            )}
            {hour !== null && (
              <Field
                wide={alone}
                label={t("yearRecap.backstage.hour")}
                value={hourLabel(hour, locale)}
                body={t(
                  clockIsElsewhere()
                    ? "yearRecap.backstage.hourBodyZone"
                    : "yearRecap.backstage.hourBody",
                )}
              />
            )}
            {days && (
              <Field
                wide={alone}
                label={t("yearRecap.backstage.days")}
                value={n(days.count)}
                body={
                  days.since
                    ? t("yearRecap.backstage.daysSince", {
                        count: days.count,
                        date: dayAndMonth(days.since, locale),
                      })
                    : t("yearRecap.backstage.daysYear", { count: days.count })
                }
              />
            )}
            {reaction && (
              <Field
                wide
                label={t("yearRecap.backstage.reaction")}
                mark={reactionMark(reaction.emoji)}
                value={n(reaction.count)}
                body={t("yearRecap.backstage.reactionBody")}
              />
            )}
          </dl>
        </div>
      </div>
      <div className="yr-gap" />
    </>
  );
}

function GenreSlide({ recap, me, onReplay, onShare }: SlideProps) {
  const { t, locale, n, span } = useNumbers();
  const { genre, because } = recap.genre;
  const { calls, year } = recap;
  const name = t(`yearRecap.cover.${genre}`);
  let reason: string | null = null;
  if (because) {
    reason = t(`yearRecap.because.${because.reason}` as MessageKey, {
      count: because.value,
      n: n(because.value),
    });
    if (because.reason.endsWith("-messages-percent") && clockIsElsewhere()) {
      reason = t("yearRecap.genre.zone", { reason });
    }
  }
  return (
    <>
      <Eyebrow>{t("yearRecap.name.genre")}</Eyebrow>
      <div className="yr-cover">
        <GenreArt genre={genre} />
        <Stripes className="yr-cover-stripes" />
        <div className="yr-cover-label">
          <h2 style={size(fitText(name, 64, 270, 38))}>{name}</h2>
          <p>{t(`yearRecap.tagline.${genre}`)}</p>
          <div>
            <span data-handle="">{me.handle ? `@${me.handle}` : me.displayName}</span>
            <span>
              {!calls
                ? year
                : calls.since
                  ? t("yearRecap.cover.footSince", {
                      span: span(calls.seconds),
                      month: dayParts(calls.since, locale).month,
                    })
                  : t("yearRecap.cover.foot", { span: span(calls.seconds), year })}
            </span>
          </div>
        </div>
      </div>
      {reason && <p className="yr-body yr-reason">{reason}</p>}
      <div className="yr-gap" />
      <div className="yr-actions">
        <button type="button" className="yr-button yr-button-main" onClick={onShare}>
          <Share aria-hidden="true" />
          {t("yearRecap.share.action")}
        </button>
        <button
          type="button"
          className="yr-button yr-replay"
          aria-label={t("yearRecap.genre.replay")}
          onClick={onReplay}
        >
          <Rewind aria-hidden="true" fill="currentColor" />
          <span>{t("yearRecap.genre.replay")}</span>
        </button>
      </div>
    </>
  );
}

export const SLIDES: Record<SlideId, (props: SlideProps) => ReactNode> = {
  opening: OpeningSlide,
  debut: DebutSlide,
  runtime: RuntimeSlide,
  cast: CastSlide,
  shelf: ShelfSlide,
  soundtrack: SoundtrackSlide,
  backstage: BackstageSlide,
  genre: GenreSlide,
};

/** Not enough of a year to tell: one warm screen, and never a list of zeros. */
export function ShortTape({
  recap,
  me,
  onInvite,
}: {
  recap: YearRecap;
  me: RecapViewer;
  onInvite: (() => void) | null;
}) {
  const { t, locale } = useTranslation();
  const { joinedOn, firstMessage } = recap.opening;
  const next = recap.year + 1;
  const date = joinedOn && dayAndMonth(joinedOn, locale);
  return (
    <>
      <div className={firstMessage ? "yr-hero yr-hero-short yr-hero-small" : "yr-hero yr-hero-short"}>
        <Breu mood="curious" className="yr-hero-breu" />
        <div className="yr-hero-tape">
          <Tape name={me.displayName} year={recap.year} wound={0.9} />
        </div>
      </div>
      <div className="yr-gap" />
      <h2 className="yr-title" style={size(46)}>
        {t("yearRecap.short.title")}
      </h2>
      {firstMessage ? (
        <>
          <p className="yr-body">
            {date
              ? t("yearRecap.short.joinedFirst", { date })
              : t("yearRecap.short.first", { year: recap.year })}
          </p>
          <FirstMessage message={firstMessage} me={me} shown={joinedOn} />
          <p className="yr-body yr-soft yr-short-next">{t("yearRecap.short.body", { next })}</p>
        </>
      ) : (
        <p className="yr-body yr-soft">
          {date ? t("yearRecap.short.joined", { date, next }) : t("yearRecap.short.body", { next })}
        </p>
      )}
      {onInvite && (
        <button type="button" className="yr-button yr-button-main" onClick={onInvite}>
          {t("yearRecap.short.invite")}
        </button>
      )}
    </>
  );
}

/** Loading, nothing to open, or it did not load: the same blank tape says all three. */
export function BlankTape({
  title,
  body,
  loading = false,
  action,
}: {
  title: string;
  body?: string;
  loading?: boolean;
  action?: { label: string; run: () => void };
}) {
  const { year } = yearRecapSeason();
  return (
    <>
      <div className="yr-hero yr-hero-short">
        {!loading && <Breu mood="curious" className="yr-hero-breu" />}
        <div className="yr-hero-tape">
          <Tape name="" year={year} wound={0.5} fast={loading} />
        </div>
      </div>
      <div className="yr-gap" />
      <h2 className="yr-title" style={size(loading ? 33 : 39)} role={loading ? "status" : undefined}>
        {title}
      </h2>
      {body && <p className="yr-body yr-soft">{body}</p>}
      {action && (
        <button type="button" className="yr-button yr-button-main" onClick={action.run}>
          {action.label}
        </button>
      )}
    </>
  );
}
