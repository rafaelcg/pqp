import type { UserStatus } from "@pqp/shared";
import { Hash, Plus, Search, Volume2 } from "lucide-react";
import {
  Hash as HashBold,
  MagnifyingGlass as SearchBold,
  SpeakerHigh as SpeakerHighFill,
} from "@phosphor-icons/react";
import { GROUP_SIZE_REDESIGN } from "@/components/ui/badge";
import { IconSwap } from "@/components/ui/icon";
import { SECTION_LABEL_REDESIGN } from "@/components/ui/section-header";
import { DIALOG_CUT_REDESIGN, SWITCHER_FIELD_REDESIGN } from "@/components/conversations/picker-redesign";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ServerIcon } from "@/components/layout/server-identity";
import { JamGlyph } from "@/components/jam/jam-art";
import { JamCoverPhoto, useJamCover } from "@/components/jam/jam-cover";
import { Dialog } from "@/components/ui/dialog";
import { useJamSongSearch } from "@/hooks/use-jam-song-search";
import { StatusDot } from "@/components/user/status-dot";
import { UserAvatar } from "@/components/user/user-avatar";
import { useTranslation } from "@/lib/i18n";
import { takeTypeAhead } from "@/lib/type-ahead";
import {
  quickSwitcherItems,
  type SwitcherItem,
  type SwitcherSong,
  type SwitcherSources,
} from "@/lib/quick-switcher";
import { cn } from "@/lib/utils";
import { JamGeneratedCover } from "@/lib/jam-generated-cover";
import { CountBadge } from "@/components/ui/count-badge";

const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);

/** The chord as the keyboard prints it: "⌘K" on Apple, "Ctrl K" elsewhere. */
export function modChord(key: string): string {
  return IS_MAC ? `⌘${key}` : `Ctrl ${key}`;
}

type Row =
  | { type: "item"; item: SwitcherItem }
  | { type: "search"; id: "search" };

interface QuickSwitcherProps {
  open: boolean;
  onClose: () => void;
  sources: SwitcherSources;
  /** Message search lives with a server; null in Conversas. */
  searchServerName: string | null;
  onOpenConversation: (channelId: string) => void;
  onMessagePerson: (userId: string) => void;
  onSelectServer: (serverId: string) => void;
  onSelectChannel: (channelId: string) => void;
  /** Open a Jam song (its own address: the Jam with the song open). */
  onOpenJamSong?: (song: SwitcherSong) => void;
  /** "Abrir o Jam": the public jams (offered only when `sources.jamDoor`). */
  onOpenJams?: () => void;
  /** "Começar uma jam": the sheet that starts a public song, beside "Abrir o Jam". */
  onStartJam?: () => void;
  /** "Entrar no beta da Jam": the popup of the Jam beta list (offered only when `sources.jamBeta`). */
  onOpenJamBeta?: () => void;
  onSearchMessages: (query: string) => void;
}

/**
 * CONVERSAS: Ctrl/Cmd+K, "pra onde tu quer ir?". People, conversations,
 * servers and the open server's channels, all from what the app already holds
 * (no request per keystroke). The last row hands the words to message search,
 * which moved to Ctrl/Cmd+F, so nothing the old K did is lost.
 */
export function QuickSwitcher({
  open,
  onClose,
  sources,
  searchServerName,
  onOpenConversation,
  onMessagePerson,
  onSelectServer,
  onSelectChannel,
  onOpenJamSong,
  onOpenJams,
  onStartJam,
  onOpenJamBeta,
  onSearchMessages,
}: QuickSwitcherProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  // Whatever was typed while this chunk was still loading starts the query.
  // Read at COMMIT, not at the first render: React holds a Suspense reveal back
  // for up to 300 ms after its fallback painted, and the capture keeps taking
  // keys until the fallback is actually gone.
  useLayoutEffect(() => {
    const held = takeTypeAhead();
    if (held) {
      setQuery(held);
    }
  }, []);
  const listboxId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActive(0);
    }
  }, [open]);

  // The open server's Jam, when it has one the person can see: its songs by title, asked of the
  // server (which decides who sees what) once the words settle.
  const jamChannelId = useMemo(
    () => sources.channels.find((channel) => channel.type === "jam")?.id ?? null,
    [sources.channels],
  );
  const jamSongs = useJamSongSearch(jamChannelId, query, open);
  const songs = useMemo<readonly SwitcherSong[]>(
    () =>
      // A channel's search only ever answers songs of that channel; the null
      // place is a standalone public jam's (`jam-public.ts`), never listed here.
      jamSongs.flatMap((song) =>
        song.channelId && song.serverId
          ? [
              {
                id: song.id,
                title: song.title,
                artist: song.artist,
                channelId: song.channelId,
                serverId: song.serverId,
                coverUrl: song.coverUrl,
              },
            ]
          : [],
      ),
    [jamSongs],
  );
  const items = useMemo(
    () => quickSwitcherItems(query, { ...sources, songs }),
    [query, sources, songs],
  );
  const rows: Row[] = useMemo(() => {
    const list: Row[] = items.map((item) => ({ type: "item", item }));
    if (searchServerName && query.trim()) {
      list.push({ type: "search", id: "search" });
    }
    return list;
  }, [items, searchServerName, query]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    listRef.current
      ?.querySelector<HTMLElement>(`[data-switcher-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active]);

  function choose(row: Row | undefined) {
    if (!row) {
      return;
    }
    onClose();
    if (row.type === "search") {
      onSearchMessages(query.trim());
      return;
    }
    const item = row.item;
    switch (item.kind) {
      case "person":
        if (item.channelId) {
          onOpenConversation(item.channelId);
        } else {
          onMessagePerson(item.person.id);
        }
        return;
      case "conversation":
        onOpenConversation(item.conversation.channelId);
        return;
      case "server":
        onSelectServer(item.id.slice("server:".length));
        return;
      case "channel":
        onSelectChannel(item.id.slice("channel:".length));
        return;
      case "song":
        onOpenJamSong?.(item.song);
        return;
      case "jam":
        onOpenJams?.();
        return;
      case "jam-start":
        onStartJam?.();
        return;
      case "jam-beta":
        onOpenJamBeta?.();
        return;
    }
  }

  const sectionOf = (row: Row): string =>
    row.type === "search" ? "search" : row.item.kind === "jam-start" || row.item.kind === "jam-beta" ? "jam" : row.item.kind;
  const sectionLabel: Record<string, string> = {
    person: t("switcher.section.people"),
    conversation: t("switcher.section.conversations"),
    server: t("switcher.section.servers"),
    channel: t("switcher.section.channels"),
    song: t("switcher.section.songs"),
    jam: t("switcher.section.jam"),
  };

  return (
    <Dialog
      open={open}
      title={t("switcher.title")}
      size="md"
      onClose={onClose}
      headerClassName="sr-only"
    >
      <div data-quick-switcher="" className="flex flex-col">
        <div className="border-b border-border p-3 redesign:border-[color:var(--dialog-footer-rule)] redesign:p-4">
          <label className={cn("flex h-11 items-center gap-2 rounded-[var(--radius-control)] border border-border bg-surface-0 px-3 transition-colors duration-[var(--duration-fast)] focus-within:border-accent", SWITCHER_FIELD_REDESIGN)}>
            <IconSwap off={Search} on={SearchBold} kind="symbol" offClassName="h-4 w-4 shrink-0 text-text-tertiary" className="shrink-0 text-[color:var(--input-placeholder)]" />
            <input
              autoFocus
              role="combobox"
              aria-expanded="true"
              aria-controls={listboxId}
              aria-activedescendant={rows[active] ? `${listboxId}-${active}` : undefined}
              aria-label={t("switcher.title")}
              data-quick-switcher-input=""
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setActive((index) => Math.min(rows.length - 1, index + 1));
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setActive((index) => Math.max(0, index - 1));
                } else if (event.key === "Enter") {
                  event.preventDefault();
                  choose(rows[active]);
                }
              }}
              placeholder={t("switcher.placeholder")}
              className="min-w-0 flex-1 bg-transparent text-sm text-text placeholder:text-text-tertiary/70 focus-visible:outline-none redesign:placeholder:text-[color:var(--input-placeholder)]"
              spellCheck={false}
              autoComplete="off"
            />
            <span className={cn("hidden shrink-0 text-[11px] text-text-tertiary sm:inline redesign:text-xs", query.trim() && "redesign:hidden")}>
              {t("switcher.scope")}
            </span>
          </label>
        </div>

        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label={t("switcher.title")}
          className="max-h-[min(55vh,26rem)] overflow-y-auto p-2 redesign:px-[var(--menu-pad)] redesign:pb-[var(--menu-pad)]"
        >
          {rows.length === 0 ? (
            <p className="px-2 py-6 text-center text-sm text-text-tertiary redesign:text-text-secondary">
              {query.trim() ? t("switcher.empty") : t("switcher.emptyStart")}
            </p>
          ) : (
            rows.map((row, index) => {
              const section = sectionOf(row);
              const showLabel =
                section !== "search" && (index === 0 || sectionOf(rows[index - 1]!) !== section);
              return (
                <div key={row.type === "search" ? "search" : row.item.id}>
                  {showLabel && (
                    <p className={cn("px-2 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-text-tertiary", SECTION_LABEL_REDESIGN, "redesign:px-2.5 redesign:pt-3")}>
                      {sectionLabel[section]}
                    </p>
                  )}
                  <SwitcherRow
                    id={`${listboxId}-${index}`}
                    index={index}
                    active={index === active}
                    onHover={() => setActive(index)}
                    onChoose={() => choose(row)}
                  >
                    {row.type === "search" ? (
                      <>
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center text-text-tertiary">
                          <IconSwap off={Search} on={SearchBold} kind="symbol" offClassName="h-4 w-4" />
                        </span>
                        <span className="min-w-0 flex-1 truncate text-sm font-medium text-text">
                          {t("switcher.searchMessages", {
                            query: query.trim(),
                            server: searchServerName ?? "",
                          })}
                        </span>
                        <Kbd>{modChord("F")}</Kbd>
                      </>
                    ) : (
                      <ItemBody item={row.item} active={index === active} />
                    )}
                  </SwitcherRow>
                </div>
              );
            })
          )}
        </div>

        <div className="hidden items-center gap-3 border-t border-border px-4 py-2.5 text-[11px] text-text-tertiary sm:flex redesign:border-[color:var(--dialog-footer-rule)] redesign:px-5 redesign:py-3 redesign:text-xs">
          <span className={cn("flex items-center gap-1", rows.length === 0 && "redesign:hidden")}>
            <Kbd>↑</Kbd>
            <Kbd>↓</Kbd>
            {t("switcher.hint.move")}
          </span>
          <span className={cn("flex items-center gap-1", rows.length === 0 && "redesign:hidden")}>
            <Kbd>Enter</Kbd>
            {t("switcher.hint.open")}
          </span>
          <span className="ml-auto flex items-center gap-1">
            <Kbd>Esc</Kbd>
            {t("switcher.hint.close")}
          </span>
        </div>
      </div>
    </Dialog>
  );
}

function SwitcherRow({
  id,
  index,
  active,
  onHover,
  onChoose,
  children,
}: {
  id: string;
  index: number;
  active: boolean;
  onHover: () => void;
  onChoose: () => void;
  children: ReactNode;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      data-switcher-index={index}
      data-switcher-active={active ? "" : undefined}
      onMouseMove={onHover}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onChoose}
      className={cn(
        "flex min-h-11 cursor-pointer items-center gap-3 rounded-[var(--radius-control)] px-2 py-1.5",
        active ? "bg-surface-3" : "hover:bg-surface-3/50",
        // The menu's row: its radius and its one highlight for pointer and keys.
        "redesign:rounded-[var(--menu-row-radius)] redesign:px-2.5",
        // The pointer moves the active row (`onMouseMove`), so only it paints.
        active ? "redesign:bg-[color:var(--menu-row-hover)]" : "redesign:hover:bg-transparent",
      )}
    >
      {children}
    </div>
  );
}

function ItemBody({ item, active }: { item: SwitcherItem; active: boolean }) {
  const { t } = useTranslation();
  switch (item.kind) {
    case "person":
      return (
        <>
          <Face name={item.person.displayName} avatarUrl={item.person.avatarUrl} status={item.status} />
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate text-sm font-medium text-text">{item.person.displayName}</span>
            <span className="truncate text-xs text-text-tertiary redesign:text-text-secondary">
              {item.friend ? t("switcher.friend") : (item.person.tag ?? "")}
            </span>
          </span>
          <Trailing unread={item.unread} active={active} label={item.channelId ? t("switcher.open") : t("friends.message")} />
        </>
      );
    case "conversation":
      return (
        <>
          <span className="relative h-8 w-8 shrink-0" aria-hidden="true">
            {item.conversation.participants.slice(0, 2).map((person, i) => (
              <UserAvatar
                key={person.id}
                name={person.displayName}
                avatarUrl={person.avatarUrl}
                className={cn("absolute h-6 w-6", i === 0 ? "left-0 top-0" : cn("bottom-0 right-0 ring-2 ring-surface-2", DIALOG_CUT_REDESIGN, "redesign:bg-transparent"))}
                fallbackClassName="bg-surface-1 text-[9px] text-text"
                rounded="full"
              />
            ))}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-text">
            {item.title}
            <span className={cn("ml-1.5 text-[11px] text-text-tertiary", GROUP_SIZE_REDESIGN)}>
              {item.conversation.participants.length + 1}
            </span>
          </span>
          <Trailing unread={item.unread} active={active} label={t("switcher.open")} />
        </>
      );
    case "server":
      return (
        <>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-[var(--radius-control)] bg-surface-1 text-[11px] font-bold text-text">
            <ServerIcon name={item.name} iconUrl={item.iconUrl} />
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-text">{item.name}</span>
          <Trailing unread={0} active={active} label={t("switcher.open")} />
        </>
      );
    case "channel":
      return (
        <>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center text-text-tertiary">
            {item.type === "voice" ? (
              <IconSwap off={Volume2} on={SpeakerHighFill} offClassName="h-4 w-4" />
            ) : item.type === "jam" ? (
              <JamGlyph className="h-4 w-4" />
            ) : (
              <IconSwap off={Hash} on={HashBold} kind="symbol" offClassName="h-4 w-4" />
            )}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-text">{item.name}</span>
          <span className="shrink-0 truncate text-xs text-text-tertiary redesign:text-text-secondary">{item.serverName}</span>
        </>
      );
    case "jam":
      return (
        <>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center text-accent">
            <JamGlyph className="h-5 w-5" />
          </span>
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate text-sm font-medium text-text">{t("switcher.jam.open")}</span>
            <span className="truncate text-xs text-text-tertiary">{t("switcher.jam.hint")}</span>
          </span>
          <Trailing unread={0} active={active} label={t("switcher.open")} />
        </>
      );
    case "jam-beta":
      return (
        <>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center text-accent">
            <JamGlyph className="h-5 w-5" />
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-text" data-switcher-jam-beta={item.listed ? "listed" : "join"}>
            {item.listed ? t("switcher.jamBeta.listed") : t("switcher.jamBeta.join")}
          </span>
          <Trailing unread={0} active={active} label={t("switcher.open")} />
        </>
      );
    case "jam-start":
      return (
        <>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center text-accent">
            <Plus className="h-4 w-4" aria-hidden="true" />
          </span>
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate text-sm font-medium text-text">{t("switcher.jam.start")}</span>
            <span className="truncate text-xs text-text-tertiary">{t("switcher.jam.startHint")}</span>
          </span>
          <Trailing unread={0} active={active} label={t("switcher.open")} />
        </>
      );
    case "song":
      return (
        <>
          <SongThumb song={item.song} />
          <span className="flex min-w-0 flex-1 items-baseline gap-2">
            <span className="truncate text-sm font-medium text-text">{item.song.title}</span>
            <span className="truncate text-xs text-text-tertiary">{item.song.artist ?? t("jam.original")}</span>
          </span>
          <Trailing unread={0} active={active} label={t("switcher.open")} />
        </>
      );
  }
}

/** A song's picture at row size: its cover, else the band's colours (the same art as the wall's tile). */
function SongThumb({ song }: { song: SwitcherSong }) {
  const cover = useJamCover(song.coverUrl);
  return (
    <span className="relative h-8 w-8 shrink-0 overflow-hidden rounded-[var(--radius-tick)] bg-surface-1" aria-hidden="true">
      {cover.src !== null && cover.status !== "failed" ? (
        <JamCoverPhoto cover={cover} eager />
      ) : (
        <JamGeneratedCover songId={song.id} />
      )}
    </span>
  );
}

function Face({
  name,
  avatarUrl,
  status,
}: {
  name: string;
  avatarUrl?: string | null;
  status: UserStatus | null;
}) {
  return (
    <span className="relative shrink-0">
      <UserAvatar
        name={name}
        avatarUrl={avatarUrl ?? null}
        className="h-8 w-8"
        fallbackClassName="bg-surface-1 text-xs font-semibold text-text"
        rounded="full"
      />
      {status && (
        <StatusDot
          status={status}
          className={cn("absolute -bottom-0.5 -right-0.5 redesign:bottom-0 redesign:right-0 bg-surface-2", DIALOG_CUT_REDESIGN)}
          ringClassName={cn("rounded-full ring-2 ring-surface-2", DIALOG_CUT_REDESIGN)}
        />
      )}
    </span>
  );
}

function Trailing({ unread, active, label }: { unread: number; active: boolean; label: string }) {
  return (
    <span className="flex shrink-0 items-center gap-2">
      <CountBadge
        count={unread}
        className="redesign:h-[var(--count-badge-h)] redesign:min-w-[var(--count-badge-h)] redesign:py-0 redesign:text-[length:var(--count-badge-text)] redesign:tabular-nums"
      />
      {active && (
        <>
          <span className="hidden text-xs text-text-tertiary sm:inline">{label}</span>
          <Kbd>Enter</Kbd>
        </>
      )}
    </span>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="inline-flex h-5 min-w-5 items-center justify-center rounded-[var(--radius-tick)] border border-border-strong px-1 font-sans text-[10px] font-semibold text-text-secondary redesign:border-[color:var(--input-border)] redesign:bg-[color:var(--input-bg)] redesign:text-[11px]">
      {children}
    </kbd>
  );
}
