import type { JamSiteSong, JamSiteWaiting, JamPublicMyPart } from "@pqp/shared";
import { useEffect, useState, type ReactNode } from "react";
import { jt } from "@/lib/i18n/jam-site";
import { JamGeneratedCover } from "@/lib/jam-generated-cover";
import { jamAttribution } from "./attribution";
import { useAsk } from "./auth-sheet";
import { useHead } from "./head";
import { jamIntentHref } from "@/lib/jam-intent";
import { detectLocale } from "@/lib/locale";
import { useInbox } from "./inbox-context";
import { respondHref } from "./inbox-ui";
import { withLanguage } from "./language";
import { Link, mainOrigin, useJamRoute } from "./router";
import { jamPath } from "./route";
import { CONTAINER } from "./shell";
import { button, focusRing, Skeleton } from "./ui";
import { ago, cn, compactCount, instrumentName, listOf } from "./util";

/**
 * "Tuas músicas", drawn by the site (`jam_site_inbox`, `docs/JAM_SITE.md` "Your Jam on the site"): what is
 * waiting for the person's answer, the songs they started, and the parts they sent with where each one
 * stands, in the site's own look and in plain words. It is the home with `?mine=1` (no new address for the
 * edge to know), noindex, and nothing in it is a chat app: a part waiting on the person's song goes to the
 * app's Jam view, where the accept card is, and everything else stays here.
 */

function Thumb({ songId, coverUrl, className }: { songId: string; coverUrl: string | null; className?: string }) {
  const [broken, setBroken] = useState(false);
  if (!coverUrl || broken) {
    return (
      <span aria-hidden="true" className={cn("relative block shrink-0 overflow-hidden rounded-[var(--radius-card)] bg-surface-2", className)}>
        <JamGeneratedCover songId={songId} />
      </span>
    );
  }
  return (
    <img
      src={coverUrl}
      alt=""
      loading="lazy"
      decoding="async"
      onError={() => setBroken(true)}
      className={cn("shrink-0 rounded-[var(--radius-card)] bg-surface-2 object-cover", className)}
    />
  );
}

function Section({ title, count, children, id }: { title: string; count?: number; children: ReactNode; id: string }) {
  return (
    <section aria-labelledby={`jam-mine-${id}`} className="mt-10 first:mt-6" data-jam-mine-section={id}>
      <h2 id={`jam-mine-${id}`} className="flex items-baseline gap-2 text-sm font-bold uppercase tracking-wide text-text-secondary">
        {title}
        {count !== undefined && <span className="text-text-tertiary">{count}</span>}
      </h2>
      <ul className="mt-3 divide-y divide-border overflow-hidden rounded-[var(--radius-panel)] border border-border bg-surface-1">{children}</ul>
    </section>
  );
}

function Row({ lead, children, action }: { lead: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <li className="flex flex-col gap-3 p-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        {lead}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
      {action}
    </li>
  );
}

function WaitingRow({ group, coverUrl }: { group: JamSiteWaiting; coverUrl: string | null }) {
  const detail =
    group.count > 1
      ? jt("mine.waiting.more", { count: group.count })
      : group.from
        ? jt("mine.waiting.item", { name: group.from, instrument: instrumentName(group.instruments[0] ?? "other") })
        : jt("mine.waiting.itemAnon", { instrument: instrumentName(group.instruments[0] ?? "other") });
  return (
    <Row
      lead={<Thumb songId={group.songId} coverUrl={coverUrl} className="h-12 w-12" />}
      action={
        <a href={respondHref(group.songId)} className={button("primary", "md", "max-sm:w-full")} data-jam-respond={group.songId}>
          {jt("mine.waiting.cta")}
        </a>
      }
    >
      <p className="truncate font-bold">{group.title}</p>
      <p className="truncate text-[13px] text-text-secondary">{detail}</p>
    </Row>
  );
}

function SongRow({ song }: { song: JamSiteSong }) {
  const { mount } = useJamRoute();
  const locale = detectLocale();
  const live = song.status === "live";
  const body = (
    <>
      <Thumb songId={song.songId} coverUrl={song.coverUrl} className="h-12 w-12" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-bold">{song.title}</p>
        <p className="truncate text-[13px] text-text-secondary">
          {live
            ? `${jt("mine.songs.parts", { count: song.parts })} · ${jt("card.plays", { count: song.plays, countLabel: compactCount(song.plays, locale) })}`
            : jt("mine.songs.review")}
        </p>
      </div>
    </>
  );
  return (
    <li>
      {live ? (
        <Link
          href={jamPath(mount, { kind: "song", songId: song.songId })}
          data-jam-mine-song={song.songId}
          className={cn("flex items-center gap-3 p-3 hover:bg-surface-2", focusRing)}
        >
          {body}
        </Link>
      ) : (
        <div className="flex items-center gap-3 p-3" data-jam-mine-song={song.songId}>
          {body}
        </div>
      )}
    </li>
  );
}

function PartRow({ part }: { part: JamPublicMyPart }) {
  const { mount } = useJamRoute();
  const locale = detectLocale();
  const state =
    part.state === "in"
      ? jt("mine.sent.in")
      : part.state === "refused"
        ? jt("mine.sent.refused")
        : part.startedBy
          ? jt("mine.sent.waiting", { name: part.startedBy.split(/\s+/u)[0] ?? part.startedBy })
          : jt("mine.sent.waitingAnon");
  return (
    <li>
      <Link
        href={jamPath(mount, { kind: "song", songId: part.songId })}
        data-jam-mine-part={part.state}
        className={cn("flex items-center gap-3 p-3 hover:bg-surface-2", focusRing)}
      >
        <Thumb songId={part.songId} coverUrl={null} className="h-12 w-12" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-bold">{part.title}</p>
          <p className="truncate text-[13px] text-text-secondary">
            {listOf([instrumentName(part.instrument)], locale)} · {ago(part.sentAt, locale)}
          </p>
        </div>
        <span
          className={cn(
            "shrink-0 rounded-full px-3 py-1 text-[13px] font-bold",
            part.state === "in" ? "bg-accent-soft text-on-accent-soft" : "bg-surface-2 text-text-secondary",
          )}
          data-jam-part-state={part.state}
        >
          {state}
        </span>
      </Link>
    </li>
  );
}

export function MinePage() {
  const inbox = useInbox();
  const ask = useAsk();
  const { mount } = useJamRoute();
  useHead({ title: jt("mine.title"), noindex: true });

  // Looking at the list is what "seen" means for an answer; the badge on the way in has done its job.
  const { status, markAnswersSeen } = inbox;
  const { data } = inbox;
  useEffect(() => {
    if (status === "ready") {
      markAnswersSeen();
    }
  }, [status, data, markAnswersSeen]);

  const signIn = withLanguage(jamIntentHref({ kind: "mine" }, mainOrigin(), jamAttribution()));
  if (status === "off") {
    return (
      <div className={cn(CONTAINER, "py-20 text-center")} data-jam-mine="off">
        <h1 className="text-2xl font-extrabold">{jt("mine.off.title")}</h1>
        <p className="mx-auto mt-2 max-w-md text-[15px] text-text-secondary">{jt("mine.off.body")}</p>
        <div className="mt-6 flex justify-center">
          <a href={signIn} className={button("primary", "md")} data-jam-signin="">
            {jt("nav.signIn")}
          </a>
        </div>
      </div>
    );
  }
  if (status === "error") {
    return (
      <div className={cn(CONTAINER, "py-20 text-center")} role="alert" data-jam-mine="error">
        <h1 className="text-2xl font-extrabold">{jt("mine.error")}</h1>
        <button type="button" onClick={inbox.retry} className={button("secondary", "md", "mt-6")}>
          {jt("retry")}
        </button>
      </div>
    );
  }
  const empty = data.waiting.length === 0 && data.songs.length === 0 && data.sent.length === 0;
  return (
    <div className={cn(CONTAINER, "max-w-3xl pb-8 pt-6 lg:pt-8")} data-jam-mine={status}>
      <h1 className="text-balance font-display text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl">{jt("mine.title")}</h1>
      {status === "loading" ? (
        <div className="mt-8 space-y-3" aria-hidden="true" data-jam-mine-skeleton="">
          <Skeleton className="h-20 w-full rounded-[var(--radius-panel)]" />
          <Skeleton className="h-20 w-full rounded-[var(--radius-panel)]" />
        </div>
      ) : empty ? (
        <div className="mt-8 rounded-[var(--radius-panel)] border border-border bg-surface-1 px-6 py-12 text-center" data-jam-mine-empty="">
          <p className="text-lg font-bold">{jt("mine.empty.title")}</p>
          <p className="mx-auto mt-1 max-w-sm text-[15px] text-text-secondary">{jt("mine.empty.body")}</p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button type="button" onClick={() => ask({ kind: "start" })} className={button("primary", "md")}>
              {jt("nav.start")}
            </button>
            <Link href={jamPath(mount, { kind: "home" })} className={button("secondary", "md")}>
              {jt("nav.explore")}
            </Link>
          </div>
        </div>
      ) : (
        <>
          {data.waiting.length > 0 && (
            <Section id="waiting" title={jt("mine.waiting.title")} count={data.waiting.reduce((sum, group) => sum + group.count, 0)}>
              {data.waiting.map((group) => (
                <WaitingRow key={group.songId} group={group} coverUrl={data.songs.find((song) => song.songId === group.songId)?.coverUrl ?? null} />
              ))}
            </Section>
          )}
          {data.songs.length > 0 && (
            <Section id="songs" title={jt("mine.songs.title")}>
              {data.songs.map((song) => (
                <SongRow key={song.songId} song={song} />
              ))}
            </Section>
          )}
          {data.sent.length > 0 && (
            <Section id="sent" title={jt("mine.sent.title")}>
              {data.sent.map((part) => (
                <PartRow key={part.trackId} part={part} />
              ))}
            </Section>
          )}
        </>
      )}
    </div>
  );
}
