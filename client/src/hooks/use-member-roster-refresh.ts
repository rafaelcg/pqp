import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import type { UserStatus } from "@pqp/shared";
import {
  fetchMemberStatuses,
  fetchMembers,
  type ServerMember,
} from "@/lib/api";
import { readMemberStatuses } from "@/lib/member-roster";

const STATUS_REFRESH_MS = 15_000;

/** How long a burst of frames is allowed to coalesce into one read. */
const NUDGE_DEBOUNCE_MS = 400;

/**
 * Closest together two nudged reads may land. Three seconds keeps "they just
 * came online" feeling immediate while capping a busy server at a third of a
 * request per second — comfortably under what the 15-second poll alone would
 * cost across a handful of readers.
 */
const NUDGE_FLOOR_MS = 3_000;

/** Rosters past this size are read on the poll cadence, not the fast one. */
const LARGE_ROSTER = 40;

/**
 * Closest together two nudged reads may land for a roster this big. In a
 * watch party joins and leaves never stop, so the 3 s floor was saturated for
 * every viewer at once: 20 full-roster reads a minute each, on top of the
 * poll, for a status pip that the 15 s poll already keeps fresh enough.
 */
const LARGE_ROSTER_NUDGE_FLOOR_MS = STATUS_REFRESH_MS;

export function nudgeFloorMs(rosterSize: number): number {
  return rosterSize > LARGE_ROSTER ? LARGE_ROSTER_NUDGE_FLOOR_MS : NUDGE_FLOOR_MS;
}

/**
 * Past this many members the whole list is hundreds of KB, so somebody joining
 * or leaving no longer makes every open window read it at once. Statuses still
 * arrive on every poll; only learning who joined or left waits. At or below it
 * nothing is delayed, and staff are never delayed: a moderator has to be able to
 * act on somebody who joined a moment ago.
 */
export const SPACED_WHOLE_READ_MIN_MEMBERS = 500;

/**
 * How long after the last whole read the next one may come, plus a random part
 * so the windows on one server do not all ask in the same second.
 */
interface ReadSpacing {
  gapMs: number;
  spreadMs: number;
}

/** Somebody joined or left: at most 5 minutes late. */
const MEMBERSHIP_CHANGED: ReadSpacing = { gapMs: 240_000, spreadMs: 60_000 };

/**
 * Somebody who is not in the list wrote a message. Sooner, because their colour
 * and status dot in the chat wait for it.
 */
const UNKNOWN_AUTHOR: ReadSpacing = { gapMs: 60_000, spreadMs: 30_000 };

function wholeReadDelayMs(readAt: number, spacing: ReadSpacing): number {
  return (
    Math.max(0, readAt + spacing.gapMs - Date.now()) +
    Math.random() * spacing.spreadMs
  );
}

/** What is known about the last WHOLE list read. */
export interface HeldRoster {
  serverId: string;
  token: string | null;
  count: number;
  /** When that read began. */
  readAt: number;
  /** When to read it again. Set once a poll finds that somebody joined or left. */
  wholeDueAt?: number;
}

/**
 * The one members poll / presence nudge for a selected server.
 *
 * Status is pulled (`GET /api/servers/:id/members`). `presence-update` is
 * only a hint that someone started looking at a channel — the caller bumps
 * `refreshNudge` and this hook re-reads, then the shell merges statuses into
 * the shared roster. Paused while the tab is hidden. Does not fetch on
 * mount: the shell's first load already covers that.
 */
export function useMemberRosterRefresh(
  serverId: string | null,
  refreshNudge: number,
  onMembers: (members: ServerMember[]) => void,
  rosterSize = 0,
  lean?: {
    /**
     * The `roster` token and member count of the last WHOLE list read, and which
     * server it was for. The shell writes it when it reads the whole list; this
     * hook writes it whenever IT reads the whole list. With it, a poll of a big
     * roster asks only for the statuses (`/members/status`) and reads the whole
     * list again only when the token or the count says somebody joined or left:
     * at once, or spaced out past `SPACED_WHOLE_READ_MIN_MEMBERS`.
     */
    held: MutableRefObject<HeldRoster | null>;
    onStatuses: (statuses: Readonly<Record<string, UserStatus>>) => void;
    /** Moderates this server, so a newcomer has to show up at once. */
    staff: boolean;
  },
): () => Promise<ReadonlySet<string> | null> {
  const rosterSizeRef = useRef(rosterSize);
  rosterSizeRef.current = rosterSize;
  const onMembersRef = useRef(onMembers);
  onMembersRef.current = onMembers;
  const lastLoadAt = useRef(0);
  const leanRef = useRef(lean);
  leanRef.current = lean;

  /** The held list when whole reads of it are spaced out, else null. */
  const spacedRoster = useCallback((): HeldRoster | null => {
    const held = leanRef.current?.held.current;
    return held?.serverId === serverId &&
      held?.count > SPACED_WHOLE_READ_MIN_MEMBERS &&
      !leanRef.current?.staff
      ? held
      : null;
  }, [serverId]);

  /** The members of a fresh roster that was read and handed on, else null. */
  const load = useCallback(
    async (
      signal: { cancelled: boolean },
      options: { whole?: boolean } = {},
    ): Promise<ServerMember[] | null> => {
      if (!serverId) {
        return null;
      }
      lastLoadAt.current = Date.now();
      try {
        // The poll and the nudge only need to know who is online. For a big
        // roster that is a few KB instead of the whole list; a caller that needs
        // the ids (`refreshNow`) always reads the whole list.
        const held = leanRef.current?.held.current;
        if (!options.whole && leanRef.current && held?.serverId === serverId) {
          const answer = await readMemberStatuses(
            () => fetchMemberStatuses(serverId),
            { token: held.token, size: held.count },
          );
          if (signal.cancelled) {
            return null;
          }
          let wait = false;
          if (answer?.membershipChanged) {
            const spaced = spacedRoster();
            if (spaced) {
              spaced.wholeDueAt ??=
                Date.now() + wholeReadDelayMs(spaced.readAt, MEMBERSHIP_CHANGED);
              wait = Date.now() < spaced.wholeDueAt;
            }
          }
          if (answer && (!answer.membershipChanged || wait)) {
            leanRef.current.onStatuses(answer.statuses);
            // Not the members: nothing here has them. Only `refreshNow` uses
            // the return value, and it asks for the whole list.
            return null;
          }
        }
        const readAt = Date.now();
        const res = await fetchMembers(serverId);
        if (signal.cancelled) {
          return null;
        }
        if (leanRef.current) {
          leanRef.current.held.current = {
            serverId,
            token: res.roster ?? null,
            count: res.members.length,
            readAt,
          };
        }
        onMembersRef.current(res.members);
        return res.members;
      } catch {
        // A failed refresh leaves the last known roster: stale, not wrong.
        return null;
      }
    },
    [serverId, spacedRoster],
  );

  // A read for a server the shell has since left must not land on the new one.
  const serverIdRef = useRef(serverId);
  serverIdRef.current = serverId;
  /**
   * One read outside the poll and the nudge floor: now, or after a short random
   * wait on a big roster (see `UNKNOWN_AUTHOR`). For a caller that needs
   * to know the roster is no older than this call (somebody posted who is not
   * in it: either they just joined or they are gone). Resolves with the ids of
   * the members that read returned, so the caller can tell who it still lacks,
   * or null when the read failed or the server changed meanwhile.
   */
  const refreshNow = useCallback(async (): Promise<ReadonlySet<string> | null> => {
    const asked = serverId;
    const signal = {
      get cancelled() {
        return serverIdRef.current !== asked;
      },
    };
    const spaced = spacedRoster();
    if (spaced) {
      const delay = wholeReadDelayMs(spaced.readAt, UNKNOWN_AUTHOR);
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (signal.cancelled) {
        return null;
      }
    }
    const members = await load(signal, { whole: true });
    return members ? new Set(members.map((member) => member.id)) : null;
  }, [serverId, load, spacedRoster]);

  // A wait in `refreshNow` must not read for a shell that is gone.
  useEffect(() => {
    serverIdRef.current = serverId;
    return () => {
      serverIdRef.current = null;
    };
  }, [serverId]);

  useEffect(() => {
    if (!serverId) {
      return;
    }
    // The shell's first fetch for this server counts as the latest read, so
    // a presence frame that lands in the same second does not double-hit.
    lastLoadAt.current = Date.now();
    const signal = { cancelled: false };
    let timer: ReturnType<typeof setInterval> | null = null;

    const stop = () => {
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };
    const start = () => {
      stop();
      timer = setInterval(() => {
        // A nudged read that landed a moment ago already answered this tick.
        if (Date.now() - lastLoadAt.current < STATUS_REFRESH_MS - 1_000) {
          return;
        }
        void load(signal);
      }, STATUS_REFRESH_MS);
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void load(signal);
        start();
      } else {
        stop();
      }
    };

    if (document.visibilityState === "visible") {
      start();
    }
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      signal.cancelled = true;
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [serverId, load]);

  const firstNudge = useRef(true);
  useEffect(() => {
    firstNudge.current = true;
  }, [serverId]);

  useEffect(() => {
    if (!serverId) {
      return;
    }
    if (firstNudge.current) {
      firstNudge.current = false;
      return;
    }
    // Nobody is looking: the visibility handler reads once on return.
    if (document.visibilityState !== "visible") {
      return;
    }
    const signal = { cancelled: false };
    const since = Date.now() - lastLoadAt.current;
    const delay = Math.max(
      NUDGE_DEBOUNCE_MS,
      nudgeFloorMs(rosterSizeRef.current) - since,
    );
    const timer = setTimeout(() => {
      // The poll may have read in the same instant this was scheduled for.
      if (Date.now() - lastLoadAt.current < NUDGE_DEBOUNCE_MS) {
        return;
      }
      void load(signal);
    }, delay);
    return () => {
      signal.cancelled = true;
      clearTimeout(timer);
    };
  }, [refreshNudge, serverId, load]);

  return refreshNow;
}
