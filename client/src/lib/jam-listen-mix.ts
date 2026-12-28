/**
 * The listener's own mix: which parts of a song a person has muted or soloed in
 * their own ear. One model for every surface that has the controls (the open
 * song, the studio's pre-record and review, the public page on the site), so the
 * rule is the same wherever the button is.
 *
 * WHAT IT IS NOT. It is never sent anywhere and never changes the song: the
 * engine's stems carry it, nothing on the server or in the recording does. It is
 * forgotten when the person leaves the song (each surface starts from
 * `NO_LANES`), and it is the only thing "mute" and "solo" mean in this app.
 *
 * THE RULE: while anything is soloed, only the soloed lanes are heard, and SOLO WINS
 * OVER THAT LANE'S OWN MUTE ("Ouvir só" on a lane that is muted is asking to hear it).
 * With nothing soloed a lane is heard unless it is muted. The mute is not forgotten:
 * it comes back when the solo ends. The engine's own rule (`effectiveGains` in
 * `lib/jam/timeline.ts`) lets a mute beat a solo, so what is written to it is
 * `enginePatch`, which hands it `muted: false` for a soloed lane. `isHeard` repeats
 * the rule so the screens can dim what will not play without asking the engine.
 */

export interface ListenLane {
  muted: boolean;
  solo: boolean;
}

export const IDLE_LANE: ListenLane = Object.freeze({ muted: false, solo: false });

/** Nothing muted, nothing soloed: where every song opens. */
export const NO_LANES: Readonly<Record<string, ListenLane>> = Object.freeze({});

type Lanes = Readonly<Record<string, Partial<ListenLane> | undefined>>;

export function laneOf(lanes: Lanes, id: string): ListenLane {
  const lane = lanes[id];
  return lane ? { muted: lane.muted === true, solo: lane.solo === true } : IDLE_LANE;
}

/** Somebody is soloed: the others sit back. */
export function anySolo(ids: readonly string[], lanes: Lanes): boolean {
  return ids.some((id) => laneOf(lanes, id).solo);
}

/** Whether this lane is heard: soloed, or (with no solo anywhere) not muted. */
export function isHeard(id: string, ids: readonly string[], lanes: Lanes): boolean {
  const lane = laneOf(lanes, id);
  return lane.solo || (!lane.muted && !anySolo(ids, lanes));
}

/**
 * What to write onto the engine's stem for this lane. A soloed lane is never muted there (solo wins);
 * the lane's own mute stays in the model and goes back to the engine when the solo ends.
 */
export function enginePatch(lanes: Lanes, id: string): { muted: boolean; solo: boolean } {
  const lane = laneOf(lanes, id);
  return { muted: lane.muted && !lane.solo, solo: lane.solo };
}

/** Muted by the person, or pushed back by somebody else's solo: drawn dimmer. */
export function isDimmed(id: string, ids: readonly string[], lanes: Lanes): boolean {
  return !isHeard(id, ids, lanes);
}

/** The lanes with `id` muted or unmuted. */
export function withMute(lanes: Lanes, id: string, muted: boolean): Readonly<Record<string, ListenLane>> {
  return normalise({ ...lanes, [id]: { ...laneOf(lanes, id), muted } });
}

/** The lanes with `id` soloed or not (any number may be soloed). */
export function withSolo(lanes: Lanes, id: string, solo: boolean): Readonly<Record<string, ListenLane>> {
  return normalise({ ...lanes, [id]: { ...laneOf(lanes, id), solo } });
}

export function toggleMute(lanes: Lanes, id: string): Readonly<Record<string, ListenLane>> {
  return withMute(lanes, id, !laneOf(lanes, id).muted);
}

export function toggleSolo(lanes: Lanes, id: string): Readonly<Record<string, ListenLane>> {
  return withSolo(lanes, id, !laneOf(lanes, id).solo);
}

/**
 * "Only this": the lane alone is soloed. When it already is the only one
 * soloed, pressing it again clears every solo (the band comes back). Mutes stay
 * as they are: a person who muted the drums does not get them back by looking
 * at the guitar.
 */
export function onlyThis(lanes: Lanes, ids: readonly string[], id: string): Readonly<Record<string, ListenLane>> {
  const alone = laneOf(lanes, id).solo && ids.every((other) => other === id || !laneOf(lanes, other).solo);
  const next: Record<string, ListenLane> = {};
  for (const other of ids) {
    next[other] = { ...laneOf(lanes, other), solo: other === id ? !alone : false };
  }
  return normalise({ ...lanes, ...next });
}

/** How many lanes the person has silenced or soloed: the "something is changed" signal. */
export function changedCount(ids: readonly string[], lanes: Lanes): number {
  return ids.filter((id) => {
    const lane = laneOf(lanes, id);
    return lane.muted || lane.solo;
  }).length;
}

/** Drops lanes that are back to idle, so two equal mixes are equal objects in shape. */
function normalise(lanes: Lanes): Readonly<Record<string, ListenLane>> {
  const out: Record<string, ListenLane> = {};
  for (const id of Object.keys(lanes)) {
    const lane = laneOf(lanes, id);
    if (lane.muted || lane.solo) {
      out[id] = lane;
    }
  }
  return out;
}
