import { PANE_HEADER_NAV_REDESIGN, PANE_HEADER_REDESIGN } from "@/components/ui/pane-header";
import { OpenNavBadge, OpenNavGlyph, useOpenNavLabel } from "./phone-menu";
import { List as ListBold } from "@phosphor-icons/react";
import { Icon } from "@/components/ui/icon";
import { useEffect, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Menu, Sparkles, X } from "lucide-react";
import { JamGlyph } from "@/components/jam/jam-art";
import { Button } from "@/components/ui/button";
import { blogMediaMarkdown } from "@/components/blog/blog-markdown";
import { formatPostDate, formatPostShortDate } from "@/lib/blog/format";
import { loadPostBody } from "@/lib/blog/bodies";
import {
  POSTS,
  blogReadLocaleFor,
  postLocale,
  postSummary,
  postTitle,
  type BlogPost,
  type BlogReadLocale,
} from "@/lib/blog/posts";
import { escapeOwnedByOverlay } from "@/lib/escape-unless-overlay";
import { parsePublicJamPath } from "@/lib/jam-public-links";
import { useTranslation } from "@/lib/i18n";
import { listenToPublicJam, recordOnPublicJam, startPublicJam } from "@/lib/jam-public-nav";
import {
  canRecordOnFeatured,
  openPublicJamsDoor,
  useJamPublicMe,
  useJamPublicTop,
} from "@/lib/jam-public-store";
import { cn } from "@/lib/utils";
import { PANE_MAIN_REDESIGN, PANE_SIDE_REDESIGN } from "@/components/ui/pane";

const MARKDOWN_PLUGINS = [remarkGfm];

const MARKDOWN_COMPONENTS: Components = {
  ...blogMediaMarkdown,
  a: ({ href, children, ...rest }) => {
    if (!href) {
      return <a {...rest}>{children}</a>;
    }
    return (
      <a href={href} target="_blank" rel="noreferrer" {...rest}>
        {children}
      </a>
    );
  },
};

interface WhatsNewViewProps {
  mobileOpen: boolean;
  onMobileClose: () => void;
  onMobileOpen: () => void;
  onClose: () => void;
  footer: ReactNode;
}

/**
 * In-app release notes. A reader, not a channel.
 *
 * The notes are the same files as `/blog`. A weekly catch-up, not a per-PR
 * file. There is no composer and no "pqp team" cargo. The rail sparkle
 * opens this; a hall, Home, or Escape puts the app back.
 */
export function WhatsNewView({
  mobileOpen,
  onMobileClose,
  onMobileOpen,
  onClose,
  footer,
}: WhatsNewViewProps) {
  const { t, locale } = useTranslation();
  const navLabel = useOpenNavLabel(t("chrome.openNav"));
  const readLocale = blogReadLocaleFor(locale);
  const jamPublic = useJamPublicMe();
  const jamTop = useJamPublicTop(jamPublic.enabled);
  const jamFeatured = jamTop.status === "ready" ? jamTop.song : null;
  // Only an answer of "no song" is an empty catalogue; a failed lookup says nothing about it.
  const jamEmpty = jamTop.status === "ready" && jamTop.song === null;
  const [selectedSlug, setSelectedSlug] = useState(
    () => POSTS[0]?.slug ?? "",
  );
  const selected = POSTS.find((post) => post.slug === selectedSlug) ?? POSTS[0];

  // Escape closes Novidades, except while a public jam is open over it (the "A Jam
  // abriu" row opens one): that song is on top and owns the key. Taking it here would
  // mark the event handled and the song would not close (user test round 2, m8).
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        escapeOwnedByOverlay(event) ||
        parsePublicJamPath(window.location.pathname)
      ) {
        return;
      }
      event.preventDefault();
      onClose();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  function selectPost(slug: string) {
    setSelectedSlug(slug);
    onMobileClose();
  }

  return (
    <>
      <aside
        data-whats-new-list=""
        className={cn(
          "fixed inset-y-0 left-[72px] z-30 flex w-[min(100%-72px,20rem)] flex-col border-r border-ink-4/50 bg-channel transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] md:static md:z-auto md:w-80 md:translate-x-0",
          PANE_SIDE_REDESIGN,
          mobileOpen
            ? "translate-x-0"
            : "-translate-x-[calc(100%+72px)] md:translate-x-0",
        )}
      >
        <div className="flex items-start justify-between gap-3 px-5 pb-4 pt-5">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-signal text-ink">
                <Sparkles className="h-4 w-4" aria-hidden />
              </span>
              <h1 className="truncate font-display text-lg font-bold tracking-tight">
                {t("whatsNew.feed.title")}
              </h1>
            </div>
            <p className="mt-2 text-pretty text-xs leading-relaxed text-paper-muted">
              {t("whatsNew.feed.lede")}
            </p>
          </div>
          <button
            type="button"
            className="rounded-md p-1.5 text-paper-muted hover:bg-ink-3 hover:text-paper md:hidden"
            aria-label={t("chrome.closeChannelList")}
            onClick={onMobileClose}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {jamPublic.enabled && (
          <section
            aria-label={t("whatsNew.jam.title")}
            data-whats-new-jam=""
            className="mx-3 mb-3 flex flex-col gap-2.5 rounded-xl border border-ink-4/60 bg-ink-2 px-3 py-2.5"
          >
            <div className="flex items-center gap-3">
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-ink-3 text-signal">
                <JamGlyph className="h-5 w-5" />
              </span>
              <p className="min-w-0 flex-1">
                <span className="block text-sm font-semibold text-paper">
                  {t("whatsNew.jam.title")}
                </span>
                <span className="block text-xs leading-snug text-paper-muted">
                  {t("whatsNew.jam.body")}
                </span>
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {!jamEmpty && (
                <Button
                  size="sm"
                  variant="secondary"
                  data-whats-new-jam-listen=""
                  onClick={() =>
                    jamFeatured
                      ? listenToPublicJam(jamFeatured.id)
                      : void openPublicJamsDoor()
                  }
                >
                  {t("whatsNew.jam.listen")}
                </Button>
              )}
              {jamFeatured && canRecordOnFeatured(jamFeatured, jamPublic) && (
                <Button
                  size="sm"
                  variant="secondary"
                  data-whats-new-jam-record=""
                  onClick={() => recordOnPublicJam(jamFeatured.id)}
                >
                  {t("whatsNew.jam.record")}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                data-whats-new-jam-start=""
                onClick={startPublicJam}
              >
                {t("whatsNew.jam.start")}
              </Button>
            </div>
          </section>
        )}

        <nav
          className="min-h-0 flex-1 overflow-y-auto px-3 pb-4"
          aria-label={t("whatsNew.feed.title")}
        >
          {POSTS.length === 0 ? (
            <p className="px-2 py-6 text-sm text-paper-muted">
              {t("whatsNew.feed.empty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {POSTS.map((post) => {
                const active = post.slug === selected?.slug;
                return (
                  <li key={post.slug}>
                    <button
                      type="button"
                      onClick={() => selectPost(post.slug)}
                      aria-current={active ? "page" : undefined}
                      className={cn(
                        "w-full rounded-xl px-3 py-2.5 text-left transition-colors",
                        active
                          ? "bg-ink-3 text-paper"
                          : "text-paper-muted hover:bg-ink-3/70 hover:text-paper",
                      )}
                    >
                      <time
                        dateTime={post.date}
                        className="block text-[11px] font-medium uppercase tracking-[0.14em] text-paper-muted/80"
                      >
                        {formatPostShortDate(post.date, postLocale(post, readLocale))}
                      </time>
                      <span
                        className={cn(
                          "mt-1 block text-sm leading-snug",
                          active ? "font-semibold text-paper" : "font-medium",
                        )}
                      >
                        {postTitle(post, readLocale)}
                      </span>
                      <span className="mt-1 line-clamp-2 text-xs leading-relaxed text-paper-muted">
                        {postSummary(post, readLocale)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </nav>

        {footer}
      </aside>

      <section
        className={cn("relative flex min-w-0 flex-1 flex-col bg-ink", PANE_MAIN_REDESIGN)}
        aria-labelledby="whats-new-article-title"
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-72 bg-[radial-gradient(90%_80%_at_50%_-10%,var(--glow-accent)_0%,transparent_70%)]"
        />
        <header className={cn("relative z-10 flex h-14 shrink-0 items-center border-b border-ink-4/40 px-3 md:hidden", PANE_HEADER_REDESIGN, "redesign:px-2 redesign:md:hidden")}>
          <button
            type="button"
            className={cn("relative rounded-md p-1.5 hover:bg-ink-3", PANE_HEADER_NAV_REDESIGN)}
            aria-label={navLabel}
            onClick={onMobileOpen}
          >
            <OpenNavGlyph>
              <Menu className="h-5 w-5 redesign:hidden" />
              <Icon icon={ListBold} kind="symbol" size="sm" className="hidden redesign:block" />
            </OpenNavGlyph>
            <OpenNavBadge />
          </button>
        </header>
        {selected ? (
          <WhatsNewArticle
            key={selected.slug}
            post={selected}
            locale={readLocale}
          />
        ) : (
          <p className="relative z-10 px-8 py-16 text-sm text-paper-muted">
            {t("whatsNew.feed.empty")}
          </p>
        )}
      </section>
    </>
  );
}

function WhatsNewArticle({
  post,
  locale,
}: {
  post: BlogPost;
  locale: BlogReadLocale;
}) {
  const { t } = useTranslation();
  const [body, setBody] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    setBody(null);
    void loadPostBody(post.slug, locale).then((text) => {
      if (live) {
        setBody(text);
      }
    });
    return () => {
      live = false;
    };
  }, [post.slug, locale]);

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [post.slug]);

  return (
    <div ref={scroller} className="relative z-10 min-h-0 flex-1 overflow-y-auto">
      <article className="mx-auto w-full max-w-[42rem] px-5 pb-24 pt-8 sm:px-8 sm:pt-14">
        <time
          dateTime={post.date}
          className="text-xs font-medium uppercase tracking-[0.16em] text-paper-muted/70"
        >
          {formatPostDate(post.date, postLocale(post, locale))}
        </time>
        <h2
          id="whats-new-article-title"
          className="mt-4 text-balance font-display text-3xl font-bold leading-[1.12] tracking-tight sm:text-4xl"
        >
          {postTitle(post, locale)}
        </h2>
        <p className="mt-4 text-pretty text-lg leading-relaxed text-paper-muted">
          {postSummary(post, locale)}
        </p>

        <div className="blog-prose mt-10">
          {body === null ? (
            <div className="flex flex-col gap-3" aria-hidden>
              <div className="h-4 w-full rounded bg-paper/10" />
              <div className="h-4 w-11/12 rounded bg-paper/10" />
              <div className="h-4 w-4/6 rounded bg-paper/10" />
            </div>
          ) : (
            <ReactMarkdown
              remarkPlugins={MARKDOWN_PLUGINS}
              components={MARKDOWN_COMPONENTS}
            >
              {body}
            </ReactMarkdown>
          )}
        </div>

        <p className="mt-16 border-t border-ink-4/50 pt-6 text-sm leading-relaxed text-paper-muted">
          {t("whatsNew.feed.origin")}{" "}
          <a
            href={`/blog/${post.slug}`}
            target="_blank"
            rel="noreferrer"
            className="text-signal underline-offset-2 hover:underline"
          >
            {t("whatsNew.feed.onSite")}
          </a>
        </p>
      </article>
    </div>
  );
}
