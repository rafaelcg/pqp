import type { Channel, Message } from "@pqp/shared";
import type { VoiceConfig } from "@/lib/api";
import { pickServerLandingTarget } from "@/lib/community-home/landing";

/**
 * What the last few channels and servers held when the reader left them, so
 * that going back shows them at once instead of a loader. The usual requests
 * still go out, and their answer replaces what was shown (`showRemembered` in
 * `hooks/use-chat.ts`, `loadChannels` in `App.tsx`).
 *
 * MEMORY ONLY, short lived and small. It never says who may see what: it holds
 * rows this tab has already drawn, a refused or failed read takes them off the
 * screen, and a server that is gone or changed is forgotten.
 *
 * Behind `instant_switch`: `instantSwitch` on the global
 * `GET /api/voice/config`, handed over by `lib/calm-detector-flag.ts`. Unknown
 * is off, and off remembers nothing.
 */
const MAX_AGE_MS = 10 * 60_000;
const MAX_CHANNELS = 30;
const MAX_SERVERS = 20;
/**
 * serverId -> the channel its list opened on last time, across visits. Ids and
 * nothing else: it only lets the messages be asked for beside the list instead
 * of after it, and the server answers both reads by its own rules.
 */
const LANDINGS_KEY = "pqp:server-landings";
const MAX_LANDINGS = 200;
/** One history page: what a channel open puts on screen. */
const MAX_MESSAGES = 50;

export interface RememberedMessages {
  messages: Message[];
  hasMore: boolean;
}

/** A row as the chat holds it: what is still being sent is never remembered. */
type HeldMessage = Message & {
  nonce?: string;
  pending?: boolean;
  failed?: boolean;
};

let enabled = false;
/** The open server's list, seen before the flag was known: kept if it is on. */
let early: { serverId: string; list: Channel[] } | null = null;
const messagesByChannel = new Map<string, RememberedMessages & { at: number }>();
const channelsByServer = new Map<string, { list: Channel[]; at: number }>();

function keep<T>(map: Map<string, T>, key: string, value: T, max: number): void {
  // Deleted first, so the map stays in order of last use.
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= max) {
      break;
    }
    map.delete(oldest);
  }
}

function read<T extends { at: number }>(map: Map<string, T>, key: string): T | null {
  const held = map.get(key);
  if (!held) {
    return null;
  }
  if (Date.now() - held.at > MAX_AGE_MS) {
    map.delete(key);
    return null;
  }
  return held;
}

function readLandings(): Record<string, string> {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(LANDINGS_KEY) ?? "{}");
    return stored && typeof stored === "object" && !Array.isArray(stored)
      ? (stored as Record<string, string>)
      : {};
  } catch {
    return {};
  }
}

function keepLanding(serverId: string, list: readonly Channel[]): void {
  const landing = pickServerLandingTarget(list, false, false);
  const { [serverId]: before, ...others } = readLandings();
  if (!landing || landing.id === before) {
    return;
  }
  const kept = Object.entries(others).slice(1 - MAX_LANDINGS);
  try {
    localStorage.setItem(
      LANDINGS_KEY,
      JSON.stringify(Object.fromEntries([...kept, [serverId, landing.id]])),
    );
  } catch {
    // No storage: the next visit waits for the list, as it always did.
  }
}

export const recentPlaces = {
  on(): boolean {
    return enabled;
  },
  keepMessages(channelId: string, rows: readonly HeldMessage[], hasMore: boolean): void {
    if (!enabled) {
      return;
    }
    const stored = rows.filter((row) => !row.pending && !row.failed);
    const messages = stored.slice(-MAX_MESSAGES).map((row) => {
      if (row.nonce === undefined) {
        return row;
      }
      // A nonce marks a row this window just sent. By now it is history.
      const { nonce: _nonce, ...rest } = row;
      return rest;
    });
    keep(
      messagesByChannel,
      channelId,
      { messages, hasMore: hasMore || stored.length > messages.length, at: Date.now() },
      MAX_CHANNELS,
    );
  },
  /** Null when there is nothing worth showing. */
  messages(channelId: string): RememberedMessages | null {
    const held = enabled ? read(messagesByChannel, channelId) : null;
    return held && held.messages.length > 0 ? held : null;
  },
  forgetMessages(channelId: string): void {
    messagesByChannel.delete(channelId);
  },
  keepChannels(serverId: string, list: Channel[]): void {
    if (!enabled) {
      early = { serverId, list };
      return;
    }
    // A channel that left the list was deleted or closed to this reader.
    const listed = new Set(list.map((channel) => channel.id));
    for (const before of channelsByServer.get(serverId)?.list ?? []) {
      if (!listed.has(before.id)) {
        messagesByChannel.delete(before.id);
      }
    }
    keep(channelsByServer, serverId, { list, at: Date.now() }, MAX_SERVERS);
    keepLanding(serverId, list);
  },
  channels(serverId: string): Channel[] | null {
    const held = enabled ? read(channelsByServer, serverId) : null;
    return held && held.list.length > 0 ? held.list : null;
  },
  /** Where the server's list opened last time, on this visit or an earlier one. */
  landing(serverId: string): string | null {
    const id = enabled ? readLandings()[serverId] : null;
    return typeof id === "string" ? id : null;
  },
  /** The server's list, and the messages of every channel on it. */
  forgetServer(serverId: string): void {
    if (early?.serverId === serverId) {
      early = null;
    }
    for (const channel of channelsByServer.get(serverId)?.list ?? []) {
      messagesByChannel.delete(channel.id);
    }
    channelsByServer.delete(serverId);
  },
};

/**
 * What a link or the back button may show from a remembered list: the channel
 * it names, or the server's landing when it names none. Null waits for the
 * list, so a channel this list lacks (a thread, something new, something this
 * account cannot see) is never guessed at.
 */
export function rememberedTarget(
  remembered: readonly Channel[] | null,
  channelId: string | null,
  landingOn: (list: readonly Channel[]) => { id: string } | null,
): { id: string } | null {
  if (!remembered) {
    return null;
  }
  return channelId
    ? (remembered.find((row) => row.id === channelId) ?? null)
    : landingOn(remembered);
}

export function applyInstantSwitch(answer: VoiceConfig): void {
  enabled = answer.instantSwitch === true;
  if (!enabled) {
    messagesByChannel.clear();
    channelsByServer.clear();
  } else if (early) {
    recentPlaces.keepChannels(early.serverId, early.list);
    early = null;
  }
}

export function resetInstantSwitch(): void {
  enabled = false;
  early = null;
  messagesByChannel.clear();
  channelsByServer.clear();
}
