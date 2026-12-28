import { getVapidHeaders, sendNotification } from "web-push";
import { z } from "zod";
import type { ChannelKind, UserPreferences } from "@pqp/shared";
import { getPool } from "../db.js";
import { getPreferences, mergePreferences } from "./preferences.js";
import {
  buildCommunityHomePostPushCopy,
  buildConversationPushCopy,
  buildJamTakePushCopy,
  type JamTakePushKind,
  buildStreamStartedPushCopy,
  resolvePushLocale,
  resolveStreamAlertLocale,
  type PushLocale,
  type StreamAlertLocale,
} from "./push-copy.js";
import { hasAttentiveSocket, hasClusterSocket } from "../ws/status.js";
import { isEnabled } from "../lib/flags.js";
import { logEvent } from "../lib/log.js";
import {
  createPushPacer,
  SMALL_FANOUT_SIZE,
  type PushSend,
} from "../lib/push-pacer.js";
import { notePush } from "./push-metrics.js";
import {
  notePushAttentionPassed,
  notePushSkipped,
  type PushSkipContext,
  type PushSkipKind,
  type PushSkipReason,
} from "./push-skips.js";
import {
  type ApnsConfig,
  isApnsEnabled,
  isApnsTokenGone,
  readApnsConfig,
  sendApnsPush,
} from "./apns.js";
import {
  type FcmConfig,
  type FcmDelivery,
  isFcmEnabled,
  isFcmTokenGone,
  readFcmConfig,
  sendFcmPush,
} from "./fcm.js";

/**
 * Push — how a mention, reply or DM reaches a phone that is closed.
 *
 * TWO LEGS, ONE DECISION. Web Push (VAPID, for browsers and the installed PWA)
 * and APNs (for the native iOS app) are different transports for the same
 * conclusion. Everything above the last mile — who is a candidate, who has no
 * live socket, whose level allows it, what the notification says — is decided
 * once here and handed to both. `deliverToUsers` is where they diverge, and it
 * is the only place they do. Adding a platform means adding a branch there and
 * a row shape in `push_subscriptions`, not a parallel pipeline.
 *
 * Each leg is inert unless its own env is set, the same posture as S3: an
 * instance with no VAPID keys answers `enabled: false` to the browser and
 * stores no subscriptions; an instance with no APNs key refuses device tokens.
 * There is no partial mode within a leg. An instance with neither sends
 * nothing and does no work at all.
 *
 * The `web-push` dependency is deliberate, not convenience. Sending one push
 * means per-message ECDH key agreement + HKDF + AES-128-GCM payload encryption
 * (RFC 8291) and a signed VAPID JWT over ES256 (RFC 8292), with each browser
 * vendor's push service rejecting slightly-wrong encodings in slightly
 * different ways. That is exactly the category of crypto this codebase does
 * not hand-roll — a home-grown encoder that got a salt length wrong would fail
 * only on one vendor's service, in production, silently.
 *
 * WHO GETS A PUSH IS NOT DECIDED HERE. `notifyChannelActivity` in ws/chat.ts
 * already answers "who deserves to hear about this message" — audience,
 * blocks, mentions — and this module is handed its conclusions. What is
 * decided here is only the push-specific narrowing: no live socket anywhere
 * (with `push_attention_gate` on, no socket that is in front of the person;
 * see `socketRefusal`), not on do-not-disturb, and a per-channel level that
 * allows it. Every one of
 * those that refuses somebody says so: `push-skips.ts` counts it on
 * `GET /api/admin/metrics` and logs `push.skipped` with the reason.
 *
 * PUSHES FIRE ON THE ORIGIN INSTANCE ONLY. A user with no socket is on no
 * instance, so if the cluster-bus copy of the activity fan-out also pushed,
 * every instance would send the same notification once. The bus handler in
 * chat.ts passes `webPush: false` for exactly this reason.
 */

// ------------------------------------------------------------ configuration

export interface VapidConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/**
 * Read the env on every call rather than caching at import: this module loads
 * before dotenv has necessarily run in some entrypoints, and tests flip the
 * variables per case. Three string reads per message is not a cost.
 */
export function readVapidConfig(): VapidConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  const subject = process.env.VAPID_SUBJECT;
  if (!publicKey || !privateKey || !subject) {
    return null;
  }
  return { publicKey, privateKey, subject };
}

/**
 * Whether the *Web Push* leg can send. Named without a qualifier for history:
 * the web client reads it through `/api/push/config` to decide whether to offer
 * its toggle, and that answer is about VAPID specifically. Use
 * `isAnyPushEnabled` for "is there any point doing push work at all".
 */
export function isPushEnabled(): boolean {
  return readVapidConfig() !== null;
}

/**
 * The guard on the fan-out entry points. A deployment with APNs configured but
 * no VAPID keys must still push to phones — checking only VAPID here is the
 * bug that would make the whole iOS leg dead on a server that never wanted the
 * web one.
 */
export function isAnyPushEnabled(): boolean {
  return isPushEnabled() || isApnsEnabled() || isFcmEnabled();
}

/** What the client needs to call `pushManager.subscribe`. Never the private key. */
export function getVapidPublicKey(): string | null {
  return readVapidConfig()?.publicKey ?? null;
}

// ------------------------------------------------------- route body schemas

/**
 * The shape `PushSubscription.toJSON()` produces. `https` is required rather
 * than assumed: the endpoint is a URL this server will later POST encrypted
 * payloads to, so accepting an attacker-supplied plain-http collector would
 * turn every push into a beacon.
 */
export const pushSubscriptionSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(2048)
    .refine((value) => value.startsWith("https://"), {
      message: "Push endpoints must be https",
    }),
  keys: z.object({
    p256dh: z.string().min(1).max(512),
    auth: z.string().min(1).max(512),
  }),
});

export type PushSubscriptionBody = z.infer<typeof pushSubscriptionSchema>;

/**
 * An APNs device token, as `didRegisterForRemoteNotificationsWithDeviceToken`
 * hands it over: 32 bytes hex-encoded today, but Apple has changed the length
 * before (it went from 32 to 100 bytes for a while) and explicitly documents
 * that the size is not fixed. So the shape is checked — lowercase hex, because
 * that is what the app's own encoder produces — and the length is bounded
 * generously rather than pinned.
 */
export const apnsSubscriptionSchema = z.object({
  platform: z.literal("apns"),
  token: z
    .string()
    .min(32)
    .max(400)
    .regex(/^[0-9a-f]+$/, "APNs device tokens are lowercase hex"),
});

export type ApnsSubscriptionBody = z.infer<typeof apnsSubscriptionSchema>;

/**
 * An FCM registration token, as `FirebaseMessaging.getToken()` hands it to the
 * Android app. Unlike an APNs token it is not hex: it is a long, opaque,
 * mixed-case string that always contains a `:` (an `<app-instance>:<APA91b…>`
 * shape), so it is matched only loosely and bounded generously rather than
 * pinned to a charset that FCM does not promise. The `platform` literal is what
 * discriminates it from the two older shapes; see `pushRegistrationSchema`.
 */
export const fcmSubscriptionSchema = z.object({
  platform: z.literal("fcm"),
  // Registration tokens are ~150-200 chars today, of the form
  // "<instance-id>:APA91b<...>", but Google documents the length as not fixed.
  // Bounded generously and checked for shape, not pinned to a charset FCM does
  // not promise.
  token: z
    .string()
    .min(64)
    .max(4096)
    .regex(/^[A-Za-z0-9_:.-]+$/, "FCM registration tokens are URL-safe base64-ish"),
});

export type FcmSubscriptionBody = z.infer<typeof fcmSubscriptionSchema>;

/**
 * What `POST /api/push/subscriptions` accepts. A union rather than a route per
 * platform, so "register this device for notifications" stays one endpoint.
 *
 * ORDER MATTERS AND IS THE COMPATIBILITY GUARANTEE: the two token members are
 * tried first and each requires its own `platform` literal (`apns` / `fcm`),
 * which a Web Push body does not carry, so every request the web client has
 * ever sent still falls through to `pushSubscriptionSchema` and parses as it
 * did before. The two token shapes are mutually exclusive on that literal, so
 * their order relative to each other does not matter.
 */
export const pushRegistrationSchema = z.union([
  apnsSubscriptionSchema,
  fcmSubscriptionSchema,
  pushSubscriptionSchema,
]);

export type PushRegistrationBody = z.infer<typeof pushRegistrationSchema>;

export const pushSettingsSchema = z.object({
  /**
   * Whether a DM push may name the sender. Defaults to false — "no content in
   * pushes" is ON for direct messages until the user says otherwise, because a
   * lock screen is the one surface other people routinely see.
   */
  dmDetails: z.boolean(),
});

// -------------------------------------------------------------- settings

/**
 * Push settings ride in `user_preferences.settings.push`, next to the levels
 * and manual status this module also reads at send time. The key is not part
 * of `userPreferencesSchema` on purpose: `PATCH /api/me/preferences` strips
 * unknown keys, so the only writer is `savePushSettings` below — and the jsonb
 * merge in `mergePreferences` means a client patching its theme can never drop
 * it.
 */
interface PushSettings {
  dmDetails?: boolean;
}

function readPushSettings(settings: UserPreferences | null): PushSettings {
  const push = (settings as { push?: unknown } | null)?.push;
  if (typeof push !== "object" || push === null) {
    return {};
  }
  const record = push as Record<string, unknown>;
  return { dmDetails: record.dmDetails === true };
}

export function wantsDmDetails(settings: UserPreferences | null): boolean {
  return readPushSettings(settings).dmDetails === true;
}

export async function getPushSettings(
  userId: string,
): Promise<{ dmDetails: boolean }> {
  return { dmDetails: wantsDmDetails(await getPreferences(userId)) };
}

export async function savePushSettings(
  userId: string,
  settings: { dmDetails: boolean },
): Promise<{ dmDetails: boolean }> {
  const merged = await mergePreferences(userId, {
    push: { dmDetails: settings.dmDetails },
  } as unknown as UserPreferences);
  return { dmDetails: wantsDmDetails(merged) };
}

// ---------------------------------------------------------- subscriptions

/**
 * Enough for a phone, a laptop, a desktop and some churn; small enough that
 * one account cannot make every mention cost hundreds of vendor round-trips.
 */
export const MAX_PUSH_SUBSCRIPTIONS_PER_USER = 8;

export type PushPlatform = "web" | "apns" | "fcm";

/**
 * One row shape for every leg. The nullability is not sloppiness — it is the
 * `platform` discriminant, and the CHECK constraint in schema.sql is what makes
 * it a real one: a `web` row has an endpoint and keys and no token, an `apns`
 * or `fcm` row has a token and neither. `apns` and `fcm` share the row shape
 * (both are opaque device tokens) and differ only in the discriminant and the
 * transport the delivery code below routes them to. Reading a row means
 * switching on `platform` first, exactly as that code does.
 */
export interface StoredPushSubscription {
  id: string;
  user_id: string;
  platform: PushPlatform;
  /** Web Push only. */
  endpoint: string | null;
  p256dh: string | null;
  auth: string | null;
  /** APNs and FCM (the token's meaning is the `platform`'s to say). */
  token: string | null;
}

const SUBSCRIPTION_COLUMNS =
  "id, user_id, platform, endpoint, p256dh, auth, token";

/**
 * Trim to the cap, oldest first. Old is the right axis: the newest subscription
 * is the device the user is holding right now, and the stalest is the most
 * likely to be a browser profile that no longer exists.
 *
 * The cap is per *account*, across both platforms deliberately: the thing being
 * bounded is how many vendor round-trips one mention can cost, and a phone's
 * APNs token costs exactly as much as a laptop's endpoint.
 */
async function trimSubscriptions(userId: string): Promise<void> {
  await getPool().query(
    `DELETE FROM push_subscriptions
     WHERE user_id = $1
       AND id NOT IN (
         SELECT id FROM push_subscriptions
         WHERE user_id = $1
         ORDER BY created_at DESC, id DESC
         LIMIT $2
       )`,
    [userId, MAX_PUSH_SUBSCRIPTIONS_PER_USER],
  );
}

/**
 * Upsert on the endpoint, not on (user, endpoint): a browser profile has one
 * endpoint, and if a second account subscribes on the same device the endpoint
 * must follow the account that is actually signed in — two rows would push
 * user A's mentions to whoever holds the phone now.
 */
export async function savePushSubscription(
  userId: string,
  body: PushSubscriptionBody,
): Promise<void> {
  await getPool().query(
    `INSERT INTO push_subscriptions (user_id, platform, endpoint, p256dh, auth)
     VALUES ($1, 'web', $2, $3, $4)
     ON CONFLICT (endpoint) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           platform = 'web',
           p256dh = EXCLUDED.p256dh,
           auth = EXCLUDED.auth,
           created_at = NOW()`,
    [userId, body.endpoint, body.keys.p256dh, body.keys.auth],
  );
  await trimSubscriptions(userId);
}

/**
 * The APNs equivalent, upserting on the token for exactly the same reason: one
 * device has one token, and if two accounts sign in on the same phone the token
 * must follow whoever is signed in now — the alternative is one person's DMs on
 * another person's lock screen.
 *
 * Re-posting an unchanged token is the normal case, not an edge one: iOS hands
 * the token to the app on *every* launch and it may silently differ, so the app
 * is expected to send it every time. That makes this the hottest write in the
 * push surface, which is why it is one statement with no read first.
 */
export async function saveApnsSubscription(
  userId: string,
  token: string,
): Promise<void> {
  await getPool().query(
    // `WHERE platform = 'apns'` is not a filter on the update — it is how
    // Postgres *infers* which index arbitrates the conflict. The uniqueness on
    // `token` is a partial index (see schema.sql: `web` rows all have a null
    // token), and inference against a partial index requires its predicate
    // restated here. Omit it and every insert fails with "no unique or
    // exclusion constraint matching the ON CONFLICT specification".
    `INSERT INTO push_subscriptions (user_id, platform, token)
     VALUES ($1, 'apns', $2)
     ON CONFLICT (token) WHERE platform = 'apns' DO UPDATE
       SET user_id = EXCLUDED.user_id,
           created_at = NOW()`,
    [userId, token],
  );
  await trimSubscriptions(userId);
}

/**
 * The FCM equivalent of `saveApnsSubscription`, upserting on the token for the
 * same reason and against its own partial unique index (see schema.sql: the
 * `fcm` partial index, distinct from the `apns` one, so an FCM token and an
 * APNs token can never be mistaken for the same device even in the vanishingly
 * unlikely event their opaque strings collide). The Android app re-posts on
 * every launch and after every rotation, so this is a hot write with no read
 * first, exactly as APNs is.
 */
export async function saveFcmSubscription(
  userId: string,
  token: string,
): Promise<void> {
  await getPool().query(
    `INSERT INTO push_subscriptions (user_id, platform, token)
     VALUES ($1, 'fcm', $2)
     ON CONFLICT (token) WHERE platform = 'fcm' DO UPDATE
       SET user_id = EXCLUDED.user_id,
           created_at = NOW()`,
    [userId, token],
  );
  await trimSubscriptions(userId);
}

/** Dispatches on the discriminant so the route stays a few lines. */
export async function savePushRegistration(
  userId: string,
  body: PushRegistrationBody,
): Promise<void> {
  if ("platform" in body && body.platform === "apns") {
    await saveApnsSubscription(userId, body.token);
    return;
  }
  if ("platform" in body && body.platform === "fcm") {
    await saveFcmSubscription(userId, body.token);
    return;
  }
  await savePushSubscription(userId, body as PushSubscriptionBody);
}

/** Scoped by user id as well as endpoint, so nobody can delete another account's. */
export async function deletePushSubscription(
  userId: string,
  endpoint: string,
): Promise<void> {
  await getPool().query(
    `DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2`,
    [userId, endpoint],
  );
}

/** Same scoping, for a phone turning notifications off. */
export async function deleteApnsSubscription(
  userId: string,
  token: string,
): Promise<void> {
  await getPool().query(
    `DELETE FROM push_subscriptions
     WHERE user_id = $1 AND platform = 'apns' AND token = $2`,
    [userId, token],
  );
}

/**
 * Unregister a device token without the caller having to know which token
 * platform it is. The `DELETE /api/push/subscriptions?token=` route sees only a
 * string, and an Android build and an iOS build both send one; scoping to the
 * caller's own rows and to the two token platforms deletes exactly the right
 * row whichever it is, and can never touch a `web` row (whose token is null).
 */
export async function deleteTokenSubscription(
  userId: string,
  token: string,
): Promise<void> {
  await getPool().query(
    `DELETE FROM push_subscriptions
     WHERE user_id = $1 AND platform IN ('apns', 'fcm') AND token = $2`,
    [userId, token],
  );
}

export async function listPushSubscriptions(
  userId: string,
): Promise<StoredPushSubscription[]> {
  const result = await getPool().query<StoredPushSubscription>(
    `SELECT ${SUBSCRIPTION_COLUMNS}
     FROM push_subscriptions WHERE user_id = $1
     ORDER BY created_at DESC`,
    [userId],
  );
  return result.rows;
}

async function pruneSubscription(id: string): Promise<void> {
  await getPool().query(`DELETE FROM push_subscriptions WHERE id = $1`, [id]);
}

// ------------------------------------------------------------- test seams

/**
 * How a given push should travel, decided per *event kind* rather than per
 * subscription: a message and a call have opposite relationships with time.
 */
export interface PushDeliveryOptions {
  /** How long the vendor may hold the push for an unreachable device. */
  ttlSeconds: number;
  /** RFC 8030 Urgency — whether a dozing device should wake for this. */
  urgency: "normal" | "high";
  /** Set on the sends of a large fan-out, the only ones the pacer handles. */
  paced?: true;
}

/**
 * A `push_subscriptions` row already narrowed to the Web Push leg — the three
 * columns an `apns` row leaves null are non-null here. The narrowing happens
 * once, in `deliverToUsers`, so nothing downstream re-checks it.
 */
export type WebPushTarget = StoredPushSubscription & {
  endpoint: string;
  p256dh: string;
  auth: string;
};

type PushSender = (
  subscription: WebPushTarget,
  payload: string,
  config: VapidConfig,
  delivery: PushDeliveryOptions,
) => Promise<void>;

/**
 * A push older than a day is about a conversation that has moved on; better it
 * evaporates at the vendor than lands stale.
 */
export const PUSH_TTL_SECONDS = 24 * 60 * 60;

/**
 * A call push, by contrast, is about something that stops existing when the
 * ring times out (`CALL_RING_TIMEOUT_MS` = 45s): delivered at minute two it is
 * not late, it is *wrong* — a phone buzzing about a call nobody is placing.
 * Ring timeout plus a little transit slack, and nothing more. This asymmetry
 * is the whole reason calls have their own send path instead of riding
 * `sendChannelPush`.
 */
export const CALL_PUSH_TTL_SECONDS = 50;

const MESSAGE_DELIVERY: PushDeliveryOptions = {
  ttlSeconds: PUSH_TTL_SECONDS,
  urgency: "normal",
};

/** High urgency is what asks the vendor to wake a device in doze for the ring. */
const CALL_DELIVERY: PushDeliveryOptions = {
  ttlSeconds: CALL_PUSH_TTL_SECONDS,
  urgency: "high",
};

/**
 * The same bound APNs and FCM have. web-push has none by default, and a paced
 * send holds a slot until it settles.
 */
const WEB_PUSH_TIMEOUT_MS = 10_000;

/** How long one signed VAPID header is reused. The token itself lasts 12h. */
export const VAPID_HEADER_REUSE_MS = 60 * 60 * 1000;

const vapidHeaders = new Map<string, { value: string; mintedAtMs: number }>();

function vapidCacheKey(endpoint: string, config: VapidConfig): string {
  return [new URL(endpoint).origin, config.subject, config.publicKey].join(" ");
}

/**
 * The VAPID `Authorization` header for one push service. It names the origin and
 * nothing about the subscription, so a large fan-out signs it once per origin
 * instead of once per send.
 */
function vapidAuthorization(endpoint: string, config: VapidConfig): string {
  const audience = new URL(endpoint).origin;
  const key = vapidCacheKey(endpoint, config);
  const cached = vapidHeaders.get(key);
  const now = Date.now();
  if (cached && now - cached.mintedAtMs < VAPID_HEADER_REUSE_MS) {
    return cached.value;
  }
  const value = getVapidHeaders(
    audience,
    config.subject,
    config.publicKey,
    config.privateKey,
    "aes128gcm",
  ).Authorization;
  // Real push services are a handful of hosts. The bound is for the rest.
  if (vapidHeaders.size >= 100) {
    vapidHeaders.clear();
  }
  vapidHeaders.set(key, { value, mintedAtMs: now });
  return value;
}

const realSender: PushSender = async (subscription, payload, config, delivery) => {
  await sendNotification(
    {
      endpoint: subscription.endpoint,
      keys: { p256dh: subscription.p256dh, auth: subscription.auth },
    },
    payload,
    {
      TTL: delivery.ttlSeconds,
      urgency: delivery.urgency,
      // Per call rather than `setVapidDetails` at module scope, so nothing
      // global is mutated and a test can never see another test's keys.
      ...(delivery.paced
        ? {
            headers: {
              Authorization: vapidAuthorization(subscription.endpoint, config),
            },
            timeout: WEB_PUSH_TIMEOUT_MS,
          }
        : {
            vapidDetails: {
              subject: config.subject,
              publicKey: config.publicKey,
              privateKey: config.privateKey,
            },
          }),
    },
  );
};

let sender: PushSender = realSender;

export function setPushSenderForTests(next: PushSender | null): void {
  sender = next ?? realSender;
}

/**
 * Where this person's sockets stand, cluster-wide: none at all, connected but
 * with nothing in front of them, or at least one screen in front of them
 * (foreground and not idle, `socketIsAttentive` in ws/status.ts). The status
 * registry already merges every instance's contribution, so this is two
 * in-memory reads, whichever machine holds the socket.
 *
 * Invisible users count as connected: they are reading the channel live, and
 * pushing their phone as well would double-notify exactly the people who asked
 * to be least visible. `hasClusterSocket` says so already.
 */
export type SocketPresence = "none" | "background" | "attentive";

function registrySocketPresence(userId: string): SocketPresence {
  if (!hasClusterSocket(userId)) {
    return "none";
  }
  return hasAttentiveSocket(userId) ? "attentive" : "background";
}

let socketPresence: (userId: string) => SocketPresence = registrySocketPresence;

/**
 * Test seam, the old boolean shape: `true` is a socket in front of them, which
 * is what "connected" meant to every test written before the attention gate.
 */
export function setLiveSocketProbeForTests(
  next: ((userId: string) => boolean) | null,
): void {
  socketPresence = next
    ? (userId) => (next(userId) ? "attentive" : "none")
    : registrySocketPresence;
}

/** Test seam with the whole answer, for the attention gate's cases. */
export function setSocketPresenceProbeForTests(
  next: ((userId: string) => SocketPresence) | null,
): void {
  socketPresence = next ?? registrySocketPresence;
}

/**
 * DOES A SOCKET STAND IN THE WAY OF THIS PUSH? Null means no.
 *
 * Gate off (the default, and every deployment before it): any socket anywhere
 * blocks, the rule that let one forgotten tab or a minimised desktop window
 * silence every phone the account owns.
 *
 * Gate on (`push_attention_gate`): only a socket in front of the person blocks.
 * A connection that is backgrounded, hidden, unfocused past its grace, or idle
 * no longer speaks for them, so the phone is told.
 */
export function socketRefusal(
  presence: SocketPresence,
  attentionGate: boolean,
): Extract<PushSkipReason, "live_socket" | "attentive_socket"> | null {
  if (presence === "none") {
    return null;
  }
  if (!attentionGate) {
    return "live_socket";
  }
  return presence === "attentive" ? "attentive_socket" : null;
}

/** Read once per fan-out, so one decision never straddles a flip. */
function attentionGateOn(): boolean {
  return isEnabled("push_attention_gate");
}

/**
 * Whether `userId` gets past the socket rule, counting the refusal, or (gate
 * on) the connected person the old rule would have refused and this one lets
 * through: `pushAttentionPassed`, the number that says the gate is working.
 */
function passesSocketRule(
  userId: string,
  attentionGate: boolean,
  kind: PushSkipKind,
  skipContext: PushSkipContext,
): boolean {
  const presence = socketPresence(userId);
  const refusal = socketRefusal(presence, attentionGate);
  if (refusal) {
    notePushSkipped(kind, refusal, userId, skipContext);
    return false;
  }
  if (presence !== "none") {
    notePushAttentionPassed(kind);
  }
  return true;
}

/** The ids the socket rule lets through; the rest are counted as skips. */
function splitOnLiveSocket(
  userIds: readonly string[],
  kind: PushSkipKind,
  skipContext: PushSkipContext,
): string[] {
  const attentionGate = attentionGateOn();
  return userIds.filter((userId) =>
    passesSocketRule(userId, attentionGate, kind, skipContext),
  );
}

/** Drop (and count) everybody whose stored status is do-not-disturb. */
function withoutDnd(
  userIds: readonly string[],
  preferences: ReadonlyMap<string, UserPreferences>,
  kind: PushSkipKind,
  skipContext: PushSkipContext,
): string[] {
  return userIds.filter((userId) => {
    if (preferences.get(userId)?.status === "dnd") {
      notePushSkipped(kind, "dnd", userId, skipContext);
      return false;
    }
    return true;
  });
}

// --------------------------------------------------------------- decisions

export type ManualStatusLike = string | undefined;

export interface PushDecisionInput {
  /** Mentioned by name or replied to — the two "you specifically" signals. */
  mention: boolean;
  channelKind: ChannelKind;
  /** `user_preferences.settings.status`, read at send time. */
  manualStatus: ManualStatusLike;
  /** The resolved notification level for this channel (most specific wins). */
  level: "all" | "mentions" | "none";
}

/**
 * The push-worthiness matrix, kept pure so the tests can walk it exhaustively.
 *
 * - DND wins over everything: it is checked server-side at send time because
 *   the client that normally suppresses interruptions is, by definition of
 *   this whole feature, not running.
 * - "none" is a mute, and a mute muted the phone too.
 * - A mention or reply pushes at "all" and "mentions" alike.
 * - A conversation message (dm/group) pushes only at "all" — turning a
 *   conversation to "mentions" says plain messages should not buzz, and the
 *   phone honours the same choice the desktop does.
 * - A plain server-channel message NEVER pushes, whatever the level. That is
 *   requirement one of this feature: mentions, replies and DMs only.
 */
export function shouldPush(input: PushDecisionInput): boolean {
  return pushRefusal(input) === null;
}

/**
 * The same matrix as `shouldPush`, saying which rule refused: null means push.
 * `push-skips.ts` counts the answer, so the order of these checks is also the
 * order the skip reasons are attributed in.
 */
export function pushRefusal(
  input: PushDecisionInput,
): Extract<PushSkipReason, "dnd" | "muted" | "level"> | null {
  if (input.manualStatus === "dnd") {
    return "dnd";
  }
  if (input.level === "none") {
    return "muted";
  }
  if (input.mention) {
    return null;
  }
  if (input.channelKind !== "server") {
    return input.level === "all" ? null : "level";
  }
  // A plain server-channel message. Unreachable from `sendChannelPush`, whose
  // candidates for a server channel are only the mentioned and the replied-to.
  return "level";
}

/**
 * The same most-specific-wins resolution the client's
 * `resolveNotificationLevel` performs, over the same stored object — kept in
 * lockstep so the phone and the desktop cannot disagree about a mute.
 *
 * `parentChannelId` is the channel a thread or forum post sits under. Nobody
 * sets a level on a thread (there is no surface for it), so without this step
 * muting `#geral` or a forum muted nothing inside its threads and posts: a
 * mention there skipped straight to the server's level. Thread, then parent,
 * then server.
 */
export function resolvePushLevel(
  settings: UserPreferences | null,
  serverId: string | null,
  channelId: string,
  parentChannelId: string | null = null,
): "all" | "mentions" | "none" {
  const notifications = settings?.notifications;
  const channelLevel = notifications?.channels?.[channelId];
  if (channelLevel) {
    return channelLevel;
  }
  if (parentChannelId) {
    const parentLevel = notifications?.channels?.[parentChannelId];
    if (parentLevel) {
      return parentLevel;
    }
  }
  if (serverId) {
    const serverLevel = notifications?.servers?.[serverId];
    if (serverLevel) {
      return serverLevel;
    }
  }
  // No server: a conversation. The split defaults are an explicit choice, so
  // an account that never made one resolves through `default` exactly as it
  // always did, and a server's plain message still never pushes whatever this
  // says (`shouldPush`).
  const split = serverId ? notifications?.serverDefault : notifications?.dmDefault;
  return split ?? notifications?.default ?? "all";
}

// ----------------------------------------------------------------- payload

/**
 * Everything past this is noise on a lock screen, and every extra byte is a
 * byte encrypted, transferred and stored by a third party's push service.
 */
export const PUSH_LABEL_MAX_LENGTH = 64;

export function truncateLabel(value: string): string {
  if (value.length <= PUSH_LABEL_MAX_LENGTH) {
    return value;
  }
  return `${value.slice(0, PUSH_LABEL_MAX_LENGTH - 1)}…`;
}

export interface PushPayloadInput {
  channelKind: ChannelKind;
  /** True when this recipient was @-mentioned; false for a reply / plain DM. */
  mention: boolean;
  reply: boolean;
  dmDetails: boolean;
  channelId: string;
  serverId: string | null;
  channelName: string | null;
  serverName: string | null;
  authorName: string | null;
  /**
   * This recipient's `settings.locale`. Conversation copy only — a server
   * mention/reply push stays English, unchanged by this field.
   */
  locale: PushLocale;
  /** A conversation voice note's length; conversation copy only. */
  voiceDurationMs?: number | null;
  /** A system message (`nudge`); conversation copy only. */
  systemKind?: "nudge" | null;
}

export interface PushPayload {
  title: string;
  body: string;
  /** SPA path the service worker opens on tap. */
  path: string;
  /** One live notification per channel — same collapsing the in-app path uses. */
  tag: string;
}

/**
 * MESSAGE BODIES ARE NEVER IN A PUSH. The payload is built from ids and names
 * only — the fan-out this rides on (`notifyChannelActivity`) deliberately does
 * not carry message content, so there is nothing here to leak even by mistake.
 *
 * What `dmDetails` governs is the *sender's identity* on a direct message:
 * off (the default), a DM push says "New direct message" and nothing else;
 * on, it names who. Server-channel mention pushes always name the channel and
 * author — that is addressing metadata a fellow server member already sees,
 * and a push that says only "something happened somewhere" is not actionable.
 */
export function buildPushPayload(input: PushPayloadInput): PushPayload {
  const tag = input.channelId;
  if (input.channelKind === "server") {
    const channel = input.channelName
      ? `#${truncateLabel(input.channelName)}`
      : "a channel";
    const title = input.serverName
      ? `${channel} — ${truncateLabel(input.serverName)}`
      : channel;
    const author = input.authorName
      ? truncateLabel(input.authorName)
      : "Someone";
    return {
      title,
      body: input.mention ? `${author} mentioned you` : `${author} replied to you`,
      path: input.serverId
        ? `/app/server/${input.serverId}/channel/${input.channelId}`
        : "/app",
      tag,
    };
  }

  const path = `/app/dm/${input.channelId}`;
  const copy = buildConversationPushCopy({
    locale: input.locale,
    // `channelKind` is narrowed to "dm" | "group" by the `=== "server"` branch
    // above having already returned.
    channelKind: input.channelKind as "dm" | "group",
    dmDetails: input.dmDetails,
    mentionOrReply: input.mention || input.reply,
    authorName: input.authorName ? truncateLabel(input.authorName) : null,
    voiceDurationMs: input.voiceDurationMs ?? null,
    systemKind: input.systemKind ?? null,
  });
  return { title: copy.title, body: copy.body, path, tag };
}

// ---------------------------------------------------------------- fan-out

/**
 * The slice of `ChannelAudience` this module needs. Structural so chat.ts can
 * hand over the exact object its own fan-out already resolved — the audience
 * decision is made once, there.
 */
export interface ChannelAudienceView {
  serverId: string | null;
  kind: ChannelKind;
  has(userId: string): boolean;
  readonly userIds: readonly string[];
}

export interface ChannelPushEvent {
  channelId: string;
  audience: ChannelAudienceView;
  authorId: string;
  /** Already extracted and lowercased by the message path. */
  mentionedUsernames: readonly string[];
  repliedToUserId: string | null;
  /** Users who blocked the author — they get no notification of any kind. */
  blockerIds: ReadonlySet<string>;
  mentionEveryone?: boolean;
  mentionHereUserIds?: readonly string[];
  /**
   * Accounts a `message_mentions` row exists for (`mention_ids_from_db`), which
   * is where a role mention becomes people. Empty with the flag off. Unioned
   * with the username match, never replacing it.
   */
  mentionedUserIds?: readonly string[];
  /**
   * Set when the message is a voice note in a conversation: the push says
   * "Mensagem de voz · 0:12" instead of the plain copy. A length, never the
   * audio or a transcript.
   */
  voiceDurationMs?: number | null;
  /**
   * Set when the message is a system message: a nudge says "chamou tua
   * atenção! 📳" instead of the plain copy. It is a plain message for every
   * other rule here: a muted conversation, DND and the level still refuse it.
   */
  systemKind?: "nudge" | null;
}

/**
 * The parent of a thread or forum post, for `resolvePushLevel`'s parent step,
 * so a muted channel or forum mutes what is said inside its threads.
 *
 * Read only when it can change an answer: a server channel, and at least one
 * recipient with a per-channel level stored at all. Nobody with a channel
 * level means the parent step is a no-op, which is the common batch, and it
 * then costs no query. A failed read falls back to no parent (the levels as
 * they were before this step existed) and never drops the batch.
 */
async function pushParentChannelId(
  kind: ChannelAudienceView["kind"],
  channelId: string,
  settings: Iterable<UserPreferences>,
): Promise<string | null> {
  if (kind !== "server") {
    return null;
  }
  let anyChannelLevel = false;
  for (const entry of settings) {
    const channels = entry.notifications?.channels;
    if (channels && Object.keys(channels).length > 0) {
      anyChannelLevel = true;
      break;
    }
  }
  if (!anyChannelLevel) {
    return null;
  }
  try {
    const result = await getPool().query<{ parent_id: string | null }>(
      `SELECT parent_id FROM channels WHERE id = $1 AND type = 'thread'`,
      [channelId],
    );
    return result.rows[0]?.parent_id ?? null;
  } catch (error) {
    console.error(
      `[push] parent lookup failed for channel ${channelId}, using no parent:`,
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

/**
 * Fire-and-forget wrapper: the message fan-out must never wait on, or die
 * with, a push vendor. Same rule as `resolveEmbedInBackground` — an unhandled
 * rejection here would take the whole process down (CLAUDE.md pitfall #9).
 */
export function pushChannelActivity(event: ChannelPushEvent): void {
  if (!isAnyPushEnabled()) {
    return;
  }
  void sendChannelPush(event).catch((error) => {
    console.error(
      `[push] fan-out failed for channel ${event.channelId}:`,
      error,
    );
  });
}

interface PreferenceRow {
  user_id: string;
  settings: UserPreferences;
}

/**
 * The full pipeline, awaitable so tests can assert on its effects.
 *
 * Order is cheapest-first: the in-memory socket probe runs before any query,
 * and no query runs at all for a plain server-channel message with no mentions
 * — which is almost every message.
 */
export async function sendChannelPush(event: ChannelPushEvent): Promise<void> {
  const transports = readTransports();
  if (!transports) {
    return;
  }
  const { audience } = event;

  // Who was addressed by name. Resolved against `users` with the same exact
  // `username = ANY(...)` semantics `recordMentions` uses, then intersected
  // with the audience — a mention of somebody who cannot see the channel is
  // not a notification, exactly as in the socket fan-out.
  const mentioned = new Set<string>();
  if (event.mentionedUsernames.length > 0) {
    const result = await getPool().query<{ id: string }>(
      `SELECT id FROM users WHERE username = ANY($1::text[])`,
      [event.mentionedUsernames],
    );
    for (const row of result.rows) {
      if (audience.has(row.id)) {
        mentioned.add(row.id);
      }
    }
  }
  if (event.mentionEveryone) {
    for (const userId of audience.userIds) {
      mentioned.add(userId);
    }
  }
  for (const userId of event.mentionHereUserIds ?? []) {
    if (audience.has(userId)) {
      mentioned.add(userId);
    }
  }
  for (const userId of event.mentionedUserIds ?? []) {
    if (audience.has(userId)) {
      mentioned.add(userId);
    }
  }
  const replied =
    event.repliedToUserId && audience.has(event.repliedToUserId)
      ? event.repliedToUserId
      : null;

  // Requirement one, structurally: for a server channel the candidate list is
  // built from mentions and the reply target, so a plain message cannot reach
  // the push path at all. A conversation's candidates are its participants —
  // a handful of people, so materialising `userIds` is cheap there.
  const candidateIds =
    audience.kind === "server"
      ? [...new Set([...mentioned, ...(replied ? [replied] : [])])]
      : audience.userIds;

  const skipContext: PushSkipContext = { channelId: event.channelId };
  const attentionGate = attentionGateOn();
  const offline: string[] = [];
  for (const userId of candidateIds) {
    if (userId === event.authorId) {
      continue;
    }
    if (event.blockerIds.has(userId)) {
      notePushSkipped("message", "blocked", userId, skipContext);
      continue;
    }
    if (!passesSocketRule(userId, attentionGate, "message", skipContext)) {
      continue;
    }
    offline.push(userId);
  }
  if (offline.length === 0) {
    return;
  }

  // DND and levels, read at send time — the client that usually applies them
  // is not running, which is the only reason we are here.
  const preferenceRows = await getPool().query<PreferenceRow>(
    `SELECT user_id, settings FROM user_preferences
     WHERE user_id = ANY($1::uuid[])`,
    [offline],
  );
  const preferences = new Map<string, UserPreferences>(
    preferenceRows.rows.map((row) => [row.user_id, row.settings]),
  );
  const parentChannelId = await pushParentChannelId(
    audience.kind,
    event.channelId,
    preferences.values(),
  );

  const recipients = offline.filter((userId) => {
    const settings = preferences.get(userId) ?? null;
    const refusal = pushRefusal({
      mention: mentioned.has(userId) || userId === replied,
      channelKind: audience.kind,
      manualStatus: settings?.status,
      level: resolvePushLevel(
        settings,
        audience.serverId,
        event.channelId,
        parentChannelId,
      ),
    });
    if (refusal) {
      notePushSkipped("message", refusal, userId, skipContext);
      return false;
    }
    return true;
  });
  if (recipients.length === 0) {
    return;
  }

  // One context read for the whole batch: channel + server names and the
  // author's display name are the same for every recipient.
  const context = await getPool().query<{
    channel_name: string | null;
    server_name: string | null;
    author_name: string | null;
  }>(
    `SELECT c.name AS channel_name, s.name AS server_name,
            (SELECT display_name FROM users WHERE id = $2) AS author_name
     FROM channels c
     LEFT JOIN servers s ON s.id = c.server_id
     WHERE c.id = $1`,
    [event.channelId, event.authorId],
  );
  const names = context.rows[0] ?? {
    channel_name: null,
    server_name: null,
    author_name: null,
  };

  // Built as objects, not strings: each leg serialises its own envelope (a raw
  // payload for Web Push, an `aps` wrapper for APNs), so pre-stringifying here
  // would only mean parsing it straight back on the APNs side.
  const payloads = new Map<string, PushPayload>();
  for (const userId of recipients) {
    const settings = preferences.get(userId) ?? null;
    payloads.set(
      userId,
      buildPushPayload({
        channelKind: audience.kind,
        mention: mentioned.has(userId),
        reply: userId === replied,
        dmDetails: wantsDmDetails(settings),
        channelId: event.channelId,
        serverId: audience.serverId,
        channelName: names.channel_name,
        serverName: names.server_name,
        authorName: names.author_name,
        locale: resolvePushLocale((settings as { locale?: unknown } | null)?.locale),
        voiceDurationMs: event.voiceDurationMs ?? null,
        systemKind: event.systemKind ?? null,
      }),
    );
  }

  await deliverToUsers(
    recipients,
    (userId) => payloads.get(userId),
    transports,
    MESSAGE_DELIVERY,
    "message",
    skipContext,
  );
}

/**
 * What each leg needs to send, resolved once per fan-out. Either may be null —
 * a deployment can run web-only, APNs-only, or both — and a null leg means its
 * rows are skipped, not that the fan-out stops.
 */
interface PushTransports {
  vapid: VapidConfig | null;
  apns: ApnsConfig | null;
  fcm: FcmConfig | null;
}

function readTransports(): PushTransports | null {
  const vapid = readVapidConfig();
  const apns = readApnsConfig();
  const fcm = readFcmConfig();
  if (!vapid && !apns && !fcm) {
    return null;
  }
  return { vapid, apns, fcm };
}

/**
 * The shared last mile: look up every recipient's subscriptions, hand each to
 * the transport its platform calls for, prune on the vendor's "gone" signal.
 * Both the message path and the call path end here — they differ in who and
 * what, never in how.
 *
 * ONE QUERY FOR EVERY PLATFORM. The alternative — a query per leg — would ask
 * the same index the same question three times for the common case of a person
 * with a laptop and a phone.
 */
async function deliverToUsers(
  userIds: readonly string[],
  payloadFor: (userId: string) => PushPayload | undefined,
  transports: PushTransports,
  delivery: PushDeliveryOptions,
  kind: PushSkipKind,
  skipContext: PushSkipContext = {},
  /** Called once, after the subscription read and before the first send. */
  beforeSend?: () => void,
): Promise<void> {
  const subscriptions = await getPool().query<StoredPushSubscription>(
    `SELECT ${SUBSCRIPTION_COLUMNS}
     FROM push_subscriptions
     WHERE user_id = ANY($1::uuid[])`,
    [userIds],
  );

  // The last two "why not" answers (`push-skips.ts`): a person with no device
  // on file at all, and a person whose every device is on a leg this
  // deployment has not configured (an FCM token on an instance with no FCM
  // key). Both used to end the fan-out in silence.
  const withRows = new Set<string>();
  const reachable = new Set<string>();
  for (const subscription of subscriptions.rows) {
    withRows.add(subscription.user_id);
    if (hasConfiguredLeg(subscription, transports)) {
      reachable.add(subscription.user_id);
    }
  }
  for (const userId of userIds) {
    if (!withRows.has(userId)) {
      notePushSkipped(kind, "no_subscription", userId, skipContext);
    } else if (!reachable.has(userId)) {
      notePushSkipped(kind, "transport_off", userId, skipContext);
    }
  }

  beforeSend?.();
  // Only a large fan-out is paced. A call, or a person's few devices, starts at
  // once and counts towards no ceiling.
  const paced =
    delivery.urgency !== "high" &&
    subscriptions.rows.length > SMALL_FANOUT_SIZE &&
    isEnabled("push_fanout_pacing");
  const options: PushDeliveryOptions = paced
    ? { ...delivery, paced: true }
    : delivery;
  const sends: PushSend[] = subscriptions.rows.map((subscription) => ({
    origin: pushServiceOf(subscription),
    send: async () => {
      const payload = payloadFor(subscription.user_id);
      if (!payload) {
        return;
      }
      if (subscription.platform === "apns") {
        await deliverApns(subscription, payload, transports.apns, options);
        return;
      }
      if (subscription.platform === "fcm") {
        await deliverFcm(subscription, payload, transports.fcm, options);
        return;
      }
      await deliverWebPush(subscription, payload, transports.vapid, options);
    },
  }));
  if (!paced) {
    await Promise.all(sends.map((entry) => entry.send()));
    return;
  }
  await pacer.run(sends);
}

/** One queue for every large fan-out: see `lib/push-pacer.ts`. */
const pacer = createPushPacer();

/** Which vendor a row's send waits on. */
function pushServiceOf(subscription: StoredPushSubscription): string {
  if (subscription.platform !== "web" || !subscription.endpoint) {
    return subscription.platform;
  }
  try {
    return new URL(subscription.endpoint).origin;
  } catch {
    return "web";
  }
}

/** Whether the leg this row needs is configured, mirroring each leg's own guard. */
function hasConfiguredLeg(
  subscription: StoredPushSubscription,
  transports: PushTransports,
): boolean {
  if (subscription.platform === "apns") {
    return Boolean(transports.apns && subscription.token);
  }
  if (subscription.platform === "fcm") {
    return Boolean(transports.fcm && subscription.token);
  }
  return Boolean(
    transports.vapid &&
      subscription.endpoint &&
      subscription.p256dh &&
      subscription.auth,
  );
}

async function deliverWebPush(
  subscription: StoredPushSubscription,
  payload: PushPayload,
  config: VapidConfig | null,
  delivery: PushDeliveryOptions,
): Promise<void> {
  if (!config) {
    return;
  }
  // The CHECK constraint guarantees these on a `web` row; this narrowing is
  // what lets the sender's type say so, and a row that somehow violated it is
  // skipped rather than sent as `undefined`.
  const { endpoint, p256dh, auth } = subscription;
  if (!endpoint || !p256dh || !auth) {
    return;
  }
  try {
    await sender(
      { ...subscription, endpoint, p256dh, auth },
      JSON.stringify(payload),
      config,
      delivery,
    );
    // The only signal that this leg ever does anything: deliverApns/deliverWebPush
    // previously logged failures only, which meant "nothing in the logs" was
    // consistent with both "working perfectly" and "never attempted" — see
    // CLAUDE.md pitfall 16 for the last time that ambiguity cost an afternoon.
    logEvent("push.webSent", { userId: subscription.user_id, tag: payload.tag });
    notePush("web", "sent");
  } catch (error) {
    const statusCode = (error as { statusCode?: number }).statusCode;
    // A header the push service refused must not be reused for an hour.
    if (delivery.paced && (statusCode === 401 || statusCode === 403)) {
      vapidHeaders.delete(vapidCacheKey(endpoint, config));
    }
    // 404/410 is the vendor saying this subscription no longer exists —
    // the user cleared site data, or the browser rotated it. Pruning on
    // this signal is the only garbage collection these rows get.
    if (statusCode === 404 || statusCode === 410) {
      notePush("web", "pruned");
      await pruneSubscription(subscription.id).catch(() => {
        // Best-effort: the next 410 will try again.
      });
      return;
    }
    notePush("web", "failed");
    console.error(
      `[push] send failed (${statusCode ?? "network"}) for user ${subscription.user_id}`,
    );
  }
}

/**
 * The APNs last mile. Note what is NOT here: no decision about who, no reading
 * of preferences, no second opinion about the payload. The body is the same
 * `PushPayload` the web leg sends, re-wrapped for `aps`, so the two platforms
 * cannot start saying different things about the same event.
 */
async function deliverApns(
  subscription: StoredPushSubscription,
  payload: PushPayload,
  config: ApnsConfig | null,
  delivery: PushDeliveryOptions,
): Promise<void> {
  if (!config || !subscription.token) {
    return;
  }
  try {
    const result = await sendApnsPush({
      config,
      deviceToken: subscription.token,
      payload: JSON.stringify(buildApnsBody(payload)),
      delivery: {
        pushType: "alert",
        priority: APNS_ALERT_PRIORITY,
        // Absolute, from the same TTL the web leg sends: a call push expires
        // with the ring instead of arriving after it.
        expirationSeconds: Math.floor(Date.now() / 1000) + delivery.ttlSeconds,
        collapseId: payload.tag,
      },
    });
    if (isApnsTokenGone(result)) {
      // Said out loud rather than pruned silently, because the other thing
      // that produces `400 BadDeviceToken` is a correct token sent to the
      // wrong gateway — see the note on `isApnsTokenGone`. A log line is the
      // difference between diagnosing APNS_ENVIRONMENT in a minute and
      // wondering why registration "works" and nothing ever arrives.
      console.warn(
        `[apns] pruning device token for user ${subscription.user_id}: ${result.status} ${result.reason ?? ""}`.trim(),
      );
      notePush("apns", "pruned");
      await pruneSubscription(subscription.id).catch(() => {});
      return;
    }
    if (result.status >= 400) {
      notePush("apns", "failed");
      console.error(
        `[apns] send failed (${result.status} ${result.reason ?? "no reason"}) for user ${subscription.user_id}`,
      );
      return;
    }
    // Same reasoning as the web leg's success line above: a run of "no apns
    // in the logs" must mean nothing was sent, not merely nothing failed.
    logEvent("push.apnsSent", { userId: subscription.user_id, tag: payload.tag });
    notePush("apns", "sent");
  } catch (error) {
    // A transport failure — dead session, timeout, TLS. Never fatal: this whole
    // module is fire-and-forget from the message fan-out's point of view.
    notePush("apns", "failed");
    console.error(
      `[apns] send failed (network) for user ${subscription.user_id}:`,
      (error as Error).message,
    );
  }
}

/** See the note on `ApnsDelivery.priority` for why a message is not a 5. */
const APNS_ALERT_PRIORITY = 10 as const;

/**
 * The FCM last mile, the exact sibling of `deliverApns`: no decision about who,
 * no reading of preferences, no second opinion on the payload. The same
 * `PushPayload` the other two legs send, carried in an FCM data message so the
 * Android app draws it itself rather than the Firebase SDK doing it blind (see
 * `fcm.ts` and the client's `PqpMessagingService`).
 *
 * The urgency the caller decided in push.ts maps straight to FCM's android
 * priority — a message is `normal`, a call is `high` — matching the web leg's
 * per-event distinction rather than APNs's flat 10.
 */
async function deliverFcm(
  subscription: StoredPushSubscription,
  payload: PushPayload,
  config: FcmConfig | null,
  delivery: PushDeliveryOptions,
): Promise<void> {
  if (!config || !subscription.token) {
    return;
  }
  const fcmDelivery: FcmDelivery = {
    priority: delivery.urgency === "high" ? "high" : "normal",
    ttlSeconds: delivery.ttlSeconds,
  };
  try {
    const result = await sendFcmPush({
      config,
      deviceToken: subscription.token,
      title: payload.title,
      body: payload.body,
      path: payload.path,
      tag: payload.tag,
      delivery: fcmDelivery,
    });
    if (isFcmTokenGone(result)) {
      // Said out loud rather than pruned silently, the same reasoning as the
      // APNs leg: a run of prunes with no sends is a sign of a project
      // misconfiguration, not a fleet of uninstalls, and the log line is what
      // tells the two apart.
      console.warn(
        `[fcm] pruning device token for user ${subscription.user_id}: ${result.status} ${result.errorCode ?? ""}`.trim(),
      );
      notePush("fcm", "pruned");
      await pruneSubscription(subscription.id).catch(() => {});
      return;
    }
    if (result.status >= 400) {
      // 401/403 is an auth/project problem (a bad or unshared service account),
      // 400 INVALID_ARGUMENT is usually a payload bug — both are ours to fix,
      // neither is a dead token, so the row stays and the reason is logged.
      notePush("fcm", "failed");
      console.error(
        `[fcm] send failed (${result.status} ${result.errorCode ?? "no code"}) for user ${subscription.user_id}`,
      );
      return;
    }
    logEvent("push.fcmSent", { userId: subscription.user_id, tag: payload.tag });
    notePush("fcm", "sent");
  } catch (error) {
    // A transport or token-exchange failure. Never fatal: fire-and-forget from
    // the fan-out's point of view, like the other two legs.
    notePush("fcm", "failed");
    console.error(
      `[fcm] send failed (network) for user ${subscription.user_id}:`,
      (error as Error).message,
    );
  }
}

/**
 * The `aps` envelope, built from the payload both legs share.
 *
 * `thread-id` is the same conversation id as `apns-collapse-id`, doing the
 * other half of the same job: collapse-id replaces an *undelivered or
 * displayed* notification, thread-id groups what remains under one heading in
 * Notification Center. `path` and `tag` are carried through under the names the
 * web payload already uses, because the iOS app parses the same `path` the
 * service worker opens — one routing vocabulary, two clients.
 *
 * No `badge`: an accurate count would mean an unread aggregate query per
 * recipient per push, and a wrong one is worse than none. No
 * `interruption-level`: `time-sensitive` needs its own entitlement, and this
 * round deliberately adds one (Associated Domains) and no more.
 */
export function buildApnsBody(payload: PushPayload): Record<string, unknown> {
  return {
    aps: {
      alert: { title: payload.title, body: payload.body },
      sound: "default",
      "thread-id": payload.tag,
    },
    path: payload.path,
    tag: payload.tag,
  };
}

// ------------------------------------------------------------ incoming calls

/**
 * A ringing call, as `handleCallRing` in ws/voice.ts concluded it. WHO IS
 * BEING RUNG IS NOT DECIDED HERE — `rungUserIds` is the ring's own answer
 * (absent participants, minus people who blocked the caller, minus anyone the
 * live status registry shows as DND), and this module narrows it only by the
 * two things the ring cannot see: no live socket anywhere in the cluster, and
 * a *stored* DND. The second matters because the registry answers "offline"
 * for a disconnected user whatever their manual status says — a person who
 * set do-not-disturb and closed the app was never rung, and must not be the
 * one person whose phone still buzzes.
 *
 * Notification levels are deliberately NOT consulted, because the ring does
 * not consult them either: a muted conversation still rings a live client,
 * and the push is that same ring reaching a closed one, not a message badge.
 */
export interface CallPushEvent {
  conversationId: string;
  kind: "dm" | "group";
  /** The ring's conclusion — see above. */
  rungUserIds: readonly string[];
  callerName: string | null;
}

/**
 * A CALL PUSH ALWAYS NAMES THE CALLER, `dmDetails` notwithstanding. That
 * setting keeps message *activity* off a lock screen; a call is different in
 * kind — the ring surface itself shows who is calling on every live device,
 * an anonymous "incoming call" is not an answerable question, and the payload
 * still carries nothing about the conversation beyond who is calling.
 *
 * `tag` is the conversation id — the same tag `buildPushPayload` gives the
 * missed-call message that follows an unanswered ring, so the vendor replaces
 * "Incoming call" with the missed-call notice instead of stacking the two.
 * `path` is the conversation route: tapped while the ring is live it lands on
 * the ringing call, tapped later it lands on the missed-call message.
 */
export function buildCallPushPayload(input: {
  conversationId: string;
  kind: "dm" | "group";
  callerName: string | null;
}): PushPayload {
  return {
    title: input.callerName ? truncateLabel(input.callerName) : "Someone",
    body: input.kind === "group" ? "Incoming group call" : "Incoming call",
    path: `/app/dm/${input.conversationId}`,
    tag: input.conversationId,
  };
}

/**
 * Fire-and-forget wrapper, same contract as `pushChannelActivity`: the ring
 * fan-out must never wait on, or die with, a push vendor (pitfall #9).
 */
export function pushIncomingCall(event: CallPushEvent): void {
  if (!isAnyPushEnabled()) {
    return;
  }
  void sendCallPush(event).catch((error) => {
    console.error(
      `[push] call fan-out failed for conversation ${event.conversationId}:`,
      error,
    );
  });
}

/** The awaitable pipeline, mirroring `sendChannelPush` for tests. */
export async function sendCallPush(event: CallPushEvent): Promise<void> {
  const transports = readTransports();
  if (!transports) {
    return;
  }

  const skipContext: PushSkipContext = { conversationId: event.conversationId };
  const offline = splitOnLiveSocket(event.rungUserIds, "call", skipContext);
  if (offline.length === 0) {
    return;
  }

  // Stored DND only — the audience, blocks and live-DND questions were the
  // ring's to answer and already are answered in `rungUserIds`.
  const preferenceRows = await getPool().query<PreferenceRow>(
    `SELECT user_id, settings FROM user_preferences
     WHERE user_id = ANY($1::uuid[])`,
    [offline],
  );
  const preferences = new Map<string, UserPreferences>(
    preferenceRows.rows.map((row) => [row.user_id, row.settings]),
  );
  const recipients = withoutDnd(offline, preferences, "call", skipContext);
  if (recipients.length === 0) {
    return;
  }

  // One payload for everybody: a call names its caller, never its callee.
  const payload = buildCallPushPayload({
    conversationId: event.conversationId,
    kind: event.kind,
    callerName: event.callerName,
  });
  await deliverToUsers(
    recipients,
    () => payload,
    transports,
    CALL_DELIVERY,
    "call",
    skipContext,
  );
}

// ------------------------------------------------------------ watch party session reminders

/**
 * A watch-party session reminder, as `sendDueChannelSessionReminders` in
 * channel-sessions.ts concluded it. Unlike a call or a message, this can fire
 * from a worker process with no live socket registry of its own (see
 * COLD_PATHS.md), so `userIds` is pushed to unconditionally rather than
 * narrowed to "no live socket anywhere" — a person who is online gets both
 * the WS nudge (sent alongside this, in the same process, when there is one)
 * and a push, which is redundant but never wrong.
 */
export interface ChannelSessionReminderEvent {
  userIds: readonly string[];
  title: string;
  channelId: string;
  kind: "before" | "live";
}

export function buildChannelSessionReminderPayload(
  event: ChannelSessionReminderEvent,
): PushPayload {
  return {
    title: truncateLabel(event.title),
    body: event.kind === "live" ? "Live now" : "Starting in 10 minutes",
    path: `/app/channels/${event.channelId}`,
    tag: `channel-session:${event.channelId}`,
  };
}

const SESSION_REMINDER_DELIVERY: PushDeliveryOptions = {
  ttlSeconds: PUSH_TTL_SECONDS,
  urgency: "normal",
};

/** Fire-and-forget, same contract as `pushChannelActivity` / `pushIncomingCall`. */
export function pushChannelSessionReminder(
  event: ChannelSessionReminderEvent,
): void {
  if (!isAnyPushEnabled() || event.userIds.length === 0) {
    return;
  }
  void sendChannelSessionReminderPush(event).catch((error) => {
    console.error(
      `[push] session reminder fan-out failed for channel ${event.channelId}:`,
      error,
    );
  });
}

export async function sendChannelSessionReminderPush(
  event: ChannelSessionReminderEvent,
): Promise<void> {
  const transports = readTransports();
  if (!transports) {
    return;
  }
  const payload = buildChannelSessionReminderPayload(event);
  await deliverToUsers(
    event.userIds,
    () => payload,
    transports,
    SESSION_REMINDER_DELIVERY,
    "reminder",
    { channelId: event.channelId },
  );
}

// ------------------------------------------------------------ stream started

/**
 * A start-of-stream notice, as `services/stream-alerts.ts` concluded it. WHO
 * is told is not decided here: `userIds` is that module's answer (opted in,
 * not the sharer, not in the room, not on DND, may view and connect). What is
 * narrowed here is the push-only half: nobody with a live socket anywhere in
 * the cluster (they got the frame, and a phone buzzing for something the open
 * tab already showed is the double notification this module exists to avoid),
 * and a stored DND, re-read because a status can change inside the 20 second
 * debounce.
 *
 * A short TTL, because a notice about a stream that STARTED is wrong an hour
 * later: delivered then it would send somebody to a room that has moved on.
 */
export interface StreamStartedPush {
  userIds: readonly string[];
  serverId: string;
  channelId: string;
  serverName: string;
  /** `#filminho`, or a party's own name. */
  channelLabel: string;
  sharerName: string;
}

export const STREAM_START_PUSH_TTL_SECONDS = 60;

const STREAM_START_DELIVERY: PushDeliveryOptions = {
  ttlSeconds: STREAM_START_PUSH_TTL_SECONDS,
  urgency: "normal",
};

export function buildStreamStartedPayload(
  event: StreamStartedPush,
  locale: StreamAlertLocale,
): PushPayload {
  const copy = buildStreamStartedPushCopy({
    locale,
    sharerName: truncateLabel(event.sharerName),
    channelLabel: truncateLabel(event.channelLabel),
    serverName: truncateLabel(event.serverName),
  });
  return {
    title: copy.title,
    body: copy.body,
    path: `/app/server/${event.serverId}/channel/${event.channelId}`,
    tag: `stream:${event.channelId}`,
  };
}

/**
 * The awaitable pipeline. Returns how many people it tried to push, so the
 * caller can count it; zero is the common case (everybody was connected).
 */
export async function sendStreamStartedPush(
  event: StreamStartedPush,
): Promise<number> {
  const transports = readTransports();
  if (!transports) {
    return 0;
  }
  const skipContext: PushSkipContext = { channelId: event.channelId };
  const offline = splitOnLiveSocket(event.userIds, "stream", skipContext);
  if (offline.length === 0) {
    return 0;
  }
  const preferenceRows = await getPool().query<PreferenceRow>(
    `SELECT user_id, settings FROM user_preferences
     WHERE user_id = ANY($1::uuid[])`,
    [offline],
  );
  const preferences = new Map<string, UserPreferences>(
    preferenceRows.rows.map((row) => [row.user_id, row.settings]),
  );
  const recipients = withoutDnd(offline, preferences, "stream", skipContext);
  if (recipients.length === 0) {
    return 0;
  }
  await deliverToUsers(
    recipients,
    (userId) =>
      buildStreamStartedPayload(
        event,
        resolveStreamAlertLocale(
          (preferences.get(userId) as { locale?: unknown } | undefined)?.locale,
        ),
      ),
    transports,
    STREAM_START_DELIVERY,
    "stream",
    skipContext,
  );
  return recipients.length;
}

/**
 * ONE retry a few seconds after a failed attempt. The failures that reach here
 * are the ones before any vendor was called (the subscription or preference
 * read), so a retry cannot double a push, and the `tag` collapses one on the
 * device if it ever did. A notice about a stream that STARTED is wrong after a
 * minute (the TTL says the same), so this is one retry and not a queue.
 */
export const STREAM_START_PUSH_RETRY_MS = 5_000;

/** Fire-and-forget, same contract as `pushChannelSessionReminder` (pitfall 9). */
export function pushStreamStarted(
  event: StreamStartedPush,
  onSent?: (pushed: number) => void,
  onFailed?: () => void,
): void {
  if (!isAnyPushEnabled() || event.userIds.length === 0) {
    return;
  }
  const attempt = (retryLeft: boolean): void => {
    void sendStreamStartedPush(event)
      .then((pushed) => onSent?.(pushed))
      .catch((error: unknown) => {
        console.error(
          `[push] stream started fan-out failed for channel ${event.channelId}:`,
          error,
        );
        onFailed?.();
        if (retryLeft) {
          const timer = setTimeout(
            () => attempt(false),
            STREAM_START_PUSH_RETRY_MS,
          );
          timer.unref?.();
        }
      });
  };
  attempt(true);
}

/**
 * The watch party waitlist's "liberado": the operator switched a server on and
 * these people were waiting for it (`services/watch-party-waitlist.ts`). Fixed
 * copy in the recipient's language, the server's name as the title, and a tap
 * opens that server. One per server per person (`tag`), so a second flip can
 * never stack two.
 */
export interface WatchPartyWaitlistApprovedPush {
  userIds: readonly string[];
  serverId: string;
  serverName: string;
}

const WAITLIST_APPROVED_BODY: Record<PushLocale, string> = {
  "pt-BR": "Watch party liberada! Já dá pra criar a tua.",
  en: "Watch parties are on. You can start one now.",
};

export function buildWatchPartyWaitlistApprovedPayload(
  event: WatchPartyWaitlistApprovedPush,
  locale: PushLocale,
): PushPayload {
  return {
    title: truncateLabel(event.serverName),
    body: WAITLIST_APPROVED_BODY[locale],
    path: `/app/server/${event.serverId}`,
    tag: `watch-party-waitlist:${event.serverId}`,
  };
}

/** Fire-and-forget, same contract as `pushChannelSessionReminder`. */
export function pushWatchPartyWaitlistApproved(
  event: WatchPartyWaitlistApprovedPush,
): void {
  if (!isAnyPushEnabled() || event.userIds.length === 0) {
    return;
  }
  void (async () => {
    const transports = readTransports();
    if (!transports) {
      return;
    }
    const preferenceRows = await getPool().query<{
      user_id: string;
      settings: { locale?: unknown } | null;
    }>(
      `SELECT user_id, settings FROM user_preferences
        WHERE user_id = ANY($1::uuid[])`,
      [event.userIds],
    );
    const locales = new Map(
      preferenceRows.rows.map((row) => [
        row.user_id,
        resolvePushLocale(row.settings?.locale),
      ]),
    );
    await deliverToUsers(
      event.userIds,
      (userId) =>
        buildWatchPartyWaitlistApprovedPayload(
          event,
          locales.get(userId) ?? resolvePushLocale(undefined),
        ),
      transports,
      SESSION_REMINDER_DELIVERY,
      "waitlist",
    );
  })().catch((error: unknown) => {
    console.error(
      `[push] watch party waitlist fan-out failed for server ${event.serverId}:`,
      error,
    );
  });
}

// ------------------------------------------------------------ Jam beta approval

/**
 * "A Jam chegou no {servidor}": the operator switched Jam on for a server the
 * person asked it for (`services/jam-beta-approval.ts`). Fixed copy in the
 * recipient's language (the push locales are pt-BR and en; the in-app card also
 * speaks es). A tap opens the server through the same path the waitlist's push
 * uses, so no phone build needs to learn anything: the card the app draws on
 * boot is the "Criar a Jam" step. One per server per person (`tag`).
 */
export interface JamBetaApprovedPush {
  userIds: readonly string[];
  serverId: string;
  serverName: string;
}

const JAM_BETA_APPROVED_TITLE: Record<PushLocale, (server: string) => string> = {
  "pt-BR": (server) => `A Jam chegou no ${server}`,
  en: (server) => `Jam is on in ${server}`,
};

const JAM_BETA_APPROVED_BODY: Record<PushLocale, string> = {
  "pt-BR": "Tu pediu, a gente ligou. Cria o canal da Jam e grava a primeira parte.",
  en: "You asked, we switched it on. Create the Jam channel and record the first part.",
};

export function buildJamBetaApprovedPayload(
  event: JamBetaApprovedPush,
  locale: PushLocale,
): PushPayload {
  return {
    title: JAM_BETA_APPROVED_TITLE[locale](truncateLabel(event.serverName)),
    body: JAM_BETA_APPROVED_BODY[locale],
    path: `/app/server/${event.serverId}`,
    tag: `jam-beta-approved:${event.serverId}`,
  };
}

/** Fire-and-forget, same contract as `pushWatchPartyWaitlistApproved`. */
export function pushJamBetaApproved(event: JamBetaApprovedPush): void {
  if (!isAnyPushEnabled() || event.userIds.length === 0) {
    return;
  }
  void (async () => {
    const transports = readTransports();
    if (!transports) {
      return;
    }
    const preferenceRows = await getPool().query<{
      user_id: string;
      settings: { locale?: unknown } | null;
    }>(
      `SELECT user_id, settings FROM user_preferences
        WHERE user_id = ANY($1::uuid[])`,
      [event.userIds],
    );
    const locales = new Map(
      preferenceRows.rows.map((row) => [row.user_id, resolvePushLocale(row.settings?.locale)]),
    );
    await deliverToUsers(
      event.userIds,
      (userId) =>
        buildJamBetaApprovedPayload(event, locales.get(userId) ?? resolvePushLocale(undefined)),
      transports,
      SESSION_REMINDER_DELIVERY,
      "waitlist",
    );
  })().catch((error: unknown) => {
    console.error(`[push] jam beta approval fan-out failed for server ${event.serverId}:`, error);
  });
}

// ------------------------------------------------------------ Jam take notice

/**
 * A take waiting for the starter, or the starter's answer to the person who
 * sent it (`services/jam-take-notices.ts`, runtime flag `jam_take_notices`).
 * WHO is told, and that a block or a repeat was already refused, is decided
 * there. Narrowed here by what only a push can see: nobody with a live socket
 * in the cluster (the card and the frame are that notice), a stored DND, and
 * an explicit mute.
 */
export interface JamTakePushEvent {
  userId: string;
  kind: JamTakePushKind;
  songId: string;
  title: string;
  count: number;
  instrument: string | null;
  /** The song's channel and server, when it has them; a standalone song has neither. */
  serverId: string | null;
  channelId: string | null;
}

/**
 * The level a jam take notice reads. Not `resolvePushLevel`: it is about the
 * person's own song or part, a "you specifically" event like a reply, so the
 * account-wide `mentions` default that `desktop_notify_default_on` writes must
 * not silence it. Only an explicit `none` does: on the song's channel, on its
 * server, or the account's own `default`.
 */
export function resolveJamPushLevel(
  settings: UserPreferences | null,
  serverId: string | null,
  channelId: string | null,
): "all" | "none" {
  const notifications = settings?.notifications;
  if (channelId && notifications?.channels?.[channelId] === "none") {
    return "none";
  }
  if (serverId && notifications?.servers?.[serverId] === "none") {
    return "none";
  }
  return notifications?.default === "none" ? "none" : "all";
}

export function buildJamTakePayload(
  event: Pick<JamTakePushEvent, "kind" | "songId" | "title" | "count" | "instrument">,
  locale: StreamAlertLocale,
): PushPayload {
  const copy = buildJamTakePushCopy({
    locale,
    kind: event.kind,
    title: truncateLabel(event.title),
    count: event.count,
    instrument: event.instrument,
  });
  return {
    title: copy.title,
    body: copy.body,
    // The web client opens the song inside the app (`parsePublicJamPath`).
    path: `/app/jam/${event.songId}`,
    // One live notification per song and kind: a second one replaces the first.
    tag: `jam-take:${event.songId}:${event.kind}`,
  };
}

/** The awaitable pipeline: true when it tried a device, false when a rule refused. */
export async function sendJamTakePush(event: JamTakePushEvent): Promise<boolean> {
  const transports = readTransports();
  if (!transports) {
    return false;
  }
  const skipContext: PushSkipContext = event.serverId ? { serverId: event.serverId } : {};
  if (splitOnLiveSocket([event.userId], "jam", skipContext).length === 0) {
    return false;
  }
  const preferenceRows = await getPool().query<PreferenceRow>(
    `SELECT user_id, settings FROM user_preferences WHERE user_id = $1`,
    [event.userId],
  );
  const preferences = new Map<string, UserPreferences>(
    preferenceRows.rows.map((row) => [row.user_id, row.settings]),
  );
  if (withoutDnd([event.userId], preferences, "jam", skipContext).length === 0) {
    return false;
  }
  const settings = preferences.get(event.userId) ?? null;
  if (resolveJamPushLevel(settings, event.serverId, event.channelId) === "none") {
    notePushSkipped("jam", "muted", event.userId, skipContext);
    return false;
  }
  const payload = buildJamTakePayload(
    event,
    resolveStreamAlertLocale((settings as { locale?: unknown } | null)?.locale),
  );
  await deliverToUsers([event.userId], () => payload, transports, MESSAGE_DELIVERY, "jam", skipContext);
  return true;
}

/** Fire-and-forget, the contract of every `push*` entry point. */
export function pushJamTake(
  event: JamTakePushEvent,
  onDone?: (tried: boolean) => void,
  onFailed?: () => void,
): void {
  if (!isAnyPushEnabled()) {
    return;
  }
  void sendJamTakePush(event)
    .then((tried) => onDone?.(tried))
    .catch((error: unknown) => {
      console.error(`[push] jam take fan-out failed for song ${event.songId}:`, error);
      onFailed?.();
    });
}

// ------------------------------------------------------------ Baú new post

/**
 * A new post in a server's Baú, as `services/community-home-push.ts` concluded
 * it. WHO MAY BE TOLD IS NOT DECIDED HERE: `recipients` maps each person to the
 * titles of the posts THEY can open (never the author, never a members-only
 * post for somebody who would only see the lock, never somebody who blocked
 * the author), and this narrows it by the three things only a push can see:
 * a socket in front of the person (the live corner card is that notice), a
 * stored do-not-disturb, and the server's notification level.
 */
export interface CommunityHomePostPush {
  serverId: string;
  serverName: string;
  recipients: ReadonlyMap<string, readonly (string | null)[]>;
}

/**
 * The level a Baú post reads for one person in one server. Not
 * `resolvePushLevel`: a Baú has no channel, and a staff post is not chat
 * noise, so the account-wide "mentions" default that
 * `desktop_notify_default_on` writes for servers must not silence it. What
 * does: an explicit `none` at the server, or a `none` default (a mute, the
 * same word the rail dims its icon for), and an explicit per-server
 * `mentions`, which the person chose for this server in particular.
 */
export function resolveBauPushLevel(
  settings: UserPreferences | null,
  serverId: string,
): "all" | "mentions" | "none" {
  const notifications = settings?.notifications;
  const explicit = notifications?.servers?.[serverId];
  if (explicit) {
    return explicit;
  }
  const fallback = notifications?.serverDefault ?? notifications?.default;
  return fallback === "none" ? "none" : "all";
}

export function buildCommunityHomePostPayload(
  event: Pick<CommunityHomePostPush, "serverId" | "serverName">,
  titles: readonly (string | null)[],
  locale: StreamAlertLocale,
): PushPayload {
  const copy = buildCommunityHomePostPushCopy({
    locale,
    serverName: truncateLabel(event.serverName),
    titles: titles.map((title) => (title ? truncateLabel(title) : null)),
  });
  return {
    title: copy.title,
    body: copy.body,
    // The web client lands on the Baú for a server URL with no channel, and
    // both phones parse `/home` as "this server's Baú" (`DeepLink`).
    path: `/app/server/${event.serverId}/home`,
    // One live notification per server: a second post replaces the first
    // instead of stacking.
    tag: `bau:${event.serverId}`,
  };
}

/** The awaitable pipeline. Returns how many people it tried to push. */
export async function sendCommunityHomePostPush(
  event: CommunityHomePostPush,
  /**
   * Called once, after the preference and subscription reads and right before
   * the first send, which is the first thing that can reach a device. A
   * caller that wants to hand its claim back on failure uses it to know which
   * side of that line a rejection fell on: before it, nothing was sent and a
   * retry is safe; after it, a retry could tell somebody twice.
   */
  beforeDelivery?: () => void,
): Promise<number> {
  const transports = readTransports();
  if (!transports || event.recipients.size === 0) {
    return 0;
  }
  const skipContext: PushSkipContext = { serverId: event.serverId };
  const offline = splitOnLiveSocket([...event.recipients.keys()], "bau", skipContext);
  if (offline.length === 0) {
    return 0;
  }
  const preferenceRows = await getPool().query<PreferenceRow>(
    `SELECT user_id, settings FROM user_preferences
     WHERE user_id = ANY($1::uuid[])`,
    [offline],
  );
  const preferences = new Map<string, UserPreferences>(
    preferenceRows.rows.map((row) => [row.user_id, row.settings]),
  );
  const notDnd = withoutDnd(offline, preferences, "bau", skipContext);
  const recipients = notDnd.filter((userId) => {
    const level = resolveBauPushLevel(preferences.get(userId) ?? null, event.serverId);
    if (level === "all") {
      return true;
    }
    notePushSkipped("bau", level === "none" ? "muted" : "level", userId, skipContext);
    return false;
  });
  if (recipients.length === 0) {
    return 0;
  }
  await deliverToUsers(
    recipients,
    (userId) =>
      buildCommunityHomePostPayload(
        event,
        event.recipients.get(userId) ?? [],
        resolveStreamAlertLocale(
          (preferences.get(userId) as { locale?: unknown } | undefined)?.locale,
        ),
      ),
    transports,
    MESSAGE_DELIVERY,
    "bau",
    skipContext,
    beforeDelivery,
  );
  return recipients.length;
}
