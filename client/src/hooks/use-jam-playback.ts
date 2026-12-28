import type { JamTrack } from "@pqp/shared";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JamEngine, TransportState } from "@/lib/jam";
import { isJamStudioOpen } from "@/lib/jam-hint-context";
import { holdForScrub } from "@/lib/jam-seek";
import { getJamEngine, syncJamStems, TAKE_STEM_ID, type StemStatus } from "@/lib/jam-session";
import { useEngineClock, type JamClock } from "./use-jam-clock";

export type { JamClock } from "./use-jam-clock";

/**
 * Plays a song's in-mix tracks, all at once, on the shared engine.
 *
 * The engine does the hard part (every stem placed on one frame, so they are
 * sample-aligned by construction); this hook is the screen's view of it: which
 * stems are loaded, the transport, and each lane's own mute, solo and volume.
 * Those three are the LISTENER's mix and are never sent anywhere.
 *
 * The playhead is not state (see `use-jam-clock.ts`); loading, the transport
 * and the lanes' mix are.
 */

export interface JamLaneMix {
  muted: boolean;
  solo: boolean;
  /** 0..1.5, times the track's own stored gain. */
  volume: number;
}

export const DEFAULT_LANE: JamLaneMix = { muted: false, solo: false, volume: 1 };

export interface JamPlayback {
  status: "loading" | "ready" | "error";
  transport: TransportState;
  durationMs: number;
  engine: JamEngine | null;
  clock: JamClock;
  stemStatus: Record<string, StemStatus>;
  lanes: Record<string, JamLaneMix>;
  /** An out-of-mix take being heard in place of the in-mix take of its instrument. */
  audition: string | null;
  setAudition: (trackId: string | null) => void;
  /** Press play (or pause). Call it from the click itself: it unlocks the audio. */
  toggle: () => void;
  seek: (ms: number) => void;
  /**
   * Hold the sound while somebody drags a seek; call the returned function to let it go (it plays on from where
   * the drag ended when it was playing). See `holdForScrub`.
   */
  hold: () => () => void;
  setLane: (trackId: string, patch: Partial<JamLaneMix>) => void;
  /**
   * Hear a track at a volume that is not stored yet (its author is adjusting it),
   * or `null` to go back to the stored one. It is part of the mix the effect below
   * writes onto the engine, so a mute, a solo or a frame arriving while the author
   * drags cannot put the stored volume back under an editor that says otherwise.
   */
  previewGain: (trackId: string, gain: number | null) => void;
  attachVideo: (trackId: string, element: HTMLVideoElement) => () => void;
}

function mixSignature(tracks: readonly JamTrack[]): string {
  return tracks
    .filter((track) => track.inMix)
    .map((track) => [track.id, track.audioUrl.split("?")[0], track.offsetMs, track.trimStartMs, track.trimEndMs].join(":"))
    .join(",");
}

export function useJamPlayback(
  songId: string | null,
  tracks: readonly JamTrack[],
  options: {
    autoplay?: boolean;
    onPlayError?: () => void;
    /** Called from the press that asks to PLAY (not to pause): the person started it, which is what a play count needs. */
    onPersonPlay?: () => void;
    /**
     * Who is listening. Their own parts are loaded from the original, never from the Opus listening copy:
     * the song panel lets them adjust one (gain, offset, trim) and audition it, and that is work on the
     * recording itself (`syncJamStems`' `originals`).
     */
    viewerId?: string | null;
  } = {},
): JamPlayback {
  const [engine, setEngine] = useState<JamEngine | null>(null);
  const [status, setStatus] = useState<JamPlayback["status"]>("loading");
  const [stemStatus, setStemStatus] = useState<Record<string, StemStatus>>({});
  const [lanes, setLanes] = useState<Record<string, JamLaneMix>>({});
  const [audition, setAudition] = useState<string | null>(null);
  const [previews, setPreviews] = useState<Record<string, number>>({});
  const previewsRef = useRef(previews);
  previewsRef.current = previews;
  // What the engine holds: the in-mix tracks, plus the one being auditioned.
  const heard = useMemo(
    () => tracks.map((track) => (track.id === audition ? { ...track, inMix: true } : track)),
    [tracks, audition],
  );
  const tracksRef = useRef(heard);
  tracksRef.current = heard;
  const wantAutoplay = useRef(options.autoplay === true);
  // The last place asked for while the stems were still loading: the engine has no length yet and would
  // clamp it to 0, so it waits here and goes to the engine when they are in.
  const pendingSeek = useRef<number | null>(null);
  const playErrorRef = useRef(options.onPlayError);
  playErrorRef.current = options.onPlayError;
  const personPlayRef = useRef(options.onPersonPlay);
  personPlayRef.current = options.onPersonPlay;
  const loadedOnce = useRef(false);
  const viewerId = options.viewerId ?? null;

  // The engine, once: created on first need, shared with the studio.
  useEffect(() => {
    if (!songId) {
      return;
    }
    let cancelled = false;
    getJamEngine().then(
      (created) => {
        if (!cancelled) {
          setEngine(created);
        }
      },
      () => {
        if (!cancelled) {
          setStatus("error");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [songId]);

  const { clock, transport, durationMs } = useEngineClock(engine);
  const clockRef = useRef(clock);
  clockRef.current = clock;

  // A different song starts from nothing: not ready, nothing heard yet, the
  // listener's mix of the last song forgotten, autoplay owed again.
  const requestedFor = useRef(songId);
  useEffect(() => {
    loadedOnce.current = false;
    // The request to play was made for the song this hook opened on: a different song never inherits it.
    if (requestedFor.current !== songId) {
      requestedFor.current = songId;
      wantAutoplay.current = false;
    }
    setStatus("loading");
    pendingSeek.current = null;
    clockRef.current.settle?.();
    setStemStatus({});
    setLanes({});
    setAudition(null);
    setPreviews({});
  }, [songId]);

  // Load what is in the mix, and again when a track arrives, leaves or moves.
  const signature = mixSignature(heard);
  useEffect(() => {
    if (!engine || !songId) {
      return;
    }
    let cancelled = false;
    // Loading again on EVERY sync, not only the first: a take arriving (or leaving)
    // changes which stems the engine holds, and a Play pressed in that window
    // started a run over a song with no length, which ended at once. The button
    // waits for the stems; nothing is lost, it is a spinner for a moment.
    setStatus("loading");
    // This hook only LISTENS (the studio syncs for itself, without `listen`): a track the server offers
    // an Opus copy of is heard from the copy, per stem falling back to the original. The server offers one
    // only to somebody who is not in the song's channel and only with `jam_audio_copy` on, so for a member
    // and with the flag off this loads the originals exactly as before. The viewer's own parts are the
    // exception: they are adjusted and auditioned here, so they stay on the original.
    const own = new Set(
      tracksRef.current.filter((track) => viewerId !== null && track.authorId === viewerId).map((track) => track.id),
    );
    void syncJamStems(
      engine,
      tracksRef.current,
      (trackId, next) => {
        if (!cancelled) {
          setStemStatus((before) => (before[trackId] === next ? before : { ...before, [trackId]: next }));
        }
      },
      undefined,
      { listen: true, originals: own },
    ).then(() => {
      if (cancelled) {
        return;
      }
      setStatus("ready");
      // A seek made while they loaded goes to the engine now that it has a length, and the clock is the engine's again.
      const sought = pendingSeek.current;
      pendingSeek.current = null;
      clockRef.current.settle?.();
      if (sought !== null) {
        engine.player.seek(sought);
      }
      // The request waits for something to play. A song opened from a card whose details were
      // never read (a song with no video has no reason to be) first syncs an EMPTY mix, and the
      // request used to be spent there: the song opened silent. It is spent on the first sync
      // that has a take in the mix (the detail arriving changes the signature, and syncs again).
      if (!loadedOnce.current && signature !== "") {
        loadedOnce.current = true;
        // The request is spent on the song it was made for: another song opened
        // on this hook does not start by itself.
        const autoplayNow = wantAutoplay.current;
        wantAutoplay.current = false;
        // Not under the studio: "Gravar por cima" pressed before the stems were in
        // must not have the song start by itself behind the recording screen.
        if (autoplayNow && engine.context.state === "running" && !isJamStudioOpen()) {
          void engine.player.play(sought ?? 0);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [engine, songId, signature, viewerId]);

  // Leaving the song: stop and let the stems go.
  useEffect(() => {
    return () => {
      // The studio plays the band in the person's ear while they record. A song
      // panel going away under it (the song was deleted) must not stop that.
      if (!engine || isJamStudioOpen()) {
        return;
      }
      engine.player.stop();
      for (const stem of engine.player.stems()) {
        if (stem.id !== TAKE_STEM_ID) {
          engine.player.removeStem(stem.id);
        }
      }
    };
  }, [engine, songId]);

  // The listener's own mix onto the engine. While a take is being auditioned
  // the in-mix take of its instrument steps aside.
  useEffect(() => {
    if (!engine) {
      return;
    }
    const auditioned = audition ? tracks.find((track) => track.id === audition) : undefined;
    for (const track of heard) {
      if (!track.inMix || !engine.player.stem(track.id)) {
        continue;
      }
      const lane = lanes[track.id] ?? DEFAULT_LANE;
      const steppedAside =
        auditioned !== undefined && track.id !== auditioned.id && track.instrument === auditioned.instrument;
      engine.player.updateStem(track.id, {
        muted: (lane.muted && !lane.solo) || steppedAside,
        solo: lane.solo,
        gain: (previewsRef.current[track.id] ?? track.gain) * lane.volume,
      });
    }
  }, [engine, heard, tracks, audition, lanes, stemStatus]);

  // A volume being previewed: only the stems whose preview moved (or ended) are
  // written, so a drag costs one stem per input event, not the whole song.
  const lanesRef = useRef(lanes);
  lanesRef.current = lanes;
  const previewed = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (!engine) {
      return;
    }
    const moved = new Set([...previewed.current, ...Object.keys(previews)]);
    previewed.current = new Set(Object.keys(previews));
    for (const id of moved) {
      const track = tracksRef.current.find((one) => one.id === id);
      if (!track || !engine.player.stem(id)) {
        continue;
      }
      engine.player.updateStem(id, { gain: (previews[id] ?? track.gain) * (lanesRef.current[id] ?? DEFAULT_LANE).volume });
    }
  }, [engine, previews]);

  const toggle = useCallback(() => {
    if (!engine) {
      return;
    }
    // Unlock first, synchronously, inside the click.
    const fail = () => playErrorRef.current?.();
    engine.context.resume().catch(fail);
    if (engine.player.state === "playing") {
      engine.player.pause();
    } else {
      personPlayRef.current?.();
      engine.player.play().catch(fail);
    }
  }, [engine]);

  const seek = useCallback(
    (ms: number) => {
      if (!engine) {
        return;
      }
      // No length yet (the stems are still on their way): the engine would clamp this to 0. Keep it, show it, apply it later.
      if (engine.player.durationMs <= 0) {
        pendingSeek.current = Math.max(0, ms);
        clockRef.current.preview?.(pendingSeek.current);
        return;
      }
      pendingSeek.current = null;
      engine.player.seek(ms);
    },
    [engine],
  );

  const hold = useCallback(() => (engine ? holdForScrub(engine.player) : () => undefined), [engine]);

  const setLane = useCallback((trackId: string, patch: Partial<JamLaneMix>) => {
    setLanes((before) => ({
      ...before,
      [trackId]: { ...(before[trackId] ?? DEFAULT_LANE), ...patch },
    }));
  }, []);

  const previewGain = useCallback((trackId: string, gain: number | null) => {
    setPreviews((before) => {
      if (gain === null) {
        if (!(trackId in before)) {
          return before;
        }
        const { [trackId]: _gone, ...rest } = before;
        return rest;
      }
      return before[trackId] === gain ? before : { ...before, [trackId]: gain };
    });
  }, []);

  const attachVideo = useCallback(
    (trackId: string, element: HTMLVideoElement) => {
      if (!engine) {
        return () => undefined;
      }
      return engine.player.attachVideo(trackId, element);
    },
    [engine],
  );

  return {
    status,
    transport,
    durationMs,
    engine,
    clock,
    stemStatus,
    lanes,
    audition,
    setAudition,
    toggle,
    seek,
    hold,
    setLane,
    previewGain,
    attachVideo,
  };
}
