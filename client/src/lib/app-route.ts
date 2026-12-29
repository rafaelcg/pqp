import {
  connectionCallbackPath,
  connectionProviderFromPath,
  type ConnectionProvider,
} from "@pqp/shared";
import { isYearRecapPath, YEAR_RECAP_PATH } from "./year-recap-path";

/**
 * Deep-link / shareable-URL routing for the app shell.
 *
 * The desktop shell maps `pqp://…` → `/app/…` (see electron/main.js) and the web
 * client uses the same paths directly, so both entry points share this parser.
 *
 *   /app                                → null (default landing)
 *   /app/server/<serverId>              → { kind: "channel", serverId }
 *   /app/server/<serverId>/home         → same: a server URL with no channel
 *                                         lands on the Baú when it is on (the
 *                                         path a new-post push carries; the
 *                                         phones parse `/home` as the Baú)
 *   /app/server/<sid>/channel/<cid>     → { kind: "channel", serverId, channelId }
 *   /app/server/<sid>/channel/<cid>/message/<mid>
 *                                       → …and highlight that message
 *   /app/server/<sid>/channel/<forumId>/post/<postId>
 *                                       → …the forum, with that post open
 *   /app/server/<sid>/channel/<jamId>/song/<songId>
 *                                       → …the Jam, with that song open
 *   /app/server/<sid>/bau               → { kind: "home", serverId, postId: null }
 *   /app/server/<sid>/bau/<postId>      → { kind: "home", serverId, postId }
 *   /app/dm                             → { kind: "conversation", channelId: null }
 *   /app/dm/<channelId>                 → { kind: "conversation", channelId }
 *   /app/dm/<cid>/message/<mid>         → …and highlight that message
 *   /app/invite/<code>                  → { kind: "invite", code }
 *   /app/connections/callback/<provider>
 *                                       → { kind: "connection-callback", provider }
 *
 * A conversation is addressed by channel id alone. It has no server to scope it
 * with, which is exactly why it needs a form of its own: `/app/server/<sid>/…`
 * cannot name it, and there is no id to put in place of `<sid>`.
 */

export type AppRouteTarget =
  | {
      kind: "channel";
      serverId: string;
      channelId: string | null;
      messageId: string | null;
      /**
       * A forum post open over its forum (`channelId` is the forum). A post
       * is a thread channel of its own, but it is addressed through the
       * forum because the forum is what the sidebar and the back button know.
       */
      postId: string | null;
      /**
       * A Jam song open on its wall (`channelId` is the jam channel), the same
       * shape as the forum's post. A song is not a channel; it is addressed
       * through the Jam because the Jam is what the sidebar knows.
       */
      songId: string | null;
    }
  | {
      kind: "conversation";
      /** Null for the conversation list with nothing open in it. */
      channelId: string | null;
      messageId: string | null;
    }
  | {
      /**
       * The server's Baú (Community Home), optionally scrolled to one post.
       * The Baú is not a channel, so it has a segment of its own.
       */
      kind: "home";
      serverId: string;
      postId: string | null;
    }
  | { kind: "invite"; code: string }
  | { kind: "connection-callback"; provider: ConnectionProvider };

export function parseAppRoute(pathname: string): AppRouteTarget | null {
  const segments = pathname.replace(/^\/+|\/+$/g, "").split("/");
  if (segments[0] !== "app") {
    return null;
  }

  const [, section, first, nested, second, deeper, third] = segments;

  if (section === "invite" && first) {
    return { kind: "invite", code: decodeURIComponent(first) };
  }

  if (section === "connections" && first === "callback" && nested && !second) {
    const provider = connectionProviderFromPath(
      `/app/connections/callback/${nested}`,
    );
    if (provider) {
      return { kind: "connection-callback", provider };
    }
  }

  if (section === "dm") {
    const channelId = first ? decodeURIComponent(first) : null;
    return {
      kind: "conversation",
      channelId,
      messageId:
        channelId && nested === "message" && second
          ? decodeURIComponent(second)
          : null,
    };
  }

  if (section === "server" && first && nested === "bau" && !deeper) {
    return {
      kind: "home",
      serverId: decodeURIComponent(first),
      postId: second ? decodeURIComponent(second) : null,
    };
  }

  if (section === "server" && first) {
    const channelId =
      nested === "channel" && second ? decodeURIComponent(second) : null;
    return {
      kind: "channel",
      serverId: decodeURIComponent(first),
      channelId,
      messageId:
        channelId && deeper === "message" && third
          ? decodeURIComponent(third)
          : null,
      postId:
        channelId && deeper === "post" && third
          ? decodeURIComponent(third)
          : null,
      songId:
        channelId && deeper === "song" && third
          ? decodeURIComponent(third)
          : null,
    };
  }

  return null;
}

/**
 * A `/app/server/<id>` URL is not proof of membership. After a local DB wipe,
 * or a shared link to a community the viewer is not in, that id 404s as
 * "Server not found". Opening it anyway left the selection on the dead id
 * while the previous server's channels stayed on screen.
 */
export function pickOpenableServer(
  requestedId: string,
  knownIds: readonly string[],
): { serverId: string; usedFallback: boolean } | null {
  if (knownIds.includes(requestedId)) {
    return { serverId: requestedId, usedFallback: false };
  }
  const first = knownIds[0];
  if (!first) {
    return null;
  }
  return { serverId: first, usedFallback: true };
}

/** Inverse of {@link parseAppRoute} for the channel case. */
export function channelRoutePath(
  serverId: string,
  channelId?: string | null,
): string {
  const base = `/app/server/${encodeURIComponent(serverId)}`;
  return channelId ? `${base}/channel/${encodeURIComponent(channelId)}` : base;
}

/**
 * A forum post's shareable address: the forum, with the post open on top.
 * What "Copiar link" copies and what the address bar shows while a post is
 * open, so a refresh or a pasted link lands on the same post.
 */
export function forumPostRoutePath(
  serverId: string,
  forumId: string,
  postId: string,
): string {
  return `${channelRoutePath(serverId, forumId)}/post/${encodeURIComponent(postId)}`;
}

/**
 * A Jam song's shareable address: the Jam, with the song open on its wall.
 * What the address bar shows while a song is open, so a refresh or a pasted
 * link lands on the same song. The phones build the same path.
 */
export function jamSongRoutePath(
  serverId: string,
  jamId: string,
  songId: string,
): string {
  return `${channelRoutePath(serverId, jamId)}/song/${encodeURIComponent(songId)}`;
}

/** Inverse of {@link parseAppRoute} for the Baú case. */
export function homeRoutePath(serverId: string, postId?: string | null): string {
  const base = `/app/server/${encodeURIComponent(serverId)}/bau`;
  return postId ? `${base}/${encodeURIComponent(postId)}` : base;
}

/** Inverse of {@link parseAppRoute} for the conversation case. */
export function conversationRoutePath(channelId?: string | null): string {
  return channelId ? `/app/dm/${encodeURIComponent(channelId)}` : "/app/dm";
}

/** Past this, a link's stamp belongs to a history entry being revisited. */
const LINK_STAMP_TTL_MS = 10_000;

/** Router state a link to a message carries: when it was followed. */
export interface MessageLinkState {
  linkedAt: number;
}

/** State for `navigate` when the reader follows a link to a message. */
export function messageLinkState(now: number = Date.now()): MessageLinkState {
  return { linkedAt: now };
}

/**
 * When the link that produced this address was followed. The router applies
 * a navigation in a transition, so the app can see the new address well after
 * the click, and a send in between must still count as newer than the link.
 * A stamp older than `LINK_STAMP_TTL_MS` is a history entry being revisited,
 * not the click that made it, so the time is now.
 */
export function linkFollowedAt(state: unknown, now: number = Date.now()): number {
  const linkedAt =
    state && typeof state === "object"
      ? (state as Partial<MessageLinkState>).linkedAt
      : undefined;
  if (
    typeof linkedAt === "number" &&
    linkedAt <= now &&
    now - linkedAt < LINK_STAMP_TTL_MS
  ) {
    return linkedAt;
  }
  return now;
}

/**
 * Permalink to one message. Carries the server id as well as the channel id:
 * without it the recipient has no way to load the channel, which is why the
 * `/app/channel/…` form this replaced resolved to nothing.
 *
 * A null `serverId` means a conversation, which is already addressable by its
 * channel id alone. Nullable rather than a second function so no caller has to
 * ask which kind of channel it is holding before it can link to a message in it.
 */
export function messageRoutePath(
  serverId: string | null,
  channelId: string,
  messageId: string,
): string {
  const base = serverId
    ? channelRoutePath(serverId, channelId)
    : conversationRoutePath(channelId);
  return `${base}/message/${encodeURIComponent(messageId)}`;
}

/**
 * Where Clerk should drop somebody after they sign in or sign up, given the
 * `/app/…` URL they were trying to reach.
 *
 * THIS FIXES A LOST INVITE, which is the worst bug in the product's growth path.
 * The signed-out gate used to hand Clerk a hardcoded `/app`. So the one journey
 * that brings new people in — a friend sends `pqp.gg/app/invite/<code>`, they
 * click it, they have no account — ran: gate → Clerk sign-up → `/app`. The code
 * was in the URL and the URL was thrown away, so the new account arrived at the
 * emptiest screen in the app with no memory of why it came, and the friend who
 * sent the link had to be asked to send it again. Every invite to somebody who
 * was not already a user died here.
 *
 * Returning the path unchanged is the whole fix; it is a function rather than an
 * inline expression so that "does an invite survive sign-up" is a unit test
 * instead of something only a hosted Clerk round-trip can answer.
 *
 * Only ever returns a path under `/app`. It is interpolated into an auth
 * redirect, and a redirect target taken from the address bar is exactly the
 * shape an open-redirect wants to be — so anything that is not an `/app` path
 * this build recognises falls back to `/app` rather than being echoed back.
 * `parseAppRoute` returning non-null is that recognition: it means the string
 * matched one of the known route forms and nothing else got through.
 */
export function signedOutRedirectPath(pathname: string): string {
  // The Retrospectiva is a layer over the app and not a route form of its own.
  if (isYearRecapPath(pathname)) {
    return YEAR_RECAP_PATH;
  }
  const target = parseAppRoute(pathname);
  if (!target) {
    // `/app` itself parses to null, and so does anything unrecognised. Both
    // want the same answer, and it is the one that was always used.
    return "/app";
  }
  if (target.kind === "invite") {
    return `/app/invite/${encodeURIComponent(target.code)}`;
  }
  if (target.kind === "connection-callback") {
    return connectionCallbackPath(target.provider);
  }
  // A shared Baú post: dropping the post id here would sign somebody up for a
  // link that promised one specific thing and land them on the server's door.
  if (target.kind === "home") {
    return homeRoutePath(target.serverId, target.postId);
  }
  // Both remaining kinds can carry a message permalink, and that is the form
  // people actually paste at each other — dropping the message id here would
  // land them in the right channel at the wrong end of the scrollback.
  if (target.kind === "conversation") {
    return target.channelId && target.messageId
      ? messageRoutePath(null, target.channelId, target.messageId)
      : conversationRoutePath(target.channelId);
  }
  if (target.channelId && target.postId) {
    return forumPostRoutePath(target.serverId, target.channelId, target.postId);
  }
  if (target.channelId && target.songId) {
    return jamSongRoutePath(target.serverId, target.channelId, target.songId);
  }
  return target.channelId && target.messageId
    ? messageRoutePath(target.serverId, target.channelId, target.messageId)
    : channelRoutePath(target.serverId, target.channelId);
}
