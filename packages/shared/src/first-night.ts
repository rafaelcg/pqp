import { z } from "zod";

/**
 * The first-night test (`docs/FIRST_NIGHT_TEST.md`, runtime flag
 * `first_night_test`): a better first evening for somebody who signed up
 * alone, shown to half of them.
 */

/** `POST /api/onboarding/first-night`. The room's name comes from the client because it is copy, in the reader's language. */
export const startFirstNightSchema = z.object({
  roomName: z.string().trim().min(1).max(100),
  locale: z.enum(["pt-BR", "en", "es"]).optional(),
});
export type StartFirstNightRequest = z.infer<typeof startFirstNightSchema>;

/** The room made for this account. */
export interface FirstNightRoom {
  serverId: string;
  name: string;
  /** Its call. */
  voiceChannelId: string;
  /** One link, with no expiry and no use limit. */
  inviteCode: string;
}

/** A call with real people in it, right now, that this account may walk into. */
export interface FirstNightLiveCall {
  serverId: string;
  serverName: string;
  channelId: string;
  channelName: string;
  /** Different real people seated, the reader never counted. Always two or more. */
  people: number;
}

/**
 * `active: false` is the whole answer for the control half, for an account
 * that is not in the test and with the flag off: the client cannot tell them
 * apart, and does the same thing for all three (today's first run).
 */
export type FirstNightState =
  | { active: false }
  | { active: true; room: FirstNightRoom; liveCall: FirstNightLiveCall | null };
