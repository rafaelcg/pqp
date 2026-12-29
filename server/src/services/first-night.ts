import { createHash } from "node:crypto";
import {
  Permission,
  hasPermission,
  type FirstNightLiveCall,
  type FirstNightRoom,
  type FirstNightState,
  type StartFirstNightRequest,
} from "@pqp/shared";
import { getPool } from "../db.js";
import { isEnabled } from "../lib/flags.js";
import { logEvent } from "../lib/log.js";
import { logAudit } from "./audit.js";
import { findCommunityIdBySlug } from "./communities.js";
import { defaultCommunitySlug } from "./default-community.js";
import { createInvite } from "./invites.js";
import { loadMemberPermissionContext, permissionsForChannelsOf } from "./permissions.js";
import { createServer } from "./servers.js";
import { readLiveSeats } from "./user-stats.js";

/**
 * The first-night test: half of the people who sign up ALONE get a room that
 * already exists, one link to send, and a way into a call that has people in
 * it. The other half gets today's first run. `docs/FIRST_NIGHT_TEST.md`.
 *
 * WHO IS IN IT. Decided here, not by the client: a human account under a day
 * old, that has not finished the first run, owns nothing, and is in no server
 * except the one the default placement put it in. An invited person fails the
 * last rule because their invite is a membership with another `join_source`.
 * The client adds the one thing only it knows, whether the visit carried an
 * intent (a profile, a community, a Discord import), by not asking at all.
 *
 * WHEN. At the end of the profile step, which is where the halves first
 * differ, and for both halves alike. Somebody who left before that saw the
 * same thing either way and would only blur the comparison.
 *
 * ABUSE. The room is made at most once per account, for ever, whatever is
 * asked and however often (`room_created_at`). It makes one fewer thing
 * possible than `POST /api/servers`, which any account may already call.
 */

const SPLIT_SALT = "first-night-2026-12";
const NEW_ACCOUNT_HOURS = 24;
const MIN_PEOPLE = 2;

export type FirstNightArm = "test" | "control";

/** Half and half, stable for an account, independent of when it signed up. */
export function firstNightArm(userId: string): FirstNightArm {
  const digest = createHash("sha256").update(`${SPLIT_SALT}:${userId}`).digest();
  return (digest[0]! & 1) === 0 ? "test" : "control";
}

interface EnrolmentRow {
  arm: FirstNightArm;
  room_id: string | null;
  room_created_at: Date | null;
}

async function readEnrolment(userId: string): Promise<EnrolmentRow | null> {
  // An account that finished the first run is past the only screen this is
  // for, so an old tab asking again gets the plain answer.
  const result = await getPool().query<EnrolmentRow>(
    `SELECT f.arm, f.room_id, f.room_created_at
       FROM first_night_test f
       LEFT JOIN user_preferences p ON p.user_id = f.user_id
      WHERE f.user_id = $1
        AND NOT COALESCE(p.settings ? 'onboardedAt', FALSE)`,
    [userId],
  );
  return result.rows[0] ?? null;
}

/** Enrol if eligible. One statement, so two tabs cannot disagree. */
async function enrol(userId: string): Promise<void> {
  const arm = firstNightArm(userId);
  const result = await getPool().query(
    `INSERT INTO first_night_test (user_id, arm)
     SELECT u.id, $2
       FROM users u
       LEFT JOIN user_preferences p ON p.user_id = u.id
      WHERE u.id = $1
        AND NOT u.is_bot AND NOT u.is_webhook AND NOT u.is_character
        AND u.created_at > now() - make_interval(hours => ${NEW_ACCOUNT_HOURS})
        AND NOT COALESCE(p.settings ? 'onboardedAt', FALSE)
        AND NOT EXISTS (SELECT 1 FROM servers s WHERE s.owner_id = u.id)
        AND NOT EXISTS (
          SELECT 1 FROM server_members m
           WHERE m.user_id = u.id
             AND m.join_source IS DISTINCT FROM 'default_placement'
        )
     ON CONFLICT (user_id) DO NOTHING`,
    [userId, arm],
  );
  if ((result.rowCount ?? 0) > 0) {
    logEvent("firstNight.enrolled", { arm });
  }
}

/** The one room of a test account, made the first time and only then. */
async function ensureRoom(
  userId: string,
  row: EnrolmentRow,
  input: StartFirstNightRequest,
): Promise<string | null> {
  if (row.room_created_at) {
    return row.room_id;
  }
  // The key makes two requests at once, or a retry after a lost answer, the
  // same room; the stamp below makes it so for ever.
  const { server } = await createServer(input.roomName, userId, `first-night:${userId}`, {
    locale: input.locale,
  });
  await getPool().query(
    `UPDATE first_night_test SET room_id = $2, room_created_at = now()
      WHERE user_id = $1 AND room_created_at IS NULL`,
    [userId, server.id],
  );
  return server.id;
}

/**
 * The room as it stands now (its owner may have renamed it), with its call and
 * its link. The link has no expiry: a friend who opens it on day eight is the
 * friend this is for.
 */
async function readRoom(userId: string, serverId: string): Promise<FirstNightRoom | null> {
  const found = await getPool().query<{
    name: string;
    voice_channel_id: string | null;
    code: string | null;
  }>(
    `SELECT s.name,
            (SELECT c.id FROM channels c
              WHERE c.server_id = s.id AND c.type = 'voice'
              ORDER BY c.position LIMIT 1) AS voice_channel_id,
            (SELECT i.code FROM server_invites i
              WHERE i.server_id = s.id AND i.created_by = $2
                AND i.expires_at IS NULL AND i.max_uses IS NULL
              ORDER BY i.created_at LIMIT 1) AS code
       FROM servers s
      WHERE s.id = $1 AND s.owner_id = $2`,
    [serverId, userId],
  );
  const room = found.rows[0];
  if (!room?.voice_channel_id) {
    return null;
  }
  let code = room.code;
  if (!code) {
    const invite = await createInvite(serverId, userId, {
      channelId: room.voice_channel_id,
    });
    await logAudit({
      serverId,
      actorId: userId,
      action: "invite.create",
      targetType: "invite",
      targetId: invite.id,
      changes: [{ key: "code", old: null, new: invite.code }],
    });
    code = invite.code;
  }
  return { serverId, name: room.name, voiceChannelId: room.voice_channel_id, inviteCode: code };
}

/**
 * The fullest call of the default community that anybody may walk into, or
 * null. Never invented: nobody there is null, one person alone is null.
 *
 * Only for a member of that community, which the default placement already
 * made them, so this shows nothing they could not see in its channel list.
 * "Anybody may walk into" is asked of @everyone with no other role, on top of
 * what the reader may do: a room some cargo opens is not one to send a
 * stranger to.
 */
export async function liveCallFor(userId: string): Promise<FirstNightLiveCall | null> {
  const slug = defaultCommunitySlug();
  const serverId = slug ? await findCommunityIdBySlug(slug) : null;
  if (!serverId) {
    return null;
  }
  const member = await loadMemberPermissionContext(serverId, userId);
  if (!member) {
    return null;
  }
  const { seats } = await readLiveSeats();
  const others = seats.filter((seat) => seat.userId !== userId);
  if (others.length < MIN_PEOPLE) {
    return null;
  }
  const rooms = await getPool().query<{
    id: string;
    name: string;
    type: string;
    parent_id: string | null;
    server_name: string;
    people: number;
  }>(
    `SELECT c.id, c.name, c.type, c.parent_id, s.name AS server_name,
            count(DISTINCT u.id)::int AS people
       FROM unnest($2::uuid[], $3::uuid[]) AS v(user_id, channel_id)
       JOIN channels c ON c.id = v.channel_id AND c.server_id = $1 AND c.type = 'voice'
       JOIN servers s ON s.id = c.server_id
       JOIN users u ON u.id = v.user_id
      WHERE NOT u.is_webhook AND NOT u.is_character AND NOT u.is_bot
      GROUP BY c.id, s.name
     HAVING count(DISTINCT u.id) >= ${MIN_PEOPLE}
      ORDER BY people DESC, c.position`,
    [serverId, others.map((seat) => seat.userId), others.map((seat) => seat.voiceChannelId)],
  );
  if (rooms.rows.length === 0) {
    return null;
  }
  const [everyone, mine] = await Promise.all([
    permissionsForChannelsOf({ ...member, userId: "", isOwner: false, heldRoles: [] }, rooms.rows),
    permissionsForChannelsOf(member, rooms.rows),
  ]);
  const enterable = (bits: bigint | undefined) =>
    bits !== undefined &&
    hasPermission(bits, Permission.VIEW_CHANNEL) &&
    hasPermission(bits, Permission.CONNECT);
  const open = rooms.rows.find(
    (room) => enterable(everyone.get(room.id)) && enterable(mine.get(room.id)),
  );
  return open
    ? {
        serverId,
        serverName: open.server_name,
        channelId: open.id,
        channelName: open.name,
        people: open.people,
      }
    : null;
}

async function stateOf(userId: string, roomId: string | null): Promise<FirstNightState> {
  const room = roomId ? await readRoom(userId, roomId) : null;
  if (!room) {
    // They deleted it. Today's first run, which can make another.
    return { active: false };
  }
  // The live call is an extra: failing to read it must not cost the room.
  const liveCall = await liveCallFor(userId).catch(() => null);
  return { active: true, room, liveCall };
}

/** Where this account stands. Enrols nobody and makes nothing. */
export async function firstNightState(userId: string): Promise<FirstNightState> {
  if (!isEnabled("first_night_test")) {
    return { active: false };
  }
  const row = await readEnrolment(userId);
  return row?.arm === "test" ? stateOf(userId, row.room_id) : { active: false };
}

/** The end of the profile step: enrol, and make the test half's room. */
export async function startFirstNight(
  userId: string,
  input: StartFirstNightRequest,
): Promise<FirstNightState> {
  if (!isEnabled("first_night_test")) {
    return { active: false };
  }
  await enrol(userId);
  const row = await readEnrolment(userId);
  if (row?.arm !== "test") {
    return { active: false };
  }
  return stateOf(userId, await ensureRoom(userId, row, input));
}
