import type { WebSocket } from "ws";
import {
  CHAT_CLIENT_MESSAGE_TYPES,
  VOICE_CLIENT_MESSAGE_TYPES,
} from "@pqp/shared";
import { DEV_AUTH_TOKEN, isDevAuthBypassEnabled, resolveAuthUser } from "../auth/clerk.js";
import {
  createAdmissionGate,
  type AdmissionStats,
} from "../lib/admission.js";
import { DatabaseUnavailableError, isDatabaseRefusing } from "../db.js";
import { isEnabled } from "../lib/flags.js";
import { logEvent, nextConnectionId } from "../lib/log.js";
import { createRateLimiter, limitFromEnv } from "../lib/rate-limit.js";
import { runWithRoute } from "../lib/route-context.js";
import { handleAppSocketClose } from "./apps.js";
import { handleChatMessage } from "./chat.js";
import { recordUserCountry } from "../voice/region-audience.js";
import { userActivity } from "../services/user-activity.js";
import { clientPlatforms, socketClient } from "../services/client-platforms.js";
import {
  listServerChannelIds,
  onAudienceInvalidated,
} from "../services/servers.js";
import { socketCountry } from "../voice/regions.js";
import { createFrameBudget } from "./frame-budget.js";
import {
  deleteAuthenticatedSocket,
  getAuthenticatedSocket,
  getSocketUser,
  setAuthenticatedSocket,
  socketsOfUser,
} from "./sockets.js";
import {
  registerStatusSocket,
  unregisterStatusSocket,
} from "./status.js";
import {
  catchUpWatchParties,
  onHostSocketClosed,
  onHostSocketOpened,
} from "./watch-party-events.js";
import {
  handleVoiceMessage,
  isSocketInVoice,
  removeVoicePeerBySocket,
  sendAllVoiceRosters,
} from "./voice.js";

export { forEachAuthenticatedSocket, getSocketUser } from "./sockets.js";
export {
  broadcastMessageDeleted,
  broadcastProfileUpdate,
  broadcastToChannel,
  evictChannelViewers,
  evictUserFromChannels,
  notifyPermissionsUpdate,
  notifyCommunityHomeSwitch,
  notifyCommunityHomeUpdate,
  notifyChannelsUpdate,
  resolveChannelsUpdateAudience,
  notifyServerRemoved,
  notifyServerOrder,
  applyAutomodEffects,
  flushClusterPresence,
  postChannelMessage,
  resolveEmbedInBackground,
  startClusterPresenceRefresh,
  takeMessageBudget,
} from "./chat.js";
export {
  applyManualStatus,
  resolveStatus,
  resolveStatuses,
  startClusterStatusRefresh,
} from "./status.js";
export {
  cancelPrivateVoiceResweep,
  evictVoiceChannel,
  evictVoiceUser,
  evictVoiceUsersExcept,
  refreshVoiceIdentity,
} from "./voice.js";

const AUTH_TIMEOUT_MS = 10_000;
export const HEARTBEAT_INTERVAL_MS = 30_000;

/**
 * Derived from `chatClientMessageSchema`, never hand-written. A frame type this
 * router does not know about is dropped silently, so a list maintained here
 * separately from the protocol is a list that eventually loses a feature: it
 * lost `thread-join` / `thread-leave`, and then `poll-vote` / `poll-close`,
 * which is why a poll vote looked cast and was gone on the next history read.
 * `set-idle` rides along because it is validated by the same schema.
 */
const CHAT_MESSAGE_TYPES = new Set<string>(CHAT_CLIENT_MESSAGE_TYPES);

/**
 * Frames that mean a person did something, for daily actives
 * (`services/user-activity.ts`). An allowlist on purpose: signalling
 * (`offer`, `answer`, `ice-candidate`) and `set-idle` fire on their own, and
 * would count an idle tab as active every day. The voice half matches
 * `SELF_INITIATED_VOICE_FRAMES` in `ws/voice.ts`, which is what the idle
 * hangup counts as somebody being there.
 */
const ACTIVITY_FRAME_TYPES: ReadonlySet<string> = new Set([
  // Opening a channel or a thread: somebody reading counts, not only
  // somebody posting. A resubscribe on reconnect also sends these, and that
  // is already counted at `auth`, so it adds nothing.
  "join-channel",
  "thread-join",
  "message-create",
  "reaction-toggle",
  "typing",
  "poll-vote",
  "poll-close",
  "join-voice-room",
  "leave-voice-room",
  "call-ring",
  "call-decline",
  "watch-live",
  "set-voice-track-mode",
  "set-voice-state",
  "set-sharing-screen",
  "set-camera",
  "set-raised-hand",
  "set-watch-party",
  "set-music",
  "set-music-listening",
  "live-reaction",
  "soundboard-play",
  "voice-still-here",
  // Taking part in an app counts as somebody being there.
  "app-join",
  "app-state-patch",
  "app-event-send",
]);

// Derived from `voiceClientMessageSchema` (see `VOICE_CLIENT_MESSAGE_TYPES`
// in @pqp/shared). A hand-kept list here dropped `set-raised-hand` and then
// `voice-still-here` before either reached its handler.
const VOICE_MESSAGE_TYPES = new Set<string>(VOICE_CLIENT_MESSAGE_TYPES);

/** Every frame type this router acts on, for the flood log's summary. */
const ROUTED_FRAME_TYPES: ReadonlySet<string> = new Set<string>([
  "auth",
  "ping",
  ...CHAT_MESSAGE_TYPES,
  ...VOICE_MESSAGE_TYPES,
]);

/**
 * Backstop against a hostile socket flooding the parse loop. Keyed by address,
 * which behind a proxy without `TRUST_PROXY` is shared by every client — so it
 * is deliberately coarse. The per-user limits in the chat and voice handlers do
 * the real work.
 *
 * Tunable, defaults unchanged, for the measurement reason spelled out on
 * `anonLimiter` in api/index.ts: every client of a load harness arrives from
 * one address and sends three frames on arrival (`auth`, `join-channel`,
 * `join-voice-room`), so at the default 200/s this bucket caps the *harness* at
 * roughly 66 arrivals a second and closes the rest with 4429. Leaving it there
 * measures this line rather than the join path. See docs/STAGING.md.
 */
const socketLimiter = createRateLimiter({
  capacity: limitFromEnv("RATE_LIMIT_SOCKET_CAPACITY", 600),
  refillPerSecond: limitFromEnv("RATE_LIMIT_SOCKET_REFILL", 200),
});

/**
 * How many sockets may be doing their arrival work (`auth` to the last
 * catch-up query) at once. A quarter of the pool by default: each arrival
 * runs its queries mostly one after another, the voice catch-up at most
 * `ROSTER_ACCESS_CONCURRENCY` wide, so this many arrivals leave most of the
 * pool to everything else the process does. `WS_AUTH_CONCURRENCY` overrides.
 */
export function resolveWsAuthConcurrency(
  raw: string | undefined = process.env.WS_AUTH_CONCURRENCY,
  poolMax: number = Number(process.env.PG_POOL_MAX ?? 10),
): number {
  const explicit = Number(raw);
  if (raw !== undefined && raw.trim() !== "" && Number.isFinite(explicit) && explicit >= 1) {
    return Math.floor(explicit);
  }
  const max = Number.isFinite(poolMax) && poolMax > 0 ? poolMax : 10;
  return Math.max(2, Math.floor(max / 4));
}

/**
 * "Try again later" (1013). A blip to every client: each reconnects on its own
 * backoff and none counts it as a refused sign-in, which is what 4401 means.
 */
export const TRY_AGAIN_LATER = 1013;

/**
 * The longest a socket waits for a slot before it is let through anyway.
 * Well under the 10 s auth timeout, so the gate can never be the reason a
 * socket is closed with 4401 (see `lib/admission.ts` on failing open).
 */
export const WS_AUTH_MAX_WAIT_MS = 4_000;

/**
 * The admission gate for socket arrivals. `ws_auth_admission` (env
 * `WS_AUTH_ADMISSION`, on by default) is a runtime flag: turning it off from
 * the dashboard makes `run` call straight through on the next arrival, no
 * deploy and no restart.
 */
const wsAuthGate = createAdmissionGate({
  concurrency: resolveWsAuthConcurrency(),
  maxWaitMs: WS_AUTH_MAX_WAIT_MS,
  enabled: () => {
    try {
      return isEnabled("ws_auth_admission");
    } catch {
      return true;
    }
  },
});

/**
 * The watch-party work an arrival starts and does not wait for: the host's
 * "I am back" write and the party catch-up (a query per server the account is
 * in). Same width as the arrival gate, same flag. Never over the limit: each
 * call says how long it may wait and whether it is dropped after that (see
 * the call site). A waiter whose socket closed meanwhile does nothing.
 */
export const WS_CATCH_UP_MAX_WAIT_MS = 10_000;
const wsBackgroundGate = createAdmissionGate({
  concurrency: resolveWsAuthConcurrency(),
  maxWaitMs: 0,
  enabled: () => {
    try {
      return isEnabled("ws_auth_admission");
    } catch {
      return true;
    }
  },
});

/** For `GET /api/admin/metrics` (`runtime.wsAuth`). */
export function wsAuthAdmissionStats(): AdmissionStats & { enabled: boolean } {
  let enabled = true;
  try {
    enabled = isEnabled("ws_auth_admission");
  } catch {
    // Flags not loaded (a test): the code default.
  }
  return { ...wsAuthGate.stats(), enabled };
}

/** Sockets that have not answered our last ping. */
const alive = new WeakMap<WebSocket, boolean>();

/** Consecutive pings a socket has failed to answer. Reset by any pong. */
const missedPongs = new WeakMap<WebSocket, number>();

/**
 * How many pings in a row may go unanswered before the socket is reaped.
 *
 * ONE WAS TOO FEW, and the night of 2026-09-05 is the evidence. A single
 * missed pong inside one 30s interval terminated the connection, so the
 * tolerance for a phone changing cell, a moment of packet loss, or this
 * process being too busy to read the pong off the socket in time was exactly
 * zero. During the moonkase stream that reaped five distinct users a minute
 * out of ~170, and what those people saw was "caí e não consigo voltar":
 * killed mid-call, peer orphaned, rejoin, killed again.
 *
 * Two strikes buys ~60s, which covers the ordinary blips without meaningfully
 * delaying detection of a genuinely half-open socket — the case this whole
 * mechanism exists for, where no close frame ever arrives. A dead socket is
 * still gone within a minute; a live one on a bad train no longer is.
 */
export const MAX_MISSED_PONGS = 2;

/**
 * Put a socket under the heartbeat: fresh, no strikes, and answering pongs
 * clears both.
 *
 * Exported because the liveness bookkeeping and the reaper are two halves of
 * one mechanism that used to be impossible to test together — the maps are
 * module-private and were only ever populated by `handleWsConnection`, which
 * drags in rate limiters, auth timeouts and real IO. A test that cannot say
 * "this socket answered" cannot test the thing that matters here, which is
 * that an answering socket is never reaped.
 */
export function trackSocketLiveness(socket: WebSocket): void {
  alive.set(socket, true);
  missedPongs.set(socket, 0);
  socket.on("pong", () => {
    alive.set(socket, true);
    missedPongs.set(socket, 0);
  });
}

/**
 * An account that is already connected just became a member of a server.
 *
 * `auth` sends every socket the voice rooms, live streams, music rows and
 * watch parties of the servers it belongs to, once. A server joined after
 * that, by invite or from the directory, was never described: its sidebar
 * showed empty voice channels until something in each room changed or the
 * page was reloaded, and a delta for a room the socket held nothing for was
 * refused as a gap. This sends the same catch-up, narrowed to the one server,
 * to every socket this account has on THIS instance. The event reaches the
 * other instances through the audience topic, so each one does the same for
 * its own sockets.
 *
 * Cheap where it does nothing: the bus cannot say which instance holds the
 * account's sockets, so every instance hears every join, and the per-account
 * index answers "none here" without walking the instance's connections or
 * touching the database. Where it does something, the rooms and parties are
 * read once and sent to all of the account's sockets together; the voice and
 * watch-party halves run independently, and a socket that fails to take a
 * frame is skipped without costing the others theirs.
 *
 * Fire and forget: the join has already committed and answered. The worst
 * case of a failure here is the old behaviour.
 */
async function catchUpNewMembership(
  userId: string,
  serverId: string,
): Promise<void> {
  const targets = socketsOfUser(userId);
  if (targets.length === 0) {
    return;
  }
  const user = getSocketUser(targets[0]!);
  if (!user) {
    return;
  }
  const channelIds = await listServerChannelIds(serverId);
  const results = await Promise.allSettled([
    sendAllVoiceRosters(targets, user, { channelIds }),
    catchUpWatchParties(targets, userId, { serverId }),
  ]);
  for (const result of results) {
    if (result.status === "rejected") {
      console.error("[ws] new-membership catch-up failed:", result.reason);
    }
  }
}

// Guarded for the same reason as the listener in `ws/voice.ts`: suites that
// mock `../services/servers.js` without this export would throw on the read.
try {
  onAudienceInvalidated(({ serverId, joinedUserId }) => {
    if (!serverId || !joinedUserId) {
      return;
    }
    void catchUpNewMembership(joinedUserId, serverId).catch((error) => {
      console.error("[ws] new-membership catch-up failed:", error);
    });
  });
} catch {
  // Mocked without this export.
}

export function handleWsConnection(socket: WebSocket, remoteKey: string) {
  let authenticated = false;
  let closed = false;
  // The ordering chain `onMessage` is queued onto — see the comment on
  // `socket.on("message", ...)` below for why this exists.
  let messageChain: Promise<void> = Promise.resolve();
  const connId = nextConnectionId();
  logEvent("ws.connect", { connId });

  // Per-connection budget. The address bucket above cannot distinguish clients
  // behind a shared proxy, so the real limit has to live on the socket itself.
  // Two buckets, general and WebRTC relay: see `frame-budget.ts` for why one
  // was hanging up mesh calls.
  const frameBudget = createFrameBudget(ROUTED_FRAME_TYPES);
  // Set once this socket has been closed for flooding. Frames already in
  // flight keep arriving until the close handshake completes (91 of them on
  // one socket in production), and each used to be parsed, refused again and
  // logged again. The verdict is already in; drop them.
  let floodClosed = false;

  trackSocketLiveness(socket);

  const authTimeout = setTimeout(() => {
    if (!authenticated) {
      logEvent("ws.authTimeout", { connId });
      socket.close(4401, "Auth timeout");
    }
  }, AUTH_TIMEOUT_MS);

  async function onMessage(data: unknown) {
    if (floodClosed) {
      return;
    }
    if (!socketLimiter.take(remoteKey)) {
      // Say so rather than dropping the frame on the floor. A silently
      // discarded message leaves the client waiting on a reply that is never
      // coming, and when the frame was `auth` it waits the full auth timeout
      // and is then closed with 4401 — which blames a credential problem for
      // what is actually backpressure. Closing here hands the client something
      // its reconnect-with-backoff already knows how to answer.
      //
      // Worth knowing why this is reachable at all: the bucket is keyed on the
      // client address, so behind a proxy without TRUST_PROXY set it is one
      // bucket shared by *every* client. A launch-day burst of legitimate
      // joins can empty it — measured at roughly 300 simultaneous joiners,
      // since each sends both an `auth` and a `join-channel`. That is an
      // argument for setting TRUST_PROXY, not for failing quietly.
      logEvent("ws.addressLimit", { connId });
      socket.close(4429, "Too many messages");
      return;
    }
    // Parsed BEFORE the per-connection budget, because the budget depends on
    // what the frame is. The address bucket above still runs first, and a
    // socket that overdraws either bucket below is closed, so the parse work a
    // flooder can buy is bounded by one bucket's burst.
    let parsed: unknown;
    let parsedOk = true;
    try {
      parsed = JSON.parse(String(data));
    } catch {
      parsedOk = false;
    }
    const frameType =
      parsedOk && typeof parsed === "object" && parsed !== null
        ? (parsed as { type?: unknown }).type
        : undefined;
    const exhausted = frameBudget.take(
      typeof frameType === "string" ? frameType : undefined,
    );
    if (exhausted) {
      // Sustained flooding from one socket is not a client we want to keep.
      // Say which bucket and what filled it: the old line said neither, and
      // a week of them could not tell a flood from a mesh call joining.
      floodClosed = true;
      logEvent("ws.flood", {
        connId,
        userId: getSocketUser(socket)?.id,
        bucket: exhausted,
        inVoice: isSocketInVoice(socket),
        recent: frameBudget.recentSummary(),
      });
      socket.close(4429, "Too many messages");
      return;
    }
    if (!parsedOk) {
      return;
    }

    if (!authenticated) {
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        (parsed as { type?: string }).type !== "auth" ||
        typeof (parsed as { token?: string }).token !== "string"
      ) {
        socket.close(4401, "Auth required");
        return;
      }

      const token = (parsed as { token: string }).token;
      // Optional wire features this build understands (`sockets.ts`).
      // Deliberately hand-parsed rather than schema-validated: `auth` has
      // never been through zod, a junk `caps` must not cost the socket its
      // connection, and an entry the server does not recognise is simply not
      // in the set. Bounded so a hostile client cannot make the server hold an
      // arbitrary list per socket.
      const declared = (parsed as { caps?: unknown }).caps;
      const caps = Array.isArray(declared)
        ? declared.filter((cap): cap is string => typeof cap === "string").slice(0, 16)
        : [];
      // What the client says about itself, if it says anything. Nothing
      // sends this yet; an app can start with no server release
      // (`lib/client-agent.ts`). Only enum platforms and plain versions
      // survive the parse.
      const declaredClient = (parsed as { client?: unknown }).client;
      const authHeader =
        isDevAuthBypassEnabled() && token === DEV_AUTH_TOKEN
          ? `Bearer ${DEV_AUTH_TOKEN}`
          : `Bearer ${token}`;

      // ADMISSION (`lib/admission.ts`): a socket's arrival work, from
      // verifying the token to the voice rosters, runs inside one slot of a
      // small gate, so a reconnect herd queues HERE, in arrival order,
      // instead of on the pg pool where it would compete with every
      // established socket and HTTP request. The frame chain of THIS socket
      // waits for exactly what it waited for before (the rosters).
      let rostersSent: () => void = () => {};
      const ready = new Promise<void>((resolve) => {
        rostersSent = resolve;
      });
      void wsAuthGate
        .run(() =>
          runWithRoute("ws auth", () =>
            arriveAuthenticated(authHeader, caps, declaredClient, rostersSent),
          ),
        )
        .catch((error: unknown) => {
          console.error("[ws] auth arrival failed:", error);
        })
        // Whatever happened (refused, closed while queued, threw), the
        // socket's next frame must not wait forever on a roster never sent.
        .finally(() => rostersSent());
      await ready;
      return;
    }

    // `null`, a number or an array parses fine and has no `type`.
    if (typeof parsed !== "object" || parsed === null) {
      return;
    }
    const type = (parsed as { type?: unknown }).type;
    if (typeof type !== "string") {
      return;
    }

    // Application-level keepalive. Browsers answer protocol pings transparently
    // but expose no event for it, so the client cannot detect a half-open
    // socket without a round trip it can observe.
    if (type === "ping") {
      socket.send(JSON.stringify({ type: "pong" }));
      return;
    }

    const session = getAuthenticatedSocket(socket);
    if (!session) {
      return;
    }
    // Somebody doing something counts a tab left open across midnight on the
    // day it is used again. A Map lookup when already noted today.
    if (ACTIVITY_FRAME_TYPES.has(type)) {
      userActivity.note(session.user.id);
    }

    if (CHAT_MESSAGE_TYPES.has(type)) {
      await runWithRoute(`ws ${type}`, () => handleChatMessage(session, parsed));
      return;
    }
    if (VOICE_MESSAGE_TYPES.has(type)) {
      await runWithRoute(`ws ${type}`, () => handleVoiceMessage(session, parsed));
    }
  }

  /**
   * Everything `auth` does on the critical path once the frame is parsed:
   * verify, register, `ready`, the voice rosters. `onRostersSent` fires when
   * the rosters are out, which is the point the socket's next frame may run
   * (unchanged from before the gate), and is also where the admission slot
   * is given back.
   */
  async function arriveAuthenticated(
    authHeader: string,
    caps: string[],
    declaredClient: unknown,
    onRostersSent: () => void,
  ): Promise<void> {
    // Queued behind a herd and gone before its turn: nothing to do for it.
    if (closed || socket.readyState !== 1) {
      return;
    }
    let resolved: Awaited<ReturnType<typeof resolveAuthUser>>;
    try {
      resolved = await resolveAuthUser(authHeader);
    } catch (error) {
      if (!(error instanceof DatabaseUnavailableError)) {
        throw error;
      }
      // Refused because the database is, not because of who is asking. Left
      // open, the socket would sit until the auth timeout closed it with 4401,
      // which every client reads as a sign-in that is no longer good.
      logEvent("ws.authDatabaseUnavailable", { connId });
      socket.close(TRY_AGAIN_LATER, "Database unavailable");
      return;
    }
    if (!resolved) {
      logEvent("ws.authFail", { connId });
      socket.close(4401, "Unauthorized");
      return;
    }

    // Verification is async; the socket may have closed meanwhile. Registering
    // it now would leave a dead entry in the map forever, because the close
    // handler already ran.
    if (closed || socket.readyState !== 1) {
      return;
    }

    authenticated = true;
    clearTimeout(authTimeout);
    setAuthenticatedSocket(socket, resolved.user, caps);
    // `caps` on the auth line is how an operator can tell, from the logs of
    // a real deploy, whether clients are actually negotiating a new wire
    // feature or whether the server is quietly serving everybody the old
    // frames. Empty for every build that predates the field.
    logEvent("ws.auth", {
      connId,
      userId: resolved.user.id,
      caps: caps.length > 0 ? caps.join(",") : undefined,
    });
    // Deliberately not awaited before `ready`: it reads one row to find out
    // whether this account asked to be invisible or do-not-disturb, and
    // `ready` must not wait on a preference lookup. Until it resolves the
    // socket is absent from the status registry, which reads as offline: the
    // safe direction, and the reason `registerStatusSocket` resolves the
    // manual status *before* it makes the connection visible rather than after.
    void registerStatusSocket(socket, resolved.user.id).catch((error) => {
      console.error("[ws] status registration failed:", error);
    });
    // Where this account was just seen, for picking the SFU region of its
    // servers' voice rooms (`voice/region-audience.ts`). Country only,
    // throttled, never throws, and a no-op without `LIVEKIT_REGIONS`.
    void recordUserCountry(resolved.user.id, socketCountry(socket));
    // Opened the app today, for the dashboard's actives and retention
    // (`services/user-activity.ts`). A Map.set; flushed once a minute.
    userActivity.note(resolved.user.id);
    // Which app this was, for support (`services/client-platforms.ts`).
    // Families only, a Map.set, flushed once a minute.
    clientPlatforms.note(resolved.user.id, socketClient(socket, declaredClient));
    // A host reconnecting stops the grace clock on their live party, and a
    // client connecting mid-show is told about every party it may see. Neither
    // holds up `ready`, and the worst case is a sidebar block that arrives
    // with the next state change. Bounded by their own gate rather than this
    // socket's arrival slot: the party catch-up is a query per server, and a
    // new arrival must never wait for an earlier one's background reads.
    //
    // Both wait their turn in the background gate, never over its limit, and
    // both do nothing if this socket closed while they waited. That check is
    // what makes queueing the host half safe: run late after the socket had
    // closed, it would stop a host-gone clock the close path had just started
    // for a host who really is gone. Run while the socket is open, it is the
    // same write it always was, and a close after it starts the clock as
    // before. The host half waits as long as it takes (it is one UPDATE, and
    // a host left on a running clock would lose the party in five minutes);
    // the party catch-up, a read per server for a sidebar block, is dropped
    // after 10 s, because a backlog of it released at once is the burst this
    // gate is for.
    const stillOpen = () => !closed && socket.readyState === 1;
    void wsBackgroundGate
      .run(
        async () => {
          if (stillOpen()) {
            await onHostSocketOpened(resolved.user.id);
          }
        },
        { maxWaitMs: 0 },
      )
      .catch((error: unknown) => {
        console.error("[watch-party] host reconnect failed:", error);
      });
    void wsBackgroundGate
      .run(
        async () => {
          if (stillOpen()) {
            await catchUpWatchParties(socket, resolved.user.id);
          }
        },
        { maxWaitMs: WS_CATCH_UP_MAX_WAIT_MS, onTimeout: "drop" },
      )
      .catch((error: unknown) => {
        console.error("[watch-party] catch-up failed:", error);
      });
    socket.send(JSON.stringify({ type: "ready" }));
    try {
      await sendAllVoiceRosters(socket, resolved.user);
    } finally {
      onRostersSent();
    }
  }

  socket.on("message", (data) => {
    // FIFO PER SOCKET. Each `message` event used to spawn its own
    // fire-and-forget `onMessage(data)`, with no ordering guarantee between
    // two frames from the SAME connection once either one `await`s: a client
    // that sends `join-voice-room` immediately followed by `set-watch-party`
    // (the real "Ir ao vivo" flow, and every WS test harness that does not
    // wait for `welcome` before its next send) could have the second frame's
    // handler run to completion, read `socketToPeerId.get(socket)` and hit
    // the `!existingPeerId` early return, BEFORE the first frame's own
    // permission/channel-access awaits (`canAccessChannel`, `getChannel`,
    // `resolveMemberChannelPermissions`, ...) had registered the peer. The
    // write was then silently dropped: no error, no `voice.watchPartyStart`,
    // nothing a client or an operator could see. Same shape as pitfall 13 in
    // CLAUDE.md ("a fire-and-forget write is not an ordered write") and the
    // same fix as `dispatchChain` in `lib/bus-postgres.ts`: chain this
    // socket's messages onto one promise so the next frame's handler does not
    // start until the previous one has finished, in the order they arrived.
    // A throwing handler (e.g. transient DB error) must not become an
    // unhandled rejection — that kills the process and drops every client —
    // and must not wedge the chain for every later frame on this socket.
    //
    // EXCEPT THE KEEPALIVE. A `ping` orders against nothing, and queueing it
    // behind a frame whose handler is waiting on Postgres (a `set-voice-state`
    // awaiting its roster read while the pool times out, before the breaker
    // has opened) is how a socket that is perfectly alive misses the pongs
    // the client counts, and hangs itself up in the middle of a database
    // blip. For an authenticated socket `onMessage` reaches the ping branch
    // with no `await`, so running it outside the chain answers at once and
    // still spends the same rate-limit tokens.
    if (authenticated && isPingFrame(data)) {
      void onMessage(data).catch((error) => {
        console.error("[ws] ping handler failed:", error);
      });
      return;
    }
    // AND A SEND THE DATABASE WOULD REFUSE. The frames ahead of it may each be
    // waiting out a query sent before the breaker opened, so in the chain the
    // refusal arrives after the client has stopped waiting for it. Its first
    // read is refused in this same tick, so nothing is stored and there is
    // nothing to order.
    if (authenticated && isDatabaseRefusing() && isMessageCreateFrame(data)) {
      void onMessage(data).catch((error) => {
        console.error("[ws] message handler failed:", error);
      });
      return;
    }
    messageChain = messageChain
      .then(() => onMessage(data))
      .catch((error) => {
        console.error("[ws] message handler failed:", error);
      });
  });

  socket.on("error", (error: Error) => {
    logEvent("ws.error", { connId, message: error.message });
  });

  socket.on("close", (code: number, reason: Buffer) => {
    closed = true;
    clearTimeout(authTimeout);
    const user = getSocketUser(socket);
    logEvent("ws.close", {
      connId,
      userId: user?.id,
      code,
      reason: reason?.toString() || undefined,
      wasInVoice: isSocketInVoice(socket),
    });
    removeVoicePeerBySocket(socket);
    // An app session this socket was seated in holds the seat for the resume
    // window; a reload comes back to it.
    void handleAppSocketClose(socket).catch((error) => {
      console.error("[apps] socket close failed:", error);
    });
    // Before `deleteAuthenticatedSocket`, though it does not depend on it: the
    // status registry keeps its own socket→user index precisely so that closing
    // order can never leave a user stuck online because the identity was
    // forgotten first.
    unregisterStatusSocket(socket);
    deleteAuthenticatedSocket(socket);
    // AFTER the delete, and it has to be: the check is "does this person have
    // any socket left", and the one that just closed must already be out of
    // the map or a host closing their last tab looks like a host with a tab
    // open. Only a live party they host is affected.
    if (user) {
      void onHostSocketClosed(user.id).catch((error) => {
        console.error("[watch-party] host disconnect failed:", error);
      });
    }
  });
}

/**
 * Proxies (Railway, Cloudflare) drop idle WebSocket connections. Pinging keeps
 * them open and detects half-open sockets that never fired `close`.
 *
 * THIS IS THE REAPER THE PROCESS ACTUALLY RUNS, and saying so is not
 * decoration: until 2026-09-08 it was not. `index.ts` carried its own inline
 * copy of this loop with a one-strike rule, and this function, along with
 * `MAX_MISSED_PONGS`, `trackSocketLiveness` and the whole of
 * `heartbeat.test.ts`, was dead code. The two-strike fix written the night of
 * the moonkase stream was tested, merged, and never once executed in
 * production. Anything that changes reaping belongs here, and here only.
 */
export function startHeartbeat(
  clients: Iterable<WebSocket>,
  intervalMs = HEARTBEAT_INTERVAL_MS,
  onTick: () => void = () => {},
): () => void {
  const timer = setInterval(() => {
    // A free ride on a loop that already runs: `index.ts` samples the pool
    // high-water marks here, because on a quiet server nothing else does.
    onTick();
    for (const socket of clients) {
      if (alive.get(socket) === false) {
        const missed = (missedPongs.get(socket) ?? 0) + 1;
        missedPongs.set(socket, missed);
        if (missed >= MAX_MISSED_PONGS) {
          // Log the reap so a mystery "kicked out" can be traced to missed
          // pongs rather than a real close. `missed` is here because the whole
          // point of the change is that one is not enough, and a future
          // argument about the threshold should be able to read the number
          // that actually applied.
          logEvent("ws.heartbeatTerminate", {
            userId: getSocketUser(socket)?.id,
            missed,
          });
          socket.terminate();
          continue;
        }
        // Still inside the grace window: ping again rather than waiting a whole
        // interval in silence, and leave `alive` false so an unanswered second
        // ping is what ends it.
        try {
          socket.ping();
        } catch {
          socket.terminate();
        }
        continue;
      }
      alive.set(socket, false);
      try {
        socket.ping();
      } catch {
        socket.terminate();
      }
    }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

/**
 * A cheap test for the application keepalive frame, `{"type":"ping"}`, that
 * never parses anything larger than the frame could possibly be.
 */
export function isPingFrame(data: unknown): boolean {
  const text =
    typeof data === "string"
      ? data
      : Buffer.isBuffer(data) && data.length <= 64
        ? data.toString()
        : null;
  if (text === null || text.length > 64 || !text.includes("ping")) {
    return false;
  }
  try {
    const parsed = JSON.parse(text) as { type?: unknown };
    return typeof parsed === "object" && parsed !== null && parsed.type === "ping";
  } catch {
    return false;
  }
}

/** Only asked while the database is refusing queries, so the parse is rare. */
function isMessageCreateFrame(data: unknown): boolean {
  try {
    const parsed = JSON.parse(String(data)) as { type?: unknown } | null;
    return parsed?.type === "message-create";
  } catch {
    return false;
  }
}
