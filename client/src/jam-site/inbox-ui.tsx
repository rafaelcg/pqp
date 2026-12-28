import { jt } from "@/lib/i18n/jam-site";
import { detectLocale } from "@/lib/locale";
import { appHref } from "./session";
import { useInbox } from "./inbox-context";
import type { InboxLine } from "./inbox";
import { XIcon } from "./icons";
import { Link, useJamRoute } from "./router";
import { jamPath, type JamMount } from "./route";
import { button, buttonClass } from "./ui";
import { cn, instrumentName, listOf } from "./util";

/**
 * What the site draws from the inbox (`inbox-context.tsx`): the line at the top of the home, and the
 * paths it points at. `docs/JAM_SITE.md`, "Your Jam on the site".
 *
 * The line is plain: who sent what to which song, and one word to go and hear it. A part waiting on the
 * person's own song goes to the app's Jam view (`/app?jam=<id>`: the accept card with "Ouvir com a
 * banda", Aceitar and Desfazer lives there, drawn with none of the chat app around it for somebody who
 * came to jam, `lib/jam-mode.ts`). An answer to a part they sent goes to the song on this site.
 */

/** "Tuas músicas" on the site: the home with `?mine=1`, on whichever mount the visitor is on. */
export function minePath(mount: JamMount): string {
  return `${jamPath(mount, { kind: "home" })}?mine=1`;
}

/** Where the app opens a song for its starter, with the accept card on top (`lib/jam-intent.ts`: `/app?jam=<id>`). */
export function respondHref(songId: string): string {
  return appHref(`/app?jam=${encodeURIComponent(songId)}`);
}

export function lineText(line: InboxLine): string {
  const locale = detectLocale();
  if (line.kind === "waiting") {
    const { group, total, songs } = line;
    if (songs > 1) {
      return jt("inbox.line.partsAll", { count: total });
    }
    if (group.count > 1) {
      return jt("inbox.line.parts", { count: group.count, title: group.title });
    }
    const instrument = instrumentName(group.instruments[0] ?? "other");
    return group.from
      ? jt("inbox.line.part", { name: group.from, instrument, title: group.title })
      : jt("inbox.line.partAnon", { instrument, title: group.title });
  }
  const { answer } = line;
  if (!answer.live) {
    return jt("inbox.line.gone", { title: answer.title });
  }
  const instrument = listOf(answer.instruments.map(instrumentName), locale) || instrumentName("other");
  if (answer.kind === "refused") {
    return jt("inbox.line.refused", { instrument, title: answer.title });
  }
  return answer.by
    ? jt("inbox.line.accepted", { name: answer.by, instrument, title: answer.title })
    : jt("inbox.line.acceptedAnon", { instrument, title: answer.title });
}

/** The line at the top of the home, or nothing. */
export function InboxLineCard() {
  const { line, dismissLine } = useInbox();
  const { mount } = useJamRoute();
  if (!line) {
    return null;
  }
  const text = lineText(line);
  const cta =
    line.kind === "waiting" && line.songs === 1 ? (
      <a href={respondHref(line.group.songId)} className={button("primary", "md")} data-jam-inbox-cta="">
        {jt("inbox.line.listen")}
      </a>
    ) : line.kind === "waiting" ? (
      <Link href={minePath(mount)} className={button("primary", "md")} data-jam-inbox-cta="">
        {jt("inbox.line.see")}
      </Link>
    ) : !line.answer.live ? null : (
      <Link
        href={jamPath(mount, { kind: "song", songId: line.answer.songId })}
        onClick={() => dismissLine(line)}
        className={button("primary", "md")}
        data-jam-inbox-cta=""
      >
        {line.answer.kind === "refused" ? jt("inbox.line.see") : jt("inbox.line.listen")}
      </Link>
    );
  return (
    <div
      role="status"
      data-jam-inbox-line={line.kind}
      className="mt-4 flex flex-col gap-3 rounded-[var(--radius-card)] border border-border bg-surface-1 py-3 pl-4 pr-3 sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span aria-hidden="true" className="mt-[7px] h-2.5 w-2.5 shrink-0 rounded-full bg-accent" />
        <p className="min-w-0 flex-1 text-[15px] font-semibold leading-snug [text-wrap:pretty]" data-jam-inbox-text="">
          {text}
        </p>
      </div>
      <div className="flex items-center gap-1 max-sm:pl-[22px]">
        {cta}
        <button
          type="button"
          onClick={() => dismissLine(line)}
          aria-label={jt("inbox.line.close")}
          data-jam-inbox-close=""
          className={cn(buttonClass.base, buttonClass.icon)}
        >
          <XIcon className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </div>
  );
}

/**
 * On a song page: for the song's starter, parts waiting on it with the way to answer them (the app's Jam
 * view, where the accept card is); for somebody who sent a part to it, where that part stands. Nothing
 * for anybody else, and nothing while the inbox is off.
 */
export function SongInboxNotice({ songId }: { songId: string }) {
  const { status, data } = useInbox();
  if (status !== "ready") {
    return null;
  }
  const waiting = data.waiting.find((group) => group.songId === songId);
  const sent = data.sent.filter((part) => part.songId === songId).slice(0, 2);
  if (!waiting && sent.length === 0) {
    return null;
  }
  return (
    <div className="mt-4 flex flex-col gap-2" data-jam-song-inbox="">
      {waiting && (
        <div
          role="status"
          data-jam-song-waiting={waiting.count}
          className="flex flex-col gap-3 rounded-[var(--radius-card)] border border-border bg-surface-1 py-3 pl-4 pr-3 sm:flex-row sm:items-center"
        >
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <span aria-hidden="true" className="mt-[7px] h-2.5 w-2.5 shrink-0 rounded-full bg-accent" />
            <p className="min-w-0 flex-1 text-[15px] font-semibold leading-snug">{jt("song.waiting", { count: waiting.count })}</p>
          </div>
          <a href={respondHref(songId)} className={button("primary", "md", "max-sm:w-full")} data-jam-respond={songId}>
            {jt("song.waiting.cta")}
          </a>
        </div>
      )}
      {sent.map((part) => (
        <p
          key={part.trackId}
          data-jam-song-sent={part.state}
          className="rounded-[var(--radius-card)] border border-border bg-surface-1 px-4 py-3 text-[15px] font-semibold leading-snug"
        >
          {part.state === "in"
            ? jt("song.sent.in", { instrument: instrumentName(part.instrument) })
            : part.state === "refused"
              ? jt("song.sent.refused", { instrument: instrumentName(part.instrument) })
              : part.startedBy
                ? jt("song.sent.waiting", { instrument: instrumentName(part.instrument), name: part.startedBy.split(/\s+/u)[0] ?? part.startedBy })
                : jt("song.sent.waitingAnon", { instrument: instrumentName(part.instrument) })}
        </p>
      ))}
    </div>
  );
}
