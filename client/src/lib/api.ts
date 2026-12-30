import type {
  CreateServerBotRequest,
  ServerBotDto,
  BotTestRequest,
  BotTestResponse,
  ServerBotOverview,
  ServerBotsConfig,
  UpdateServerBotRequest,
  ForumPostDetailResponse,
  ForumSettings,
  ForumTag,
  PutForumTagsRequest,
  UpdateForumSettingsRequest,
  VoiceAudienceResponse,
  DiscordImportArrivals,
  ChannelType,
  ChannelLayoutConfig,
  ChannelLayoutInput,
  StreamAlertSetting,
  MusicResolved,
  AcquisitionInput,
  AgeCheckResponse,
  Attachment,
  AttachmentUrlResponse,
  VoiceNoteTranscriptResponse,
  AuditLogPage,
  AvatarConfig,
  BlockListResponse,
  BulkDeleteMessagesRequest,
  BulkDeleteMessagesResponse,
  Channel,
  ChannelUnread,
  ClaimCommunityHomeMediaRequest,
  ClaimCommunityHomeMediaResponse,
  CommunityHomeComment,
  CommunityHomeCommentsResponse,
  CommunityHomeConfig,
  CommunityHomeUnreadAllResponse,
  CommunityHomeLatestResponse,
  CommunityHomeUnreadResponse,
  PinCommunityHomePostRequest,
  ServerCommunityHomeConfig,
  UpdateServerCommunityHomeConfig,
  CommunityHomeLikeResponse,
  CommunityHomePostCard,
  BauFollow,
  BauFollowDestinations,
  BauFollowState,
  BauFollowers,
  CreateBauFollowRequest,
  UpdateBauFollowRequest,
  CommunityHomePostResponse,
  ShareCommunityHomePostRequest,
  CommunityHomePostsResponse,
  CommunityHomePostTranslationsResponse,
  CommunityHomeCaptionsResponse,
  CreateCommunityHomeCommentRequest,
  CreateCommunityHomeMediaUploadRequest,
  CreateCommunityHomeMediaUploadResponse,
  CreateCommunityHomePostRequest,
  ScheduleCommunityHomePostRequest,
  UpdateCommunityHomePostRequest,
  CommunityConfig,
  CommunityJoinVia,
  CommunityPage,
  CommunityListingNudge,
  CommunitySettings,
  CommunitySummary,
  ConnectionConfig,
  ConnectionProvider,
  ConnectionVisibility,
  OwnConnection,
  VisibleConnection,
  ProfileAchievement,
  UpdateCommunityRequest,
  CreateAttachmentRequest,
  CreateAvatarUploadRequest,
  CreateAvatarUploadResponse,
  CreateGifAttachmentRequest,
  CreateAttachmentResponse,
  CreateUserBannerUploadRequest,
  CreateUserBannerUploadResponse,
  DmListResponse,
  DmPrivacy,
  DmSummary,
  DiscordImportPlan,
  DiscordMergePlan,
  DiscordMergePreview,
  Gif,
  Invite,
  MemberTimeout,
  Message,
  MessageSearchResponse,
  CreateFeedbackRequest,
  CreateReportRequest,
  FeedbackItem,
  PublicBauPostResponse,
  PublicCommunity,
  PublicProfile,
  PublicUser,
  AllReportPage,
  Report,
  ReportAttachmentReveal,
  ReportContext,
  ReportPage,
  ReportStatus,
  ReportSummaryPage,
  ResolveReportRequest,
  Server,
  ServerImageConfig,
  ServerEmoji,
  ServerEmojiList,
  CreateServerEmojiUploadRequest,
  CreateServerEmojiUploadResponse,
  ServerImageKind,
  CreateServerImageUploadRequest,
  CreateServerImageUploadResponse,
  ThreadSummary,
  User,
  UserBannerConfig,
  UserBannerUrlResponse,
  UserPreferences,
  UserSearchResponse,
  UserStatus,
  VoiceBackendType,
  VoiceRoomTransport,
  VoiceSessionInfo,
  LiveHlsStream,
  Webhook,
  RoleSystemKey,
  OutgoingWebhook,
  AutomodRule,
  BaselineStatus,
  CreateAutomodRuleInput,
  UpdateAutomodRuleInput,
  JoinInviteResponse,
  PublicInvitePreview,
  CreateForwardRequest,
  CreateForwardResponse,
  ForwardDestinations,
} from "@pqp/shared";
import { noteInviteCall } from "@/lib/invite-call";
import {
  LIVE_PREVIEW_ENDED_ERROR,
  livePreviewListingSchema,
  livePreviewStartResponseSchema,
  publicInvitePreviewSchema,
  type LivePreviewListing,
  type LivePreviewStartResponse,
} from "@pqp/shared";
import { getApiBaseUrl } from "./utils";
import { takePublicPostEmbed } from "./community-home/public-post-embed";
import {
  noteCrowdEvent,
  parseRetryAfterMs,
  rememberStartSpread,
} from "./reconnect-jitter";
import type { AppRouteTarget } from "./app-route";
import {
  channelsPrefetchKey,
  messagesPrefetchKey,
  putBootPrefetch,
  takeOrFetch,
} from "./boot-prefetch";

const API_TIMEOUT_MS = 12_000;

/**
 * Clerk session tokens expire after about a minute. The app used to capture one
 * token at bootstrap and reuse it for every later call, so any action taken more
 * than a minute into a session failed with "Unauthorized". Nothing holds a token
 * any more: every request asks the provider, which returns Clerk's cached token
 * and refreshes it when needed.
 */
type TokenProvider = (options?: { forceRefresh?: boolean }) => Promise<
  string | null
>;

let tokenProvider: TokenProvider = async () => null;

export function setAuthTokenProvider(provider: TokenProvider): void {
  tokenProvider = provider;
}

/**
 * The raw Bearer token, for the rare caller that cannot go through
 * `apiFetch` -- today only hls.js's `xhrSetup`, which needs the header on a
 * request it issues itself against the signed HLS playlist proxy.
 */
export async function getAuthToken(
  options?: Parameters<TokenProvider>[0],
): Promise<string | null> {
  return tokenProvider(options);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /**
     * The server's `Retry-After`, in ms, when it sent one — the DB circuit
     * breaker answers a saturated pool with `503 database_unavailable` and
     * `Retry-After: 5`. Callers that auto-retry (the cold bootstrap) honor it
     * as a floor so a recovery wave does not re-saturate the pool. null when
     * absent or unparseable.
     */
    readonly retryAfterMs: number | null = null,
    /**
     * The whole parsed failure body, when there was one, for the rare caller
     * that needs more than the sentence. `POST .../watch-parties` answers a
     * 409 with `blockingParty` so the client can open the party that is in
     * the way instead of printing a sentence about a party the person cannot
     * find. Unknown on purpose: every reader narrows what it needs.
     */
    readonly details: unknown = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/** Every message `apiUnreachableMessage` has produced, so a screen can tell them apart. */
const unreachableMessages = new Set<string>();

function apiUnreachableMessage(cause?: string): string {
  const base = getApiBaseUrl();
  const message = !base
    ? cause ??
      "No API backend at this origin. Host the API (e.g. Railway) and set VITE_API_URL / VITE_WS_URL, then rebuild."
    : cause ?? `Cannot reach API at ${base}`;
  unreachableMessages.add(message);
  return message;
}

/**
 * True when `message` is one of the English "cannot reach the API" lines this
 * module builds. The boot failure screen shows the reader's own sentence in
 * its place under the redesign and keeps the line for self-hosters.
 */
export function isApiUnreachableMessage(message: string): boolean {
  return unreachableMessages.has(message);
}

async function request(
  path: string,
  options: RequestInit,
  token: string | null,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), API_TIMEOUT_MS);

  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener("abort", () => controller.abort(), {
        once: true,
      });
    }
  }

  try {
    return await fetch(`${getApiBaseUrl()}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    });
  } finally {
    window.clearTimeout(timeoutId);
  }
}

/**
 * The token provider is Clerk's own `getToken`, and it makes its own network
 * call to Clerk's Frontend API whenever the cached JWT needs refreshing
 * (Clerk sessions last about a minute — see the note on `TokenProvider`
 * above). A blip reaching Clerk throws a `TypeError` exactly like a blip
 * reaching pqp's API does, and `apiFetch` used to catch both the same way,
 * so a failed *token* refresh was reported to the person as "Network error
 * reaching API" — which is what let a moderator mute someone and then find
 * every unmute attempt refused with that message: the mute had gone out on
 * a token Clerk had already cached, and by the time the unmute click landed
 * a few seconds or minutes later the cache had aged out and needed a
 * refresh that, once, did not come back. `connection-doctor.ts` already
 * keeps this distinction for its own manual diagnostic (`token` is its own
 * check, separate from `api`); this gives every real request the same one
 * retry a transient Clerk hiccup deserves, and an honest message — naming
 * the session, not the API — when it still fails after that.
 */
async function resolveAuthToken(
  options?: Parameters<TokenProvider>[0],
): Promise<string | null> {
  try {
    return await tokenProvider(options);
  } catch {
    try {
      return await tokenProvider(options);
    } catch {
      throw new ApiError(
        0,
        "Could not verify your session. Check your connection and try again.",
      );
    }
  }
}

/**
 * Reads that ask the server for a SWITCH, not for data that moves with what the
 * person just did: the same answer for everybody who asks in the same moment.
 *
 * Several modules each ask for the same one at start-up (`/api/onboarding/config`
 * from the Discord notice and from the invite moment, `/api/fun/config` from the
 * nudge and from the retro look, `/api/push/config`, `/api/voice/config`, ...),
 * so one page load sent seven of them twice at the very same millisecond, each
 * with its own CORS preflight. Exact paths, no query, so a per-server variant
 * (`/api/live-hls/config?serverId=...`) is a different read.
 *
 * NOT in here, on purpose: anything a mutation can change (unread counts, lists,
 * messages, members). An in-flight read started before a mutation and shared with
 * a caller that asked after it would hand that caller the old answer.
 */
const SHARED_IN_FLIGHT_READS: ReadonlySet<string> = new Set([
  "/api/attachments/config",
  "/api/live-hls/config",
  "/api/share/config",
  "/api/voice/config",
  "/api/voice/backend",
  "/api/push/config",
  "/api/fun/config",
  "/api/onboarding/config",
  "/api/dms/config",
  "/api/forwards/config",
  "/api/forum/config",
  "/api/gifs/config",
  "/api/communities/config",
  "/api/community-home/config",
  "/api/connections/config",
]);

const inFlightReads = new Map<string, Promise<unknown>>();

/** Tests only: forget the reads in flight. */
export function resetInFlightReads(): void {
  inFlightReads.clear();
}

/**
 * Callers that ask for the same switch while one request for it is already out
 * share that request, and each gets its own copy of the answer. Nothing is kept
 * once it settles: the next ask is a real request, so a flag the operator flips
 * is seen on the very next read, exactly as before.
 */
export function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  // Only the plain read: a GET with no other option at all. A caller that passes
  // a signal can cancel (sharing its request would let it cancel somebody
  // else's read), and headers, a cache mode or anything else would be silently
  // dropped for every caller after the first.
  const plainGet = Object.keys(options).every(
    (key) =>
      key === "method" && (options.method ?? "GET").toUpperCase() === "GET",
  );
  if (!plainGet || !SHARED_IN_FLIGHT_READS.has(path)) {
    return apiFetchOnce<T>(path, options);
  }
  let shared = inFlightReads.get(path) as Promise<T> | undefined;
  if (!shared) {
    shared = apiFetchOnce<T>(path, options).finally(() => {
      inFlightReads.delete(path);
    });
    inFlightReads.set(path, shared);
  }
  return shared.then((answer) => structuredClone(answer));
}

async function apiFetchOnce<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  try {
    let token = await resolveAuthToken();
    let response = await request(path, options, token);

    // A 401 after a successful start almost always means the token aged out
    // mid-session. Refresh once and retry before surfacing an error.
    if (response.status === 401) {
      token = await resolveAuthToken({ forceRefresh: true });
      if (token) {
        response = await request(path, options, token);
      }
    }

    const contentType = response.headers.get("content-type") ?? "";
    // A gateway with no API behind it. (The API's own overload answer is a
    // JSON 503, noted below.)
    if (response.status === 502 || response.status === 504 || response.status >= 520) {
      noteCrowdEvent();
    }
    if (!contentType.includes("application/json")) {
      throw new ApiError(
        response.status,
        apiUnreachableMessage(
          "API returned a non-JSON response (static host has no /api).",
        ),
      );
    }

    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
      };
      // Not every 503 is trouble: a feature that is not configured answers one.
      if (body.error === "database_unavailable") {
        noteCrowdEvent();
      }
      throw new ApiError(
        response.status,
        body.error ?? "Request failed",
        parseRetryAfterMs(response.headers.get("Retry-After")),
        body,
      );
    }

    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof ApiError) {
      throw error;
    }
    if (error instanceof DOMException && error.name === "AbortError") {
      // Our own timeout. A caller cancelling its read says nothing about the
      // server, and screens do that on every ordinary load.
      if (!options.signal?.aborted) {
        noteCrowdEvent();
      }
      throw new ApiError(0, apiUnreachableMessage("API request timed out."));
    }
    if (error instanceof TypeError) {
      noteCrowdEvent();
      throw new ApiError(0, apiUnreachableMessage("Network error reaching API."));
    }
    throw error;
  }
}

function post<T>(path: string, body?: unknown, headers?: Record<string, string>) {
  return apiFetch<T>(path, {
    method: "POST",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    ...(headers ? { headers } : {}),
  });
}

function patch<T>(path: string, body: unknown) {
  return apiFetch<T>(path, { method: "PATCH", body: JSON.stringify(body) });
}

function put<T>(path: string, body: unknown) {
  return apiFetch<T>(path, { method: "PUT", body: JSON.stringify(body) });
}

function del<T>(path: string, body?: unknown) {
  return apiFetch<T>(path, {
    method: "DELETE",
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

// ------------------------------------------------------------------ profile

/** Also remembers whether the operator wants the next load spread out. */
export const fetchMe = async () => {
  const me = await apiFetch<User & { startSpread?: boolean }>("/api/me");
  rememberStartSpread(me?.startSpread === true);
  return me;
};

/** One-shot Clerk ticket for the Electron shell. Browser page only. */
export const mintDesktopHandoff = () =>
  post<{ ticket: string }>("/api/desktop/handoff");

export const updateMe = (body: {
  displayName?: string;
  username?: string;
  avatarUrl?: string | null;
  dmPrivacy?: DmPrivacy;
  handle?: string;
  /**
   * O recado. Absent leaves it alone, null clears it, a string sets it. The
   * settings form only puts this key in the body when the field was touched,
   * so an unrelated save cannot wipe a status the person never opened.
   */
  customStatus?: string | null;
  /** First-touch attribution, sent once after sign-up. See `lib/acquisition.ts`. */
  acquisition?: AcquisitionInput;
}) => patch<User>("/api/me", body);

// ---------------------------------------------------------- public profiles

/**
 * Somebody's public page, by handle — the one read in this file that works with
 * no session at all.
 *
 * `null` means 404, and 404 means two different things depending on who is
 * asking: "there is no page here" to the profile route, and "this @ is FREE" to
 * the claim landing. Both want the same call, so the absence is returned as a
 * value rather than thrown — a `try/catch` around an expected outcome is how
 * "available" ends up rendered as an error somewhere.
 *
 * Every other failure (429 from the debounced availability check, a network
 * drop, the API being down) still throws, because those are emphatically not
 * "available" and must never be shown as such.
 */
export async function fetchPublicProfile(
  handle: string,
  options: { signal?: AbortSignal } = {},
): Promise<PublicProfile | null> {
  try {
    const { profile } = await apiFetch<{ profile: PublicProfile }>(
      `/api/public/profiles/${encodeURIComponent(handle)}`,
      { signal: options.signal },
    );
    return profile;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

/**
 * A community's public page, by slug — the second read in this file that works
 * with no session at all.
 *
 * `null` means 404, and the 404 covers four things on purpose: no such slug,
 * not a community, suspended, and "this deployment has communities off". The
 * page renders one "não existe" for all four, which is the whole point of the
 * server answering them identically.
 *
 * Every other failure still throws, for `fetchPublicProfile`'s reason: a
 * network drop is emphatically not "there is no such community", and rendering
 * it as one would tell somebody their friend's link is dead when it is not.
 */
export async function fetchPublicCommunity(
  slug: string,
  options: { signal?: AbortSignal } = {},
): Promise<PublicCommunity | null> {
  try {
    const { community } = await apiFetch<{ community: PublicCommunity }>(
      `/api/public/communities/${encodeURIComponent(slug)}`,
      { signal: options.signal },
    );
    return community;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

/**
 * A Baú post's public page, by community slug and post id: the third read in
 * this file that works with no session. `GET /api/public/communities/:slug/posts/:postId`.
 *
 * `null` is the 404, and the server answers one 404 for every reason there is
 * (draft, members-only, deleted, no address, a flag off), so the page draws one
 * "not here" for all of them. Every other failure throws, for the reason
 * `fetchPublicCommunity` does: a network drop is not "this post is gone".
 */
export async function fetchPublicBauPost(
  slug: string,
  postId: string,
  options: { signal?: AbortSignal } = {},
): Promise<PublicBauPostResponse | null> {
  // The edge already asked for this post to write its card and put the answer
  // in the HTML: one API hit per page view instead of two. Only the first read
  // of a document; anything unusable falls through to the network.
  const embedded =
    typeof document === "undefined"
      ? null
      : takePublicPostEmbed(document, slug, postId);
  if (embedded) {
    return embedded;
  }
  try {
    return await apiFetch<PublicBauPostResponse>(
      `/api/public/communities/${encodeURIComponent(slug)}/posts/${encodeURIComponent(postId)}`,
      { signal: options.signal },
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

/**
 * Whether the signed-in person is already in a community, and its id, from a
 * PUBLIC page (`/c/<slug>/p/<id>`).
 *
 * Its own request with the token passed in, not `apiFetch`: the app's token
 * provider is installed by `App` (`setAuthTokenProvider`), which has not mounted
 * on a public page, so `apiFetch` would send no credential and read a 401 as
 * "not a member". Null on every failure (not signed in, banned, offline, the
 * route off): the caller's join button is the honest fallback for all of them.
 */
export async function lookupCommunityMembership(
  slug: string,
  getToken: () => Promise<string | null>,
): Promise<{ serverId: string; joined: boolean } | null> {
  try {
    const token = await getToken();
    if (!token) {
      return null;
    }
    const response = await fetch(
      `${getApiBaseUrl()}/api/communities/by-slug/${encodeURIComponent(slug)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    if (!response.ok) {
      return null;
    }
    const { community } = (await response.json()) as {
      community?: { id?: unknown; joined?: unknown };
    };
    if (typeof community?.id !== "string") {
      return null;
    }
    return { serverId: community.id, joined: community.joined === true };
  } catch {
    return null;
  }
}

/** One request per code per tab: the route is rate limited per IP. */
const invitePreviewCache = new Map<string, Promise<PublicInvitePreview | null>>();

/**
 * The server an invite opens, for the signed-out gate ("Você foi convidado
 * pra {server}"). `GET /api/public/invites/:code`, answered with
 * `{ invite: PublicInvitePreview }` (`publicInvitePreviewSchema`).
 *
 * NO AUTH HEADER, on purpose: a bare `fetch`, not `apiFetch`. The route is
 * public and sits before the Bearer resolution; a stale token must not be
 * able to turn a preview into a 401 (pitfall 16 in CLAUDE.md is that exact
 * shape).
 *
 * FEATURE-DETECTED, NOT ASSUMED. Every failure is "no preview", never an
 * error: 404 (unknown, revoked, expired, or an API without the route yet), 429
 * (the anon limiter), a network drop, or a body that is not the shape below.
 * The gate then shows its generic copy, and the flow still works, because the
 * sign-in redirect carries the code.
 *
 * Fetched once per code and remembered for the tab, so a remount (or React's
 * dev double-invoke) never costs a second request against the limiter.
 */
export function fetchPublicInvitePreview(
  code: string,
): Promise<PublicInvitePreview | null> {
  let pending = invitePreviewCache.get(code);
  if (!pending) {
    pending = fetch(
      `${getApiBaseUrl()}/api/public/invites/${encodeURIComponent(code)}`,
      { headers: { Accept: "application/json" } },
    )
      .then(async (response) =>
        response.ok ? parsePublicInvitePreview(await response.json()) : null,
      )
      .catch(() => null);
    invitePreviewCache.set(code, pending);
  }
  return pending;
}

// ------------------------------------------------ signed-out live preview

/**
 * Where a signed-out live preview was opened from: a community's public page
 * or a community invite. See `lib/live-preview.ts`.
 */
export type LivePreviewSource =
  | { kind: "community"; slug: string }
  | { kind: "invite"; code: string };

/**
 * What is live in a community right now, for a visitor with no account.
 * `GET /api/public/live-preview/communities/:slug` or `.../invites/:code`.
 *
 * NO AUTH HEADER, on purpose (a bare `fetch`), for `fetchPublicInvitePreview`'s
 * reason: a stale token must not be able to turn a public read into a 401.
 * Asked only when the page's own answer said `livePreview: true`, so with the
 * flag off this request is never made. A 404 is the server saying there is
 * nothing to preview here any more (flag off, community suspended or
 * unlisted, invite expired) and comes back as `"absent"`. Every other failure
 * (network, 429, 5xx, a body that does not parse) says nothing about the
 * party and comes back as `null`.
 */
export async function fetchLivePreviewListing(
  source: LivePreviewSource,
  options: { signal?: AbortSignal } = {},
): Promise<LivePreviewListing | "absent" | null> {
  const path =
    source.kind === "community"
      ? `/api/public/live-preview/communities/${encodeURIComponent(source.slug)}`
      : `/api/public/live-preview/invites/${encodeURIComponent(source.code)}`;
  try {
    const response = await fetch(`${getApiBaseUrl()}${path}`, {
      headers: { Accept: "application/json" },
      signal: options.signal,
    });
    if (response.status === 404) {
      return "absent";
    }
    if (!response.ok) {
      return null;
    }
    const parsed = livePreviewListingSchema.safeParse(await response.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** What a start request came back with, already sorted for the panel. */
export type LivePreviewStartResult =
  | { kind: "ok"; body: LivePreviewStartResponse }
  | { kind: "ended" }
  | { kind: "gone" }
  | { kind: "retry" };

/**
 * `POST /api/public/live-preview/start`. `ageConfirmed` is sent only after the
 * visitor's own device checked their date of birth; the date never leaves it.
 * Bare `fetch`, no auth header, for the reason above.
 */
export async function startLivePreview(input: {
  channelId: string;
  ticket: string | null;
}): Promise<LivePreviewStartResult> {
  let response: Response;
  try {
    response = await fetch(`${getApiBaseUrl()}/api/public/live-preview/start`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({
        channelId: input.channelId,
        ageConfirmed: true,
        ...(input.ticket ? { ticket: input.ticket } : {}),
      }),
    });
  } catch {
    return { kind: "retry" };
  }
  return classifyLivePreviewStart(response.status, await response.json().catch(() => null));
}

/** Pure, for the tests: how the panel should read a start answer. */
export function classifyLivePreviewStart(
  status: number,
  body: unknown,
): LivePreviewStartResult {
  if (status === 200) {
    const parsed = livePreviewStartResponseSchema.safeParse(body);
    return parsed.success ? { kind: "ok", body: parsed.data } : { kind: "retry" };
  }
  if (
    status === 403 &&
    body &&
    typeof body === "object" &&
    (body as { error?: unknown }).error === LIVE_PREVIEW_ENDED_ERROR
  ) {
    return { kind: "ended" };
  }
  // 404: not previewable or no longer live. 401: the flag went off
  // everywhere. Either way there is nothing to play, and asking again will not
  // change that.
  if (status === 404 || status === 401) {
    return { kind: "gone" };
  }
  return { kind: "retry" };
}

/** `{ invite: PublicInvitePreview }`, validated; anything else is no preview. */
export function parsePublicInvitePreview(body: unknown): PublicInvitePreview | null {
  if (!body || typeof body !== "object") {
    return null;
  }
  const parsed = publicInvitePreviewSchema.safeParse(
    (body as { invite?: unknown }).invite,
  );
  return parsed.success && parsed.data.serverName.trim() ? parsed.data : null;
}

/**
 * The signed-in half of `?add=<handle>`: turn a handle into somebody a friend
 * request can be sent to. Deliberately not on the public endpoint — see the
 * route comment on the server.
 */
export const lookupUserByHandle = (handle: string) =>
  apiFetch<{ user: PublicUser }>(
    `/api/users/by-handle/${encodeURIComponent(handle)}`,
  );

/** Patch of changed keys in, whole merged object out. */
export const updatePreferences = (body: UserPreferences) =>
  patch<{ preferences: UserPreferences }>("/api/me/preferences", body);

/**
 * The 18+ declaration. One per account — a second call answers 409, and the
 * client is not built to recover from that beyond re-reading `/api/me`, which
 * is the correct behaviour: there is nothing to retry.
 *
 * `dateOfBirth` is a bare `YYYY-MM-DD` calendar date. No timezone is sent and
 * none should be: the server decides the boundary, and a date carrying the
 * browser's offset is a date the browser could move.
 */
export const submitAgeCheck = (dateOfBirth: string) =>
  post<AgeCheckResponse>("/api/me/age-check", { dateOfBirth });

// -------------------------------------------------------------- avatar upload
//
// The same three-step dance attachments use — mint, PUT straight to storage,
// claim — for the same reason: the bytes never pass through the API. See
// `uploadAvatar` in lib/avatar-upload.ts for the whole sequence in one place.

/**
 * Whether this deployment can store an uploaded avatar, so the button can be
 * hidden rather than 503. Presets and typed URLs work either way, which is what
 * avatars were before uploads existed.
 */
export const fetchAvatarConfig = () =>
  apiFetch<AvatarConfig>("/api/avatars/config");

/**
 * Reserve a key and get a presigned PUT for it. The key is chosen by the server
 * from the *session's* user id, so nothing about the destination is negotiable
 * here — it comes back only so the claim can name the object.
 */
export const createAvatarUpload = (
  body: CreateAvatarUploadRequest,
  signal?: AbortSignal,
) =>
  apiFetch<CreateAvatarUploadResponse>("/api/me/avatar", {
    method: "POST",
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

/** The bytes are up: HEAD them server-side and make them the avatar. */
export const claimAvatar = (key: string, signal?: AbortSignal) =>
  apiFetch<{ user: User }>("/api/me/avatar/claim", {
    method: "POST",
    body: JSON.stringify({ key }),
    ...(signal ? { signal } : {}),
  });

/** Back to the monogram, and the object is dropped from the bucket. */
export const deleteAvatar = () =>
  apiFetch<{ user: User }>("/api/me/avatar", { method: "DELETE" });

// -------------------------------------------------------------- banner upload
//
// The strip across the top of `pqp.gg/@rafa`, through the same mint / PUT /
// claim dance and self-scoped exactly as an avatar is — the key carries the
// session's own user id, so nothing about the destination is negotiable here.

export const fetchUserBannerConfig = () =>
  apiFetch<UserBannerConfig>("/api/me/banner/config");

export const createUserBannerUpload = (
  body: CreateUserBannerUploadRequest,
  signal?: AbortSignal,
) =>
  apiFetch<CreateUserBannerUploadResponse>("/api/me/banner", {
    method: "POST",
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

/** The bytes are up: HEAD them server-side and make them the banner. */
export const claimUserBanner = (key: string, signal?: AbortSignal) =>
  apiFetch<{ user: User }>("/api/me/banner/claim", {
    method: "POST",
    body: JSON.stringify({ key }),
    ...(signal ? { signal } : {}),
  });

/** Back to the generated gradient; the object is dropped from the bucket. */
export const deleteUserBanner = () =>
  apiFetch<{ user: User }>("/api/me/banner", { method: "DELETE" });

/**
 * Somebody else's banner, for their profile card. Root-relative like an
 * avatar, so it goes through `resolveUploadedImageUrl` before it is an `src`.
 */
export const fetchUserBannerUrl = (userId: string) =>
  apiFetch<UserBannerUrlResponse>(
    `/api/users/${encodeURIComponent(userId)}/banner-url`,
  );

// ------------------------------------------------------- server identity
//
// A server's icon and banner, through the same mint / PUT / claim dance —
// owner-gated on the server side, which is the one difference from an avatar
// (see the section comment in server/src/api/index.ts).

/** One config for both pictures: the deployment either has storage or it does not. */
export const fetchServerImageConfig = () =>
  apiFetch<ServerImageConfig>("/api/servers/images/config");

export const createServerImageUpload = (
  serverId: string,
  kind: ServerImageKind,
  body: CreateServerImageUploadRequest,
) =>
  apiFetch<CreateServerImageUploadResponse>(
    `/api/servers/${serverId}/${kind}`,
    { method: "POST", body: JSON.stringify(body) },
  );

/** The bytes are up: HEAD them server-side and point the row at them. */
export const claimServerImage = (
  serverId: string,
  kind: ServerImageKind,
  key: string,
) =>
  apiFetch<{ server: Server }>(`/api/servers/${serverId}/${kind}/claim`, {
    method: "POST",
    body: JSON.stringify({ key }),
  });

/** Back to the monogram; the object is dropped from the bucket. */
export const deleteServerImage = (serverId: string, kind: ServerImageKind) =>
  apiFetch<{ server: Server }>(`/api/servers/${serverId}/${kind}`, {
    method: "DELETE",
  });

// ------------------------------------------------------- custom emoji
//
// The server-icon dance again: mint, PUT straight to storage, claim. Reading
// needs membership; every write needs Manage Server.

// ---------------------------------------------------------------- apps
// The apps platform's owner side (docs/APPS.md). `GET /api/apps/config` answers
// a quiet `{ enabled: false }` while the `apps` flag is off for the server, and
// the owner's two routes are a 404 then, so the settings section is drawn only
// when the config says enabled. The write takes `false` or `null` and nothing
// else: an owner switches off what the operator released, never on.

/** One app the operator released for a server, with the owner's own switch. */
export interface ServerAppDto {
  id: string;
  icon: string | null;
  category: string | null;
  /** The name and description by language (`pt-BR`, `en`, `es`). */
  names: Record<string, string>;
  descriptions: Record<string, string>;
  /** The owner has not switched it off. */
  enabled: boolean;
  /** The operator's master switch is off for everybody. */
  paused: boolean;
  liveSessions: number;
}

export interface ServerAppWriteResponse {
  appId: string;
  enabled: boolean;
  changed: boolean;
  sessionsEnded: number;
}

export const fetchAppsEnabled = (serverId: string) =>
  apiFetch<{ enabled: boolean }>(
    `/api/apps/config?serverId=${encodeURIComponent(serverId)}`,
  );

export const fetchServerApps = (serverId: string) =>
  apiFetch<{ apps: ServerAppDto[] }>(`/api/servers/${serverId}/apps`);

export const setServerAppOwnerSwitch = (
  serverId: string,
  appId: string,
  ownerEnabled: false | null,
) =>
  apiFetch<ServerAppWriteResponse>(`/api/servers/${serverId}/apps`, {
    method: "PUT",
    body: JSON.stringify({ appId, ownerEnabled }),
  });

export const fetchServerEmoji = (serverId: string) =>
  apiFetch<ServerEmojiList>(`/api/servers/${serverId}/emoji`);

export const createServerEmojiUpload = (
  serverId: string,
  body: CreateServerEmojiUploadRequest,
) =>
  apiFetch<CreateServerEmojiUploadResponse>(
    `/api/servers/${serverId}/emoji/uploads`,
    { method: "POST", body: JSON.stringify(body) },
  );

export const claimServerEmoji = (serverId: string, key: string, name: string) =>
  apiFetch<{ emoji: ServerEmoji }>(`/api/servers/${serverId}/emoji`, {
    method: "POST",
    body: JSON.stringify({ key, name }),
  });

export const renameServerEmoji = (serverId: string, emojiId: string, name: string) =>
  apiFetch<{ emoji: ServerEmoji }>(`/api/servers/${serverId}/emoji/${emojiId}`, {
    method: "PATCH",
    body: JSON.stringify({ name }),
  });

export const deleteServerEmoji = (serverId: string, emojiId: string) =>
  apiFetch<{ ok: true }>(`/api/servers/${serverId}/emoji/${emojiId}`, {
    method: "DELETE",
  });

// ---------------------------------------------------------- your own data

/**
 * Everything the service holds about you, as a file (LGPD art. 18, II and V).
 *
 * A `Blob` rather than parsed JSON, for the same reason `exportServerData`
 * below is: this is a file the browser is about to save, not data the app
 * reads. It shares that function's auth-and-retry path and skips only the
 * "parse it as JSON" step.
 */
export async function exportMyData(): Promise<Blob> {
  const token = await tokenProvider();
  let response = await request("/api/me/export", {}, token);
  if (response.status === 401) {
    const refreshed = await tokenProvider({ forceRefresh: true });
    if (refreshed) {
      response = await request("/api/me/export", {}, refreshed);
    }
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(
      response.status,
      body.error ?? "Export failed",
      parseRetryAfterMs(response.headers.get("Retry-After")),
    );
  }
  return response.blob();
}

/** A server the caller owns that somebody else is still in, so deletion is
 * refused until they transfer it or delete it. */
export interface BlockingOwnedServer {
  id: string;
  name: string;
  otherMemberCount: number;
}

/**
 * The 409 the delete answers when owned servers are in the way. Carries the
 * list so the UI can name them, rather than telling the user to go and find
 * out for themselves which server is the problem.
 */
export class OwnedServersError extends ApiError {
  constructor(
    message: string,
    readonly servers: BlockingOwnedServer[],
  ) {
    super(409, message);
    this.name = "OwnedServersError";
  }
}

/**
 * Delete your own account (LGPD art. 18, IV and VI). Irreversible.
 *
 * `confirm` is the account's own handle, typed by the user — see
 * `deleteConfirmationMatches` in @pqp/shared, which both this caller's button
 * state and the server's refusal are built on, so they cannot disagree about
 * what counts as confirmed.
 *
 * Driven through `request()` rather than `apiFetch` because the one refusal the
 * UI has to *act* on — 409, blocked by owned servers — carries a list of those
 * servers in the body, and `apiFetch` reduces every error to its `error`
 * string. Retrying once on a 401 is copied from there rather than shared,
 * because that is the only part of it this needs.
 */
export async function deleteMyAccount(confirm: string): Promise<void> {
  const body = JSON.stringify({ confirm });
  const token = await tokenProvider();
  let response = await request("/api/me", { method: "DELETE", body }, token);
  if (response.status === 401) {
    const refreshed = await tokenProvider({ forceRefresh: true });
    if (refreshed) {
      response = await request("/api/me", { method: "DELETE", body }, refreshed);
    }
  }
  if (response.ok) {
    return;
  }

  const failure = (await response.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    servers?: BlockingOwnedServer[];
  };
  if (response.status === 409 && failure.code === "owned_servers") {
    throw new OwnedServersError(
      failure.error ?? "Servers you own are in the way",
      failure.servers ?? [],
    );
  }
  throw new ApiError(response.status, failure.error ?? "Could not delete account");
}

// -------------------------------------------------------------------- voice

export const fetchIceServers = () =>
  apiFetch<{
    iceServers: Array<{
      urls: string | string[];
      username?: string;
      credential?: string;
    }>;
  }>("/api/ice-servers");

/** Which media path the server is configured for (mesh vs SFU). */
export const fetchVoiceBackend = () =>
  apiFetch<{ backend: VoiceBackendType }>("/api/voice/backend");

/** Screen-share switches the operator flips live (runtime flags). */
export interface ShareConfig {
  /**
   * The Windows desktop app may capture a share's sound per process, without
   * the call (`lib/native-share-audio.ts`). Absent on an older API: off.
   */
  desktopShareAudioNative?: boolean;
  /**
   * The presenter's share guard (`lib/share-high-motion-guard.ts`) and the
   * desktop app's priority boost are on for this server. Absent on an older
   * API: off.
   */
  shareHighMotionGuard?: boolean;
  /**
   * The Linux desktop app may carry the computer's sound, minus the call
   * (`lib/linux-shell-share-audio.ts`). Absent on an older API: off.
   */
  linuxDesktopSystemAudio?: boolean;
  /**
   * The macOS desktop app may carry the computer's sound, minus the call
   * (`lib/mac-shell-share-audio.ts`). Absent on an older API: off.
   */
  macDesktopSystemAudio?: boolean;
  /**
   * The desktop app may stop receiving video while its window is minimised or
   * hidden (`lib/shell-window-hidden.ts`). Absent on an older API: off.
   */
  desktopHiddenVideoPause?: boolean;
  /**
   * The Windows desktop app watches the presenter's share for a dead picture
   * and explains exclusive fullscreen (`lib/share-game-capture-hint.ts`).
   * Absent on an older API: off.
   */
  shareGameCaptureHint?: boolean;
  /**
   * A share's picture starts at the stage's layer, and a presenter's share is
   * not republished when the room crosses twenty
   * (`lib/share-fast-start.ts`). Absent on an older API: off.
   */
  shareFastStartQuality?: boolean;
}

/**
 * What `stream_start_notifications` means for this person in this server: is
 * the flag on, what they get by default (on for a small server, off for a large
 * one or a community) and the member count behind that. The choice itself is
 * `notifications.streamAlerts` in the preferences the client already syncs.
 */
export const fetchStreamAlertSetting = (serverId: string) =>
  apiFetch<StreamAlertSetting>(
    `/api/servers/${encodeURIComponent(serverId)}/stream-alerts`,
  );

/** `serverId` is the server the call is in; a DM call asks without one. */
export const fetchShareConfig = (serverId?: string | null) =>
  apiFetch<ShareConfig>(
    serverId
      ? `/api/share/config?serverId=${encodeURIComponent(serverId)}`
      : "/api/share/config",
  );

/**
 * What a voice call's controls may offer in this server, decided by the
 * operator without a deploy (`GET /api/voice/config?serverId=`,
 * `voiceConfigForServer` on the server). Every field optional: an older API
 * answers 404 or omits it, and absent is off.
 */
export interface VoiceConfig {
  /**
   * A host here may turn audience mode on (`docs/plans/AUDIENCE_MODE.md`).
   * Only gates turning it ON: a room already in audience mode shows its
   * state and its off switch whatever this says.
   */
  audienceMode?: boolean;
  /**
   * `voice_audio_self_heal`: watch this call's audio and repair it
   * (`lib/audio-health.ts`). Global, so it is read without a server.
   */
  audioSelfHeal?: boolean;
  /**
   * `voice_calm_detector`: the call's speaking ring is read on a 20 Hz timer
   * (4 Hz while the window is hidden) instead of on every frame
   * (`lib/speaking-clock.ts`). Global; absent is off, which is the per-frame
   * loop this client always had.
   */
  calmDetector?: boolean;
  /**
   * `soundboard`: this server's calls offer the soundboard and its settings
   * tab. Per server, default off. The play gate on the server reads it too.
   */
  soundboard?: boolean;
  /**
   * `clean_voice_default`: a device with no stored noise-suppression choice
   * starts on Voz limpa (`lib/clean-voice-default.ts`). Global, on by
   * default; absent (an older API) reads as off, which is the old default.
   */
  cleanVoiceDefault?: boolean;
  /**
   * `voice_gate`: Voz limpa's adaptive gate after RNNoise
   * (`lib/voice-gate/`). Global, on by default; absent (an older API) reads as
   * ON, the code default, and only an explicit `false` is the kill switch.
   */
  voiceGate?: boolean;
  /**
   * `raised_hand_sticky`: a raised hand stays up until the person, a
   * moderator or leaving takes it down; the call offers to lower your own
   * hand from its badge and a moderator gets "Baixar todas". Global, on by
   * default; absent (an older API) reads as off, which is the old behaviour.
   */
  raisedHandSticky?: boolean;
  /**
   * `message_list_windowing`: the transcript mounts only the rows near the
   * viewport (`lib/message-list-windowing.ts`). Global, on by default; only an
   * explicit `false` turns it off, so an older API that sends no field leaves
   * it on.
   */
  messageListWindowing?: boolean;
  /**
   * `voice_fast_join`: a join on a computer opens the microphone and takes the
   * seat at the click instead of after the join sound
   * (`lib/voice-fast-join.ts`). Global, default off; absent is off.
   */
  fastJoin?: boolean;
  /**
   * `voice_join_early`: a join on a computer takes its seat and connects while
   * the join sound plays and the microphone opens. See `lib/voice-join-early.ts`.
   */
  joinEarly?: boolean;
  /**
   * `instant_switch`: a channel or server opened a moment ago is shown at once
   * from memory while the fresh copy is read (`lib/recent-places.ts`). Global,
   * default off; absent is off.
   */
  instantSwitch?: boolean;
}

export const fetchVoiceConfig = (serverId: string) =>
  apiFetch<VoiceConfig>(`/api/voice/config?serverId=${encodeURIComponent(serverId)}`);

/** The global answer, for the switches that are not per server. */
export const fetchGlobalVoiceConfig = () => apiFetch<VoiceConfig>("/api/voice/config");

/**
 * `GET /api/forum/config?serverId=`: the runtime flag `forum_channels` for
 * this server (`forumConfigForServer` on the server, `ForumConfig` in
 * `@pqp/shared`). Optional like every config field: an older API answers 404
 * or omits it, and absent is off. Off only stops CREATING forums and posts;
 * the ones that exist stay readable.
 */
export interface ForumConfig {
  enabled?: boolean;
  /** `forum_announcement`: show this server's members the "O fórum abriu" card once. */
  announce?: boolean;
}

export const fetchForumConfig = (serverId: string) =>
  apiFetch<ForumConfig>(`/api/forum/config?serverId=${encodeURIComponent(serverId)}`);

/**
 * `GET /api/emulator/config?serverId=`: the runtime flag `emulator_room` for
 * this server (`emulatorConfigForServer` on the server). Optional like every
 * config field: an older API answers 404 or omits it, and absent is off. This
 * is the only call the emulator room makes to the API: the game file is never
 * sent anywhere.
 */
export interface EmulatorConfig {
  enabled?: boolean;
}

export const fetchEmulatorConfig = (serverId: string) =>
  apiFetch<EmulatorConfig>(`/api/emulator/config?serverId=${encodeURIComponent(serverId)}`);

// ------------------------------------------------------------------ forums
//
// The routes the shell needs (deep links and the forum's settings) from the
// REST surface frozen in `packages/shared/src/forums.ts`. The pane's own
// routes (list, create, edit) live beside it. Every route below 404s on an
// API that predates forum PR 1; the callers read that as "nothing here yet".

/**
 * One post by its own id: the deep link, a search hit, a push. 404 when the
 * id is not a post (a chat thread, a plain channel) or this viewer cannot see
 * its forum, which the route fallback reads as "try the next kind of thing".
 */
export const fetchForumPost = (postId: string) =>
  apiFetch<ForumPostDetailResponse>(
    `/api/forum-posts/${encodeURIComponent(postId)}`,
  );

export const fetchForumTags = (forumId: string) =>
  apiFetch<{ tags: ForumTag[] }>(
    `/api/channels/${encodeURIComponent(forumId)}/forum-tags`,
  );

/** Replaces the whole list: see `putForumTagsSchema`. */
export const putForumTags = (forumId: string, body: PutForumTagsRequest) =>
  put<{ tags: ForumTag[] }>(
    `/api/channels/${encodeURIComponent(forumId)}/forum-tags`,
    body,
  );

export const fetchForumSettings = (forumId: string) =>
  apiFetch<{ settings: ForumSettings }>(
    `/api/channels/${encodeURIComponent(forumId)}/forum-settings`,
  );

export const updateForumSettings = (
  forumId: string,
  body: UpdateForumSettingsRequest,
) =>
  patch<{ settings: ForumSettings }>(
    `/api/channels/${encodeURIComponent(forumId)}/forum-settings`,
    body,
  );

/** Turn audience mode on or off in the call running in this voice channel. */
export const setVoiceAudienceMode = (channelId: string, enabled: boolean) =>
  put<VoiceAudienceResponse>(`/api/channels/${channelId}/voice-audience`, { enabled });

/** "Liberar o microfone" / "Silenciar" for one person while audience mode is on. */
export const setVoiceAudienceSpeaker = (
  channelId: string,
  userId: string,
  allowed: boolean,
) =>
  put<VoiceAudienceResponse>(
    `/api/channels/${channelId}/voice-audience/speakers/${userId}`,
    { allowed },
  );

/**
 * Whether the operator has made updating mandatory. Only asked by a page that
 * already knows it is out of date (`lib/version-watch.ts`); every field is
 * optional because an older API answers 404 and the answer is then "no".
 */
export interface ClientUpdateConfigResponse {
  forceUpdate?: boolean;
  minBuiltAt?: number | null;
}

export const fetchClientUpdateConfig = () =>
  apiFetch<ClientUpdateConfigResponse>("/api/client-update/config");

/** Whether this deployment transcodes screen shares to HLS. */
/**
 * Whether the egress is on, and for this server in particular when one is
 * named: `enabled` reflects the server-side per-server allowlist, never a
 * build flag. `delaySeconds` is what the badge should claim.
 */
export interface LiveHlsConfig {
  enabled: boolean;
  delaySeconds: number;
  ladder?: {
    name: string;
    width: number;
    height: number;
    framerate: number;
    videoKbps: number;
  }[];
  /**
   * Whether this deployment records the host's voice to its own file beside
   * the stream (`LIVE_HLS_MIC_ARCHIVE`), which is what asks a watch-party host
   * to publish the extra `mic-archive` track. Absent on a server that predates
   * the field, which reads as off — the only safe default, since a track
   * published at a server that is not recording it is a second microphone in
   * the room for nothing.
   */
  micArchive?: boolean;
  /**
   * Whether this deployment can carry the presenter's voice as its own
   * playlist, separately from the film (`LIVE_HLS_VOICE_TRACK`). Absent on a
   * server that predates the field or has it off, which is exactly the
   * "junto" behaviour every deployment has always had — the host panel only
   * offers the "separada" choice when this is true.
   */
  voiceTrack?: boolean;
  /**
   * Whether this deployment can carry a party's picture over LL-HLS
   * (`LIVE_HLS_LL`, plus its own allowlist). Absent on a server that
   * predates the field, which reads as unavailable — the host panel only
   * offers "Baixa latência (beta)" when this is true.
   */
  lowLatency?: { available: boolean };
  /**
   * The tallest camera a watch-party presenter may publish while their share
   * is on air (`LIVE_HLS_CAMERA_480`: 480, or 360 when switched off). Absent
   * on an older API, which reads as 360, the old behaviour. See
   * `presenterCameraQualityFor` in `lib/video-quality.ts`.
   */
  cameraHeight?: number;
  /**
   * Whether this deployment's `LlLatencyGovernor` may let a segments-mode
   * viewer's hold-back floor shrink again once real recent segments prove
   * the remux's cadence is tighter than `EXT-X-TARGETDURATION`'s all-time
   * worst (`LIVE_HLS_LL_SEGMENT_CADENCE_DECAY`, off by default). Absent on
   * an older server, which reads as off -- exactly today's behaviour.
   */
  llSegmentCadenceDecay?: boolean;
  /**
   * The runtime flag `party_newcomer_experience` for THIS server (only a
   * `?serverId=` answer carries it): a phone chat floor and no server rail for
   * a viewer of a live party, a one-line "what is this" strip and no app
   * invite for a new account. Absent on an older API or the deployment-wide
   * answer, which reads as off. See `lib/party-newcomer.ts`.
   */
  newcomerExperience?: boolean;
  /**
   * `party_fast_start` for this server (runtime flag, per server, off by
   * default): whether the viewer's browser uses its faster first-frame path.
   * Absent on an older API, which reads as off. See `lib/party-fast-start.ts`.
   */
  fastStart?: boolean;
  /**
   * `watch_camera_sync` for this server (runtime flag, per server, off by
   * default): whether the presenter's camera follows the film's clock.
   * Absent on an older API, which reads as off. See `lib/camera-sync.ts`.
   */
  cameraSync?: boolean;
  /**
   * `watch_now_banner` (runtime flag, off by default, per server): the strip
   * above the conversation that says somebody is sharing their screen in a
   * voice channel, or a watch party is live, with one tap to watch. The
   * deployment-wide answer carries the global value, which is what a
   * conversation (no server) reads. Absent on an older API, which reads as
   * off. See `lib/watch-now.ts` and `docs/plans/WATCH_NOW.md`.
   */
  watchNowBanner?: boolean;
  /**
   * `stream_start_notifications` (runtime flag, off by default, per server):
   * the server may tell members a stream started. The client shows the
   * per-server switch only where this is true. Absent on an older API, which
   * reads as off.
   */
  streamStartNotifications?: boolean;
  /**
   * Present only while the signed-out live preview's flag (`live_preview`) is
   * on for THIS server: the setup card may offer "Prévia pública", and
   * `seconds` is the window a visitor gets. Absent everywhere else, which is
   * every answer with the flag off. Whether this channel can is
   * `fetchChannelLivePreview`.
   */
  livePreview?: { seconds: number };
}

/**
 * Whether a watch party on this channel could be previewed by signed-out
 * visitors once its host turns "Prévia pública" on. Asked only when the
 * server's config carried `livePreview`.
 */
export const fetchChannelLivePreview = (channelId: string) =>
  apiFetch<{ available: boolean; seconds: number }>(
    `/api/channels/${encodeURIComponent(channelId)}/live-preview`,
  );

export const fetchLiveHlsConfig = (serverId?: string) =>
  apiFetch<LiveHlsConfig>(
    serverId
      ? `/api/live-hls/config?serverId=${encodeURIComponent(serverId)}`
      : "/api/live-hls/config",
  );

/**
 * What a channel's `channel-live` would say right now, for a client that
 * opened the channel before its socket delivered one. `stream.hlsUrl` is
 * API-relative like the frame's; resolve it with `resolveHlsUrl`.
 */
export const fetchChannelLive = (channelId: string) =>
  apiFetch<{
    stream: LiveHlsStream | null;
    /**
     * With `stream: null`: the server checked and there is nothing live.
     * Absent when it could not check (the session table was unreachable), and
     * the caller must then keep what it has rather than treat one failed
     * query as the party being over. Same contract as `channel-live`.
     */
    ended?: boolean;
    /**
     * Only alongside `ended`: whether a watch party is still LIVE in this
     * channel with no stream, which is the difference between "the show is
     * over" and "the presenter stepped away". The watch player says a
     * different thing for each (`watch-holding-screen.ts`). Absent from an
     * older API, which reads as `false` and gives the plainer of the two.
     */
    partyLive?: boolean;
    watching: number;
    /**
     * The server's count of accounts on the playlist, only while
     * `watch_party_server_audience` is on for the server. Absent otherwise
     * and from an older API: `watching` is then the number.
     */
    viewers?: number;
    participants: number;
  }>(`/api/channels/${channelId}/live`);

/** Mint an SFU session for a voice channel the caller has already joined. */
export const createVoiceSession = (voiceChannelId: string, peerId: string) =>
  post<VoiceSessionInfo>("/api/voice/token", { voiceChannelId, peerId });

// --------------------------------------------------------------------- gifs

/** Whether this deployment has a provider key, so the button can be hidden. */
export const fetchGifConfig = () =>
  apiFetch<{ enabled: boolean }>("/api/gifs/config");

export const searchGifs = (query: string, signal?: AbortSignal) =>
  apiFetch<{ gifs: Gif[] }>(
    `/api/gifs/search?q=${encodeURIComponent(query)}`,
    signal ? { signal } : {},
  );

export const fetchTrendingGifs = (signal?: AbortSignal) =>
  apiFetch<{ gifs: Gif[] }>("/api/gifs/trending", signal ? { signal } : {});

// -------------------------------------------------------------------- music

/** A pasted link or a search, resolved to a YouTube video for the room's queue. */
export const resolveMusic = (query: string, signal?: AbortSignal) =>
  apiFetch<{ track: MusicResolved; tracks: MusicResolved[]; listName: string | null }>(
    `/api/music/resolve?q=${encodeURIComponent(query)}`,
    signal ? { signal } : {},
  );

/** Top search hits for the add box. Text queries, not pasted links. */
export const searchMusic = (query: string, signal?: AbortSignal) =>
  apiFetch<{ tracks: MusicResolved[] }>(
    `/api/music/search?q=${encodeURIComponent(query)}`,
    signal ? { signal } : {},
  );

/** Related videos for autoplay when the queue runs out. */
export const relatedMusic = (videoId: string, signal?: AbortSignal) =>
  apiFetch<{ tracks: MusicResolved[] }>(
    `/api/music/related?videoId=${encodeURIComponent(videoId)}`,
    signal ? { signal } : {},
  );

// -------------------------------------------------------------- attachments

/**
 * Whether this deployment has object storage, so the paperclip can be hidden.
 * `maxBytes` is optional: a server that only reports `enabled` leaves the client
 * on the shared ceiling, which is the value it would have enforced anyway.
 *
 * `voiceNotes` is the `voice_notes` flag, answered per server when asked with
 * `?serverId=`; a conversation asks without one and gets the global value.
 */
export const fetchAttachmentConfig = (serverId?: string | null) =>
  apiFetch<{
    enabled: boolean;
    maxBytes?: number;
    voiceNotes?: boolean;
    /** The `voice_note_transcription` flag, answered the same way as `voiceNotes`. */
    voiceTranscription?: boolean;
  }>(
    serverId
      ? `/api/attachments/config?serverId=${encodeURIComponent(serverId)}`
      : "/api/attachments/config",
  );

/**
 * "I heard this voice note." Idempotent on the server and answered with 204,
 * which `apiFetch` (JSON only) would report as an error, so this is a bare
 * request that only cares whether it went out.
 */
export async function markVoiceNoteListened(attachmentId: string): Promise<void> {
  try {
    await apiFetch<unknown>(`/api/attachments/${attachmentId}/listened`, {
      method: "POST",
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 204) {
      return;
    }
    throw error;
  }
}

/**
 * Ask for a voice note's transcript. 202 while it is queued (the answer comes
 * later as a `voice-note-transcript` frame), 200 once there is a settled one;
 * both carry `{ transcript }`, whose `status` says which. 403 means the flag is
 * off here, the sender did not allow it, or a preference says no; 404 means the
 * note is not one the caller can hear; 429 is the per-account limiter. Callers
 * read the status off the thrown `ApiError`.
 */
export const requestVoiceNoteTranscript = (attachmentId: string) =>
  post<VoiceNoteTranscriptResponse>(
    `/api/attachments/${attachmentId}/transcript`,
  );

/**
 * Reserve a row and get a presigned PUT for it. The storage key is chosen by
 * the server — a client-supplied one would let anybody overwrite anybody's
 * object — so nothing about the destination is negotiable here.
 */
export const createAttachment = (
  channelId: string,
  body: CreateAttachmentRequest,
  signal?: AbortSignal,
) =>
  apiFetch<CreateAttachmentResponse>(`/api/channels/${channelId}/attachments`, {
    method: "POST",
    body: JSON.stringify(body),
    ...(signal ? { signal } : {}),
  });

/**
 * Stage a picked GIF as an attachment. Nothing is uploaded — the bytes stay on
 * the provider — so this is one call rather than the mint-then-PUT dance, and
 * it works on a deployment with no object storage at all.
 */
export const createGifAttachment = (
  channelId: string,
  body: CreateGifAttachmentRequest,
  signal?: AbortSignal,
) =>
  apiFetch<{ attachment: Attachment }>(
    `/api/channels/${channelId}/attachments/gif`,
    {
      method: "POST",
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    },
  );

/**
 * A fresh presigned GET for one attachment. Read URLs are minted per response
 * and expire, so a tab left open overnight is holding dead links — this is how
 * it heals rather than showing a broken image.
 */
export const fetchAttachmentUrl = (attachmentId: string) =>
  apiFetch<AttachmentUrlResponse>(`/api/attachments/${attachmentId}/url`);

// ------------------------------------------------------------------ servers

export const fetchServers = () =>
  apiFetch<{ servers: Server[] }>("/api/servers");

/**
 * Save the order of THIS account's server rail. `origin` is the tab's own random
 * id; the server echoes it on the `server-order-update` frame it sends to the
 * account's other sockets so this tab can tell its own echo apart. Answers
 * with the order as stored (ids this account no longer holds are dropped).
 */
export const saveServerOrder = (serverIds: string[], origin: string) =>
  put<{ serverIds: string[] }>("/api/servers/order", { serverIds, origin });

export const createServer = (
  name: string,
  idempotencyKey?: string,
  /** Names the first category ("Canais", "Channels", "Canales") when the server makes one. */
  locale?: string,
) =>
  post<{ server: Server; channels: Channel[] }>(
    "/api/servers",
    {
      name,
      ...(locale === "pt-BR" || locale === "en" || locale === "es" ? { locale } : {}),
    },
    idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
  );

export const previewDiscordImport = (source: string) =>
  post<DiscordImportPlan>("/api/import/discord/preview", { source });

export const applyDiscordImport = (source: string, idempotencyKey?: string) =>
  post<{
    server: Server;
    channels: Channel[];
    roles: ServerRole[];
    invite: Invite;
    /** Flag `discord_bring_crew` for the new server; absent on an older API. */
    bringCrew?: boolean;
  }>(
    "/api/import/discord/apply",
    { source },
    idempotencyKey ? { "Idempotency-Key": idempotencyKey } : undefined,
  );

/**
 * Whether the "Importar do Discord" row is offered on this server: the runtime
 * flag `discord_import_existing` for it, and Manage Server for the caller.
 * Never an error for a member, only `enabled: false`.
 */
export const fetchDiscordImportConfig = (serverId: string) =>
  apiFetch<{ enabled: boolean }>(`/api/servers/${serverId}/discord-import/config`);

/** What a Discord layout would add to this existing server. No writes. */
export const previewDiscordMerge = (serverId: string, source: string) =>
  post<DiscordMergePreview>(`/api/servers/${serverId}/discord-import/preview`, {
    source,
  });

/** Adds it, in one transaction. `createRoles` are template ids; default none. */
export const applyDiscordMerge = (
  serverId: string,
  source: string,
  createRoles: number[],
) =>
  post<{
    plan: DiscordMergePlan;
    channels: Channel[];
    rolesCreated: string[];
  }>(`/api/servers/${serverId}/discord-import/apply`, { source, createRoles });

export const updateServer = (
  serverId: string,
  body: {
    name?: string;
    ownerId?: string;
    messageRetentionDays?: number | null;
    ssoEmailDomain?: string | null;
  },
) => patch<{ ok: boolean; server?: Server }>(`/api/servers/${serverId}`, body);

// -------------------------------------------------------------- communities

/**
 * Whether this deployment has the Communities directory.
 *
 * Same contract as `/api/gifs/config` and `/api/attachments/config`: asked once
 * at bootstrap so the nav entry can be hidden entirely, rather than offering a
 * section that can only ever 404. Deliberately the ONE community route that
 * answers when the feature is off — every other one 404s, and a client that
 * could not tell "off" from "unreachable" would have to guess.
 */
export const fetchCommunityConfig = () =>
  apiFetch<CommunityConfig>("/api/communities/config");

export const fetchConnectionConfig = () =>
  apiFetch<ConnectionConfig>("/api/connections/config");

export const fetchMyConnections = () =>
  apiFetch<{ connections: OwnConnection[] }>("/api/me/connections");

export const fetchUserConnections = (userId: string) =>
  apiFetch<{ connections: VisibleConnection[] }>(
    `/api/users/${encodeURIComponent(userId)}/connections`,
  );

export const fetchUserAchievements = (userId: string) =>
  apiFetch<{ achievements: ProfileAchievement[] }>(
    `/api/users/${encodeURIComponent(userId)}/achievements`,
  );

export const startConnection = (provider: ConnectionProvider) =>
  post<{ url: string }>(`/api/me/connections/${provider}/start`);

export const completeConnection = (
  provider: ConnectionProvider,
  params: Record<string, string>,
) =>
  post<{ connection: OwnConnection }>(
    `/api/me/connections/${provider}/complete`,
    { params },
  );

export const updateConnectionVisibility = (
  provider: ConnectionProvider,
  visibility: ConnectionVisibility,
) =>
  patch<{ connection: OwnConnection }>(`/api/me/connections/${provider}`, {
    visibility,
  });

export const disconnectConnection = (provider: ConnectionProvider) =>
  del<{ ok: true }>(`/api/me/connections/${provider}`);


/**
 * One page of the directory.
 *
 * `category` and `q` are both optional and independent — a category chip and a
 * search box narrow the same list rather than replacing each other. Takes a
 * signal because the search box calls this on every keystroke and an
 * out-of-order response would render results for a query nobody is looking at.
 */
export const fetchCommunities = (
  options: {
    category?: string | null;
    /** Omitted entirely when null — absent is "every language" on the server. */
    language?: string | null;
    query?: string | null;
    limit?: number;
    offset?: number;
  } = {},
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams();
  if (options.category) {
    params.set("category", options.category);
  }
  if (options.language) {
    params.set("language", options.language);
  }
  if (options.query) {
    params.set("q", options.query);
  }
  if (options.limit != null) {
    params.set("limit", String(options.limit));
  }
  if (options.offset) {
    params.set("offset", String(options.offset));
  }
  const query = params.toString();
  return apiFetch<CommunityPage>(
    `/api/communities${query ? `?${query}` : ""}`,
    signal ? { signal } : {},
  );
};

/**
 * Join a community — no invite, no approval.
 *
 * Idempotent on the server, which is what makes it safe to fire from a card the
 * user may double-tap. `joinedNow` distinguishes a welcome from a re-entry.
 *
 * `via` names the door this call is being made from: `"community_address"`
 * from the `?join=<slug>` flow off `pqp.gg/c/<slug>`, `"community_directory"`
 * from the directory card, `"qg_hint"` from the QG corner-card hint. So the
 * server can tell them apart in `server_members.join_source`. Optional: a
 * caller that omits it still joins.
 */
export const joinCommunity = (serverId: string, via?: CommunityJoinVia) =>
  post<{
    ok: boolean;
    serverId: string;
    serverName: string;
    joinedNow: boolean;
  }>(`/api/communities/${serverId}/join`, via ? { via } : {});

/**
 * Resolve a public slug to the listing behind it, for a signed-in caller.
 *
 * The signed-in half of `?join=<slug>` — what turns the intent somebody carried
 * through sign-up into a community the ordinary join can be posted against.
 * Deliberately not on the public endpoint: that one carries no id at all, which
 * is what keeps a stranger from ever holding one.
 */
export const lookupCommunityBySlug = (slug: string) =>
  apiFetch<{ community: CommunitySummary }>(
    `/api/communities/by-slug/${encodeURIComponent(slug)}`,
  );

/** The owner's own view of their server's listing. */
export const fetchCommunitySettings = (serverId: string) =>
  apiFetch<{ community: CommunitySettings }>(
    `/api/servers/${serverId}/community`,
  );

/**
 * Move the two public switches, or edit the pitch.
 *
 * `isCommunity` is the public address and needs Manage Server; `isListed` is
 * the directory and needs the owner. The server enforces both, and refuses
 * `isListed` on a room with no address rather than turning both on.
 */
export const updateCommunitySettings = (
  serverId: string,
  body: UpdateCommunityRequest,
) =>
  patch<{ ok: boolean; community: CommunitySettings }>(
    `/api/servers/${serverId}/community`,
    body,
  );

/**
 * The owner's one-time "Aparecer no diretório" card: the room to ask about,
 * or `null` (nothing to ask, already asked, or the runtime flag
 * `community_listing_nudge` is off). 404 with communities off.
 */
export const fetchListingNudge = () =>
  apiFetch<{ listingNudge: CommunityListingNudge }>(
    "/api/communities/listing-nudge",
  );

/** Servers a verified email domain lets this user join without an invite. */
export const fetchSsoAvailableServers = () =>
  apiFetch<{ servers: Server[] }>("/api/servers/sso-available");

export const joinServerBySso = (serverId: string) =>
  post<{ ok: boolean; server: Server }>(
    `/api/servers/${serverId}/sso-join`,
    {},
  );

export const deleteServer = (serverId: string) =>
  del<{ ok: boolean }>(`/api/servers/${serverId}`);

/**
 * The one response this file hands back as a `Blob` instead of parsed JSON —
 * it is a file the browser is about to save, not data the app reads. Goes
 * through the same auth/retry path as `apiFetch` (via `request`), just
 * without the "parse it as JSON" step at the end.
 */
export async function exportServerData(serverId: string): Promise<Blob> {
  const token = await tokenProvider();
  let response = await request(`/api/servers/${serverId}/export`, {}, token);
  if (response.status === 401) {
    const refreshed = await tokenProvider({ forceRefresh: true });
    if (refreshed) {
      response = await request(`/api/servers/${serverId}/export`, {}, refreshed);
    }
  }
  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    throw new ApiError(response.status, body.error ?? "Export failed");
  }
  return response.blob();
}

export const leaveServer = (serverId: string) =>
  post<{ ok: boolean }>(`/api/servers/${serverId}/leave`);

export const fetchUnread = (serverId: string) =>
  apiFetch<{ unread: ChannelUnread[] }>(`/api/servers/${serverId}/unread`);

// ----------------------------------------------------------------- channels

const fetchChannelsFromNetwork = (serverId: string) =>
  apiFetch<{ channels: Channel[] }>(`/api/servers/${serverId}/channels`);

/**
 * A server's channels. The first ask after `prefetchBootReads` started this very
 * read is answered by it; every later ask goes to the network.
 */
export const fetchChannels = (serverId: string) =>
  takeOrFetch(channelsPrefetchKey(serverId), () =>
    fetchChannelsFromNetwork(serverId),
  );

/**
 * --- threads --- the active threads of a server, keyed by the channel they
 * hang off. Separate from `fetchChannels` on purpose: that response is etagged
 * because channels barely change, and threads move on every reply.
 */
export const fetchServerThreads = (serverId: string) =>
  apiFetch<{ threads: Record<string, ThreadSummary[]> }>(
    `/api/servers/${serverId}/threads`,
  );

/**
 * Join (true) or leave (false) a thread: whether it is listed under its
 * channel in this person's sidebar. Replying after a leave rejoins it.
 */
export const setThreadMembership = (threadId: string, joined: boolean) =>
  apiFetch<{ ok: true }>(`/api/threads/${threadId}/membership`, {
    method: joined ? "PUT" : "DELETE",
  });

export const createChannel = (
  serverId: string,
  name: string,
  type: ChannelType,
  isPrivate = false,
  /** Optional short description; the watch party dialog asks for one. */
  topic?: string,
  /**
   * The category to create it in, or null for no category. Always sent: a
   * request WITHOUT the key is how the server recognises an older client
   * and files its channel into the first category (the legacy-create rule).
   * A category is never given one.
   */
  parentId: string | null = null,
) =>
  post<{ channel: Channel }>(`/api/servers/${serverId}/channels`, {
    name,
    type,
    isPrivate,
    ...(topic ? { topic } : {}),
    ...(type === "category" ? {} : { parentId }),
  });

/**
 * Which channel list to draw for a server: the mixed one (categories are the
 * only headers) only when `mixed`, which the server says once the
 * `mixed_channel_list` flag is on for it AND its data has moved. `version`
 * goes back as `baseVersion` on the full-order PUT. An older API answers
 * 404, which reads as the old list.
 */
export const fetchChannelLayoutConfig = (serverId: string) =>
  apiFetch<ChannelLayoutConfig>(`/api/servers/${serverId}/channel-layout`);

/**
 * The whole sidebar order in one write. 409 `channel_layout_stale` carries
 * the fresh `channels` and `version` in `ApiError.details`; adopt them.
 * `channels` is null when the order committed but the list could not be read
 * back: keep the order drawn.
 */
export const putChannelLayout = (serverId: string, body: ChannelLayoutInput) =>
  apiFetch<{ channels: Channel[] | null; version: number }>(
    `/api/servers/${serverId}/channel-layout`,
    { method: "PUT", body: JSON.stringify(body) },
  );

export const updateChannel = (
  channelId: string,
  body: {
    name?: string;
    isPrivate?: boolean;
    topic?: string | null;
    imageUrl?: string | null;
    slowmodeSeconds?: number;
    voiceTransport?: VoiceRoomTransport | null;
  },
) => patch<{ channel: Channel }>(`/api/channels/${channelId}`, body);

/**
 * What a voice channel is set to, and what its call is actually on.
 *
 * `configured` is the per-channel column, null when it is automatic.
 * `resolved` is what a *new* call would open on, with the reason the server
 * picked it. `live` is the call happening right now, and it can disagree:
 * a room's transport is pinned from its first join until it empties, so a
 * call that started before the setting moved keeps the old one.
 *
 * Needs MANAGE_CHANNELS, and 404s on anything that is not a voice channel.
 */
export interface ChannelVoiceTransport {
  configured: VoiceRoomTransport | null;
  resolved: { transport: VoiceRoomTransport; reason: string };
  live: { transport: VoiceRoomTransport; participants: number } | null;
}

export const fetchChannelVoiceTransport = (channelId: string) =>
  apiFetch<ChannelVoiceTransport>(
    `/api/channels/${channelId}/voice-transport`,
  );

export const deleteChannel = (channelId: string) =>
  del<{ ok: boolean }>(`/api/channels/${channelId}`);

/**
 * Move a channel to a 0-based position among the siblings under `parentId`
 * (a category, or null for top-level). Answers with the server's whole fresh
 * channel list — reorders are not broadcast live, matching how create/rename/
 * delete already behave, so the actor's own client is the only one that
 * needs to update from this response.
 */
export const moveChannel = (
  channelId: string,
  parentId: string | null,
  index: number,
  /** A drop on this row: the server takes its slot (it sees private siblings). */
  targetId?: string,
) =>
  patch<{ channels: Channel[] }>(`/api/channels/${channelId}/move`, {
    parentId,
    index,
    ...(targetId ? { targetId } : {}),
  });

/**
 * With no cursor, reads the channel up to the server's NOW(). With one, sets
 * it there (Mark unread), or with `forwardOnly` only moves it forward (the
 * live read ack, which must never undo a newer read).
 */
export const markChannelRead = (
  channelId: string,
  lastReadAt?: string,
  options: { forwardOnly?: boolean } = {},
) =>
  post<{
    ok: boolean;
    previousLastReadAt?: string | null;
    lastReadAt?: string;
  }>(
    `/api/channels/${channelId}/read`,
    lastReadAt
      ? options.forwardOnly
        ? { lastReadAt, forwardOnly: true }
        : { lastReadAt }
      : undefined,
  );

// ----------------------------------------------------------------- messages

const fetchMessagesFromNetwork = (
  channelId: string,
  options: {
    limit?: number;
    before?: string;
    around?: string;
    /** Also answer where the caller's reading had stopped (`lastReadAt`). */
    cursor?: boolean;
  } = {},
) => {
  const params = new URLSearchParams();
  if (options.cursor) {
    params.set("cursor", "1");
  }
  if (options.limit) {
    params.set("limit", String(options.limit));
  }
  if (options.before) {
    params.set("before", options.before);
  }
  if (options.around) {
    params.set("around", options.around);
  }
  const query = params.toString();
  return apiFetch<{
    messages: Message[];
    hasMore: boolean;
    hasNewer?: boolean;
    /** Absent unless asked for, and from an API that does not know the question. */
    lastReadAt?: string | null;
  }>(
    `/api/channels/${channelId}/messages${query ? `?${query}` : ""}`,
  );
};

/**
 * A channel's newest page. Only the plain call (no `limit`, no `before`, which is
 * what opening a channel asks) may be answered by the read `prefetchBootReads`
 * started; paging older history always goes to the network.
 */
export const fetchMessages = (
  channelId: string,
  options: {
    limit?: number;
    before?: string;
    around?: string;
    cursor?: boolean;
  } = {},
) =>
  options.limit || options.before || options.around
    ? fetchMessagesFromNetwork(channelId, options)
    : takeOrFetch(messagesPrefetchKey(channelId), () =>
        fetchMessagesFromNetwork(channelId, options),
      );

/**
 * Start the reads the page address names, now, in parallel with `/api/me`
 * (see `boot-prefetch.ts` for why this is safe and what bounds it). A route
 * with a channel starts its channel list and its newest page; a route with only
 * a server starts the channel list. Anything else starts nothing.
 */
export function prefetchBootReads(route: AppRouteTarget | null): void {
  if (route?.kind !== "channel") {
    return;
  }
  putBootPrefetch(
    channelsPrefetchKey(route.serverId),
    fetchChannelsFromNetwork(route.serverId),
  );
  // A link to one message (or a forum post) opens around that message, not at
  // the newest page, so the newest page would go unused.
  if (route.channelId && !route.messageId && !route.postId) {
    putBootPrefetch(
      messagesPrefetchKey(route.channelId),
      fetchMessagesFromNetwork(route.channelId, { cursor: true }),
    );
  }
}

/**
 * Full-text search across every channel of one server the caller can see.
 * `before` is the opaque cursor the previous page returned.
 */
/** The header search's chips. Each one only narrows; all optional. */
export interface MessageSearchFilters {
  channelId?: string;
  authorId?: string;
  mentionsId?: string;
  has?: "link" | "image" | "file";
  /** On or after this day, `YYYY-MM-DD`. */
  since?: string;
  /** Before this day, `YYYY-MM-DD`. */
  until?: string;
}

export const searchServerMessages = (
  serverId: string,
  options: { q: string; limit?: number; before?: string | null; filters?: MessageSearchFilters },
  signal?: AbortSignal,
) => {
  const params = new URLSearchParams({ q: options.q });
  for (const [key, value] of Object.entries(options.filters ?? {})) {
    if (value) {
      params.set(key, value);
    }
  }
  // A day chip is the viewer's local day: say how far local midnight is from UTC.
  if (options.filters?.since || options.filters?.until) {
    params.set("tz", String(-new Date().getTimezoneOffset()));
  }
  if (options.limit) {
    params.set("limit", String(options.limit));
  }
  if (options.before) {
    params.set("before", options.before);
  }
  return apiFetch<MessageSearchResponse>(
    `/api/servers/${serverId}/search?${params.toString()}`,
    signal ? { signal } : {},
  );
};

export const editMessage = (messageId: string, body: string) =>
  patch<{ message: Message }>(`/api/messages/${messageId}`, { body });

export const deleteMessage = (messageId: string) =>
  del<{ ok: boolean }>(`/api/messages/${messageId}`);

/**
 * Bulk delete, MANAGE_MESSAGES only. Either the newest `count` messages in the
 * channel or a hand-picked `messageIds` set, never both (see
 * `bulkDeleteMessagesSchema`). The rows leave every open client through the
 * `message-bulk-delete` frame; the response is what the caller needs to report
 * how many actually went, which is not always what was asked for.
 */
export const bulkDeleteMessages = (
  channelId: string,
  request: BulkDeleteMessagesRequest,
) =>
  post<BulkDeleteMessagesResponse>(
    `/api/channels/${channelId}/messages/bulk-delete`,
    request,
  );

export const pinMessage = (messageId: string) =>
  post<{ message: Message }>(`/api/messages/${messageId}/pin`);

export const unpinMessage = (messageId: string) =>
  del<{ message: Message }>(`/api/messages/${messageId}/pin`);

export const fetchPinnedMessages = (channelId: string) =>
  apiFetch<{ messages: Message[] }>(`/api/channels/${channelId}/pins`);

// ------------------------------------------------------------------ threads

/** Start a thread from a message — or get back the one it already has
 * (idempotent server-side; two taps race to one row). */
export const createThread = (messageId: string) =>
  post<{ thread: ThreadSummary }>(`/api/messages/${messageId}/threads`);

// ------------------------------------------------------------------ members

export interface ServerMember {
  id: string;
  displayName: string;
  username?: string | null;
  discriminator?: string | null;
  tag: string | null;
  role: "owner" | "admin" | "member";
  avatarUrl: string | null;
  nickname?: string | null;
  roleIds?: string[];
  /**
   * Resolved live by the server from its connection registry — never stored, and
   * never `invisible`: somebody hidden resolves to `offline` here exactly like
   * somebody who is genuinely away.
   *
   * Optional so a client built against this shape still parses a response from
   * an API that predates status, and read as `offline` when absent rather than
   * as online, so the older-server case degrades to "nobody is shown as here"
   * instead of "everybody is".
   */
  status?: UserStatus;
  /** Character accounts (the house cast). Drives the bot mark next to the name. */
  isCharacter?: boolean;
  /**
   * Claimed public handle, or null. Optional so a roster from an older API
   * still parses; absent is treated as "none", never as a URL to invent.
   */
  handle?: string | null;
  /**
   * O recado, the line drawn under the name in the sidebar.
   *
   * Optional for the same reason `status` is, and read as "none" when absent so
   * an older API degrades to a one-line row rather than to a blank second line.
   * Unlike `status`, this comes off a stored column rather than the live socket
   * registry, so it is still there when the person is offline, which is the
   * whole point of it: "volto às 22h" is worth reading precisely then.
   */
  customStatus?: string | null;
}

export function memberDisplayName(member: {
  nickname?: string | null;
  displayName: string;
}): string {
  return member.nickname?.trim() || member.displayName;
}

/**
 * Whether a roster row matches the directory filter. The row paints
 * `memberDisplayName` (nickname, else display name). Search also matches the
 * underlying display name, username, and tag, so a nickname does not hide
 * the account from a query typed from the name the rest of the app uses.
 */
export function memberMatchesQuery(
  member: {
    nickname?: string | null;
    displayName: string;
    username?: string | null;
    tag?: string | null;
    handle?: string | null;
  },
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return true;
  }
  return [
    memberDisplayName(member),
    member.displayName,
    member.username ?? "",
    member.tag ?? "",
    member.handle ?? "",
  ].some((haystack) => haystack.toLowerCase().includes(needle));
}

export const fetchMembers = (serverId: string) =>
  apiFetch<{
    members: ServerMember[];
    /**
     * Who is in the list, as one short token (`fetchMemberStatuses` answers with
     * the same one). Absent from an API that predates it: no token, no shortcut.
     */
    roster?: string;
  }>(`/api/servers/${serverId}/members`);

/**
 * The live half of the member list on its own: only the people who are NOT
 * offline (everybody absent is offline), how many members there are, and the
 * `roster` token to compare with the one `fetchMembers` returned. A few KB where
 * the full list of a 6000-member community is 2.4 MB. Throws on an API that does
 * not have it (404), which callers treat as "read the whole list".
 */
export const fetchMemberStatuses = (serverId: string) =>
  apiFetch<{
    roster: string;
    count: number;
    statuses: Record<string, UserStatus>;
  }>(`/api/servers/${serverId}/members/status`);

export const updateMemberRole = (
  serverId: string,
  userId: string,
  role: "admin" | "member",
) =>
  patch<{ ok: boolean }>(`/api/servers/${serverId}/members/${userId}`, { role });

export const updateMemberNickname = (
  serverId: string,
  userId: string,
  nickname: string | null,
) =>
  patch<{ ok: boolean }>(`/api/servers/${serverId}/members/${userId}`, {
    nickname,
  });

export interface ServerRole {
  id: string;
  serverId: string;
  name: string;
  color: string | null;
  hoist: boolean;
  mentionable: boolean;
  permissions: string;
  position: number;
  isEveryone: boolean;
  systemKey: RoleSystemKey | null;
  showBadge: boolean;
}

export const fetchRoles = (serverId: string) =>
  apiFetch<{ roles: ServerRole[] }>(`/api/servers/${serverId}/roles`);

export const createRole = (
  serverId: string,
  body: { name: string; color?: string | null; mentionable?: boolean; permissions?: string },
) => post<{ role: ServerRole }>(`/api/servers/${serverId}/roles`, body);

export const updateRole = (
  roleId: string,
  body: {
    name?: string;
    color?: string | null;
    mentionable?: boolean;
    hoist?: boolean;
    showBadge?: boolean;
    permissions?: string;
  },
) => patch<{ role: ServerRole }>(`/api/roles/${roleId}`, body);

export const deleteRole = (roleId: string) =>
  del<{ ok: boolean }>(`/api/roles/${roleId}`);

export const reorderRoles = (serverId: string, roleIds: string[]) =>
  patch<{ ok: boolean }>(`/api/servers/${serverId}/roles/order`, { roleIds });

// ------------------------------------------------------------------ automod

export const fetchAutomodRules = (serverId: string) =>
  apiFetch<{ rules: AutomodRule[] }>(`/api/servers/${serverId}/automod/rules`);

export const createAutomodRule = (
  serverId: string,
  body: CreateAutomodRuleInput,
) => post<{ rule: AutomodRule }>(`/api/servers/${serverId}/automod/rules`, body);

export const updateAutomodRule = (
  serverId: string,
  ruleId: string,
  body: UpdateAutomodRuleInput,
) =>
  patch<{ rule: AutomodRule }>(
    `/api/servers/${serverId}/automod/rules/${ruleId}`,
    body,
  );

export const fetchAutomodBaseline = (serverId: string) =>
  apiFetch<BaselineStatus>(`/api/servers/${serverId}/automod/baseline`);

export const setAutomodBaseline = (serverId: string, enabled: boolean) =>
  put<BaselineStatus>(`/api/servers/${serverId}/automod/baseline`, { enabled });

export const deleteAutomodRule = (serverId: string, ruleId: string) =>
  del<{ ok: boolean }>(`/api/servers/${serverId}/automod/rules/${ruleId}`);

export const assignMemberRole = (
  serverId: string,
  userId: string,
  roleId: string,
) =>
  put<{ ok: boolean }>(
    `/api/servers/${serverId}/members/${userId}/roles/${roleId}`,
    {},
  );

export const unassignMemberRole = (
  serverId: string,
  userId: string,
  roleId: string,
) =>
  del<{ ok: boolean }>(
    `/api/servers/${serverId}/members/${userId}/roles/${roleId}`,
  );

export const fetchMemberPermissions = (serverId: string) =>
  apiFetch<{
    version: number;
    server: string;
    channels: Record<string, string>;
  }>(`/api/servers/${serverId}/permissions`);

export const kickMember = (serverId: string, userId: string) =>
  del<{ ok: boolean }>(`/api/servers/${serverId}/members/${userId}`);

/** Bans work on non-members too, so an invite can be closed pre-emptively. */
export const banMember = (
  serverId: string,
  userId: string,
  reason?: string | null,
) =>
  post<{ ok: boolean }>(`/api/servers/${serverId}/bans`, {
    userId,
    reason: reason ?? null,
  });

export const unbanMember = (serverId: string, userId: string) =>
  del<{ ok: boolean }>(`/api/servers/${serverId}/bans/${userId}`);

export interface ServerBan {
  userId: string;
  displayName: string;
  tag: string | null;
  reason: string | null;
  createdAt: string;
}

export const listBans = (serverId: string) =>
  apiFetch<{ bans: ServerBan[] }>(`/api/servers/${serverId}/bans`);

/**
 * Timeouts — the temporary sanction between deleting a message and banning the
 * account. `listTimeouts` returns only the ones still running: expiry is
 * evaluated by the server on every read, so there is no "expired" state for a
 * client to filter out or, worse, to get wrong.
 */
export const listTimeouts = (serverId: string) =>
  apiFetch<{ timeouts: MemberTimeout[] }>(
    `/api/servers/${serverId}/timeouts`,
  );

export const timeoutMember = (
  serverId: string,
  userId: string,
  minutes: number,
  reason?: string | null,
) =>
  post<{ timeout: { expiresAt: string }; message: string }>(
    `/api/servers/${serverId}/timeouts`,
    { userId, minutes, reason: reason ?? null },
  );

export const liftTimeout = (serverId: string, userId: string) =>
  del<{ ok: boolean }>(`/api/servers/${serverId}/timeouts/${userId}`);

// --- voice moderation ---
//
// Voice-specific moderator tools. Same rank rules as kick server-side; all
// three are audit-logged there and the target is notified over their socket.

export const disconnectMemberVoice = (serverId: string, userId: string) =>
  post<{ ok: boolean }>(
    `/api/servers/${serverId}/members/${userId}/voice-disconnect`,
  );

export const moveMemberVoice = (
  serverId: string,
  userId: string,
  channelId: string,
) =>
  post<{ ok: boolean }>(`/api/servers/${serverId}/members/${userId}/voice-move`, {
    channelId,
  });

/**
 * SFU rooms only — a mesh call's audio never touches the server, and the API
 * answers 409 with the honest explanation rather than pretending otherwise.
 */
export const setMemberVoiceMuted = (
  serverId: string,
  userId: string,
  muted: boolean,
) =>
  post<{ ok: boolean }>(`/api/servers/${serverId}/members/${userId}/voice-mute`, {
    muted,
  });

/**
 * Lower one person's raised hand in the voice room they are in: what a
 * moderator does when they call on somebody. `Permission.MUTE_MEMBERS` in
 * that channel, checked on the server. Idempotent.
 */
export const lowerMemberVoiceHand = (serverId: string, userId: string) =>
  post<{ ok: boolean }>(
    `/api/servers/${serverId}/members/${userId}/voice-lower-hand`,
    {},
  );

/**
 * Lower every raised hand in a voice channel (`POST
 * /api/channels/:id/voice-lower-hands`): `Permission.MUTE_MEMBERS` in that
 * channel, only with sticky hands on. Hands the caller does not outrank are
 * skipped and counted.
 */
export const lowerAllVoiceHands = (channelId: string) =>
  post<{ ok: boolean; lowered: number; skipped: number }>(
    `/api/channels/${channelId}/voice-lower-hands`,
    {},
  );

/** `before` is the last-loaded entry's own `id` — a bare, ever-increasing
 * cursor, unlike the message list's timestamp-plus-id pair (see the schema
 * comment on `audit_log` for why the simpler cursor is safe here). */
export const fetchAuditLog = (
  serverId: string,
  options: { before?: string; action?: string; actorId?: string } = {},
) => {
  const params = new URLSearchParams();
  if (options.before) params.set("before", options.before);
  if (options.action) params.set("action", options.action);
  if (options.actorId) params.set("actorId", options.actorId);
  const query = params.toString();
  return apiFetch<AuditLogPage>(
    `/api/servers/${serverId}/audit-log${query ? `?${query}` : ""}`,
  );
};

export const addChannelMember = (channelId: string, userId: string) =>
  post<{ ok: boolean }>(`/api/channels/${channelId}/members`, { userId });

export const removeChannelMember = (channelId: string, userId: string) =>
  del<{ ok: boolean }>(`/api/channels/${channelId}/members/${userId}`);

export const fetchChannelMembers = (channelId: string) =>
  apiFetch<{
    members: Array<{
      id: string;
      displayName: string;
      username: string | null;
      discriminator: string | null;
      tag: string | null;
    }>;
  }>(`/api/channels/${channelId}/members`);

export interface ChannelOverwrite {
  targetType: "role" | "member";
  targetId: string;
  allow: string;
  deny: string;
}

export const fetchChannelOverwrites = (channelId: string) =>
  apiFetch<{ overwrites: ChannelOverwrite[] }>(
    `/api/channels/${channelId}/overwrites`,
  );

export const putChannelOverwrite = (
  channelId: string,
  body: ChannelOverwrite,
) => put<{ ok: boolean }>(`/api/channels/${channelId}/overwrites`, body);

export const deleteChannelOverwrite = (
  channelId: string,
  targetType: "role" | "member",
  targetId: string,
) =>
  del<{ ok: boolean }>(
    `/api/channels/${channelId}/overwrites/${targetType}/${targetId}`,
  );

/**
 * A channel's webhooks. On a forum each one carries `forumSettings` and the
 * answer brings the forum's tags as `forumTags` (forum PR 4); anything else,
 * or an older API, answers `forumTags` null or absent.
 */
export const fetchWebhooks = (channelId: string) =>
  apiFetch<{
    webhooks: Webhook[];
    forumTags?: import("@pqp/shared").ForumTag[] | null;
  }>(`/api/channels/${channelId}/webhooks`);

/** Replaces a forum webhook's tag allowlist, default tags and dedupe window. */
export const putWebhookForumSettings = (
  webhookId: string,
  body: import("@pqp/shared").WebhookForumSettings,
) =>
  put<{ settings: import("@pqp/shared").WebhookForumSettings }>(
    `/api/webhooks/${encodeURIComponent(webhookId)}/forum-settings`,
    body,
  );

export const createWebhook = (
  channelId: string,
  body: { name: string; avatarUrl?: string | null },
) => post<{ webhook: Webhook }>(`/api/channels/${channelId}/webhooks`, body);

export const deleteWebhook = (webhookId: string) =>
  del<{ ok: boolean }>(`/api/webhooks/${webhookId}`);

export const fetchOutgoingWebhooks = (serverId: string) =>
  apiFetch<{ webhooks: OutgoingWebhook[] }>(
    `/api/servers/${serverId}/outgoing-webhooks`,
  );

export const createOutgoingWebhook = (
  serverId: string,
  body: {
    name: string;
    url: string;
    channelIds: string[];
    skipUserIds?: string[];
    authHeaderName?: string | null;
    authHeaderValue?: string | null;
  },
) =>
  post<{ webhook: OutgoingWebhook }>(
    `/api/servers/${serverId}/outgoing-webhooks`,
    body,
  );

export const updateOutgoingWebhook = (
  webhookId: string,
  body: {
    name?: string;
    url?: string;
    channelIds?: string[];
    skipUserIds?: string[];
    authHeaderName?: string | null;
    authHeaderValue?: string | null;
    status?: "active" | "disabled";
  },
) =>
  patch<{ webhook: OutgoingWebhook }>(
    `/api/outgoing-webhooks/${webhookId}`,
    body,
  );

export const deleteOutgoingWebhook = (webhookId: string) =>
  del<{ ok: boolean }>(`/api/outgoing-webhooks/${webhookId}`);

export const rotateOutgoingWebhookSecret = (webhookId: string) =>
  post<{ webhook: OutgoingWebhook }>(
    `/api/outgoing-webhooks/${webhookId}/rotate-secret`,
  );

// ------------------------------------------------------- users, DMs, blocks

/**
 * Prefix search over handles, and the only way to reach somebody you share no
 * server with.
 *
 * Takes a signal because it is typed into: an in-flight request for `an` must
 * be abandoned rather than allowed to land after the one for `ana` and repaint
 * the list with staler results.
 */
export const searchUsers = (query: string, signal?: AbortSignal) =>
  apiFetch<UserSearchResponse>(
    `/api/users/search?q=${encodeURIComponent(query)}`,
    signal ? { signal } : {},
  );

/**
 * Exact `name#1234` lookup, for a handle somebody read out to you.
 *
 * Answers with one user or a 404 — unlike search, which answers with a list.
 * A handle names exactly one account or none, and flattening the miss into an
 * empty list here would hide the difference between "no such handle" and "the
 * search found nothing", which are different things to say to the user.
 */
export const lookupUserByTag = (tag: string, signal?: AbortSignal) =>
  apiFetch<{ user: PublicUser }>(
    `/api/users/lookup?tag=${encodeURIComponent(tag)}`,
    signal ? { signal } : {},
  );

/**
 * Encaminhar. `forward_messages` is a runtime flag: off, the route is a 404 and
 * the config says `enabled: false` (an older API has no config route at all,
 * which reads as off too). See `lib/forward.ts`.
 */
export const fetchForwardConfig = () =>
  apiFetch<{ enabled?: boolean }>("/api/forwards/config");

/** Always a 200 once the request was valid; each target answers for itself. */
export const createForward = (body: CreateForwardRequest) =>
  post<CreateForwardResponse>("/api/forwards", body);

/**
 * The channels of one server a forward may go to, already filtered by what the
 * caller can see and speak in: one request where the picker used to make two
 * (channels + permission snapshot). A 404 is an API that predates it.
 */
export const fetchForwardDestinations = (serverId: string) =>
  apiFetch<ForwardDestinations>(`/api/servers/${serverId}/forward-destinations`);

export const fetchConversations = () =>
  apiFetch<DmListResponse>("/api/dms");

/**
 * Open a conversation with these people, or hand back the one that already
 * exists — a second tap must not create a second 1:1 with the same person.
 *
 * The caller's own id is not sent. A conversation with yourself is not a thing
 * the model can express, and the server rejects it rather than storing half of
 * one.
 */
export const createConversation = (userIds: string[]) =>
  post<{ conversation: DmSummary }>("/api/dms", { userIds });

/**
 * Take a conversation off the list. It is hidden, not deleted: the other person
 * still has their copy, and one side removing a row must not destroy the other
 * side's history.
 */
export const hideConversation = (channelId: string) =>
  del<{ ok: boolean }>(`/api/dms/${channelId}`);

export const fetchBlocks = () => apiFetch<BlockListResponse>("/api/blocks");

export const blockUser = (userId: string) =>
  post<{ ok: boolean }>("/api/blocks", { userId });

export const unblockUser = (userId: string) =>
  del<{ ok: boolean }>(`/api/blocks/${userId}`);

// ------------------------------------------------------------------ invites

export const createInvite = (
  serverId: string,
  body: {
    maxUses?: number | null;
    expiresInHours?: number | null;
    /** The voice channel it is made in: whoever opens it lands there. */
    channelId?: string | null;
  } = {},
) => post<{ invite: Invite }>(`/api/servers/${serverId}/invites`, body);

export const listInvites = (serverId: string) =>
  apiFetch<{ invites: Invite[] }>(`/api/servers/${serverId}/invites`);

/** "Traz tua galera": who came over since a Discord import (managers only). */
export const getImportArrivals = (serverId: string) =>
  apiFetch<DiscordImportArrivals>(`/api/servers/${serverId}/import-arrivals`);

export const deleteInvite = (serverId: string, inviteId: string) =>
  del<{ ok: boolean }>(`/api/servers/${serverId}/invites/${inviteId}`);

/**
 * `ref` is the `?ref=` tag the invite link carried, when there was one. It is
 * attribution only (stored on the new membership, counted on the operator
 * dashboard); the join behaves the same with or without it.
 */
export const joinInvite = (code: string, ref?: string | null) =>
  post<JoinInviteResponse>(
    `/api/invites/${encodeURIComponent(code)}/join`,
    ref ? { ref } : undefined,
  ).then((joined) => {
    noteInviteCall(joined.serverId, joined.channelId);
    return joined;
  });

export const previewInvite = (code: string) =>
  apiFetch<{ invite: Invite }>(`/api/invites/${encodeURIComponent(code)}`);

// -------------------------------------------------------- community home (Baú)
//
// Durable posts, comments and likes for a server's Baú. Media bytes go through
// the same mint / PUT / claim dance as attachments — see `uploadHomeMedia` in
// `lib/community-home/media.ts` for the sequence in one place.

/**
 * The instance flags. Off is a 200 with `enabled: false`, never a 404.
 * `vipEnabled` is a per-server flag: with `serverId` it is that server's
 * answer, without it the global one (what the boot probe asks).
 */
export const fetchCommunityHomeConfig = (serverId?: string) =>
  apiFetch<CommunityHomeConfig>(
    serverId
      ? `/api/community-home/config?serverId=${encodeURIComponent(serverId)}`
      : "/api/community-home/config",
  );

/** This server's own opt-in (owner-set in Server settings). */
export const fetchServerCommunityHomeConfig = (serverId: string) =>
  apiFetch<ServerCommunityHomeConfig>(`/api/servers/${serverId}/home/config`);

export const updateServerCommunityHomeConfig = (
  serverId: string,
  body: UpdateServerCommunityHomeConfig,
) =>
  patch<ServerCommunityHomeConfig & { server: Server }>(
    `/api/servers/${serverId}/home/config`,
    body,
  );

/**
 * `lang` is the reader's UI locale. The API serves an automatic translation
 * into it where the server has that on and one exists, and the original
 * otherwise; it never decides what the viewer may read.
 */
export const fetchCommunityHomePosts = (serverId: string, lang?: string) =>
  apiFetch<CommunityHomePostsResponse>(
    `/api/servers/${serverId}/home/posts${
      lang ? `?lang=${encodeURIComponent(lang)}` : ""
    }`,
  );

/** Staff-only, read only: what each language's reader sees for this post. */
export const fetchCommunityHomeTranslations = (
  serverId: string,
  postId: string,
) =>
  apiFetch<CommunityHomePostTranslationsResponse>(
    `/api/servers/${serverId}/home/posts/${postId}/translations`,
  );

/**
 * The automatic subtitles of a post's video as WebVTT: the source track and,
 * when one exists, its translation into `lang` (the reader's UI locale).
 * Authorised like the video itself; `tracks: []` when there are none.
 */
export const fetchCommunityHomeCaptions = (
  serverId: string,
  postId: string,
  lang?: string,
) =>
  apiFetch<CommunityHomeCaptionsResponse>(
    `/api/servers/${serverId}/home/posts/${postId}/captions${
      lang ? `?lang=${encodeURIComponent(lang)}` : ""
    }`,
  );

/** Staff-only: drafts + scheduled, never mixed into the published feed. */
export const fetchCommunityHomeDrafts = (serverId: string) =>
  apiFetch<CommunityHomePostsResponse>(`/api/servers/${serverId}/home/drafts`);

export const fetchCommunityHomePost = (serverId: string, postId: string) =>
  apiFetch<CommunityHomePostResponse>(
    `/api/servers/${serverId}/home/posts/${postId}`,
  );

/** `announced` is true when the card also landed in `announceChannelId`. */
export const createCommunityHomePost = (
  serverId: string,
  body: CreateCommunityHomePostRequest,
) =>
  post<CommunityHomePostResponse & { announced?: boolean }>(
    `/api/servers/${serverId}/home/posts`,
    body,
  );

/**
 * The small card a chat message with this post's permalink is drawn as. A
 * 404 means "not yours to see": the caller falls back to the plain link.
 */
export const fetchCommunityHomePostCard = (
  serverId: string,
  postId: string,
  lang?: string,
) =>
  apiFetch<{ card: CommunityHomePostCard }>(
    `/api/servers/${serverId}/home/posts/${postId}/card${
      lang ? `?lang=${encodeURIComponent(lang)}` : ""
    }`,
  );

/** Staff: post the permalink (so the card) into a text channel of the server. */
export const shareCommunityHomePost = (
  serverId: string,
  postId: string,
  body: ShareCommunityHomePostRequest,
) =>
  post<{ ok: boolean }>(
    `/api/servers/${serverId}/home/posts/${postId}/share`,
    body,
  );

export const updateCommunityHomePost = (
  serverId: string,
  postId: string,
  body: UpdateCommunityHomePostRequest,
) =>
  patch<CommunityHomePostResponse>(
    `/api/servers/${serverId}/home/posts/${postId}`,
    body,
  );

export const deleteCommunityHomePost = (serverId: string, postId: string) =>
  del<{ ok: boolean }>(`/api/servers/${serverId}/home/posts/${postId}`);

// ---------------------------------------------------------------- Seguir
//
// Following a Baú into a channel of another server. `enabled: false` (the
// per-source flag `bau_follow`) means no button; everything else is a 404 then.

export const fetchBauFollowState = (serverId: string) =>
  apiFetch<BauFollowState>(`/api/servers/${serverId}/home/follow`);

export const fetchBauFollowDestinations = (serverId: string) =>
  apiFetch<BauFollowDestinations>(
    `/api/servers/${serverId}/home/follow/destinations`,
  );

export const createBauFollow = (
  serverId: string,
  body: CreateBauFollowRequest,
) => post<{ follow: BauFollow }>(`/api/servers/${serverId}/home/follow`, body);

export const fetchChannelBauFollows = (channelId: string) =>
  apiFetch<{ follows: BauFollow[] }>(`/api/channels/${channelId}/bau-follows`);

export const updateBauFollow = (
  followId: string,
  body: UpdateBauFollowRequest,
) => patch<{ follow: BauFollow }>(`/api/bau-follows/${followId}`, body);

export const deleteBauFollow = (followId: string) =>
  del<{ ok: boolean }>(`/api/bau-follows/${followId}`);

/** Source staff: who follows this Baú (server names, never people). */
export const fetchBauFollowers = (
  serverId: string,
  page: { limit?: number; cursor?: string | null } = {},
) => {
  const query = new URLSearchParams();
  if (page.limit) {
    query.set("limit", String(page.limit));
  }
  if (page.cursor) {
    query.set("cursor", page.cursor);
  }
  const qs = query.toString();
  return apiFetch<BauFollowers>(
    `/api/servers/${serverId}/home/followers${qs ? `?${qs}` : ""}`,
  );
};

/** Owner: the "Permitir seguir" switch. Answers the followers read. */
export const updateBauFollowConfig = (serverId: string, allowed: boolean) =>
  patch<BauFollowers>(`/api/servers/${serverId}/home/follow-config`, { allowed });

export const removeBauFollower = (
  serverId: string,
  followId: string,
  block: boolean,
) =>
  del<{ ok: boolean; removed: number }>(
    `/api/servers/${serverId}/home/followers/${followId}${block ? "?block=1" : ""}`,
  );

export const unblockBauFollower = (serverId: string, blockedServerId: string) =>
  del<{ ok: boolean }>(
    `/api/servers/${serverId}/home/follow-blocks/${blockedServerId}`,
  );

/** The sidebar badge: posts this person has not seen. Cheap, no posts. */
export const fetchCommunityHomeUnread = (serverId: string) =>
  apiFetch<CommunityHomeUnreadResponse>(`/api/servers/${serverId}/home/unread`);

/**
 * The sidebar preview: the newest posts as cards with `isNew`, plus the same
 * unread count. 404 while the server has `bau_latest_preview` off; callers go
 * through `readBauRow` (`lib/community-home/latest.ts`), which falls back.
 */
export const fetchCommunityHomeLatest = (serverId: string, lang?: string) =>
  apiFetch<CommunityHomeLatestResponse>(
    `/api/servers/${serverId}/home/latest${lang ? `?lang=${encodeURIComponent(lang)}` : ""}`,
  );

/**
 * Unread Baú posts for every server this account is in, in one read: what the
 * server rail needs to light an icon for a server that is not the open one.
 * Servers with nothing unread are absent.
 */
export const fetchCommunityHomeUnreadAll = () =>
  apiFetch<CommunityHomeUnreadAllResponse>("/api/community-home/unread");

/** Stamp the feed read up to now. Fire and forget; the badge is not truth. */
export const markCommunityHomeRead = (serverId: string) =>
  post<{ ok: boolean }>(`/api/servers/${serverId}/home/read`);

/** Keep one post at the top. Pinning replaces whatever was pinned before. */
export const pinCommunityHomePost = (
  serverId: string,
  postId: string,
  body: PinCommunityHomePostRequest,
) =>
  post<CommunityHomePostResponse>(
    `/api/servers/${serverId}/home/posts/${postId}/pin`,
    body,
  );

export const publishCommunityHomePost = (
  serverId: string,
  postId: string,
  options?: { announceChannelId?: string | null },
) =>
  post<CommunityHomePostResponse & { announced?: boolean }>(
    `/api/servers/${serverId}/home/posts/${postId}/publish`,
    options?.announceChannelId
      ? { announceChannelId: options.announceChannelId }
      : undefined,
  );

export const unpublishCommunityHomePost = (serverId: string, postId: string) =>
  post<CommunityHomePostResponse>(
    `/api/servers/${serverId}/home/posts/${postId}/unpublish`,
  );

export const scheduleCommunityHomePost = (
  serverId: string,
  postId: string,
  body: ScheduleCommunityHomePostRequest,
) =>
  post<CommunityHomePostResponse>(
    `/api/servers/${serverId}/home/posts/${postId}/schedule`,
    body,
  );

export const fetchCommunityHomeComments = (serverId: string, postId: string) =>
  apiFetch<CommunityHomeCommentsResponse>(
    `/api/servers/${serverId}/home/posts/${postId}/comments`,
  );

export const createCommunityHomeComment = (
  serverId: string,
  postId: string,
  body: CreateCommunityHomeCommentRequest,
) =>
  post<{ comment: CommunityHomeComment }>(
    `/api/servers/${serverId}/home/posts/${postId}/comments`,
    body,
  );

export const deleteCommunityHomeComment = (
  serverId: string,
  postId: string,
  commentId: string,
) =>
  del<{ ok: boolean }>(
    `/api/servers/${serverId}/home/posts/${postId}/comments/${commentId}`,
  );

/** Toggle: liking a liked post unlikes it. */
export const toggleCommunityHomeLike = (serverId: string, postId: string) =>
  post<CommunityHomeLikeResponse>(
    `/api/servers/${serverId}/home/posts/${postId}/likes`,
  );

/** Whether this deployment can store Baú media, so the picker can be hidden. */
export const fetchCommunityHomeMediaConfig = (serverId: string) =>
  apiFetch<{ enabled: boolean; maxBytes: number }>(
    `/api/servers/${serverId}/home/media/config`,
  );

export const createCommunityHomeMediaUpload = (
  serverId: string,
  body: CreateCommunityHomeMediaUploadRequest,
) =>
  post<CreateCommunityHomeMediaUploadResponse>(
    `/api/servers/${serverId}/home/media`,
    body,
  );

export const claimCommunityHomeMediaUpload = (
  serverId: string,
  body: ClaimCommunityHomeMediaRequest,
) =>
  post<ClaimCommunityHomeMediaResponse>(
    `/api/servers/${serverId}/home/media/claim`,
    body,
  );

// ------------------------------------------------------------------ reports

/**
 * File a report. The body says *what* is wrong, never where the report should
 * go — the server derives that from the reported message or the named server,
 * so a client cannot aim a complaint at the wrong moderators.
 */
export const createReport = (body: CreateReportRequest) =>
  post<{ report: Report }>("/api/reports", body);

/**
 * The settings feedback box — product feedback for the operator, a different
 * queue from reports entirely.
 */
export const sendFeedback = (body: CreateFeedbackRequest) =>
  post<{ feedback: FeedbackItem }>("/api/feedback", body);

/** Same bare-integer cursor contract as the audit log. */
function reportQuery(options: { before?: string; status?: ReportStatus }) {
  const params = new URLSearchParams();
  if (options.before) params.set("before", options.before);
  if (options.status) params.set("status", options.status);
  const query = params.toString();
  return query ? `?${query}` : "";
}

export const fetchServerReports = (
  serverId: string,
  options: { before?: string; status?: ReportStatus } = {},
) =>
  apiFetch<ReportPage>(
    `/api/servers/${serverId}/reports${reportQuery(options)}`,
  );

/**
 * The reporter's own reports, in the narrow shape they may see — no moderator
 * name and no snapshot of anyone's content.
 */
export const fetchMyReports = (
  options: { before?: string; status?: ReportStatus } = {},
) => apiFetch<ReportSummaryPage>(`/api/reports/mine${reportQuery(options)}`);

export const resolveReport = (
  reportId: string,
  body: ResolveReportRequest,
) => patch<{ report: Report }>(`/api/reports/${reportId}`, body);

/**
 * Every report an instance moderator may see, across every server and the
 * instance queue alike — the surface `/api/reports/instance` and a server's
 * own `/api/servers/:id/reports` used to force apart. 200 for a moderator,
 * anything else means "not visible", never just a 404.
 */
export const fetchAllReports = (
  options: { before?: string; status?: ReportStatus } = {},
) => apiFetch<AllReportPage>(`/api/reports/all${reportQuery(options)}`);

/**
 * What a moderator needs to judge one report (the card's "Contexto" panel).
 * 404 for anybody who may not read the queue the report lives in, the same
 * answer as a report that does not exist.
 */
export const fetchReportContext = (reportId: string) =>
  apiFetch<ReportContext>(`/api/reports/${reportId}/context`);

/**
 * Ask for ONE look at an image or gif on a reported message: a signed URL that
 * lives 60 seconds. 404 while the `report_attachment_preview` flag is off or for
 * anybody who may not read the report, 403 when a guardrail refuses it (the
 * scanner flagged it, it is quarantined, it is not a picture), 429 on a burst.
 * Never call this on render: the card asks only after a click.
 */
export const revealReportAttachment = (reportId: string, attachmentId: string) =>
  post<ReportAttachmentReveal>(
    `/api/reports/${reportId}/attachments/${attachmentId}/reveal`,
  );

/**
 * Terminate somebody else's account (instance moderators only). This is the
 * ONLY instance-level sanction there is: the same deletion as
 * `DELETE /api/me`, aimed at another person. 409 `owned_servers` when the
 * account owns a server other people are in; `details.servers` names them.
 */
export const terminateAccount = (userId: string) =>
  del<{ ok: true }>(`/api/admin/users/${userId}`);

/** Deletes the reported message. 400 when there is nothing live to remove. */
export const removeReportedMessage = (reportId: string) =>
  post<{ ok: true }>(`/api/reports/${reportId}/remove-message`, undefined);

export interface SoundboardSoundDto {
  id: string;
  name: string;
  emoji: string;
  contentType: "audio/mpeg" | "audio/ogg";
  byteSize: number;
  durationMs: number;
  volume: number;
  url: string | null;
  /** Who added it. Only sent to people who manage the board. */
  addedBy?: { id: string; name: string } | null;
}

export const fetchSoundboard = (serverId: string) =>
  apiFetch<{
    sounds: SoundboardSoundDto[];
    maxSounds: number;
    /** Stored sounds plus uploads in flight: what the mint counts. Older API: absent. */
    slotsUsed?: number;
  }>(
    `/api/servers/${serverId}/soundboard`,
  );

export const createSoundboardUpload = (
  serverId: string,
  body: { contentType: "audio/mpeg" | "audio/ogg"; byteSize: number },
) =>
  post<{ key: string; uploadUrl: string; expiresAt: string }>(
    `/api/servers/${serverId}/soundboard/uploads`,
    body,
  );

export const claimSoundboardSound = (
  serverId: string,
  body: { key: string; name: string; emoji: string; volume?: number },
) =>
  post<{ sound: SoundboardSoundDto }>(
    `/api/servers/${serverId}/soundboard`,
    body,
  );

export const updateSoundboardSound = (
  serverId: string,
  soundId: string,
  body: { name?: string; emoji?: string; volume?: number },
) =>
  patch<{ sound: SoundboardSoundDto }>(
    `/api/servers/${serverId}/soundboard/${soundId}`,
    body,
  );

export const deleteSoundboardSound = (serverId: string, soundId: string) =>
  apiFetch<{ ok: true }>(`/api/servers/${serverId}/soundboard/${soundId}`, {
    method: "DELETE",
  });

// ------------------------------------------------------------ server bots

/** `GET /api/bots/config?serverId=`: the `custom_bots` flag and a model to answer. */
export const fetchBotsConfig = (serverId: string) =>
  apiFetch<ServerBotsConfig>(`/api/bots/config?serverId=${encodeURIComponent(serverId)}`);

export const fetchServerBots = (serverId: string) =>
  apiFetch<{ bots: ServerBotDto[]; maxBots: number }>(`/api/servers/${serverId}/bots`);

export const createServerBot = (serverId: string, body: CreateServerBotRequest) =>
  post<{ bot: ServerBotDto; missingPermissions?: string }>(`/api/servers/${serverId}/bots`, body);

export const updateServerBot = (
  serverId: string,
  botId: string,
  body: UpdateServerBotRequest,
) =>
  patch<{ bot: ServerBotDto; missingPermissions?: string }>(
    `/api/servers/${serverId}/bots/${botId}`,
    body,
  );

/** One turn of the wizard's practice chat with a bot that does not exist yet. */
export const testServerBot = (serverId: string, body: BotTestRequest) =>
  post<BotTestResponse>(`/api/servers/${serverId}/bots/test`, body);

/** The wizard's last step: post the bot's hello, as the bot, in one of its channels. */
export const postBotIntro = (serverId: string, botId: string, body: { channelId: string; body: string; nonce?: string }) =>
  post<{ messageId: string }>(`/api/servers/${serverId}/bots/${botId}/intro`, body);

/** The bot settings page's first tab: today's numbers and recent activity. */
export const fetchBotOverview = (serverId: string, botId: string) =>
  apiFetch<ServerBotOverview>(`/api/servers/${serverId}/bots/${botId}/overview`);

export const deleteServerBot = (serverId: string, botId: string) =>
  apiFetch<{ ok: true }>(`/api/servers/${serverId}/bots/${botId}`, { method: "DELETE" });

/** A bot plan card's Confirm or Cancel. 409 means already decided or expired. */
export const decideBotPlan = (planId: string, decision: "yes" | "no") =>
  post<{ ok: true }>(`/api/bots/plans/${planId}/decision`, { decision });

export const answerBotAsk = (messageId: string, option: number) =>
  post<{ ok: true }>(`/api/bots/asks/${messageId}/answer`, { option });
