import {
  COMMUNITY_PAGE_SIZE,
  type CommunitySummary,
} from "@pqp/shared";
import { Compass, Music2, Plus, Search, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ApiError, fetchCommunities, joinCommunity } from "@/lib/api";
import { useTranslation } from "@/lib/i18n";
import { jamSiteHomeUrl } from "@/lib/jam-public-links";
import { JamInboxDialog } from "@/components/jam/jam-public-waiting";
import { openMyJams, openPublicJamById } from "@/lib/jam-public-nav";
import { canRecordOnFeatured, useJamPublicMe, useJamPublicTop, useJamPublicWaiting } from "@/lib/jam-public-store";
import { cn } from "@/lib/utils";
import { CommunityCard, CommunityCardSkeleton } from "./community-card";
import {
  applyJoin,
  categoryChips,
  defaultLanguageFilter,
  emptyStateKeys,
  languageSegments,
  mergePages,
  type CategoryFilter,
  type LanguageFilter,
} from "./communities-model";
import { Compass as CompassGlyph, MagnifyingGlass, Plus as PlusGlyph, Sparkle as SparkleGlyph, X as XGlyph } from "@phosphor-icons/react";
import { Icon, IconSwap } from "@/components/ui/icon";
import { useRedesign } from "@/lib/redesign";
import { EmptyState } from "@/components/ui/empty-state";

/** Long enough that typing a word does not fire five requests. */
const SEARCH_DEBOUNCE_MS = 250;

/** Enough to fill three columns twice over without pretending to be the page. */
const SKELETON_COUNT = 6;

interface CommunitiesViewProps {
  /** Leaves the directory and puts the app back where it was. */
  onClose: () => void;
  /**
   * Joined (or opened) a community — the app switches to that server and
   * shows the arrival banner if this is the first time on this device.
   */
  onEnterCommunity: (serverId: string, joinedNow: boolean) => void | Promise<void>;
  /** The other way out: make one instead of finding one. */
  onCreateCommunity: () => void;
  /** Opens the shared report dialog with a `server` target. */
  onReport: (community: CommunitySummary) => void;
  /**
   * The quiet door to public jams below the create strip: hear the featured
   * song, record a part on it when it takes one, and start a jam of one's own
   * (the caller closes the directory first). Absent, no door. Drawn only while
   * `jam_public` is on for the account.
   */
  onListenJam?: (songId: string) => void;
  onRecordJam?: (songId: string) => void;
  onStartJam?: () => void;
}

/**
 * The Communities directory — the whole screen, not a pane.
 *
 * WHY IT TOOK THE VIEWPORT. It used to be the second of two home views, reached
 * from a row under Friends in the conversation sidebar: a directory of every
 * public room on the instance, addressed like a folder of DMs, three quarters
 * of the way down the least-looked-at column in the app. Communities are the
 * concept this product is built around, and a concept does not live in a row.
 * It now opens from a compass at the foot of the server rail — the same place
 * Discord puts discovery, and the one piece of chrome that is on screen no
 * matter what you were doing — and it covers everything, because browsing is a
 * different mode from talking and pretending otherwise costs the grid the width
 * it needs to show more than one card at a time.
 *
 * WHAT THIS IS NOT. It is not a feed, it has no ranking model, and it has no
 * engagement machinery — deliberately, and the reasoning is in
 * `docs/research/communities-orkut.html` §02 and §04. Google's own shutdown
 * archive preserved 51 million Orkut communities and 120 million topics: about
 * 2.35 topics per community across the platform's entire ten-year life, which
 * means the median community never hosted a conversation at all. Joining WAS
 * the product. So this surface optimises for the moment of the click — a name,
 * one line, a member count, a button — and spends nothing on making people talk
 * once they are in.
 *
 * NOTHING HERE RENDERS UNLESS THE SERVER SAYS SO. The parent only mounts this
 * when `/api/communities/config` answered `enabled`, so a deployment with the
 * flag off never reaches this file.
 */
export function CommunitiesView({
  onClose,
  onEnterCommunity,
  onCreateCommunity,
  onReport,
  onListenJam,
  onRecordJam,
  onStartJam,
}: CommunitiesViewProps) {
  const { t, locale } = useTranslation();
  const redesign = useRedesign();
  const [category, setCategory] = useState<CategoryFilter>(null);
  // Initialised from the app's locale ONCE rather than derived per render: this
  // is a starting point the reader is meant to override, and a value recomputed
  // from `locale` would snap their choice back the next time anything above
  // this re-rendered.
  const [language, setLanguage] = useState<LanguageFilter>(() =>
    defaultLanguageFilter(locale),
  );
  const [rawQuery, setRawQuery] = useState("");
  const [query, setQuery] = useState("");
  const [communities, setCommunities] = useState<CommunitySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [joinError, setJoinError] = useState<string | null>(null);
  /** Bumped by "try again" so the load effect re-runs on an unchanged filter. */
  const [reloadKey, setReloadKey] = useState(0);
  const shell = useRef<HTMLDivElement>(null);

  // Escape closes it, like every other thing in this app that covers the
  // screen. Bound to the document rather than to the container because the
  // container is a scroll region people click into, and a keydown handler that
  // only fires while a particular node holds focus is a shortcut that works
  // until the first click.
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  // Land at the top of the directory rather than wherever focus happened to be
  // behind it — the container is focusable only for this, and gives up the tab
  // stop the moment focus leaves.
  useEffect(() => {
    shell.current?.focus({ preventScroll: true });
  }, []);

  // Debounce the box rather than the request: firing per keystroke and
  // cancelling is still one round trip per character on the server's side, and
  // the directory is a LIKE scan.
  useEffect(() => {
    const timer = window.setTimeout(
      () => setQuery(rawQuery.trim()),
      SEARCH_DEBOUNCE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [rawQuery]);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetchCommunities(
      { category, language, query: query || null, limit: COMMUNITY_PAGE_SIZE },
      controller.signal,
    )
      .then((page) => {
        setCommunities(page.communities);
        setHasMore(page.hasMore);
      })
      .catch((err: unknown) => {
        // An abort is this effect superseding itself, not a failure anybody
        // should be told about.
        if (controller.signal.aborted) {
          return;
        }
        setError(err instanceof ApiError ? err.message : t("communities.failed"));
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [category, language, query, reloadKey, t]);

  const loadMore = useCallback(async () => {
    setLoadingMore(true);
    try {
      const page = await fetchCommunities({
        category,
        language,
        query: query || null,
        limit: COMMUNITY_PAGE_SIZE,
        offset: communities.length,
      });
      // Deduped: the order key moves under the reader, so an offset page can
      // legitimately repeat a row the previous one already delivered.
      setCommunities((prev) => mergePages(prev, page.communities));
      setHasMore(page.hasMore);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : t("communities.failed"));
    } finally {
      setLoadingMore(false);
    }
  }, [category, language, query, communities.length, t]);

  async function enter(community: CommunitySummary) {
    if (community.joined) {
      await onEnterCommunity(community.id, false);
      return;
    }
    setJoiningId(community.id);
    setJoinError(null);
    try {
      const result = await joinCommunity(community.id, "community_directory");
      setCommunities((prev) => applyJoin(prev, community.id));
      await onEnterCommunity(community.id, result.joinedNow);
    } catch (err) {
      setJoinError(
        err instanceof ApiError
          ? err.message
          : t("communities.joinFailed", { name: community.name }),
      );
    } finally {
      setJoiningId(null);
    }
  }

  const chips = categoryChips(category);
  /** A category, a language or a search narrows the list, so an empty result can be undone. */
  const filtered = category !== null || language !== null || rawQuery.trim() !== "";
  /** Under the redesign an empty, unfiltered directory has one create button: the empty state's. */
  const soloCreate = redesign && !loading && !error && communities.length === 0 && !filtered;
  const languages = languageSegments(language);
  const empty = emptyStateKeys(query);

  return (
    <div
      ref={shell}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-label={t("communities.title")}
      className="fixed inset-0 z-40 flex flex-col bg-ink text-paper focus:outline-none redesign:bg-[color:var(--communities-bg)] redesign:text-text"
      data-communities-view
    >
      {/* The one piece of atmosphere in here: a wash of the accent behind the
          headline, so the top of the page is not the same flat surface as the
          rest of the app. Fixed to the shell rather than the scroll region so
          it does not travel with the cards. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-[26rem] bg-[radial-gradient(120%_100%_at_50%_0%,var(--glow-accent)_0%,transparent_70%)]"
      />

      <header className="relative z-10 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-ink-4/50 px-4 sm:px-6 redesign:border-[color:var(--card-border)]">
        <div className="flex min-w-0 items-center gap-2">
          <Compass aria-hidden="true" className="h-5 w-5 shrink-0 text-signal redesign:hidden" />
          <Icon icon={CompassGlyph} size="md" className="hidden text-accent-text redesign:block" />
          <span className="truncate font-display text-sm font-bold tracking-tight redesign:font-[family-name:var(--type-title-font)] redesign:text-base">
            {t("communities.title")}
          </span>
        </div>
        <button
          type="button"
          aria-label={t("communities.close")}
          title={t("communities.close")}
          className="-mr-1.5 rounded-lg p-2 text-paper-muted transition hover:bg-ink-3 hover:text-paper focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/60 redesign:rounded-full redesign:text-text-secondary redesign:hover:bg-[color:var(--menu-row-hover)] redesign:hover:text-text redesign:focus-visible:ring-[color:var(--list-row-ring)]"
          onClick={onClose}
        >
          <X aria-hidden="true" className="h-5 w-5 redesign:hidden" />
          <Icon icon={XGlyph} kind="symbol" size="md" className="hidden redesign:block" />
        </button>
      </header>

      <div className="relative z-10 min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl px-4 pb-20 sm:px-6">
          <div className="pt-8 text-center sm:pt-12">
            <h1 className="font-display text-3xl font-bold leading-[1.05] tracking-tight sm:text-4xl lg:text-5xl redesign:font-[family-name:var(--type-title-font)] redesign:text-balance">
              {t("communities.hero.title")}
            </h1>
            <p className="mx-auto mt-3 max-w-xl text-sm text-paper-muted sm:text-base redesign:text-text-secondary">
              {t("communities.hero.body")}
            </p>

            <div className="relative mx-auto mt-6 max-w-xl">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-4 top-1/2 h-4 w-4 -translate-y-1/2 text-paper-muted redesign:hidden"
              />
              <Icon
                icon={MagnifyingGlass}
                kind="symbol"
                size="sm"
                className="pointer-events-none absolute left-4 top-1/2 hidden -translate-y-1/2 text-[color:var(--input-placeholder)] redesign:block"
              />
              {/* Not the shared `Input`: this one is the page's centrepiece and
                  wants a pill, a taller target and a focus ring that reads as
                  the primary action rather than as a form field. */}
              <input
                type="search"
                value={rawQuery}
                aria-label={t("communities.search")}
                placeholder={t("communities.searchPlaceholder")}
                className="h-12 w-full rounded-full border border-ink-4 bg-ink-2 pl-11 pr-4 text-base text-paper shadow-sm outline-none transition placeholder:text-paper-muted focus:border-signal/60 focus:ring-4 focus:ring-signal/15 redesign:border-[color:var(--input-border)] redesign:bg-[color:var(--input-bg)] redesign:text-text redesign:shadow-none redesign:placeholder:text-[color:var(--input-placeholder)] redesign:focus:border-[color:var(--input-border)] redesign:focus:ring-2 redesign:focus:ring-offset-2 redesign:focus:ring-offset-ring-offset redesign:focus:ring-[color:var(--input-ring,var(--color-focus-ring))]"
                onChange={(e) => setRawQuery(e.target.value)}
              />
            </div>
          </div>

          {/* A horizontally scrolling row on a phone rather than a wrapping
              one: ten chips wrap to three lines on a 390px screen and push the
              first card below the fold. From `sm` up there is room to wrap and
              centre them, which is where they read as a menu. */}
          <div
            role="group"
            aria-label={redesign ? t("communities.category.label") : t("communities.title")}
            className="-mx-4 mt-6 flex gap-2 overflow-x-auto px-4 pb-1 sm:mx-0 sm:flex-wrap sm:justify-center sm:px-0"
          >
            {chips.map((chip) => (
              <button
                key={chip.id ?? "all"}
                type="button"
                aria-pressed={chip.active}
                data-category={chip.id ?? "all"}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm transition",
                  chip.active
                    ? "border-signal bg-signal font-semibold text-ink"
                    : "border-ink-4 bg-ink-2 text-paper-muted hover:border-ink-4 hover:bg-ink-3 hover:text-paper",
                  // Under the redesign: the merged chip (ui/radio-group, chips),
                  // whose weight never changes, so a picked chip keeps its width.
                  "redesign:h-[var(--chip-h)] redesign:px-3 redesign:py-0 redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-[color:var(--list-row-ring)]",
                  chip.active ? "redesign:font-normal redesign:border-accent redesign:bg-accent-soft redesign:text-on-accent-soft redesign:shadow-[var(--chip-on-ring)]" : "redesign:border-[color:var(--chip-border)] redesign:bg-transparent redesign:text-text-secondary redesign:hover:border-[color:var(--chip-border)] redesign:hover:bg-[color:var(--chip-hover)] redesign:hover:text-text",
                )}
                onClick={() => setCategory(chip.id)}
              >
                <span aria-hidden="true">{chip.emoji}</span>
                {t(chip.labelKey)}
              </button>
            ))}
          </div>

          {/* Language, on its own line under the chips rather than in them.
              Eleven chips already scroll sideways on a phone; three more at the
              end of that queue would be off-screen exactly when they are most
              useful. A joined pill of three fixed options also reads as a
              different KIND of control — it narrows what the chips chose,
              rather than being another thing to choose. */}
          <div
            role="group"
            aria-label={t("communities.language.label")}
            data-language-filter
            className={cn("mt-3 flex justify-center sm:justify-end redesign:items-center redesign:gap-2", soloCreate && "redesign:sm:justify-center")}
          >
            {/* Under the redesign the control says what it narrows. The group's own name already reads it aloud. */}
            <span aria-hidden="true" className="hidden text-xs text-text-secondary redesign:inline">
              {t("communities.language.label")}
            </span>
            <div className="inline-flex items-center gap-0.5 rounded-full border border-ink-4 bg-ink-2 p-0.5 redesign:border-0 redesign:bg-[color:var(--segmented-bg)] redesign:p-[var(--segmented-pad)]">
              {languages.map((segment) => (
                <button
                  key={segment.id ?? "all"}
                  type="button"
                  aria-pressed={segment.active}
                  data-language={segment.id ?? "all"}
                  className={cn(
                    "rounded-full px-3 py-1 text-xs font-medium transition redesign:text-[length:var(--radio-text-sm)]",
                    segment.active
                      ? "bg-signal text-ink"
                      : "text-paper-muted hover:text-paper",
                    // Under the redesign: the segmented control's thumb.
                    "redesign:h-[var(--segmented-h-sm)] redesign:py-0 redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-[color:var(--list-row-ring)]",
                    segment.active
                      ? "redesign:bg-[color:var(--segmented-thumb)] redesign:font-semibold redesign:text-text redesign:shadow-[var(--segmented-thumb-shadow)]"
                      : "redesign:text-text-secondary redesign:hover:text-text",
                  )}
                  onClick={() => setLanguage(segment.id)}
                >
                  {t(segment.labelKey)}
                </button>
              ))}
            </div>
          </div>

          {/* The Create call to action, above the grid and not buried under it.
              A directory whose only answer to "none of these are mine" is a
              scroll to the bottom teaches people that making one is an advanced
              move. It is not: it is the other half of the feature. */}
          <div className={cn("mt-6 flex flex-col gap-3 rounded-2xl border border-signal/25 bg-signal/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between sm:p-5 redesign:rounded-[var(--radius-card)] redesign:border-[color:color-mix(in_oklab,var(--color-accent)_25%,transparent)] redesign:bg-[color:var(--glow-accent-soft)]", soloCreate && "hidden")}>
            <div className="min-w-0">
              <p className="flex items-center gap-2 font-display text-base font-bold">
                <Sparkles aria-hidden="true" className="h-4 w-4 text-signal redesign:hidden" />
                <Icon icon={SparkleGlyph} size="sm" className="hidden text-accent-text redesign:block" />
                {t("communities.create.title")}
              </p>
              <p className="mt-1 text-sm text-paper-muted redesign:text-text-secondary">
                {t("communities.create.body")}
              </p>
            </div>
            <Button className="shrink-0 self-start sm:self-auto" onClick={onCreateCommunity}>
              <IconSwap off={Plus} on={PlusGlyph} kind="symbol" offClassName="h-4 w-4" className="h-4 w-4" />
              {t("communities.create.action")}
            </Button>
          </div>

          {onStartJam && <JamWaitingRow />}
          {onStartJam && (
            <JamDoor onListen={onListenJam} onRecord={onRecordJam} onStart={onStartJam} />
          )}

          {joinError && (
            <p role="alert" className="mt-6 text-sm text-danger">
              {joinError}
            </p>
          )}

          {loading ? (
            <ul
              className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3"
              aria-busy="true"
              aria-label={t("communities.loading")}
            >
              {Array.from({ length: SKELETON_COUNT }).map((_, i) => (
                <CommunityCardSkeleton key={i} />
              ))}
            </ul>
          ) : error && redesign ? (
            // Under the redesign the failure is the page empty state's alert:
            // Breu's sad face (no warning disc), a title, the reason and a retry.
            <EmptyState
              role="alert"
              mascot="sad"
              className="mt-14 redesign:mt-0"
              title={t("communities.errorTitle")}
              body={error}
              actions={
                <Button variant="secondary" onClick={() => setReloadKey((n) => n + 1)}>
                  {t("communities.retry")}
                </Button>
              }
            />
          ) : error ? (
            <div className="mt-14 flex flex-col items-center gap-4 text-center">
              <span aria-hidden="true" className="text-4xl">
                🛰️
              </span>
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
              <Button
                variant="secondary"
                onClick={() => setReloadKey((n) => n + 1)}
              >
                {t("communities.retry")}
              </Button>
            </div>
          ) : communities.length === 0 && redesign ? (
            <EmptyState
              className="mt-14 redesign:mt-0"
              mascot="curious"
              title={t(filtered ? "communities.empty.titleFiltered" : empty.title)}
              body={
                <>
                  {t(
                    !filtered
                      ? "communities.empty.bodyAll"
                      : category === null && rawQuery.trim() === ""
                        ? "communities.empty.bodyLanguage"
                        : empty.body,
                  )}
                  {empty.hint && <span className="mt-1 block text-xs text-text-tertiary">{t(empty.hint)}</span>}
                </>
              }
              actions={
                // Nothing matched a filter: the way back is to see everything.
                // Nothing at all: create, the page's one primary (the card above is hidden).
                filtered ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setCategory(null);
                      setLanguage(null);
                      setRawQuery("");
                    }}
                  >
                    {t("communities.empty.reset")}
                  </Button>
                ) : (
                  <Button onClick={onCreateCommunity}>
                    <IconSwap off={Plus} on={PlusGlyph} kind="symbol" offClassName="h-4 w-4" className="h-4 w-4" />
                    {t("communities.create.action")}
                  </Button>
                )
              }
            />
          ) : communities.length === 0 ? (
            <div className="mx-auto mt-14 flex max-w-md flex-col items-center gap-3 text-center">
              {/* Personality rather than an empty box: the directory is
                  supposed to be a place with a sense of humour, and the moment
                  it has nothing to show is the moment that matters most. */}
              <span aria-hidden="true" className="text-5xl">
                🦗
              </span>
              <p className="font-display text-xl font-bold">{t(empty.title)}</p>
              <p className="text-sm text-paper-muted">{t(empty.body)}</p>
              {empty.hint && (
                <p className="text-xs text-paper-muted">{t(empty.hint)}</p>
              )}
              <Button className="mt-2" onClick={onCreateCommunity}>
                <IconSwap off={Plus} on={PlusGlyph} kind="symbol" offClassName="h-4 w-4" className="h-4 w-4" />
                {t("communities.create.action")}
              </Button>
            </div>
          ) : (
            <>
              <ul className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
                {communities.map((community) => (
                  <CommunityCard
                    key={community.id}
                    community={community}
                    joining={joiningId === community.id}
                    bannerUrl={community.bannerUrl}
                    iconUrl={community.iconUrl}
                    onEnter={() => void enter(community)}
                    onReport={() => onReport(community)}
                  />
                ))}
              </ul>
              {hasMore && (
                <div className="mt-8 flex justify-center">
                  <Button
                    variant="secondary"
                    disabled={loadingMore}
                    onClick={() => void loadMore()}
                  >
                    {loadingMore
                      ? t("communities.loading")
                      : t("communities.loadMore")}
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * A quiet persistent way into public jams (`docs/ONBOARDING.md`, "Jam door").
 * The directory is where the app lists things to explore, and a member of a
 * server with no Jam channel has no other way in once the announcement card is
 * gone. Gated on `jam_public` alone, never on the announcement. Nothing is
 * drawn while the flag is off or the first answer is out, and the song lookup
 * settles before the strip appears, so its buttons never swap under the cursor.
 */
/**
 * Parts from outside waiting for THIS account's answer, said where a starter who
 * has no Jam channel looks (the launch test's starter went through the news, the
 * compass and the site before finding the one that had been sent). Drawn only
 * with something waiting; the tap opens the song, where they are listed first.
 */
function JamWaitingRow() {
  const { t } = useTranslation();
  const me = useJamPublicMe();
  const { inbox } = useJamPublicWaiting();
  const [chooserOpen, setChooserOpen] = useState(false);
  if (!me.enabled || inbox.length === 0) {
    return null;
  }
  const songs = [...new Set(inbox.map((item) => item.songId))];
  return (
    <section
      role="status"
      data-jam-door-waiting={inbox.length}
      className="mt-3 flex flex-col gap-3 rounded-2xl border-2 border-signal bg-ink-2 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <p className="flex items-center gap-2 font-display text-base font-bold">
        <Music2 aria-hidden="true" className="h-4 w-4 text-signal" />
        {t("jam.public.requests.banner", { count: inbox.length, countLabel: inbox.length })}
      </p>
      <Button
        className="shrink-0 self-start sm:self-auto"
        data-jam-door-waiting-open=""
        // One song: straight to it. Several: the list, one row each, as the Jam wall does.
        onClick={() => (songs.length === 1 ? openPublicJamById(songs[0]!) : setChooserOpen(true))}
      >
        {t("jam.public.card.reply")}
      </Button>
      <JamInboxDialog open={chooserOpen} onClose={() => setChooserOpen(false)} />
    </section>
  );
}

function JamDoor({
  onListen,
  onRecord,
  onStart,
}: {
  onListen?: (songId: string) => void;
  onRecord?: (songId: string) => void;
  onStart: () => void;
}) {
  const { t, locale } = useTranslation();
  const me = useJamPublicMe();
  const top = useJamPublicTop(me.enabled);
  if (!me.enabled || (top.status !== "ready" && top.status !== "error")) {
    return null;
  }
  const songId = top.status === "ready" ? (top.song?.id ?? null) : null;
  const canRecord = top.status === "ready" && canRecordOnFeatured(top.song, me);
  // Only an answer of "no song" is an empty catalogue. A failed lookup says
  // nothing about it: the generic line stays, and the site link is the way to
  // look for songs without it.
  const emptyCatalogue = top.status === "ready" && songId === null;
  return (
    <section
      aria-labelledby="communities-jam-door"
      data-jam-door=""
      className="mt-3 flex flex-col gap-3 rounded-2xl border border-ink-4 bg-ink-2 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <p
          id="communities-jam-door"
          className="flex items-center gap-2 font-display text-base font-bold"
        >
          <Music2 aria-hidden="true" className="h-4 w-4 text-signal" />
          {t("communities.jam.title")}
        </p>
        <p className="mt-1 text-sm text-paper-muted">
          {emptyCatalogue ? t("communities.jam.bodyEmpty") : t("communities.jam.body")}
        </p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 self-start sm:self-auto">
        {songId && onListen && (
          <Button
            variant="secondary"
            data-jam-door-listen=""
            onClick={() => onListen(songId)}
          >
            {t("communities.jam.listen")}
          </Button>
        )}
        {songId && canRecord && onRecord && (
          <Button variant="secondary" data-jam-door-record="" onClick={() => onRecord(songId)}>
            {t("communities.jam.record")}
          </Button>
        )}
        <Button variant={songId ? "ghost" : "secondary"} data-jam-door-start="" onClick={onStart}>
          {t("communities.jam.start")}
        </Button>
        <Button variant="ghost" data-jam-door-mine="" onClick={openMyJams}>
          {t("jam.mine.door")}
        </Button>
        {!emptyCatalogue && (
          <a
            href={jamSiteHomeUrl(window.location, locale)}
            target="_blank"
            rel="noreferrer"
            data-jam-door-all=""
            className="rounded-sm text-sm font-semibold text-signal underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/60"
          >
            {t("communities.jam.all")}
          </a>
        )}
      </div>
    </section>
  );
}
