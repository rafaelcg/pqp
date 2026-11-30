import type { PublicJamTrack } from "@pqp/shared";
import { songBytes, type SongBytes, type StemBytes } from "@/lib/jam/fetch-progress";
import { holdForScrub } from "@/lib/jam-seek";

/**
 * Playing a public song.
 *
 * ONE ENGINE, NOT A SECOND. This is a thin store over the same engine the
 * app's Jam plays through (`lib/jam-session.ts`: `getJamEngine`,
 * `syncJamStems`, `unlockJamAudio`), so the placement rule is the one the app
 * ships: every stem is laid on the song's ONE timeline by `offsetMs` and
 * `trimStartMs` / `trimEndMs`, and a video's file time is the song's time
 * minus its take's `offsetMs` (`JamPlayer.attachVideo`). Nothing here
 * re-implements placement or sync; this file only decides WHEN things are
 * loaded and keeps the numbers the page draws.
 *
 * NOTHING IS FETCHED BEFORE A PLAY. The engine module itself is warmed when a
 * song page opens (`warmJamEngine`: JavaScript only, so the first press can
 * unlock the audio inside the gesture), but the audio of the stems is
 * downloaded and decoded on the first press, never on the page view, and the
 * home never imports this at all.
 *
 * The page reads two things: `state` (rarely changes; React re-renders on it)
 * and `position()` (every animation frame; read by the pieces that draw a
 * moving thing, never through React state).
 */

type SessionModule = typeof import("@/lib/jam-session");

let sessionPromise: Promise<SessionModule> | null = null;
let sessionModule: SessionModule | null = null;

/** Start loading the engine's code. No audio is touched. */
export function warmJamEngine(): Promise<SessionModule> {
  if (!sessionPromise) {
    sessionPromise = import("@/lib/jam-session").then((module) => {
      sessionModule = module;
      return module;
    });
    sessionPromise.catch(() => {
      sessionPromise = null;
    });
  }
  return sessionPromise;
}

export type PlayerPhase = "idle" | "loading" | "ready" | "error";

export interface PlayerState {
  phase: PlayerPhase;
  playing: boolean;
  /** The song's length: the payload's until the stems are decoded, then the engine's. */
  durationMs: number;
  /** The track heard alone (spotlight), or null for the whole band. */
  solo: string | null;
  /**
   * Tracks the listener has silenced in their own ear (never sent anywhere, forgotten with the page). With a
   * solo, a muted track stays silent and does not count as the solo (the engine's rule, `lib/jam-listen-mix.ts`).
   */
  muted: readonly string[];
  /** The stems of the tracks are decoded and the videos can follow the clock. */
  stemsReady: boolean;
  /**
   * What has been downloaded of the stems while they load, from the responses'
   * `Content-Length`; null outside a load (and before the first byte). `total`
   * is 0 when no stem has said its size, and `exact` is false while a stem's
   * size is a guess.
   */
  bytes: SongBytes | null;
}

type Engine = Awaited<ReturnType<SessionModule["getJamEngine"]>>;

export interface PublicPlayer {
  getState(): PlayerState;
  subscribe(listener: () => void): () => void;
  /** Song time being heard, ms. Cheap; read it in an animation frame. */
  position(): number;
  /**
   * Call `listener` once per animation frame while the song plays (a few times a
   * second under reduced motion). ONE loop serves every listener, so nine tiles
   * and the lanes cost one `requestAnimationFrame`, not ten.
   */
  onFrame(listener: () => void): () => void;
  /**
   * Play or pause. Call it from the click or key press itself: the engine's
   * audio is unlocked in that very task.
   */
  toggle(): void;
  seek(ms: number): void;
  /** Hear one track alone, or the band again. */
  setSolo(trackId: string | null): void;
  /** Silence one track in the listener's ear, or hear it again. */
  toggleMute(trackId: string): void;
  /**
   * Hold the sound while somebody drags a seek: playing pauses, and the returned function lets it go, playing
   * on from where the drag ended. A no-op before the stems are ready.
   */
  hold(): () => void;
  /** Keep a muted video on a track's clock. Only works once the stems are ready. */
  attachVideo(trackId: string, element: HTMLVideoElement): () => void;
  /** Let go: pause and drop the stems. */
  dispose(): void;
}

export interface PlayerOptions {
  tracks: readonly PublicJamTrack[];
  durationMs: number;
  /** Called once, on the first successful play. */
  onFirstPlay?: () => void;
  /** The URLs may have aged out: give fresh tracks, or null to keep these. */
  refreshTracks?: () => Promise<readonly PublicJamTrack[] | null>;
}

/** This page only LISTENS: a stem may come from the Opus copy (falling back to the FLAC per stem). */
const LISTEN = { listen: true } as const;

export function createPublicPlayer(options: PlayerOptions): PublicPlayer {
  let tracks = options.tracks;
  let state: PlayerState = {
    phase: "idle",
    playing: false,
    durationMs: options.durationMs,
    solo: null,
    muted: [],
    stemsReady: false,
    bytes: null,
  };
  const listeners = new Set<() => void>();
  let engine: Engine | null = null;
  let unsubscribeClock: (() => void) | null = null;
  let firstPlayed = false;
  let disposed = false;
  let starting = false;
  let parked = 0;

  const frameListeners = new Set<() => void>();
  let frameRaf = 0;
  let frameTimer: ReturnType<typeof setInterval> | null = null;
  const runFrames = () => {
    for (const listener of frameListeners) listener();
  };
  const stopFrames = () => {
    if (frameRaf) cancelAnimationFrame(frameRaf);
    frameRaf = 0;
    if (frameTimer) clearInterval(frameTimer);
    frameTimer = null;
  };
  /** Keep the loop running exactly while something listens and the song plays. */
  const syncFrames = () => {
    const wanted = state.playing && frameListeners.size > 0 && !disposed;
    if (!wanted) {
      stopFrames();
      return;
    }
    if (frameRaf || frameTimer) return;
    let reduced = false;
    try {
      reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    } catch {
      reduced = false;
    }
    if (reduced) {
      frameTimer = setInterval(runFrames, 250);
      return;
    }
    const loop = () => {
      runFrames();
      frameRaf = requestAnimationFrame(loop);
    };
    frameRaf = requestAnimationFrame(loop);
  };

  const emit = () => {
    for (const listener of listeners) listener();
    syncFrames();
  };
  const set = (patch: Partial<PlayerState>) => {
    state = { ...state, ...patch };
    emit();
  };

  function follow(next: Engine) {
    unsubscribeClock?.();
    unsubscribeClock = next.player.subscribe((tick) => {
      const playing = tick.state === "playing";
      if (playing !== state.playing || (tick.durationMs > 0 && tick.durationMs !== state.durationMs)) {
        set({ playing, durationMs: tick.durationMs > 0 ? tick.durationMs : state.durationMs });
      }
    });
  }

  /** The listener's mix onto every stem: one place, so a solo, a mute and a late load all agree. */
  function applyMix() {
    if (!engine || !state.stemsReady) return;
    for (const track of tracks) {
      const solo = state.solo === track.id;
      // solo wins over that lane's own mute while it is on; the mute comes back when it ends (lib/jam-listen-mix.ts)
      engine.player.updateStem(track.id, { solo, muted: state.muted.includes(track.id) && !solo });
    }
  }

  function stemTracks() {
    return tracks.map((track) => ({
      id: track.id,
      inMix: true,
      audioUrl: track.audioUrl,
      // The Opus listening copy, when the server offers one (runtime flag
      // jam_audio_copy): this player only listens, so it asks for it.
      audioSources: track.audioSources,
      offsetMs: track.offsetMs,
      trimStartMs: track.trimStartMs,
      trimEndMs: track.trimEndMs,
      gain: track.gain,
    }));
  }

  /**
   * Fold the per-stem byte counts into the state, at most every 120 ms (a chunk
   * arrives far more often than a number can be read) and always when a stem's
   * size first becomes known or the load is over.
   */
  function trackBytes() {
    const stems = new Map<string, StemBytes>();
    let last = 0;
    return {
      report(trackId: string, loaded: number, total: number | null) {
        const first = !stems.has(trackId) || stems.get(trackId)!.total !== total;
        stems.set(trackId, { loaded, total });
        const now = performance.now();
        if (disposed || (!first && now - last < 120)) return;
        last = now;
        set({ bytes: songBytes([...stems.values()], tracks.length) });
      },
    };
  }

  async function load(session: SessionModule): Promise<Engine | null> {
    const next = await session.getJamEngine();
    if (disposed) return null;
    // The engine is one object for the whole page: whatever an earlier song left running is not this song's sound.
    if (next.player.state !== "stopped") next.player.stop();
    engine = next;
    set({ phase: "loading", bytes: null });
    let wanted = stemTracks();
    const progress = trackBytes();
    await session.syncJamStems(next, wanted, undefined, progress.report, LISTEN);
    if (disposed) return null;
    let missing = wanted.filter((track) => !next.player.stem(track.id));
    if (missing.length > 0 && options.refreshTracks) {
      // A URL that has aged out answers 403: ask for fresh ones once.
      const fresh = await options.refreshTracks().catch(() => null);
      if (fresh && !disposed) {
        tracks = fresh;
        wanted = stemTracks();
        await session.syncJamStems(next, wanted, undefined, progress.report, LISTEN);
        missing = wanted.filter((track) => !next.player.stem(track.id));
      }
    }
    if (disposed) return null;
    if (missing.length > 0) {
      set({ phase: "error", bytes: null });
      return null;
    }
    follow(next);
    // A place chosen while they loaded goes to the engine before anything shows "ready": the bar would
    // otherwise read the engine's 0 for the moment between the load and the first play.
    if (parked > 0) {
      next.player.seek(parked);
      parked = 0;
    }
    set({ phase: "ready", stemsReady: true, bytes: null, durationMs: next.player.durationMs || state.durationMs });
    // A part chosen or muted before the stems were here is heard that way from the first note.
    applyMix();
    return next;
  }

  async function run() {
    if (starting) return;
    starting = true;
    try {
      const session = await warmJamEngine();
      if (disposed) return;
      let active = engine;
      if (!active || !state.stemsReady) {
        active = await load(session);
        if (!active) return;
      }
      if (active.player.state === "playing") {
        active.player.pause();
        return;
      }
      await active.context.resume();
      // A seek made before the stems were loaded is where the first play starts.
      const from = parked > 0 && active.player.state === "stopped" ? parked : undefined;
      parked = 0;
      // (a place chosen while the stems loaded was applied by `load`; this is for one chosen after, before the press)
      await active.player.play(from);
      if (!firstPlayed) {
        firstPlayed = true;
        options.onFirstPlay?.();
      }
    } catch {
      if (!disposed) set({ phase: "error" });
    } finally {
      starting = false;
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    position() {
      return engine && state.stemsReady ? engine.player.positionMs() : parked;
    },
    onFrame(listener) {
      frameListeners.add(listener);
      syncFrames();
      return () => {
        frameListeners.delete(listener);
        syncFrames();
      };
    },
    toggle() {
      // In the task of the gesture, before anything is awaited.
      sessionModule?.unlockJamAudio();
      if (state.phase === "error") {
        set({ phase: "idle", stemsReady: false });
      }
      void run();
    },
    seek(ms) {
      const to = Math.max(0, Math.min(ms, state.durationMs));
      parked = to;
      if (engine && state.stemsReady) {
        engine.player.seek(to);
      }
      emit();
    },
    setSolo(trackId) {
      set({ solo: trackId });
      applyMix();
    },
    toggleMute(trackId) {
      const muted = state.muted.includes(trackId) ? state.muted.filter((id) => id !== trackId) : [...state.muted, trackId];
      set({ muted });
      applyMix();
    },
    hold() {
      return engine && state.stemsReady ? holdForScrub(engine.player) : () => undefined;
    },
    attachVideo(trackId, element) {
      if (!engine || !state.stemsReady) {
        return () => undefined;
      }
      return engine.player.attachVideo(trackId, element);
    },
    dispose() {
      disposed = true;
      stopFrames();
      frameListeners.clear();
      unsubscribeClock?.();
      unsubscribeClock = null;
      const held = engine;
      engine = null;
      listeners.clear();
      if (held && sessionModule) {
        held.player.stop();
        sessionModule.clearJamStems(held);
      }
    },
  };
}
