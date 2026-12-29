import { z } from "zod";
import { attachmentSchema } from "./attachments.js";
import { clampChatNewlines } from "./chat-text.js";
import { botActionCardSchema } from "./bots.js";
import { embedSchema } from "./embeds.js";
import { handleSchema } from "./profiles.js";
import { nicknameSchema } from "./permissions.js";
import { customStatusSchema, manualStatusSchema } from "./status.js";
// --- threads ---
import { threadSummarySchema } from "./threads.js";
import { webhookEmbedSchema } from "./webhooks.js";
import { chanceResultSchema } from "./chance.js";
import { voiceRoomTransportSchema } from "./signaling.js";
import { pollSchema } from "./polls.js";
import { customEmojiTokensAsText } from "./server-emoji.js";
import { messageAppSessionSchema } from "./apps/message.js";
import { messageSystemKindSchema } from "./nudge.js";
import { messageForwardFieldSchema } from "./forward.js";

/**
 * `watch_party` is a voice room with one stage: only holders of
 * START_WATCH_PARTY may put a stream on it, everyone else joins as audience.
 * Clients that predate it should treat it as `voice` (see
 * `isVoiceRoomChannelType` in watch-party-channel.ts).
 *
 * `forum` holds posts instead of messages: each post is a thread channel
 * under it (see `forums.ts`). Creating one is refused 403
 * `forum_channels_off` unless the runtime flag `forum_channels` is on for the
 * server. A forum never carries a message of its own; its topic is the
 * forum's guidelines.
 *
 * `jam` holds songs instead of messages: each song is a pile of recorded
 * stems that play together (see `jam.ts`). Creating one is refused 403
 * `jam_channels_off` unless the runtime flag `jam_channels` is on for the
 * server. Like a forum it never carries a message. A client that does not know
 * the type should leave the row out of its channel list; both phones do.
 */
export const channelTypeSchema = z.enum([
  "text",
  "voice",
  "category",
  "watch_party",
  "forum",
  "jam",
]);
export type ChannelType = z.infer<typeof channelTypeSchema>;

/** Per-channel slow mode. 0 is off. Ceiling matches Discord: 6 hours. */
export const SLOWMODE_SECONDS_MAX = 21_600;

export const SLOWMODE_SECONDS_PRESETS = [
  0, 5, 10, 15, 30, 60, 120, 300, 600, 900, 3600, SLOWMODE_SECONDS_MAX,
] as const;

/**
 * What a channel row *is*, as opposed to what it carries (`type` above).
 *
 * `'server'` is a channel inside a server. `'dm'` and `'group'` are
 * conversations, which have no server and whose participants are rows in
 * `channel_members`. One kind column rather than a second table, so messages,
 * reactions, read cursors, mentions and attachments are reused unchanged.
 */
export const channelKindSchema = z.enum(["server", "dm", "group"]);
export type ChannelKind = z.infer<typeof channelKindSchema>;

/**
 * Who may open a conversation with a user.
 *
 * `'server_members'` means "someone I already share a server with" — the only
 * relationship this product models. Stating the rule in those terms is what
 * lets DM privacy ship without first building a friend graph to gate it.
 */
export const dmPrivacySchema = z.enum([
  "everyone",
  "server_members",
  "nobody",
]);
export type DmPrivacy = z.infer<typeof dmPrivacySchema>;

export const memberRoleSchema = z.enum(["owner", "admin", "member"]);
export type MemberRole = z.infer<typeof memberRoleSchema>;

export const usernameSchema = z
  .string()
  .min(2)
  .max(32)
  .regex(/^[a-z0-9_]+$/, "Username must be lowercase letters, numbers, or _")
  .refine(
    (value) => value !== "everyone" && value !== "here",
    "That username is reserved",
  );

export const themePreferenceSchema = z.enum(["light", "dark", "system"]);
export type ThemePreference = z.infer<typeof themePreferenceSchema>;

/**
 * Named token skins, independent of light/dark/system. `signal` is the
 * default pqp look. `harmony` and `hearth` take the mood of other chat apps
 * without using those apps' names or brand colours. `night` is a near-black
 * skin for dark, not a clone of another product's AMOLED theme. `ocean`,
 * `catppuccin` and `everforest` are the deliberate exception: credited ports
 * of MIT palettes (see DECISIONS.md). `retro` is Modo 2005, the hidden look a
 * person finds with `/2005`; it is accepted here before any client can pick
 * it, so the API that stores it ships first.
 * `pqp` is the new visual identity, offered only while the `pqp_look` flag is
 * on (docs/THEMING.md, stage 5.6); like `retro` it is accepted here first.
 * `halloween` and `christmas` are dark-only seasonal looks: the client only
 * offers them in their season, but a stored pick keeps working all year, so
 * these values are permanent once shipped.
 *
 * `guild` and `accord` were earlier ids for harmony. Accept them on read so
 * a stored pick does not silently fall back to signal.
 *
 * An id outside this list is still refused (the patch answers 400 and nothing
 * is stored; `e2e/theme-preferences.spec.ts` pins it). No `.catch` to the
 * default: on the write path that would silently overwrite somebody's stored
 * look with `signal`. Web tabs that predate `retro` never zod-parse the
 * preferences they read: they adopt the stored string, find no stylesheet for
 * it and draw the default look (`signal` is `:root`), and the boot script
 * ignores ids it does not list. So accepting `retro` here is all an older tab
 * needs to survive one.
 */
export const APPEARANCE_PREFERENCES = [
  "signal",
  "pqp",
  "harmony",
  "hearth",
  "night",
  "ocean",
  "catppuccin",
  "everforest",
  "retro",
  "halloween",
  "christmas",
] as const;
export const appearancePreferenceSchema = z.preprocess(
  (value) => (value === "guild" || value === "accord" ? "harmony" : value),
  z.enum(APPEARANCE_PREFERENCES),
);
export type AppearancePreference = z.infer<typeof appearancePreferenceSchema>;

/**
 * Accessibility contrast, independent of appearance and of light/dark.
 * `system` follows `prefers-contrast: more`.
 */
export const contrastPreferenceSchema = z.enum(["default", "more", "system"]);
export type ContrastPreference = z.infer<typeof contrastPreferenceSchema>;

/**
 * Accent hue on top of the named look. `default` keeps the appearance's own
 * accent. A number is degrees on the OKLCH hue circle.
 */
export const accentHuePreferenceSchema = z.union([
  z.literal("default"),
  z.number().int().min(0).max(360),
]);
export type AccentHuePreference = z.infer<typeof accentHuePreferenceSchema>;

/**
 * How the message list is drawn. The fields are optional for the reader's
 * sake (an old blob may lack one), but a writer must send the whole object:
 * the server merges preferences one top-level key at a time, so a patch of
 * `{ fontSize }` alone would wipe the other two.
 *
 * `cozy` shows avatars and a header per group; `compact` drops the avatar and
 * puts a timestamp on every line. `fontSize` is the body size in CSS pixels.
 * `groupSpacing` is the gap above a new group, in pixels, 0 to 24.
 */
export const chatDisplayPreferencesSchema = z.object({
  density: z.enum(["cozy", "compact"]).optional(),
  fontSize: z.number().int().min(12).max(24).optional(),
  groupSpacing: z.number().int().min(0).max(24).optional(),
});
export type ChatDisplayPreferences = z.infer<
  typeof chatDisplayPreferencesSchema
>;

export const notificationLevelSchema = z.enum(["all", "mentions", "none"]);
export type NotificationLevel = z.infer<typeof notificationLevelSchema>;

/**
 * How loudly each place is allowed to interrupt, keyed by id. A channel entry
 * wins over the entry for the server it belongs to, which wins over `default`.
 *
 * Ids appear only once they diverge from what they inherit, so the common case
 * — one chatty #general turned down inside an otherwise normal server — costs
 * two keys rather than a row per channel the user is in.
 *
 * The maps inside it (`servers`, `channels`, `streamAlerts`) are replaced
 * whole on write, never patched key by key, so a client that sent
 * `{ channels: { x: "none" } }` would drop every other channel's choice. The
 * object itself is merged one level deep by the server: a key a client leaves
 * out (an older build that predates `dmDefault`, say) keeps its stored value.
 */
export const notificationPreferencesSchema = z.object({
  /**
   * Whether the user has opted into OS-level notifications at all. Separate
   * from the browser permission, which they can revoke without telling us and
   * which cannot be re-requested without another explicit click.
   */
  desktop: z.boolean().optional(),
  /**
   * Whether the person ever touched the OS-banner switch. `desktop` alone
   * cannot say: the client writes every field on every save, so a stored
   * `desktop: false` is usually "never asked", not "said no". With the
   * `desktop_notify_default_on` flag the desktop app treats the switch as ON
   * until this is true.
   */
  desktopChosen: z.boolean().optional(),
  /**
   * The account-wide level for BOTH direct messages and servers, kept for
   * every client that predates the split below (the phones write it). It keeps
   * meaning both until a person sets either of the two that follow.
   */
  default: notificationLevelSchema.optional(),
  /**
   * The account-wide level for direct messages and group conversations. Absent
   * falls back to `default`, then to "all".
   */
  dmDefault: notificationLevelSchema.optional(),
  /**
   * The account-wide level for server channels. Absent falls back to `default`
   * and, where the client's `desktop_notify_default_on` flag is on, to
   * "mentions". A plain message in a busy server is never a banner by default.
   */
  serverDefault: notificationLevelSchema.optional(),
  servers: z.record(z.string().guid(), notificationLevelSchema).optional(),
  channels: z.record(z.string().guid(), notificationLevelSchema).optional(),
  /** The MSN-style arrival card for a conversation message. Default true. */
  arrivalToast: z.boolean().optional(),
  /**
   * Whether the sidebar's preview line and the arrival toast's second line may
   * show message content. Default true. Off falls both back to a count.
   */
  previewInApp: z.boolean().optional(),
  /**
   * Per server: tell me when somebody starts a stream there. Absent means the
   * server's default (`streamAlertDefault`: on for a small server, off for a
   * large one or a community). Only honoured while the
   * `stream_start_notifications` flag is on for that server.
   */
  streamAlerts: z.record(z.string().guid(), z.boolean()).optional(),
});

export type NotificationPreferences = z.infer<
  typeof notificationPreferencesSchema
>;

/**
 * In-app sound cues. Replaced as a whole on write, same as `notifications`:
 * the preference store merges one level deep, so a patch of
 * `{ sounds: { message: false } }` would drop every other cue. The client
 * always sends the full object.
 *
 * Independent of `notifications.desktop`. Sounds still play when OS banners
 * are off. Device ids stay out of this object.
 */
export const soundPreferencesSchema = z.object({
  enabled: z.boolean().optional(),
  message: z.boolean().optional(),
  mention: z.boolean().optional(),
  voiceJoin: z.boolean().optional(),
  voiceLeave: z.boolean().optional(),
  incomingCall: z.boolean().optional(),
  outgoingCall: z.boolean().optional(),
  /** The chamar a atenção cue. Absent reads as on. */
  nudge: z.boolean().optional(),
  /** Modo 2005's "acabou de entrar" chime. Absent reads as on. */
  friendOnline: z.boolean().optional(),
});

export type SoundPreferences = z.infer<typeof soundPreferencesSchema>;

/** Cap on favourite channel ids stored per server. See `favoriteChannels`. */
export const FAVORITE_CHANNELS_PER_SERVER_MAX = 50;

/**
 * Cap on conversation ids pinned to the Home rail. The rail is 72px and a
 * person, not a hall: past this the faces stop being a shortcut and start being
 * a second conversation list.
 */
export const PINNED_CONVERSATIONS_MAX = 15;

/**
 * Settings that belong to the person rather than to the machine they are on,
 * stored as one JSONB blob so adding a preference stays a schema change here
 * instead of a database migration.
 *
 * Every field is optional because a write is a patch: the client sends what the
 * user just changed, and the server merges it over what is already stored.
 *
 * Audio device ids are deliberately absent and must stay device-local. A
 * `deviceId` identifies hardware within one browser profile on one machine, so
 * the value means nothing on the next device — and
 * `getUserMedia({ audio: { deviceId: { exact } } })` rejects with
 * OverconstrainedError rather than falling back when it does not resolve, which
 * would turn "signed in on my laptop" into "microphone broken on my phone".
 *
 * Unknown keys are stripped rather than rejected (zod's default): the SPA and
 * the API deploy separately, so a client that already knows about a preference
 * this server does not must still get the rest of its patch saved.
 */
export const userPreferencesSchema = z.object({
  /**
   * Voice-activity or push-to-talk. Synced because it is a preference about
   * how you talk, not about this machine — somebody who uses PTT on a laptop
   * wants it on the desktop too.
   *
   * The KEY BINDING is deliberately NOT here. It is a physical key position
   * (`KeyboardEvent.code`), so syncing it to a phone with no keyboard, or to a
   * different physical layout, means carrying a binding that cannot be pressed.
   * That one stays device-local.
   */
  inputMode: z.enum(["voice-activity", "push-to-talk"]).optional(),
  micProcessing: z
    .object({
      echoCancellation: z.boolean(),
      noiseSuppression: z.boolean(),
      autoGainControl: z.boolean(),
    })
    .optional(),
  /**
   * The manual half of user status — `dnd` or `invisible`, or `online` meaning
   * "no override". Absent is the same as `online`.
   *
   * A PREFERENCE AND NOT A `users` COLUMN, for three reasons that all point the
   * same way. It has to survive a reconnect and follow the person across
   * devices, which rules out anything socket-scoped or in localStorage. It is
   * read exactly once per socket and never on the message path, so it does not
   * want to be on `users` — the table every message, member list and mention
   * lookup already joins, and the one place a migration is most expensive. And
   * what it stores is a *choice*: the derived half of status (online, idle,
   * offline) is deliberately not stored anywhere at all, because a stored
   * "online" outlives the process that was holding the socket.
   *
   * That it lands in an existing JSONB blob is why user status ships with no
   * database migration whatsoever.
   *
   * `invisible` is written here in the clear and is only ever read back to its
   * own owner — `/api/me` is the account's own view of itself. What third
   * parties are told goes through `userStatusSchema`, which has no `invisible`
   * member at all.
   */
  status: manualStatusSchema.optional(),
  /**
   * The language this account reads the app in, written whenever the
   * Language picker in Settings changes it. Read server-side for push copy
   * (`server/src/services/push-copy.ts`) — there is no i18next on the
   * server, so this is the one signal it has. Defaults to `"pt-BR"` when
   * absent, the instance's own default rather than the browser's.
   */
  locale: z.enum(["pt-BR", "en"]).optional(),
  theme: themePreferenceSchema.optional(),
  appearance: appearancePreferenceSchema.optional(),
  contrast: contrastPreferenceSchema.optional(),
  accentHue: accentHuePreferenceSchema.optional(),
  chatDisplay: chatDisplayPreferencesSchema.optional(),
  muteOnJoin: z.boolean().optional(),
  compactPeers: z.boolean().optional(),
  /** Mic gain, where 1 is unity and 2 is the boost ceiling the UI exposes. */
  inputVolume: z.number().min(0).max(2).optional(),
  outputVolume: z.number().min(0).max(1).optional(),
  notifications: notificationPreferencesSchema.optional(),
  sounds: soundPreferencesSchema.optional(),
  /**
   * Client-render-only: the server unfurls and caches a link regardless of
   * who has this off, since the cache is shared across every viewer. Turning
   * it off just stops one person's client from drawing the card it already
   * received.
   */
  showLinkEmbeds: z.boolean().optional(),
  /**
   * When first-run onboarding was finished or skipped, as an ISO instant.
   *
   * A preference rather than a `users` column: it is not enforced server-side,
   * nothing joins on it, and it has to follow the person across devices —
   * localStorage would replay the whole flow on every new browser, and a column
   * would be a migration on the hottest table in the schema for a flag read
   * exactly once per session. It also rides down with `/api/me`, which the
   * client already awaits before first paint, so the check costs no request.
   *
   * Accounts that predate onboarding are backfilled with this key by a one-shot
   * data migration in `schema.sql` — see `onboarding_grandfather_2026_08`.
   * Absent therefore means "signed up after onboarding shipped", not "old".
   *
   * The value is only ever read for presence; the instant is for support and
   * for telling a backfilled account from one that really ran the flow.
   */
  onboardedAt: z.string().optional(),
  /**
   * When this account was dropped into the instance's default community, as an
   * ISO instant. Written once, and its only job is to make sure that never
   * happens twice.
   *
   * A PREFERENCE AND NOT A MEMBERSHIP CHECK. "Is this person already in the
   * default community" is the wrong question, because the answer changes the
   * moment they leave it, and re-adding somebody to a room they walked out of
   * is the single most obnoxious thing an auto-join can do. "Have we ever put
   * them there" does not change, so that is what is recorded.
   *
   * Absent means "never placed", which reads correctly for a brand new account
   * and for every account that predates the feature. Nobody who already has
   * communities gets swept in, because the placement only runs for an account
   * with no memberships at all.
   */
  defaultCommunityJoinedAt: z.string().optional(),
  /**
   * When the first-run checklist in the hub was put away, as an ISO instant.
   *
   * Separate from `onboardedAt` because they answer different questions.
   * `onboardedAt` means "the wizard has run"; this means "stop offering the
   * three things a new account has not done yet". The wizard is a modal you
   * cannot avoid and it ends in a couple of clicks, so finishing it says almost
   * nothing about whether the account has a server, a friend, or a face — all
   * three are skippable from inside it. The checklist is what covers the gap
   * after, and it needs its own "no thanks".
   *
   * Set two ways, and the second is the one that matters. Explicitly, when
   * somebody dismisses the card. And automatically, the first time all three
   * items read as done — because the card's visibility is otherwise *derived*
   * from live state (servers, friends, avatar), and derived state comes back:
   * leave your last server a year from now and a "get into a server" nudge
   * would reappear at somebody who has been here a year. Stamping on completion
   * is what makes "never returns" true rather than "usually does not return".
   *
   * A preference and not localStorage for the same reason as `onboardedAt`: a
   * new browser must not re-offer a checklist somebody already answered. No
   * migration and no backfill — absent means "never dismissed", which is the
   * right reading for both a brand-new account and an old one, since an old
   * account with all three done never renders the card and gets stamped on its
   * first hub visit anyway.
   */
  firstRunDismissedAt: z.string().optional(),
  /**
   * When the Baú intro card was put away, as an ISO instant.
   *
   * A preference and not localStorage for the same reason as
   * `firstRunDismissedAt`: the card explains a surface once per person, not
   * once per browser. Absent means "never dismissed".
   */
  communityHomeIntroDismissedAt: z.string().optional(),
  /**
   * When the "Voz limpa" nudge (the one-time invitation to try advanced,
   * RNNoise-based noise suppression — see `noiseSuppression.mode` in
   * `client/src/lib/noise-suppression.ts`) was put away, as an ISO instant.
   * Set on either button, "Ativar" or "Depois": both are an answer.
   *
   * A preference and not localStorage for the same reason as
   * `communityHomeIntroDismissedAt`: it explains the feature once per person,
   * not once per browser. Absent means "never answered", which also gates the
   * NOVO dot on the setting itself (Settings > Voice > noise suppression) —
   * that dot clears on this OR on the section being opened once, whichever
   * comes first.
   */
  voiceCleanNudgeDismissedAt: z.string().optional(),
  /**
   * When the "Aparecer no diretório" card (the one-time question to an owner
   * whose community has a public address but is not listed) was shown or
   * answered, as an ISO instant. Stamped when it paints, so it is asked once
   * per account and never again, on any device. `GET
   * /api/communities/listing-nudge` reads it too, so a second browser does not
   * even fetch a candidate. Absent means "never asked".
   */
  communityListingNudgeAt: z.string().optional(),
  /**
   * When the Jam teaser corner card ("Em breve", the beta list) painted for
   * this account, as an ISO instant. Stamped when it paints, so it is offered
   * once per account and never again on another device, the
   * `communityListingNudgeAt` pattern. Absent means "never shown".
   */
  jamTeaserAt: z.string().optional(),
  /**
   * Personal favourite channels, keyed by server. The array is the order they
   * appear in that server's Favorites block.
   *
   * Replaced as a whole on write, same as `notifications`: jsonb `||` merges
   * one level deep, so a patch of `{ favoriteChannels: { [thisServer]: ids } }`
   * would drop every other server's list. The client always sends the full map.
   *
   * A preference rather than a column: it is this person's sidebar, not the
   * server's layout, and it has to follow them across devices. Cap keeps a
   * JSONB blob from growing without bound if a client retries a bad loop.
   */
  favoriteChannels: z
    .record(
      z.string().guid(),
      z.array(z.string().guid()).max(FAVORITE_CHANNELS_PER_SERVER_MAX),
    )
    .optional(),
  /**
   * Conversations pinned to the left rail, under Home and above the halls.
   * The array is the order they appear. Replaced as a whole on write.
   *
   * Same reason as `favoriteChannels`: this person's shortcuts, not a
   * channel property, and they have to follow them across devices. Cap keeps
   * the rail from becoming a second DM list.
   */
  pinnedConversations: z
    .array(z.string().guid())
    .max(PINNED_CONVERSATIONS_MAX)
    .optional(),
  /**
   * Voice note transcription, both halves on by default (absent reads as
   * true; see `voiceTranscriptionPrefs`).
   *
   *   * `mine`: my notes may be transcribed. Copied onto each note when it is
   *     minted (`message_attachment_voice.transcribe_allowed`), so changing it
   *     later never reaches back into notes already sent.
   *   * `show`: I want to read other people's notes. In a conversation, a
   *     note is transcribed as soon as it is sent if at least one recipient
   *     has this on; in a server channel nothing runs until somebody asks.
   *
   * Replaced as a whole on write, same as `sounds`.
   */
  voiceTranscription: z
    .object({
      mine: z.boolean().optional(),
      show: z.boolean().optional(),
    })
    .optional(),
  /**
   * Chamar a atenção (`nudge.ts`). Absent reads as true. False turns it off in
   * BOTH directions: nobody can nudge this person and they cannot nudge
   * anybody, which is what makes "off" impossible to abuse ("I can poke you,
   * you can't poke me"). Read server side on every nudge, for both people.
   */
  allowNudges: z.boolean().optional(),
  /**
   * Hidden things this person has found, as ISO instants, so a find on the
   * desktop shows up on the phone's web too. `retro` is Modo 2005: once set,
   * its tile stays in Aparência. Replaced as a whole on write, like `sounds`.
   */
  easterEggs: z
    .object({
      retro: z.string().datetime({ offset: true }).optional(),
    })
    .partial()
    .optional(),
});

export type UserPreferences = z.infer<typeof userPreferencesSchema>;

/** `voiceTranscription` with its defaults applied: both on unless turned off. */
export function voiceTranscriptionPrefs(
  preferences: Pick<UserPreferences, "voiceTranscription"> | null | undefined,
): { mine: boolean; show: boolean } {
  return {
    mine: preferences?.voiceTranscription?.mine !== false,
    show: preferences?.voiceTranscription?.show !== false,
  };
}

// ------------------------------------------------------------- age gate (18+)

/**
 * The minimum age the Terms require. Shared rather than repeated so the
 * sentence the user reads, the boundary the server computes, and the tests that
 * pin it are all the same number.
 */
export const MINIMUM_AGE_YEARS = 18;

/**
 * Where an account stands with the 18+ check.
 *
 * - `pending` — never answered. Everything except the exempt routes is refused
 *   until they do; this is also what every account that predates the gate
 *   reads, so existing users are prompted rather than grandfathered.
 * - `passed`  — declared a date of birth of at least `MINIMUM_AGE_YEARS`.
 * - `blocked` — declared a date of birth under it. There is exactly one
 *   attempt, and no self-serve way out of this state.
 */
export const ageGateStatusSchema = z.enum(["pending", "passed", "blocked"]);

export type AgeGateStatus = z.infer<typeof ageGateStatusSchema>;

/**
 * The one-shot declaration.
 *
 * A plain `YYYY-MM-DD` calendar date with no time and no zone, because that is
 * what a date of birth is — attaching an instant to it is what produces the
 * classic off-by-one where somebody is refused on their own birthday. The
 * regex only proves the shape; whether the date exists (and is not in the
 * future) is decided server-side, since only the server's answer counts.
 */
export const ageDeclarationSchema = z.object({
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date"),
});

export type AgeDeclarationRequest = z.infer<typeof ageDeclarationSchema>;

export const ageCheckResponseSchema = z.object({
  ageGate: ageGateStatusSchema,
});

export type AgeCheckResponse = z.infer<typeof ageCheckResponseSchema>;

export const userSchema = z.object({
  id: z.string().guid(),
  clerkId: z.string(),
  displayName: z.string(),
  username: z.string().nullable(),
  discriminator: z.string().nullable(),
  tag: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /**
   * Optional so a client built against this schema still parses a response
   * from an API that predates the preference store.
   */
  preferences: userPreferencesSchema.optional(),
  /**
   * A column rather than a preference, because it is enforced server-side on
   * every attempt to open a conversation — a setting the server must read
   * cannot live in a blob the client is free to reshape. Defaulted here so a
   * response from an API that predates DM privacy still parses, and defaulted
   * to the same value as the column so the two can never disagree.
   */
  dmPrivacy: dmPrivacySchema.default("server_members"),
  /**
   * Where this account stands with the 18+ check. Only ever sent to the
   * account's own owner — like `clerkId` above, and for the same reason: it is
   * the one field on this shape that says something about a person rather than
   * about how they appear to others.
   *
   * Optional, and an absent value must be read as "this API predates the gate",
   * not as "passed" — the client only *skips* the gate on an explicit `passed`.
   */
  ageGate: ageGateStatusSchema.optional(),
  /**
   * Whether the age gate asks the person to confirm their date back in words
   * before it is sent (`age_gate_readback`, a runtime kill switch, default on).
   * Sent only while `ageGate` is `pending`, because that is the one moment a
   * client can use it: a pending account may reach nothing but `/api/me` and the
   * declaration, so there is no config route it could ask instead. Absent reads
   * as "off", which is today's direct submit, so an API that predates it and a
   * client that predates it both keep working.
   */
  ageGateReadback: z.boolean().optional(),
  /**
   * The account's public handle — `pqp.gg/@rafa` — or null when it has never
   * claimed one, which is most accounts.
   *
   * Also on `publicUserSchema`, since the profile card needs it for anybody it
   * opens on. A handle is public by definition, and the card offers "Ver
   * perfil" and the `pqp.gg/@` line only when it has one. The public *profile*
   * endpoint is still where a stranger's page is read, and it is keyed BY the
   * handle.
   */
  handle: z.string().nullable().default(null),
  /**
   * When the handle last moved, so Settings can say when it may move again
   * without a second round trip. Null means never — the first claim is free.
   */
  handleChangedAt: z.string().nullable().default(null),
  /**
   * The banner across the top of this account's public page and profile card,
   * or null.
   *
   * On `userSchema` and deliberately NOT on `publicUserSchema`: no message
   * row or member list draws somebody else's banner.
   * The two surfaces that do read it on their own: `pqp.gg/@rafa` from the
   * public profile endpoint keyed by handle, and the profile card from
   * `GET /api/users/:userId/banner-url` when it opens. Defaulted so a response
   * from an API that predates banners still parses.
   */
  bannerUrl: z.string().nullable().default(null),
  /**
   * O recado, as the account's own copy of it. The same string
   * `publicUserSchema` carries for everybody else, which is the point: the
   * settings form has to prefill from the value other people are being shown,
   * not from a second one.
   */
  customStatus: z.string().nullable().default(null),
  /**
   * Whether this Clerk id is in `INSTANCE_MODERATOR_CLERK_IDS` — see
   * `isInstanceModerator` in `server/src/services/reports.ts`, the one and
   * only place that decides it. Rides down on `/api/me` rather than being
   * learned by probing a route that answers 404 for everyone else: a probe
   * fired for every account on every Settings open would put a 404 in every
   * browser's network console for the near-totality of accounts that are not
   * moderators, which is exactly the kind of console noise a "no console
   * errors" check exists to catch. This is a client-side AFFORDANCE ONLY — it
   * decides whether the Settings nav shows the door, nothing more. Every
   * route the door leads to (`GET /api/reports/all`,
   * `PATCH /api/reports/:id`, `POST /api/reports/:id/remove-message`) still
   * runs its own `isInstanceModerator` check server-side and does not trust
   * this field at all. Optional and defaulted false so a response from an API
   * that predates it still parses.
   */
  isInstanceModerator: z.boolean().optional().default(false),
});

/**
 * A user as seen by somebody who is not that user.
 *
 * THIS IS NOT `userSchema`. `userSchema` — and `toPublicUser` on the server,
 * despite its name — carries `clerkId`, the account's identifier at the
 * identity provider. That is only ever safe because every response shaped that
 * way is sent to the account's own owner. User search and DM participant lists
 * hand a user to a stranger, so they must use this shape instead.
 *
 * Every field here is something the two of them could already read off a
 * message they can both see. Anything added becomes part of what any account
 * can enumerate about any other account in the instance, so nothing that is not
 * already public may be added — least of all `clerkId`, an email, or a
 * presence/last-seen field.
 */
export const publicUserSchema = z.object({
  id: z.string().guid(),
  displayName: z.string(),
  username: z.string().nullable(),
  tag: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /**
   * O recado: the one line this person wrote about themselves, or null.
   *
   * ON THE PUBLIC SHAPE ON PURPOSE, and it is the first field here that is not
   * simply a name or a picture. It belongs because it is the ONLY thing in the
   * product that an account writes with the express intention that the people
   * around them read it under their name. Withholding it from the shape that
   * draws member lists and DM rows would mean the feature does not exist on the
   * surfaces it was built for.
   *
   * It is still bounded like everything else here: 80 characters of plain text,
   * whitespace collapsed, no control or bidi characters, and never a URL the
   * client fetches. See `customStatusSchema` in status.ts.
   *
   * Defaulted so a payload from an API that predates the column still parses,
   * and null is "has none" rather than "unknown", which is what lets a row draw
   * one line instead of reserving space for a second.
   */
  customStatus: z.string().nullable().default(null),
  /**
   * The claimed public handle (`pqp.gg/@rafa`), or null.
   *
   * ON THE PUBLIC SHAPE SO THE PROFILE CARD CAN OFFER THE PUBLIC PAGE FROM A
   * FRIEND ROW OR A CONVERSATION, not only from a server's member list. A handle
   * is public by definition: anybody can read it off a screenshot of the page,
   * and the user search that returns this shape already finds people by prefix
   * of it. It adds no way to enumerate accounts. Optional so a payload from an
   * API that predates it still parses and a row built without it needs no key;
   * null and absent both mean "has none".
   */
  handle: z.string().nullable().optional(),
});

export type PublicUser = z.infer<typeof publicUserSchema>;

/** ~10 years — generous enough for any real policy, bounded so a typo
 * (a year expressed in days times itself, say) cannot request forever
 * through a very large finite number instead of through `null`. */
export const MAX_MESSAGE_RETENTION_DAYS = 3650;

export const serverSchema = z.object({
  id: z.string().guid(),
  name: z.string(),
  ownerId: z.string().guid(),
  role: memberRoleSchema.optional(),
  createdAt: z.string(),
  /** Null means keep forever. */
  messageRetentionDays: z.number().int().positive().max(MAX_MESSAGE_RETENTION_DAYS).nullable(),
  /** Null means SSO domain joining is off for this server. */
  ssoEmailDomain: z.string().nullable().default(null),
  /**
   * The server's two pictures, or null where it has none.
   *
   * Root-relative `/api/servers/:id/icon?v=…` when uploaded here — see
   * `serverIconPath` in `./server-images.js` for why the server does not bake
   * its own origin in. Defaulted so a client built against this schema still
   * parses a response from an API that predates them, which is what lets the
   * rail keep drawing monograms during a rolling deploy.
   */
  iconUrl: z.string().nullable().default(null),
  bannerUrl: z.string().nullable().default(null),
  /**
   * Whether this server is listed in the public directory. Defaulted so a
   * response from an API that predates communities still parses.
   *
   * On the member's own list rather than only in the directory because it is
   * what decides whether the rail's context menu offers "show this on my
   * profile" at all — a private server is never chipped onto anybody's card, so
   * offering the switch there would be offering a no-op.
   */
  isCommunity: z.boolean().default(false),
  /** Whether this server has opted into the rollout-gated Baú / Home feed. */
  communityHomeEnabled: z.boolean().default(false),
  /**
   * Bumped by every flip of `communityHomeEnabled` (the owner's switch). A
   * copy of the flag only ever moves to a higher version, so a late or
   * duplicated `community-home-update` frame cannot undo a newer flip.
   * Optional so a response from an API that predates it still parses; read a
   * missing value as 0.
   */
  communityHomeVersion: z.number().int().nonnegative().optional(),
  /**
   * In-app Overview identity. Defaulted so a payload from an API that
   * predates them still parses. Featured lives only on the public `/c/`
   * poster, not here — in-app the pinned Baú post is the featured moment.
   */
  communityTagline: z.string().nullable().default(null),
  communityAbout: z.string().nullable().default(null),
  communityLinks: z
    .array(
      z.object({
        kind: z.enum([
          "youtube",
          "twitch",
          "instagram",
          "tiktok",
          "x",
          "site",
          // The creator's own "pay me here" link: a page in `url`, or a Pix
          // key or copia e cola as text in `pix`, never an href.
          "support",
        ]),
        url: z.string().optional(),
        pix: z.string().optional(),
      }),
    )
    .default([]),
  communitySlug: z.string().nullable().default(null),
  /**
   * This membership's profile-badge opt-out, TRUE by default. Meaningless
   * unless `isCommunity`; see `server_members.show_on_profile` in schema.sql.
   */
  showOnProfile: z.boolean().default(true),
});

/**
 * `GET /api/servers/:id/home/config`: this server's own Baú opt-in, with the
 * version of that value (see `communityHomeVersion` on the server).
 */
export const serverCommunityHomeConfigSchema = z.object({
  enabled: z.boolean(),
  version: z.number().int().nonnegative().optional(),
});
export type ServerCommunityHomeConfig = z.infer<
  typeof serverCommunityHomeConfigSchema
>;

export const updateServerCommunityHomeConfigSchema = z.object({
  enabled: z.boolean(),
});
export type UpdateServerCommunityHomeConfig = z.infer<
  typeof updateServerCommunityHomeConfigSchema
>;

export const channelSchema = z.object({
  id: z.string().guid(),
  /**
   * Null for a conversation, which belongs to no server. Nullable rather than
   * omitted so every caller that reaches for it to route or to authorise is
   * forced to say what it does when there is no server — that is the point.
   */
  serverId: z.string().guid().nullable(),
  /**
   * Defaulted so a response from an API that predates conversations still
   * parses as what it is: a server channel.
   */
  kind: channelKindSchema.default("server"),
  name: z.string(),
  type: channelTypeSchema,
  position: z.number(),
  isPrivate: z.boolean(),
  topic: z.string().nullable().default(null),
  imageUrl: z.string().nullable().default(null),
  /**
   * The category this channel sits under in the sidebar, or null for a
   * top-level channel. Always null for a category itself and for a
   * conversation — defaulted so a client built against this schema still
   * parses a response from an API that predates categories.
   */
  parentId: z.string().guid().nullable().default(null),
  /**
   * Seconds a member must wait between sends. 0 is off. Defaulted so a
   * response from an API that predates slow mode still parses as off.
   */
  slowmodeSeconds: z
    .number()
    .int()
    .min(0)
    .max(SLOWMODE_SECONDS_MAX)
    .default(0),
  /**
   * Voice channels only. `null` is automatic: the server picks peer-to-peer
   * for a small server and the SFU for a large one or a listed community.
   * `"livekit"` forces the SFU, `"mesh"` forces peer-to-peer. Decided once,
   * when a room's first peer joins; a live call never changes transport.
   * Defaulted so a response from an API that predates the column still parses.
   */
  voiceTransport: voiceRoomTransportSchema.nullable().default(null),
});

/**
 * Postgres rejects NUL bytes in `text` parameters (SQLSTATE 22021), so any
 * control character that reaches a query turns into a driver-level error rather
 * than a validation failure. Strip them at the schema boundary instead.
 * Newline and tab are kept — messages are multi-line.
 */
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

export const safeTextSchema = z
  .string()
  .refine((value) => !CONTROL_CHARS.test(value), "Invalid characters");

/**
 * A minimum length counted in UTF-16 units, which is how zod 3 counted every
 * string minimum and how `String.length` (the web client) and Kotlin's `length`
 * (Android) count the same text. zod 4 counts code points, so a lone emoji (two
 * units, one code point) would pass those clients' own gate and then be refused
 * here. Used only where a client gates on the same number: the two search boxes.
 * A maximum needs no such care, because code points never outnumber units, so
 * zod 4's `.max()` only ever accepts more than the clients let anybody type.
 */
export function minUtf16Length(min: number): (value: string) => boolean {
  return (value) => value.length >= min;
}

export const reactionEmojiSchema = z
  .string()
  .min(1)
  .max(32)
  .refine((value) => !/\s/.test(value), "Invalid emoji")
  .refine((value) => !CONTROL_CHARS.test(value), "Invalid emoji");

export const reactionUserSchema = z.object({
  id: z.string().guid(),
  displayName: z.string().min(1),
});

export const messageReactionSchema = z.object({
  emoji: z.string(),
  count: z.number().int().positive(),
  me: z.boolean(),
  /** First reactors, capped by the server. `count` is the full total. */
  users: z.array(reactionUserSchema).default([]),
});

/** How much of a replied-to message travels with the reply. */
export const REPLY_EXCERPT_MAX_LENGTH = 120;

/**
 * Denormalised snapshot of the message a reply answers, so drawing the quote
 * header never costs a second fetch.
 *
 * The author fields are nullable rather than required: a parent can be gone by
 * the time a client renders the reply, and a quote that cannot name anyone is
 * still worth showing as "the original message was deleted".
 */
export const messageReplyRefSchema = z.object({
  id: z.string().guid(),
  authorId: z.string().guid().nullable(),
  authorName: z.string().nullable(),
  excerpt: z.string().max(REPLY_EXCERPT_MAX_LENGTH),
  deleted: z.boolean(),
});

export type MessageReplyRef = z.infer<typeof messageReplyRefSchema>;

/**
 * Flatten a body to a single short line for a quote header. Markdown is left
 * intact — stripping it would need the whole parser on the server, and a quote
 * header is a hint rather than a rendering.
 */
export function buildReplyExcerpt(body: string): string {
  const flat = customEmojiTokensAsText(body).replace(/\s+/g, " ").trim();
  if (flat.length <= REPLY_EXCERPT_MAX_LENGTH) {
    return flat;
  }
  // Cutting by code unit can split a surrogate pair, which renders as U+FFFD.
  let cut = REPLY_EXCERPT_MAX_LENGTH - 1;
  const lead = flat.charCodeAt(cut - 1);
  if (lead >= 0xd800 && lead <= 0xdbff) {
    cut -= 1;
  }
  return `${flat.slice(0, cut).trimEnd()}…`;
}

/** Who pinned a message. Not just an id: the pin panel names them without a
 * second round trip, and the account can outlive its own display name changing. */
export const messagePinnedBySchema = z.object({
  id: z.string().guid(),
  displayName: z.string(),
});

export type MessagePinnedBy = z.infer<typeof messagePinnedBySchema>;

/** How many messages one channel may have pinned at once. A soft UX ceiling —
 * past it the panel stops being a place you actually look — not a security
 * limit, so the server enforces it without a lock and a small race under
 * concurrent pins is an accepted, harmless overshoot. */
export const MAX_PINS_PER_CHANNEL = 50;

export const messageSchema = z.object({
  id: z.string().guid(),
  channelId: z.string().guid(),
  authorId: z.string().guid(),
  authorName: z.string(),
  authorTag: z.string().nullable(),
  authorAvatarUrl: z.string().nullable(),
  body: z.string(),
  createdAt: z.string(),
  editedAt: z.string().nullable().default(null),
  reactions: z.array(messageReactionSchema).default([]),
  replyTo: messageReplyRefSchema.nullable().default(null),
  /**
   * Defaulted rather than required, for the same reason `replyTo` is: a client
   * built against this schema still has to parse a response from an API that
   * predates attachments. Each `url` is a presigned GET minted while this row
   * was mapped, so the array is only as fresh as the response carrying it.
   */
  attachments: z.array(attachmentSchema).default([]),
  pinnedAt: z.string().nullable().default(null),
  pinnedBy: messagePinnedBySchema.nullable().default(null),
  /**
   * At most one — only the first link in a body ever unfurls. Absent rather
   * than a placeholder when nothing has resolved yet: a link just posted has
   * no embed for the moment between the send and the async fetch finishing,
   * and an empty array is what "nothing to show right now" already means
   * everywhere else in this shape.
   */
  embeds: z.array(embedSchema).default([]),
  /** True when `authorId` is a webhook's pseudo-identity rather than a real
   * account — the client shows a "Webhook" tag next to the name instead of
   * treating it as someone to @mention or open a DM with. */
  isWebhook: z.boolean().default(false),
  /** True when the author is the instance's AutoMod pseudo-user (a webhook
   * row with a fixed id, see `AUTOMOD_CLERK_ID`). The client gives it its
   * own face and tag rather than the generic webhook chip. */
  isAutomod: z.boolean().default(false),
  /** True when the body contained `@everyone` and the sender was allowed to
   * fire it. Defaulted so an older API still parses. */
  mentionEveryone: z.boolean().default(false),
  /** True when the body contained `@here` and the sender was allowed to fire
   * it. Same defaulting as `mentionEveryone`. */
  mentionHere: z.boolean().default(false),
  /** The rich-embed subset a webhook payload supplied — see the schema
   * comment on `messages.webhook_embeds`, an entirely different concept
   * from `embeds` above (that is this server's own automatic link unfurl). */
  webhookEmbeds: z.array(webhookEmbedSchema).default([]),
  // --- threads ---
  /** The thread anchored to this message, or null. Defaulted so a client
   * built against this schema still parses a response from an API that
   * predates threads. */
  thread: threadSummarySchema.nullable().default(null),
  /**
   * A server-authored randomizer. Defaulted null so a client built against
   * this schema still parses history from an API that predates chance cards.
   * The plaintext `body` is the fallback those clients (and search) read.
   */
  chance: chanceResultSchema.nullable().default(null),
  /**
   * A native poll on this message. Same defaulting as `chance`. `voted` on
   * each option is *this viewer's* vote; a live `poll-update` may send
   * counts only and the client merges.
   */
  poll: pollSchema.nullable().default(null),
  /**
   * Set when the server wrote this message for a product action rather than
   * somebody typing it: `nudge` is chamar a atenção (`nudge.ts`). Null for an
   * ordinary message, and for any kind this build does not know, which then
   * renders as its plaintext `body`. Defaulted so an older API still parses.
   */
  systemKind: messageSystemKindSchema,
  /** A server bot's action card (`bots.ts`). Null on every other message. */
  botCard: botActionCardSchema.nullable().optional().catch(null),
  /**
   * The app session behind a timeline card (`systemKind: "app_session"`):
   * its status, how it ended and the quiet record's summary, or null once the
   * session row is retained away. Absent on every other message and from an
   * API that predates apps; old clients ignore it.
   */
  appSession: messageAppSessionSchema.nullable().optional().catch(undefined),
  /**
   * The story this message replies to (`POST /api/stories/:storyId/reply`),
   * or null. The quote is drawn from `GET /api/stories/:storyId/card`, which
   * stops carrying the picture and the caption once the story expires.
   * Absent on the wire for every other message: read it as `storyId ?? null`.
   */
  storyId: z.string().guid().nullable().optional(),
  /**
   * Set when this message is a forward (`POST /api/forwards`): a snapshot of a
   * Baú post or of another message, drawn as a card under `body` (the
   * forwarder's own comment, or a plain fallback line when there is none).
   * Absent on every ordinary message: read it as `forward ?? null`. See
   * `forward.ts`.
   */
  forward: messageForwardFieldSchema,
});

export const MESSAGE_MAX_LENGTH = 4000;

/**
 * A message body after the newline clamp. Empty is legal: a send with
 * attachments and no caption uses it, and `requireBodyOrAttachment` is what
 * refuses a send that is neither.
 */
export const messageBodyTextSchema = z
  .string()
  .max(MESSAGE_MAX_LENGTH)
  .refine((value) => !CONTROL_CHARS.test(value), "Invalid characters")
  .transform(clampChatNewlines);

export const messageBodySchema = messageBodyTextSchema.refine(
  (value) => value.length >= 1,
  "A message needs a body",
);

export const updateMessageSchema = z.object({
  body: messageBodySchema,
});

/**
 * POST /api/channels/:channelId/messages — HTTP send for character accounts.
 *
 * Text (and markdown) only. Attachments, chance and polls stay on the
 * WebSocket `message-create` frame. `replyToId` is an inline reply in the
 * same channel. A thread reply is a send to the thread's own channel id
 * (`thread.channelId` from `POST /api/messages/:id/threads`).
 */
export const createChannelMessageSchema = z.object({
  body: messageBodySchema,
  replyToId: z.string().guid().optional(),
});
export type CreateChannelMessageRequest = z.infer<
  typeof createChannelMessageSchema
>;

/** How many messages a single history request may return. */
export const MESSAGE_PAGE_SIZE = 50;
export const MESSAGE_PAGE_MAX = 100;

/**
 * How many messages one bulk delete may remove.
 *
 * 100, the same ceiling Discord puts on its own bulk delete. The number is not
 * arbitrary: it is the largest page `GET /api/channels/:id/messages` will hand
 * back (`MESSAGE_PAGE_MAX`), so "delete the last N" never has to walk more
 * history than a single page the moderator could already have read, and one
 * purge stays one bounded statement plus one WebSocket frame. A raid that
 * needs more than 100 lines cleared is two clicks rather than one unbounded
 * `DELETE ... WHERE channel_id = $1` that could take the channel with it.
 */
export const MESSAGE_BULK_DELETE_MAX = 100;

/**
 * POST /api/channels/:channelId/messages/bulk-delete
 *
 * Exactly one of the two shapes, never both and never neither:
 *
 * - `count` sweeps the newest N messages in the channel, which is what a
 *   moderator wants mid-raid when reading the ids first is not realistic.
 * - `messageIds` deletes a hand-picked set, which is what the message list's
 *   multi-select produces.
 *
 * A union rather than an object with two optionals so "both" and "neither" are
 * rejected by the schema instead of by a hand-written check the next caller
 * forgets.
 */
export const bulkDeleteMessagesSchema = z.union([
  z.object({
    count: z.number().int().min(1).max(MESSAGE_BULK_DELETE_MAX),
    messageIds: z.undefined().optional(),
  }),
  z.object({
    messageIds: z
      .array(z.string().guid())
      .min(1)
      .max(MESSAGE_BULK_DELETE_MAX),
    count: z.undefined().optional(),
  }),
]);
export type BulkDeleteMessagesRequest = z.infer<
  typeof bulkDeleteMessagesSchema
>;

/** What the route answers with: the ids that actually went. */
export const bulkDeleteMessagesResponseSchema = z.object({
  deleted: z.number().int().nonnegative(),
  messageIds: z.array(z.string().guid()),
});
export type BulkDeleteMessagesResponse = z.infer<
  typeof bulkDeleteMessagesResponseSchema
>;

/**
 * Unread as a pair on its own, so a conversation summary counts with exactly
 * the same two numbers a channel does instead of redefining them.
 */
export const unreadCountsSchema = z.object({
  count: z.number().int().nonnegative(),
  mentions: z.number().int().nonnegative(),
});

export type UnreadCounts = z.infer<typeof unreadCountsSchema>;

export const channelUnreadSchema = unreadCountsSchema.extend({
  channelId: z.string().guid(),
});

export type ChannelUnread = z.infer<typeof channelUnreadSchema>;

export const inviteSchema = z.object({
  id: z.string().guid(),
  code: z.string(),
  serverId: z.string().guid(),
  serverName: z.string().optional(),
  maxUses: z.number().nullable(),
  uses: z.number(),
  expiresAt: z.string().nullable(),
  createdAt: z.string(),
});

/**
 * `GET /api/public/invites/:code`, the one invite read that needs no account:
 * what the signed-out gate shows somebody who opened an invite link. The body
 * is `{ invite: PublicInvitePreview }` on 200 and the generic error shape on
 * 404, which covers unknown, expired, exhausted and suspended alike.
 *
 * Deliberately narrower than `inviteSchema`: no invite id, no server id, no
 * use counts, no expiry, no inviter. `memberCount` comes from the maintained
 * counter column and is approximate; nothing is authorised by it.
 */
export const publicInvitePreviewSchema = z.object({
  serverName: z.string(),
  iconUrl: z.string().nullable(),
  memberCount: z.number().int().nonnegative(),
  /**
   * The invite opens a community whose signed-out live preview is on
   * (`live_preview`). Only ever `true`, absent otherwise, so the body is
   * unchanged for every server with the flag off. The gate then asks
   * `GET /api/public/live-preview/invites/:code` what is live.
   */
  livePreview: z.literal(true).optional(),
});

export type PublicInvitePreview = z.infer<typeof publicInvitePreviewSchema>;

export const createServerSchema = z.object({
  name: z.string().min(1).max(100),
  /**
   * The creator's UI language, which names the one category a new server
   * starts with while `mixed_channel_list` is on ("Canais", "Channels",
   * "Canales"). Optional: an older client sends nothing and the server falls
   * back to the owner's saved locale, then to Portuguese.
   */
  locale: z.enum(["pt-BR", "en", "es"]).optional(),
});

/** Longest category name `categoryNameSchema` accepts. */
export const CATEGORY_NAME_MAX_LENGTH = 32;

/**
 * A category is a label, not a slug: "Salas de voz" and "Jogos & Música" are
 * fine, while a text channel still follows the `^[a-z0-9-_]+$` rule. Trimmed,
 * 1 to 32 characters, no control characters or line breaks.
 */
export const categoryNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(CATEGORY_NAME_MAX_LENGTH)
  .regex(/^[^\p{Cc}\u2028\u2029]+$/u, "No control characters");

const CHANNEL_NAME_RE = /^[a-z0-9-_]+$/i;

/**
 * Why `name` is not a valid name for a row of `type`, or null when it is.
 * Create and rename both ask, so a category can be renamed to the same words
 * it could have been created with.
 */
export function channelNameIssue(type: string, name: string): string | null {
  if (type === "category") {
    const parsed = categoryNameSchema.safeParse(name);
    return parsed.success
      ? null
      : `Category names are 1 to ${CATEGORY_NAME_MAX_LENGTH} characters`;
  }
  return CHANNEL_NAME_RE.test(name) ? null : "Use letters, numbers, - or _";
}

export const createChannelSchema = z
  .object({
    /** Per type: see `channelNameIssue` (a category may have spaces). */
    name: z.string().min(1).max(100),
    type: channelTypeSchema,
    isPrivate: z.boolean().optional().default(false),
    /** Optional short description, stored as the channel topic. */
    topic: z.string().trim().max(200).optional(),
    /**
     * The category to create it in, or `null` for no category. ABSENT is not
     * null: an older client never sends the key, and on a server in the mixed
     * layout its channel goes to the end of the first category instead of a
     * loose area that client cannot draw (the legacy-create rule). Every
     * current client sends the key. Never set for a category.
     */
    parentId: z.string().guid().nullable().optional(),
  })
  .transform((value) =>
    value.type === "category" ? { ...value, name: value.name.trim() } : value,
  )
  .superRefine((value, ctx) => {
    const issue = channelNameIssue(value.type, value.name);
    if (issue) {
      ctx.addIssue({ code: "custom", message: issue, path: ["name"] });
    }
    if (value.type === "category" && value.parentId) {
      ctx.addIssue({
        code: "custom",
        message: "A category cannot be nested under another category",
        path: ["parentId"],
      });
    }
  })
  // Permission-overwrite inheritance from a category to its children does
  // not exist yet (gap #22), so a "private category" would restrict nothing
  // and only imply a guarantee the product cannot keep. Refused here rather
  // than silently accepted and ignored.
  .refine((value) => !(value.type === "category" && value.isPrivate), {
    message: "Categories cannot be private yet",
    path: ["isPrivate"],
  });

export const updateChannelSchema = z.object({
  /**
   * Checked against the channel's own type by the route
   * (`channelNameIssue`): a category takes spaces, a channel does not.
   */
  name: z.string().min(1).max(100).optional(),
  isPrivate: z.boolean().optional(),
  topic: z.string().max(200).nullable().optional(),
  imageUrl: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .refine(
      (value) =>
        value == null ||
        value === "" ||
        value.startsWith("http://") ||
        value.startsWith("https://") ||
        value.startsWith("/") ||
        [...value].length <= 8,
      "Use an image URL or a short emoji/icon",
    ),
  slowmodeSeconds: z
    .number()
    .int()
    .min(0)
    .max(SLOWMODE_SECONDS_MAX)
    .optional(),
  /** Explicit `null` goes back to automatic; absent means "not changing". */
  voiceTransport: voiceRoomTransportSchema.nullable().optional(),
});

/**
 * Move a channel to a 0-based position among the siblings sharing
 * `parentId` — a category for `parentId`, or top-level for `null`. The
 * server renumbers the whole destination sibling group (and the group being
 * left, if any) as a contiguous sequence; `index` is clamped rather than
 * validated, so dropping past the end of a short list is "move to the end",
 * not an error.
 */
export const moveChannelSchema = z.object({
  parentId: z.string().guid().nullable(),
  index: z.number().int().min(0),
  /**
   * A drop ON a row: take that row's slot (after it when the moved channel
   * was above it in the same group, before it otherwise). Exact where an
   * index cannot be: the client does not see private siblings, the server
   * does. `index` stays for an older server and an older client.
   */
  targetId: z.string().guid().optional(),
});

/**
 * `PUT /api/servers/:serverId/channel-layout`: the whole sidebar order in one
 * write. `baseVersion` is the `version` the client last read; a server whose
 * layout moved since answers 409 `channel_layout_stale` with its fresh list,
 * so two managers dragging at once never silently overwrite each other.
 *
 * `categoryIds` is every category, in order (categories are never private,
 * so a manager always sees them all). `groups` is each parent's channels in
 * order, `parentId: null` for the loose ones above the first category. A
 * channel the caller cannot see (a private room, a watch party room the web
 * does not list) is simply left out and keeps its place.
 */
export const channelLayoutSchema = z.object({
  baseVersion: z.number().int().min(0),
  categoryIds: z.array(z.string().guid()).max(100),
  groups: z
    .array(
      z.object({
        parentId: z.string().guid().nullable(),
        channelIds: z.array(z.string().guid()).max(500),
      }),
    )
    .max(101),
});

export type ChannelLayoutInput = z.infer<typeof channelLayoutSchema>;

/**
 * `GET /api/servers/:serverId/channel-layout`. `mixed` is true only when the
 * `mixed_channel_list` flag is on for the server AND its data has been
 * migrated, so a client never draws a half state. `version` is what a
 * `PUT` sends back as `baseVersion`. A client that gets a 404 (an older
 * server) draws the old layout.
 */
export const channelLayoutConfigSchema = z.object({
  mixed: z.boolean(),
  version: z.number().int().min(0),
});

export type ChannelLayoutConfig = z.infer<typeof channelLayoutConfigSchema>;

/** The 409 body of a stale `PUT .../channel-layout`. */
export const CHANNEL_LAYOUT_STALE = "channel_layout_stale";
/** The 409 body of a `PUT .../channel-layout` on a server not in the mixed layout. */
export const CHANNEL_LAYOUT_OFF = "channel_layout_off";

/**
 * WS nudge: a server's channel list changed (a channel was created, renamed,
 * edited, moved or deleted). Content-free on purpose: it names no channel.
 * Each client refetches `GET /api/servers/:id/channels`, which applies
 * privacy and VIEW_CHANNEL overwrites per viewer. Addressed per user, never
 * fanned out on a channel: to every member for a channel everyone can see,
 * and only to the people who can see it otherwise, so a member is never told
 * that a channel hidden from them changed (`notifyChannelsUpdate`).
 */
export const channelsUpdateSchema = z.object({
  type: z.literal("channels-update"),
  serverId: z.string().guid(),
});

export type ChannelsUpdate = z.infer<typeof channelsUpdateSchema>;

export const createInviteSchema = z.object({
  maxUses: z.number().int().positive().nullable().optional(),
  expiresInHours: z.number().int().positive().nullable().optional(),
  /**
   * The voice channel the invite was made in. Whoever opens the link lands on
   * it, before joining the call. One the server cannot honour (not a voice
   * channel, another server's, hidden from the inviter) is dropped and the
   * invite is an ordinary one; never an error.
   */
  channelId: z.string().guid().nullable().optional(),
});

/**
 * `POST /api/invites/:code/join`. `channelId` is there only when the invite was
 * made in a voice channel AND this person, now a member, may see and enter it.
 * It appears nowhere else: neither invite preview says an invite has one.
 */
export interface JoinInviteResponse {
  serverId: string;
  serverName: string;
  channelId?: string;
}

/**
 * The `?ref=` an invite link carried, as `POST /api/invites/:code/join` stores it.
 *
 * A short channel tag that pqp itself puts on the links it hands out
 * (`convite` on a shared invite, `discord` on the invite a Discord import
 * makes). It lands on the membership row so the operator can count which
 * links bring people in. It is a tag and nothing else: lower case, letters,
 * digits, `-` and `_`, at most 32 characters. Anything else is dropped rather
 * than refused, because a join must never fail over its own attribution.
 */
export const JOIN_REF_PATTERN = /^[a-z0-9_-]{1,32}$/;

export function normalizeJoinRef(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const ref = raw.trim().toLowerCase();
  return JOIN_REF_PATTERN.test(ref) ? ref : null;
}

/**
 * The door a community join came through, as `POST /api/communities/:id/join`
 * stores it in `server_members.join_source`.
 *
 * Three values because three client surfaces post this route: the public
 * address page (`pqp.gg/c/<slug>`, itself the `?join=<slug>` intent through
 * sign-up), the directory's own card, and the QG corner-card hint
 * (`components/layout/qg-hint.tsx`) that nudges an account not yet in the
 * house community. Optional and tolerant on purpose, the same rule
 * `normalizeJoinRef` follows: a join must never fail over how it is counted,
 * so an unreadable body or an unrecognised value joins exactly as a bare POST
 * always has.
 */
export const COMMUNITY_JOIN_VIA_VALUES = [
  "community_address",
  "community_directory",
  "qg_hint",
] as const;

export type CommunityJoinVia = (typeof COMMUNITY_JOIN_VIA_VALUES)[number];

export function normalizeCommunityJoinVia(raw: unknown): CommunityJoinVia | null {
  return typeof raw === "string" &&
    (COMMUNITY_JOIN_VIA_VALUES as readonly string[]).includes(raw)
    ? (raw as CommunityJoinVia)
    : null;
}

/**
 * Where a signup came from, as the landing page saw it.
 *
 * The five values are the ones a campaign link can carry (`utm_source`,
 * `utm_medium`, `utm_campaign`, `gclid`, and the site's own `ref`) plus the
 * path the person landed on. The client keeps them in `localStorage` through
 * the sign-up and sends them exactly once; the server writes them onto the
 * account only while the account has none (first touch) and never again. No
 * cookie, no third-party tag, no identifier of any kind rides in here, and
 * every field is bounded because a query string is user-writable: nothing in
 * this object is trusted beyond "a short label to group a count by".
 */
export const acquisitionSchema = z
  .object({
    source: z.string().trim().max(100),
    medium: z.string().trim().max(100),
    campaign: z.string().trim().max(100),
    gclid: z.string().trim().max(200),
    ref: z.string().trim().max(100),
    landing: z.string().trim().max(200),
    /**
     * How long the sign-up took, seconds, from the modal opening to the
     * account being ready, measured by the client. Coarse by design (the
     * client rounds to 5 s); the server clamps rather than trusts it.
     */
    signupSeconds: z.number().int().min(0).max(3600),
    /**
     * The first touch came from the public Jam site (`jam.pqp.gg`): every link it hands over
     * says `site=jam`. Kept as `users.jam_site_origin_at`, the durable marker that keeps the
     * chat app's first-run surfaces off an account that came to jam. Only that one value.
     */
    site: z.literal("jam"),
  })
  .partial();

export type AcquisitionInput = z.infer<typeof acquisitionSchema>;

/**
 * The longest display name anywhere a person can type one: onboarding,
 * Settings, the API, and the two native clients. It was 32 in onboarding and
 * Android, 100 here, and nothing in Settings, so a name that one screen
 * refused another saved. Names that predate the limit (a Clerk full name can
 * be longer) still display in full; only writing a new one is bound by it.
 */
export const DISPLAY_NAME_MAX_LENGTH = 32;

export const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(DISPLAY_NAME_MAX_LENGTH).optional(),
  username: usernameSchema.optional(),
  avatarUrl: z
    .string()
    .max(500)
    .nullable()
    .optional()
    .refine(
      (value) =>
        value == null ||
        value === "" ||
        value.startsWith("http://") ||
        value.startsWith("https://") ||
        value.startsWith("/"),
      "Avatar must be an image URL",
    ),
  dmPrivacy: dmPrivacySchema.optional(),
  /**
   * Claim or change the public handle. Optional like everything else here, and
   * absent means "leave it alone" — the settings form sends every field on
   * save, and a handle that arrives unchanged must not spend the rename
   * cooldown. `claimHandle` on the server owns that rule.
   *
   * Validated by `handleSchema`, which normalises first: a body carrying
   * `@Rafa` is a valid claim for `rafa` rather than a 400 about our character
   * set.
   */
  handle: handleSchema.optional(),
  /**
   * First-touch acquisition, sent once by the client right after sign-up.
   * Write-only: it never comes back in any user payload, and the server
   * ignores it for an account that already has one. See `acquisitionSchema`.
   */
  acquisition: acquisitionSchema.optional(),
  /**
   * O recado. Three states, and all three are needed:
   *
   *   absent  leave it alone. The settings form only sends this key when the
   *           field was touched, so saving a new display name cannot wipe a
   *           status the person never looked at.
   *   a string  set it. Normalised and capped by `customStatusSchema`; a body
   *           that is only whitespace normalises to `""` and is stored as null,
   *           so "clear it" and "set it to nothing" are the same request.
   *   null    clear it.
   *
   * The absent/null distinction is why this is `.nullable().optional()` rather
   * than either one alone, and why the server cannot use COALESCE to write it.
   */
  customStatus: customStatusSchema.nullable().optional(),
});

/**
 * Deleting your own account (LGPD art. 18, VI).
 *
 * `confirm` carries the account's own handle, typed by hand. A bare `DELETE`
 * with an empty body is one mis-click, one stale tab replaying a request, or
 * one CSRF-shaped mistake away from destroying an account that cannot be
 * restored — and unlike every other destructive action in this product there is
 * no owner, moderator or backup on the other side to undo it. Requiring a
 * string only the account holder can read off their own profile makes the
 * request impossible to issue by accident.
 *
 * The expected value is `expectedDeleteConfirmation` below, so the client's
 * "does this match yet" check and the server's refusal can never drift.
 */
export const deleteAccountSchema = z.object({
  confirm: z.string().min(1).max(100),
});

export type DeleteAccountRequest = z.infer<typeof deleteAccountSchema>;

/**
 * What the user must type to confirm deletion: their full handle (`name#1234`),
 * or the literal phrase below for the vanishingly rare account that has no
 * handle yet. Compared case-insensitively after trimming — the requirement is
 * deliberate intent, not typing accuracy.
 */
export const DELETE_ACCOUNT_FALLBACK_PHRASE = "delete my account";

export function expectedDeleteConfirmation(
  tag: string | null | undefined,
): string {
  return tag ?? DELETE_ACCOUNT_FALLBACK_PHRASE;
}

export function deleteConfirmationMatches(
  typed: string,
  tag: string | null | undefined,
): boolean {
  return (
    typed.trim().toLowerCase() ===
    expectedDeleteConfirmation(tag).trim().toLowerCase()
  );
}

/**
 * User discovery — the only way to reach somebody you share no server with.
 *
 * Both shapes below answer with `publicUserSchema` and nothing wider. A search
 * result is the one place this product hands a user to a stranger, so the
 * narrow shape is not a nicety here, it is the feature's whole safety story.
 */

/** Below two characters a prefix search matches most of the directory. */
export const USER_SEARCH_MIN_LENGTH = 2;
export const USER_SEARCH_MAX_LENGTH = 32;

/**
 * Rows one search may return. Small on purpose: this endpoint is an enumeration
 * surface, and a page size is a cheaper brake than a rate limiter alone.
 */
export const USER_SEARCH_PAGE_SIZE = 20;

export const userSearchQuerySchema = z
  .string()
  .refine(minUtf16Length(USER_SEARCH_MIN_LENGTH), `Use at least ${USER_SEARCH_MIN_LENGTH} characters.`)
  .max(USER_SEARCH_MAX_LENGTH)
  .pipe(safeTextSchema);

export const userSearchResponseSchema = z.object({
  users: z.array(publicUserSchema),
});

export type UserSearchResponse = z.infer<typeof userSearchResponseSchema>;

/**
 * The `name#1234` handle, as typed into a lookup box.
 *
 * Parsed here beside `formatUserTag` rather than in a route, so the thing that
 * writes a tag and the thing that reads one back can never disagree about the
 * separator or about the width of the number.
 */
export const USER_TAG_PATTERN = /^([a-z0-9_]{2,32})#(\d{4})$/;

export const userTagSchema = z
  .string()
  .refine((value) => parseUserTag(value) !== null, "Use the form name#1234");

/**
 * Split a typed handle into the two columns it is stored as, or null when it is
 * not a handle at all.
 *
 * A leading `@` is dropped and case is folded because both are how people
 * actually type a handle back to you — and `username` is stored lowercase, so
 * an un-folded lookup silently finds nobody rather than failing loudly.
 */
export function parseUserTag(
  value: string,
): { username: string; discriminator: string } | null {
  const match = USER_TAG_PATTERN.exec(
    value.trim().replace(/^@/, "").toLowerCase(),
  );
  if (!match) {
    return null;
  }
  return { username: match[1]!, discriminator: match[2]! };
}

export const iceServerSchema = z.object({
  urls: z.union([z.string(), z.array(z.string())]),
  username: z.string().optional(),
  credential: z.string().optional(),
});

export type IceServerConfig = z.infer<typeof iceServerSchema>;

export const updateMemberRoleSchema = z.object({
  role: z.enum(["admin", "member"]).optional(),
  nickname: nicknameSchema.nullable().optional(),
}).refine(
  (value) => value.role !== undefined || value.nickname !== undefined,
  "Provide a role or a nickname",
);

export const addChannelMemberSchema = z.object({
  userId: z.string().guid(),
});

export const updateServerSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  ownerId: z.string().guid().optional(),
  /** Explicit `null` clears retention back to "keep forever" — absent means
   * "not changing this," the same distinction `imageUrl` already draws on
   * `updateChannelSchema`. */
  messageRetentionDays: z
    .number()
    .int()
    .positive()
    .max(MAX_MESSAGE_RETENTION_DAYS)
    .nullable()
    .optional(),
  /** Explicit `null` turns SSO domain joining off; absent means "not changing".
   * Deliberately a loose string here and validated with `ssoEmailDomainSchema`
   * in the route: the refusal reasons ("that is a public provider") are meant
   * for the owner to read, and the generic ZodError handler flattens every
   * schema failure to "Invalid request". */
  ssoEmailDomain: z.string().max(253).nullable().optional(),
});

export const removeMemberSchema = z.object({
  /** Also add the member to the server ban list so invites stop working. */
  ban: z.boolean().optional().default(false),
});

/**
 * Mentions are written as `@username` (the unique slug half of `name#1234`).
 * `@everyone` and `@here` are literal tokens, not usernames — those two names
 * are reserved on the username schema for exactly this reason. Role names use
 * the same character class, and a username always wins when both match.
 *
 * Kept in shared so the server's notification counting and the client's
 * highlighting can never disagree about what counts as a mention.
 */
export const MENTION_PATTERN = /@([A-Za-z0-9_]{2,32})/g;

export interface ParsedMentions {
  usernames: string[];
  everyone: boolean;
  here: boolean;
  /** Lowercased tokens that are not everyone/here. Intersected with role names. */
  roleNames: string[];
}

export function extractMentions(body: string): ParsedMentions {
  const usernames = new Set<string>();
  const roleNames = new Set<string>();
  let everyone = false;
  let here = false;
  for (const match of body.matchAll(MENTION_PATTERN)) {
    const name = match[1]?.toLowerCase();
    if (!name) {
      continue;
    }
    if (name === "everyone") {
      everyone = true;
      continue;
    }
    if (name === "here") {
      here = true;
      continue;
    }
    usernames.add(name);
    roleNames.add(name);
  }
  return {
    usernames: [...usernames],
    everyone,
    here,
    roleNames: [...roleNames],
  };
}

export function extractMentionUsernames(body: string): string[] {
  return extractMentions(body).usernames;
}

export const banMemberSchema = z.object({
  userId: z.string().guid(),
  reason: z.string().max(500).nullable().optional(),
});

/**
 * Optional body on `POST /api/channels/:id/read`. Empty means "read up to now"
 * (opening the channel). `lastReadAt` is how Mark unread rewinds the cursor
 * to just before a chosen message.
 *
 * `forwardOnly` makes an explicit `lastReadAt` move the cursor forward only:
 * the live read ack sends it, because the cursor may already sit past the
 * message it acks (an open's read to NOW() landed first). Mark unread leaves
 * it off, since a rewind is the point. An API that predates the field strips
 * it and applies the cursor as before.
 */
export const markChannelReadSchema = z.object({
  lastReadAt: z
    .string()
    .refine((value) => Number.isFinite(Date.parse(value)), "Invalid timestamp")
    .optional(),
  forwardOnly: z.boolean().optional(),
});

/**
 * `POST /api/channels/:id/read` answers with both cursors so the client can
 * draw a NEW divider at the previous one after opening has moved it forward.
 * Both fields default so an older API still parses as "no divider".
 */
export const markChannelReadResultSchema = z.object({
  ok: z.literal(true).optional(),
  previousLastReadAt: z.string().nullable().optional(),
  lastReadAt: z.string().optional(),
});

export type MarkChannelReadResult = z.infer<typeof markChannelReadResultSchema>;

export type User = z.infer<typeof userSchema>;
export type Server = z.infer<typeof serverSchema>;
export type Channel = z.infer<typeof channelSchema>;
export type Message = z.infer<typeof messageSchema>;
export type MessageReaction = z.infer<typeof messageReactionSchema>;
export type Invite = z.infer<typeof inviteSchema>;

export function formatUserTag(
  username: string | null | undefined,
  discriminator: string | null | undefined,
): string | null {
  if (!username || !discriminator) {
    return null;
  }
  return `${username}#${discriminator}`;
}
