import type {
  FirstNightRoom,
  FirstNightState,
  StartFirstNightRequest,
} from "@pqp/shared";
import { apiFetch, type ServerMember } from "@/lib/api";

/**
 * The first-night test (`docs/FIRST_NIGHT_TEST.md`): the client's half.
 *
 * The server decides who is in it and which half they are in, and only ever
 * says `active`. What the client adds is what the server cannot see: that the
 * visit carried an intent (a profile to add, a community to enter, a Discord to
 * import). Such a visit never asks, so it is never enrolled.
 */

export type ActiveFirstNight = Extract<FirstNightState, { active: true }>;

const PATH = "/api/onboarding/first-night";

/**
 * How long "Continuar" may wait for the room. Past it the person gets today's
 * next step. They stay counted in their half: leaving out the ones the network
 * failed would flatter the test.
 */
const START_WAIT_MS = 6_000;

function activeOnly(state: FirstNightState): ActiveFirstNight | null {
  return state.active === true ? state : null;
}

/** Enrol, and get the room when this account is in the test half. Never throws. */
export async function beginFirstNight(
  request: StartFirstNightRequest,
): Promise<ActiveFirstNight | null> {
  let timer = 0;
  const late = new Promise<null>((resolve) => {
    timer = window.setTimeout(() => resolve(null), START_WAIT_MS);
  });
  const asked = apiFetch<FirstNightState>(PATH, {
    method: "POST",
    body: JSON.stringify(request),
  }).then(activeOnly, () => null);
  try {
    return await Promise.race([asked, late]);
  } finally {
    window.clearTimeout(timer);
  }
}

/** Where it stands, changing nothing. Rejects when the network does. */
export async function readFirstNight(): Promise<ActiveFirstNight | null> {
  return activeOnly(await apiFetch<FirstNightState>(PATH));
}

// ------------------------------------------------------------------- intent

const INTENT_KEY = "pqp:arrived-with-intent";

/** This visit came for something. Kept for the tab, so a reload remembers it. */
export function noteArrivedWithIntent(storage: Pick<Storage, "setItem"> | null): void {
  try {
    storage?.setItem(INTENT_KEY, "1");
  } catch {
    // The state in the app still holds it until a reload.
  }
}

export function arrivedWithIntent(storage: Pick<Storage, "getItem"> | null): boolean {
  try {
    return storage?.getItem(INTENT_KEY) === "1";
  } catch {
    return false;
  }
}

// ---------------------------------------------------------- the first friend

/** The room whose first friend is still to come, on this browser. */
export interface AwaitedRoom {
  serverId: string;
  voiceChannelId: string;
  at: number;
}

const AWAITED_KEY = "pqp:first-night-room";
const AWAIT_FOR_MS = 7 * 24 * 60 * 60 * 1000;
const CLOSE_WATCH_MS = 2 * 60 * 60 * 1000;

const keyFor = (userId: string) => `${AWAITED_KEY}:${userId}`;

export function awaitFirstFriend(
  storage: Pick<Storage, "setItem"> | null,
  userId: string,
  room: Pick<FirstNightRoom, "serverId" | "voiceChannelId">,
  now: number = Date.now(),
): void {
  try {
    storage?.setItem(
      keyFor(userId),
      JSON.stringify({
        serverId: room.serverId,
        voiceChannelId: room.voiceChannelId,
        at: now,
      } satisfies AwaitedRoom),
    );
  } catch {
    // Nobody is told on this browser; the call and the member list still say it.
  }
}

export function awaitedRoom(
  storage: Pick<Storage, "getItem"> | null,
  userId: string,
  now: number = Date.now(),
): AwaitedRoom | null {
  try {
    const raw: unknown = JSON.parse(storage?.getItem(keyFor(userId)) ?? "null");
    if (typeof raw !== "object" || raw === null) {
      return null;
    }
    const { serverId, voiceChannelId, at } = raw as Partial<AwaitedRoom>;
    return typeof serverId === "string" &&
      typeof voiceChannelId === "string" &&
      typeof at === "number" &&
      now - at < AWAIT_FOR_MS
      ? { serverId, voiceChannelId, at }
      : null;
  } catch {
    return null;
  }
}

export function stopAwaiting(
  storage: Pick<Storage, "removeItem"> | null,
  userId: string,
): void {
  try {
    storage?.removeItem(keyFor(userId));
  } catch {
    // It would be said again on the next load, once more at most a week.
  }
}

/** Close watch while the link is fresh, then hardly at all. */
export function friendCheckEvery(age: number): number {
  return age < CLOSE_WATCH_MS ? 20_000 : 5 * 60_000;
}

/** Somebody real who is not the owner, or null while they are still alone. */
export function firstFriend(
  members: readonly ServerMember[],
  selfId: string,
): ServerMember | null {
  return members.find((member) => member.id !== selfId && !member.isCharacter) ?? null;
}
