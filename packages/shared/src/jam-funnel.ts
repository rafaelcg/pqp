import { z } from "zod";

/**
 * The Jam funnel event log (`docs/JAM_BETA.md`, "Where people stop"; runtime
 * flag `jam_funnel_events`, global, default off).
 *
 * One row per step of the closed beta, so the operator can see WHERE people
 * stop between "an owner was told" and "a second person recorded a part". Counts
 * only: no free text, no message or song content, no IP, no user agent. A row is
 * a name from a fixed list and a handful of enumerated props.
 *
 * TWO WRITERS. The client posts its own steps in one batched, authenticated
 * `POST /api/jam/funnel` (`JAM_FUNNEL_CLIENT_EVENTS`). The server writes the
 * four steps only it can honestly witness (`JAM_FUNNEL_SERVER_EVENTS`), and the
 * endpoint refuses to take those from a client, so a browser cannot invent a
 * `part_sent`.
 */

export const JAM_FUNNEL_CLIENT_EVENTS = [
  "teaser_card_shown",
  "teaser_card_clicked",
  "teaser_card_dismissed",
  "owner_notice_shown",
  "owner_notice_clicked",
  "empty_state_shown",
  "empty_state_start_clicked",
  "studio_opened",
  "mic_prompt_shown",
  "mic_granted",
  "mic_denied",
  "record_started",
  "take_discarded",
  "invite_shown",
  "invite_sent",
  "song_opened_by_other",
  // The starter went back to add to THEIR OWN single-part song instead of starting another one
  // (the studio opens over a song they began, with only their own part on it; `surface` says by which door).
  "second_part_started_own_song",
  // The start sheet's "Quer continuar a '...'?" line was pressed.
  "continue_prompt_clicked",
  // The studio's own controls, so the cost of the old ones is measured by what people do with the new
  // ones: dragging or tapping to seek in a song, the studio, the review or the public page (`scrubbed`),
  // muting or soloing one part in their own ear (`track_muted`), and picking "audio and video" before
  // recording (`video_chosen`). Once per person per day each, with no `surface`, so a person who does it
  // in three places is one row: these count people, not gestures.
  "scrubbed",
  "track_muted",
  "video_chosen",
  // The start sheet of a CHANNEL song drew "Aparecer no jam.pqp.gg" (`initial`: where the switch started,
  // so the default's effect is read off one row), the person pressed Start with it on, and the song then
  // went to the public site through the ordinary publish (`published_from_channel`, once per publish).
  "public_switch_shown",
  "public_switch_on",
  "published_from_channel",
] as const;

export const JAM_FUNNEL_SERVER_EVENTS = [
  "beta_signup",
  "owner_notice_sent",
  "channel_created",
  "part_sent",
] as const;

export const JAM_FUNNEL_EVENTS = [...JAM_FUNNEL_CLIENT_EVENTS, ...JAM_FUNNEL_SERVER_EVENTS] as const;

export type JamFunnelClientEvent = (typeof JAM_FUNNEL_CLIENT_EVENTS)[number];
export type JamFunnelServerEvent = (typeof JAM_FUNNEL_SERVER_EVENTS)[number];
export type JamFunnelEvent = (typeof JAM_FUNNEL_EVENTS)[number];

/**
 * The `*_shown` events: at most one per person, name and surface, per UTC day.
 * Painting a card on every render is not a funnel step, and the server keeps the
 * promise itself (a unique key), not the client.
 */
export const JAM_FUNNEL_ONCE_PER_DAY: readonly JamFunnelEvent[] = [
  "teaser_card_shown",
  "owner_notice_shown",
  "empty_state_shown",
  "mic_prompt_shown",
  "invite_shown",
  // Also once per SONG: the event names the song it is about (`songId`, below) only to build the key.
  "song_opened_by_other",
  // Usage of the studio's controls: a person, not a gesture, per day (no `surface`, see the list above).
  "scrubbed",
  "track_muted",
  "video_chosen",
  // A sheet that opens on every start is one impression a day, like the other `*_shown` steps.
  "public_switch_shown",
];

/** Where a step happened, for the events that can happen in more than one place. */
export const JAM_FUNNEL_SURFACES = [
  "teaser_card",
  "approval_notice",
  "beta_card",
  "empty_wall",
  "studio",
  "chat_invite",
  "public_invite",
  // The doors back into a song one started: the "done" screen after a part, the song's own dock,
  // the card on the wall, and the "continue" line in the start sheet.
  "done_screen",
  "song_view",
  "wall_card",
  "start_sheet",
] as const;
export type JamFunnelSurface = (typeof JAM_FUNNEL_SURFACES)[number];

/**
 * The only keys a row's `props` may hold, each with a closed set of values. A key
 * outside this list, or a value outside its set, makes the whole event invalid
 * (and is never stored), which is how "no free text" is kept: there is no field a
 * string of the person's could travel in.
 */
export const jamFunnelPropsSchema = z
  .object({
    surface: z.enum(JAM_FUNNEL_SURFACES).optional(),
    /** What a button does: open the Jam, or create it. */
    action: z.enum(["open", "create"]).optional(),
    instrument: z.enum(["guitar", "bass", "drums", "vocals", "keys", "other"]).optional(),
    /** `part_sent`: the song's first part, or a later one. */
    part: z.enum(["first", "later"]).optional(),
    /** `part_sent`: the part is the song starter's own, or somebody else's. */
    by: z.enum(["starter", "other"]).optional(),
    /** `public_switch_shown`: where the start sheet's "Aparecer no jam.pqp.gg" switch started. */
    initial: z.enum(["on", "off"]).optional(),
  })
  .strict();
export type JamFunnelProps = z.infer<typeof jamFunnelPropsSchema>;

export const JAM_FUNNEL_BATCH_MAX = 20;

export const jamFunnelClientEventSchema = z.object({
  name: z.enum(JAM_FUNNEL_CLIENT_EVENTS),
  /** The server the step happened in, when there is one. Ignored unless the sender is a member. */
  serverId: z.string().guid().nullable().optional(),
  props: jamFunnelPropsSchema.optional(),
  /**
   * The song a step is about, for the once-a-day rule per song (`song_opened_by_other`). It is
   * never stored: the server hashes it into the `dedupe` key and keeps neither the id nor
   * anything that can be read back to a song.
   */
  songId: z.string().guid().optional(),
});
export type JamFunnelClientEventInput = z.infer<typeof jamFunnelClientEventSchema>;

/** `POST /api/jam/funnel`: a batch. Answered 204, whatever the flag says. */
export const jamFunnelBatchSchema = z.object({
  events: z.array(jamFunnelClientEventSchema).min(1).max(JAM_FUNNEL_BATCH_MAX),
});
export type JamFunnelBatch = z.infer<typeof jamFunnelBatchSchema>;

// ------------------------------------------------------------ operator read

/** `GET /api/admin/jam-funnel?days=N`. Counts and server names only. */
export interface OperatorJamFunnel {
  /** The runtime flag `jam_funnel_events`: off means nothing new is being written. */
  enabled: boolean;
  days: number;
  /** Per event: how many times, and by how many distinct people, in the window. */
  events: { name: JamFunnelEvent; total: number; people: number }[];
  /** Per event per UTC day (`YYYY-MM-DD`), oldest first. */
  daily: { day: string; name: JamFunnelEvent; total: number; people: number }[];
  /** One row per server where a beta request was made. */
  servers: {
    serverId: string;
    serverName: string;
    /** The owner was told (`jam_beta_signups.notified_at`, the earliest of the requests). */
    notifiedAt: string | null;
    /** The first Jam channel of the server. */
    channelCreatedAt: string | null;
    /** The first part anybody sent on any song of that channel. */
    firstPartAt: string | null;
    /** The first part by somebody other than the author of the first part. */
    secondPersonPartAt: string | null;
  }[];
  /** The headline: songs, anywhere, with parts from two or more different people. */
  songsWithTwoPeople: number;
  /** For context: songs with at least one part. */
  songsWithParts: number;
}
