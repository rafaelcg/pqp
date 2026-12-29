import { Music } from "lucide-react";
import { MusicNotes } from "@phosphor-icons/react";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  type ComponentProps,
  type MutableRefObject,
} from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import {
  SIDEBAR_FOOTER_CARD_COMPACT_REDESIGN as VOICE_STRIP_CARD_COMPACT_REDESIGN,
  SIDEBAR_FOOTER_CARD_REDESIGN as VOICE_STRIP_CARD_REDESIGN,
} from "@/components/ui/sidebar-block";
import type { VoiceState } from "@/hooks/use-voice";
import { useTranslation } from "@/lib/i18n";
import { useMusicJoinGate, useMusicPrefs } from "@/lib/music-prefs";
import { musicRelatedTracks } from "@/lib/music-related";
import {
  setMusicOpen,
  setPlaying,
  useMusic,
  skipToNext,
} from "@/lib/music-store";
import { setChannelMusicCardRights } from "@/components/voice/channel-music-card-rights";
import {
  canSetMusicSwitches,
  effectiveCanManageMusic,
} from "@/components/voice/music-extras";
import { MusicFila } from "@/components/voice/music-fila";
import {
  setMusicLocalNeedsTap,
  setMusicLocalPlaybackFailed,
  setMusicLocalPlayer,
  setMusicLocalVolume,
  tapMusicLocalToPlay,
  toggleMusicLocalMuted,
  useMusicLocalPlayback,
} from "@/components/voice/music-local-playback";
import { MusicNowPlaying } from "@/components/voice/music-now-playing";
import {
  MusicPlayer,
  shouldKeepMusicEmbed,
} from "@/components/voice/music-player-embed";
import { useMusicEmbedDock } from "@/components/voice/music-embed-host";
import {
  useSpeakingPeerCount,
  useVoiceTransmitting,
} from "@/lib/voice-activity-store";
import type { YTPlayer } from "@/lib/youtube-iframe";

/** The player, turned down while anybody talks. Nothing around it redraws. */
function DuckingMusicPlayer(
  props: Omit<
    ComponentProps<typeof MusicPlayer>,
    "speakingPeerCount" | "transmitting"
  >,
) {
  return (
    <MusicPlayer
      {...props}
      speakingPeerCount={useSpeakingPeerCount()}
      transmitting={useVoiceTransmitting()}
    />
  );
}

/**
 * THE EMBED, AND THE SIDEBAR RADIO WHEN THE COMPOSER IS NOT THIS CALL.
 *
 * The iframe stays here for the whole listen so hiding the chrome does not
 * stop the sound. When this call's composer is on screen, chrome is false
 * and the bar lives there. Opening another channel brings the compact radio
 * back, with Fila as a drawer over members.
 */

export function MusicMiniPlayer({
  voiceState,
  compact = false,
  chrome = true,
  embed = true,
  onOpenRadio,
}: {
  voiceState: VoiceState;
  /** The icons-only sidebar: nothing drawn, but the chrome still decides. */
  compact?: boolean;
  /**
   * False while the call's composer is drawing the bar.
   */
  chrome?: boolean;
  /**
   * Whether THIS instance carries the YouTube iframe. Exactly one mount may,
   * and it is the one in `App` that never unmounts. The footer renders this
   * component up to twice at once, because the sidebar stays mounted but
   * hidden under Novidades while Novidades renders a footer of its own; two
   * carriers would portal two iframes into the one singleton host, play the
   * track twice, and leave the survivor's position probe pointing at the
   * player that unmounted first.
   */
  embed?: boolean;
  /**
   * Take this person to the call, where the Rádio lives on the stage. Given,
   * the sidebar opens no queue drawer of its own: one place for the Rádio,
   * the call, instead of a sheet that dimmed the app over it.
   */
  onOpenRadio?: () => void;
}) {
  const { t } = useTranslation();
  const music = useMusic();
  const prefs = useMusicPrefs();
  const local = useMusicLocalPlayback();
  useMusicJoinGate();
  const dockRef = useMusicEmbedDock();
  const playerRef = useMemo((): MutableRefObject<YTPlayer | null> => {
    let inner: YTPlayer | null = null;
    return {
      get current() {
        return inner;
      },
      set current(value) {
        inner = value;
        setMusicLocalPlayer(value);
      },
    };
  }, []);
  const inCall =
    voiceState.status === "connected" && voiceState.voiceChannelId !== null;
  const state = music.state;
  const current = state?.current ?? null;
  const isActor = state?.actorId === voiceState.peerId;
  const playing = state?.status === "playing";
  const canManage = effectiveCanManageMusic(voiceState, state);
  const canSetSwitches = canSetMusicSwitches(voiceState);
  const embedHeldRef = useRef(false);
  embedHeldRef.current = shouldKeepMusicEmbed({
    inCall,
    listening: music.listening,
    hasCurrent: current !== null,
    previouslyHeld: embedHeldRef.current,
  });

  useLayoutEffect(() => {
    if (voiceState.status !== "connected" || !voiceState.voiceChannelId) {
      return;
    }
    const channelId = voiceState.voiceChannelId;
    const seated = voiceState.occupancy[channelId] ?? [];
    const self = voiceState.self;
    const room =
      self && !seated.some((person) => person.peerId === self.peerId)
        ? [...seated, self]
        : seated;
    setChannelMusicCardRights({
      canManageMusic: voiceState.canManageMusic,
      userId: self?.userId ?? null,
      roomSize: room.length,
    });
  }, [
    voiceState.status,
    voiceState.voiceChannelId,
    voiceState.canManageMusic,
    voiceState.occupancy,
    voiceState.self,
  ]);

  useLayoutEffect(() => {
    if (!embed) {
      // Only the mount that OWNS the iframe may put the shared player
      // down. A footer copy going away — Novidades opening, a switch to
      // the server home — used to clear the live player's reference and
      // leave "Toque para tocar" with nothing to press.
      return;
    }
    return () => setMusicLocalPlayer(null);
  }, [embed]);

  if (!inCall) {
    return null;
  }

  const keepEmbed = embed && embedHeldRef.current;
  const player = keepEmbed ? (
    <DuckingMusicPlayer
      music={music}
      isActor={isActor}
      volume={local.volume}
      muted={local.muted}
      playerRef={playerRef}
      onNeedsTap={setMusicLocalNeedsTap}
      onPlaybackFailed={setMusicLocalPlaybackFailed}
      duckEnabled={prefs.ducking}
      deafened={voiceState.isDeafened}
    />
  ) : null;
  const dock = embed ? (
    <div
      ref={dockRef}
      data-music-embed-dock=""
      className="h-0 overflow-hidden"
    >
      {player}
    </div>
  ) : null;

  if (!chrome) {
    if (!embed) {
      return null;
    }
    return (
      <div
        data-music-mini-player={current ? (music.listening ? "dock" : "dismissed") : "idle"}
        // Out of the flow under the redesign: as a child of the frame's
        // row, even a zero-width box got a gutter on each side.
        className="h-0 overflow-hidden redesign:absolute"
      >
        {dock}
      </div>
    );
  }

  const fila = onOpenRadio ? null : <MusicFila variant="drawer" voiceState={voiceState} />;
  const openRadio = onOpenRadio ?? (() => setMusicOpen(true));
  const nowPlaying = current ? (
    <MusicNowPlaying
      current={current}
      music={music}
      voiceState={voiceState}
      canManage={canManage}
      canSetSwitches={canSetSwitches}
      playing={playing}
      needsTap={local.needsTap}
      playbackFailed={local.playbackFailed}
      listening={music.listening}
      volume={local.volume}
      muted={local.muted}
      ducking={prefs.ducking}
      onOpenFila={openRadio}
      onPlayPause={() => setPlaying(!playing)}
      onSkip={() => void skipToNext(musicRelatedTracks)}
      onTapToPlay={tapMusicLocalToPlay}
      onMute={toggleMusicLocalMuted}
      onVolume={setMusicLocalVolume}
    />
  ) : null;

  if (compact) {
    if (!current) {
      return (
        <div
          data-music-mini-player="idle"
          className={cn("flex flex-col items-center border-t border-ink-4/60 bg-ink py-2", VOICE_STRIP_CARD_COMPACT_REDESIGN)}
        >
          {dock}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 redesign:rounded-full redesign:focus-visible:ring-accent"
            aria-label={t("music.bar.start")}
            onClick={openRadio}
          >
            <Music className="h-4 w-4 redesign:hidden" aria-hidden="true" />
            <Icon icon={MusicNotes} size="sm" className="hidden redesign:block" />
          </Button>
          {fila}
        </div>
      );
    }
    return (
      <div data-music-mini-player="compact" className="h-0 overflow-hidden">
        {dock}
        {fila}
      </div>
    );
  }

  if (!current) {
    return (
      <div
        data-music-mini-player="idle"
        className={cn("border-t border-ink-4/60 bg-ink", VOICE_STRIP_CARD_REDESIGN)}
      >
        {dock}
        <button
          type="button"
          className={cn(
            "flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm text-paper hover:bg-ink-3",
            "redesign:gap-2.5 redesign:rounded-[var(--sidebar-card-radius)] redesign:p-1.5 redesign:font-medium redesign:text-text-secondary redesign:hover:bg-[color:var(--card-row-hover)] redesign:hover:text-text redesign:focus-visible:outline-none redesign:focus-visible:ring-2 redesign:focus-visible:ring-accent",
          )}
          onClick={openRadio}
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-ink-3 text-paper-muted redesign:rounded-[calc(var(--sidebar-card-radius)-0.375rem)] redesign:bg-surface-3 redesign:text-text-secondary">
            <Music className="h-4 w-4 redesign:hidden" aria-hidden="true" />
            <Icon icon={MusicNotes} size="sm" className="hidden redesign:block" />
          </span>
          {t("music.bar.start")}
        </button>
        {fila}
      </div>
    );
  }

  return (
    <div
      data-music-mini-player={music.listening ? "" : "dismissed"}
      className={cn("border-t border-ink-4/60 bg-ink text-xs", VOICE_STRIP_CARD_REDESIGN)}
    >
      {dock}
      {nowPlaying}
      {fila}
    </div>
  );
}
