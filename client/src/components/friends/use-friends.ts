import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import type {
  Depoimento,
  FriendActivity,
  FriendsResponse,
  PublicUser,
} from "@pqp/shared";
import {
  approveDepoimento as approveDepoimentoRequest,
  deleteDepoimento,
  fetchPendingDepoimentos,
} from "@/components/depoimentos/depoimentos-api";
import { waitingOnYou } from "@/components/depoimentos/depoimentos-model";
import { translateMessage } from "@/lib/i18n";
import { uniformJitterMs } from "@/lib/reconnect-jitter";
import {
  acceptFriendRequest,
  fetchFriends,
  removeFriend,
  sendFriendRequest,
} from "./friends-api";

/**
 * The friends snapshot: `GET /api/friends`, held ONCE for the whole app.
 *
 * WHY ONCE, WHEN IT USED TO BE PER-VIEW. Two things changed. The first is that
 * a pending request now has to be visible from *outside* the friends view —
 * badged on the app's front door — and a hook mounted only by that view cannot
 * badge the door to itself. The second is the profile card, which mounted a
 * second independent copy: opening a card refetched the entire list and started
 * a second timer, so two surfaces showing the same relationship could disagree
 * about it for fifteen seconds.
 *
 * PUSH FOR REQUESTS, PULL FOR PRESENCE. These are two different facts with two
 * different cadences, and conflating them is what made the old design feel
 * broken:
 *
 *  - A REQUEST is an event, and events belong on the socket. `friend-activity`
 *    is that frame (see `friendActivitySchema`); `applyNudge` below is where it
 *    lands. Requests are therefore live everywhere, including on a screen that
 *    has never heard of the friends view.
 *
 *  - PRESENCE is a soft, continuous fact, and stays pulled for exactly the
 *    reasons `use-friends`'s predecessor and the members panel both argue at
 *    length: a pushed status has to reach everybody who shares any surface with
 *    the changing person, and nearly all of those clients have nothing on
 *    screen that draws it.
 *
 * So the timer survives, but it now runs only while something is actually
 * DRAWING presence. `useFriends()` registers as such a consumer; the badge's
 * `useFriendRequestCount()` does not, because a number does not go stale when
 * somebody steps away from their desk. Nobody looking at a friend still means
 * zero polling — the property pull was chosen for — while the badge stays
 * correct anyway, because the nudge tells it when to care.
 *
 * THE TIMER READS FRIENDS ONLY. Pending depoimentos are an event too, so they
 * are read at boot, on the frame, after an action and after a reconnect.
 *
 * AND IT RESTS WHILE THE PAGE IS HIDDEN, unless somebody asked for it to keep
 * going (`pollWhileHidden`: Modo 2005's "acabou de entrar" card and its sound
 * are made from this poll). Coming back reads at once.
 */
const REFRESH_MS = 15_000;

/** Every open tab reconnects together; their re-reads should not. */
const RECONNECT_JITTER_MAX_MS = 2_000;

const EMPTY: FriendsResponse = { friends: [], incoming: [], outgoing: [] };

/** The last nudge, once, for a view that wants to say something about it. */
export interface FriendNudge {
  kind: FriendActivity["kind"];
  /** Distinguishes two identical nudges, so a second one re-shows the line. */
  at: number;
}

export interface FriendsState {
  data: FriendsResponse;
  /**
   * Depoimentos waiting on the account holder to publish or refuse.
   *
   * HELD IN THIS STORE RATHER THAN ITS OWN, for the reason this store exists at
   * all: it is the same errand as an incoming friend request — somebody is
   * waiting for an answer — it is answered from the same screen, it badges the
   * same door, and it is refreshed by the same `friend-activity` frame. A
   * second store would mean a second poll, a second nudge handler and two
   * badges that can disagree about how much is waiting.
   *
   * Never anybody else's queue. A pending depoimento is readable by its subject
   * alone, so there is exactly one list of them a client can ever hold.
   */
  pendingDepoimentos: Depoimento[];
  /** True only before the first snapshot — refreshes are silent. */
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Resolves to the result state so the caller can word its confirmation. */
  send: (user: PublicUser) => Promise<"pending" | "accepted">;
  accept: (userId: string) => Promise<void>;
  remove: (userId: string) => Promise<void>;
  /** Publish one from the queue. The author is told; nobody else is. */
  approveDepoimento: (id: string) => Promise<void>;
  /**
   * Refuse a pending one, or take a published one of your own down. One call
   * for both, because the server has one route for both — and both are silent
   * to the author, which is what keeps refusing cheap enough to do.
   */
  removeDepoimento: (id: string) => Promise<void>;
  /**
   * A `friend-activity` frame arrived. Called by the app's socket handler, not
   * by a view — the shell owns the connection, the same way it owns
   * `profile-update`.
   */
  applyNudge: (kind: FriendActivity["kind"]) => void;
  /**
   * The socket came back. Frames sent while it was down are not replayed, so
   * both lists are read again, after a short jitter.
   */
  applyReconnect: () => void;
  /** Set by `applyNudge`, cleared by whoever showed it. */
  nudge: FriendNudge | null;
  clearNudge: () => void;
  /**
   * Count this caller as somebody drawing presence, for as long as it is
   * mounted. Returns the unsubscribe. Used by `useFriends`; not by the badge.
   */
  retainLive: () => () => void;
  /**
   * Keep the timer reading while the page is hidden, for as long as the caller
   * holds this. Returns the release.
   */
  retainWhileHidden: () => () => void;
}

/**
 * The store, instantiated exactly once — by the app shell, which then publishes
 * it through `FriendsContext` and feeds it socket frames.
 *
 * `enabled` is the shell's "you may talk to the API now", and it is not
 * optional politeness. `setAuthTokenProvider` is installed by an EFFECT in the
 * shell, and effects run in the order their hooks were declared: a fetch fired
 * from this store's own mount effect goes out before that provider exists, gets
 * no `Authorization` header, and comes back 401 — and because the provider is
 * still the null default, even the refresh-and-retry path cannot rescue it. The
 * visible symptom is a console error on every cold boot, which is exactly what
 * `theme-tokens.spec.ts` asserts the absence of.
 *
 * Gating on the shell's bootstrap instead also gets the age gate for free: an
 * account that has not answered it has no business reading a friends list.
 */
export function useFriendsStore(enabled: boolean): FriendsState {
  const [data, setData] = useState<FriendsResponse>(EMPTY);
  const [pendingDepoimentos, setPendingDepoimentos] = useState<Depoimento[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nudge, setNudge] = useState<FriendNudge | null>(null);
  const [liveConsumers, setLiveConsumers] = useState(0);

  // The poll must not resurrect state after unmount, and a slow response must
  // not overwrite the result of an action taken while it was in flight — each
  // list has a generation counter that drops any read that is no longer the
  // newest. Two, because the timer reads friends alone: with one counter a tick
  // would also throw away a depoimento read already on its way.
  const aliveRef = useRef(true);
  const friendsGenerationRef = useRef(0);
  const queueGenerationRef = useRef(0);
  // The last full read failed, so the next tick asks for both lists again.
  const queueStaleRef = useRef(false);
  const lastReadAtRef = useRef(0);
  const hiddenPollersRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);

  const read = useCallback(async (withQueue: boolean) => {
    const generation = ++friendsGenerationRef.current;
    const queueGeneration = withQueue ? ++queueGenerationRef.current : null;
    const friendsCurrent = () =>
      aliveRef.current && generation === friendsGenerationRef.current;
    const queueCurrent = () =>
      aliveRef.current && queueGeneration === queueGenerationRef.current;
    lastReadAtRef.current = Date.now();
    try {
      /**
       * On a full read the two lists go out together. They are refreshed by the
       * same events, so serialising them would double the latency of the nudge
       * for nothing, and letting either fail independently would produce a
       * badge that counts one and not the other. `Promise.all` rejects on the
       * first failure, which is the behaviour wanted: the stale pair stays on
       * screen, exactly as the note below says.
       */
      const [response, queue] = await Promise.all([
        fetchFriends(),
        withQueue ? fetchPendingDepoimentos() : null,
      ]);
      if (queue && queueCurrent()) {
        setPendingDepoimentos(queue.depoimentos);
        queueStaleRef.current = false;
      }
      if (friendsCurrent()) {
        setData(response);
        setError(null);
      }
    } catch {
      if (queueCurrent()) {
        queueStaleRef.current = true;
      }
      if (friendsCurrent()) {
        // The stale list stays on screen — a friends list that blanks itself
        // on one failed poll reads as everyone leaving.
        setError(translateMessage("friends.loadFailed"));
      }
    } finally {
      if (friendsCurrent()) {
        setLoading(false);
      }
    }
  }, []);

  const refresh = useCallback(() => read(true), [read]);

  // One read as soon as the shell says the API is reachable, whether or not
  // anybody is looking at a friend: the badge on the front door has to be right
  // the moment the door is drawn.
  useEffect(() => {
    aliveRef.current = true;
    if (enabled) {
      void refresh();
    }
    return () => {
      aliveRef.current = false;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
    };
  }, [enabled, refresh]);

  // The presence timer, alive only while something draws presence. See above.
  useEffect(() => {
    if (!enabled || liveConsumers === 0) {
      return;
    }
    const tick = () => {
      if (
        document.visibilityState === "hidden" &&
        hiddenPollersRef.current === 0
      ) {
        return;
      }
      void read(queueStaleRef.current);
    };
    // Only when a whole period has gone by without a read: flicking between
    // tabs must not cost more than staying on this one.
    const onVisibility = () => {
      if (
        document.visibilityState === "visible" &&
        Date.now() - lastReadAtRef.current >= REFRESH_MS
      ) {
        void refresh();
      }
    };
    const timer = window.setInterval(tick, REFRESH_MS);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, liveConsumers, read, refresh]);

  const retainLive = useCallback(() => {
    setLiveConsumers((count) => count + 1);
    return () => setLiveConsumers((count) => Math.max(0, count - 1));
  }, []);

  const retainWhileHidden = useCallback(() => {
    hiddenPollersRef.current += 1;
    return () => {
      hiddenPollersRef.current -= 1;
    };
  }, []);

  const applyReconnect = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
    }
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      void refresh();
    }, uniformJitterMs(0, RECONNECT_JITTER_MAX_MS));
  }, [refresh]);

  const applyNudge = useCallback(
    (kind: FriendActivity["kind"]) => {
      // The frame is content-free by design, so the refetch IS the payload —
      // and it is the same read every other path here takes, which is why one
      // extra frame cannot put the list into a shape nothing else produces.
      setNudge({ kind, at: Date.now() });
      void refresh();
    },
    [refresh],
  );

  const clearNudge = useCallback(() => setNudge(null), []);

  const send = useCallback(
    async (user: PublicUser) => {
      const result = await sendFriendRequest(user.id);
      await refresh();
      return result.state;
    },
    [refresh],
  );

  const accept = useCallback(
    async (userId: string) => {
      await acceptFriendRequest(userId);
      await refresh();
    },
    [refresh],
  );

  const remove = useCallback(
    async (userId: string) => {
      await removeFriend(userId);
      await refresh();
    },
    [refresh],
  );

  const approveDepoimento = useCallback(
    async (id: string) => {
      await approveDepoimentoRequest(id);
      await refresh();
    },
    [refresh],
  );

  const removeDepoimento = useCallback(
    async (id: string) => {
      await deleteDepoimento(id);
      await refresh();
    },
    [refresh],
  );

  return {
    data,
    pendingDepoimentos,
    loading,
    error,
    refresh,
    send,
    accept,
    remove,
    approveDepoimento,
    removeDepoimento,
    applyNudge,
    applyReconnect,
    nudge,
    clearNudge,
    retainLive,
    retainWhileHidden,
  };
}

// ------------------------------------------------------------------ context

export const FriendsContext = createContext<FriendsState | null>(null);

/**
 * The snapshot, plus a declaration that this caller draws presence and wants
 * the timer running while it is mounted.
 *
 * `pollWhileHidden` is for a caller that acts on presence nobody is looking at.
 *
 * Outside a provider it returns an inert store rather than throwing, matching
 * `useProfilePopover`: a component tree under test renders without the shell,
 * and losing a friends list is not worth crashing a render over.
 */
export function useFriends({
  pollWhileHidden = false,
}: { pollWhileHidden?: boolean } = {}): FriendsState {
  const store = useContext(FriendsContext);
  const retainLive = store?.retainLive;
  const retainWhileHidden = store?.retainWhileHidden;
  useEffect(() => retainLive?.(), [retainLive]);
  useEffect(
    () => (pollWhileHidden ? retainWhileHidden?.() : undefined),
    [pollWhileHidden, retainWhileHidden],
  );
  return store ?? INERT;
}

/**
 * Everything waiting on you, for the badge on the front door — deliberately
 * WITHOUT retaining the presence timer. A count does not go stale when somebody
 * steps away, and the nudge already tells it when it does.
 *
 * Friend requests and pending depoimentos, added together. `waitingOnYou`
 * carries the argument for adding rather than splitting, and is where a test
 * pins it.
 */
export function useFriendRequestCount(): number {
  const store = useContext(FriendsContext);
  if (!store) {
    return 0;
  }
  return waitingOnYou({
    friendRequests: store.data.incoming.length,
    pendingDepoimentos: store.pendingDepoimentos.length,
  });
}

const INERT: FriendsState = {
  data: EMPTY,
  pendingDepoimentos: [],
  loading: false,
  error: null,
  refresh: async () => {},
  send: async () => "pending",
  accept: async () => {},
  remove: async () => {},
  approveDepoimento: async () => {},
  removeDepoimento: async () => {},
  applyNudge: () => {},
  applyReconnect: () => {},
  nudge: null,
  clearNudge: () => {},
  retainLive: () => () => {},
  retainWhileHidden: () => () => {},
};
