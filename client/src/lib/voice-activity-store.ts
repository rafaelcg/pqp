import { useCallback, useSyncExternalStore } from "react";

/**
 * WHO IS TALKING, KEPT OUT OF THE VOICE STATE.
 *
 * Both values here change several times a second while people talk. They used
 * to travel in `VoiceState`, which `App` holds in its own state, so every
 * syllable redrew every server, channel, message and member on screen. Here a
 * component subscribes to one person and nobody else redraws.
 *
 * They are deliberately NOT on `VoiceState`, so reading them there is a type
 * error rather than a ring that never lights. The controller's `getState()`
 * still answers both, for code outside React.
 *
 * One store for the page, like the call itself: `use-voice.ts` is the only
 * writer.
 */
export interface VoiceActivity {
  /** Peer ids talking right now, ourselves included, sorted. */
  speakingPeerIds: string[];
  /** Whether sound is leaving this machine (mute, push-to-talk and the gate). */
  isTransmitting: boolean;
}

const NOBODY: ReadonlySet<string> = new Set();

let speaking: ReadonlySet<string> = NOBODY;
let transmitting = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Publish what is true now. Says nothing to anybody when nothing changed. */
export function publishVoiceActivity(next: VoiceActivity): void {
  const samePeople =
    next.speakingPeerIds.length === speaking.size &&
    next.speakingPeerIds.every((peerId) => speaking.has(peerId));
  if (samePeople && next.isTransmitting === transmitting) {
    return;
  }
  if (!samePeople) {
    speaking =
      next.speakingPeerIds.length > 0 ? new Set(next.speakingPeerIds) : NOBODY;
  }
  transmitting = next.isTransmitting;
  for (const listener of [...listeners]) {
    listener();
  }
}

/** What was last published, for code that is not a component. */
export function readVoiceActivity(): VoiceActivity {
  return { speakingPeerIds: [...speaking], isTransmitting: transmitting };
}

/** Is this one person talking? Null is somebody whose ring must stay dark. */
export function usePeerSpeaking(peerId: string | null | undefined): boolean {
  const read = useCallback(
    () => (peerId ? speaking.has(peerId) : false),
    [peerId],
  );
  return useSyncExternalStore(subscribe, read, read);
}

const readSpeaking = () => speaking;
const readNobody = () => NOBODY;

/**
 * Everybody talking. This redraws the caller on every change, so ask for it
 * only where the ORDER depends on it (who gets the last place), and pass
 * `enabled: false` while everybody fits.
 */
export function useSpeakingPeers(enabled = true): ReadonlySet<string> {
  const read = enabled ? readSpeaking : readNobody;
  return useSyncExternalStore(subscribe, read, read);
}

const readCount = () => speaking.size;

export function useSpeakingPeerCount(): number {
  return useSyncExternalStore(subscribe, readCount, readCount);
}

const readTransmitting = () => transmitting;
const readFalse = () => false;

export function useVoiceTransmitting(enabled = true): boolean {
  const read = enabled ? readTransmitting : readFalse;
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * A person as the call draws them. `speakingPeerId` says whose voice lights
 * them (null: nobody's, they are muted); `speaking` is filled in by the two
 * hooks below, in the component that draws the ring. A caller that already
 * knows the answer (a preview, a test) sets `speaking` and leaves the id out.
 */
export interface SpeakingRef {
  speaking?: boolean;
  speakingPeerId?: string | null;
}

/** The person with `speaking` current. Redraws only when THEIR answer changes. */
export function useLiveSpeaking<T extends SpeakingRef>(person: T): T {
  const speakingNow = usePeerSpeaking(person.speakingPeerId);
  return person.speakingPeerId === undefined
    ? person
    : { ...person, speaking: speakingNow };
}

/** The list with `speaking` current, for a room too big to draw everybody. */
export function useLiveSpeakers<T extends SpeakingRef>(
  people: T[],
  enabled: boolean,
): T[] {
  const speakingNow = useSpeakingPeers(enabled);
  return enabled
    ? people.map((person) =>
        person.speakingPeerId === undefined
          ? person
          : {
              ...person,
              speaking:
                person.speakingPeerId !== null &&
                speakingNow.has(person.speakingPeerId),
            },
      )
    : people;
}
