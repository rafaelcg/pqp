import { useState, type ReactNode } from "react";
import { Crown, Phone } from "lucide-react";
import { UserAvatar } from "@/components/user/user-avatar";
import { HlsWatchPlayer } from "@/components/voice/hls-watch-player";
import { presenceAvatars, type CinemaStagePerson } from "@/lib/cinema-layout";
import { watchPlayerMode, type HlsMode } from "@/lib/hls-live-edge";
import { useLiveSpeaking } from "@/lib/voice-activity-store";
import { useTranslation } from "@/lib/i18n";
import { usePrefersReducedMotion } from "@/hooks/use-reduced-motion";
import { cn } from "@/lib/utils";
import { STAGE_LAYER } from "@/lib/stage-layers";
import { SHEET_SAFE_BOTTOM, SHEET_SCRIM, SHEET_SURFACE_PHONE } from "@/components/ui/sheet";

/** One person on the call: a ring around their face while they talk. */
function SpeakingFace({
  person,
  className,
  speakingClassName,
  children,
}: {
  person: CinemaStagePerson;
  className: string;
  speakingClassName: string;
  children: ReactNode;
}) {
  const { speaking } = useLiveSpeaking(person);
  return (
    <span className={cn(className, speaking && speakingClassName)}>
      {children}
    </span>
  );
}

/**
 * Full-bleed HLS video for a live stream's audience: no roster, no mute or
 * camera controls, and a stage overlay for whoever is actually on the call.
 *
 * Mounted instead of `CallStage`'s grid whenever `shouldShowCinema` says so;
 * the chat beside or below it is `App.tsx`'s ordinary transcript, unchanged.
 * Fullscreen is the same cinema path the seatless watch stage uses: native
 * fullscreen, film fills the screen, chat overlays rather than taking a column.
 */
export function CinemaStage({
  hlsUrl,
  cameraHlsUrl = null,
  cameraHasVideo = true,
  cameraHasVoiceAudio = false,
  delaySeconds,
  mode,
  partTargetMs,
  mediaTitle,
  communityName,
  coverUrl,
  viewerCount,
  audience,
  stagePeople,
  onJoin,
  canJoin,
  fullscreen,
  className,
}: {
  hlsUrl: string;
  /** The presenter's camera, floated in a corner of the film. */
  cameraHlsUrl?: string | null;
  /** Whether `cameraHlsUrl` carries a picture. See `watch-stage.tsx`. */
  cameraHasVideo?: boolean;
  /** Whether `cameraHlsUrl` carries the presenter's mic. See `watch-stage.tsx`. */
  cameraHasVoiceAudio?: boolean;
  delaySeconds?: number;
  /** `LiveHlsStream.mode` (`docs/plans/LL_HLS.md`). Absent means conventional. */
  mode?: HlsMode;
  /** `LiveHlsStream.partTargetMs`, read only when `mode === "ll"`. */
  partTargetMs?: number;
  mediaTitle?: string;
  communityName?: string | null;
  coverUrl?: string | null;
  /** How many people the roster reports for this channel right now. */
  viewerCount: number;
  /** Faces for the presence strip, most-recently-joined last. */
  audience: { key: string; name: string; avatarUrl: string | null }[];
  /** Who is actually on the WebRTC call, for the stage overlay. */
  stagePeople: CinemaStagePerson[];
  onJoin: () => void;
  canJoin: boolean;
  fullscreen?: {
    active: boolean;
    toggle: () => void;
    chatOverlay: boolean;
    toggleChatOverlay: () => void;
  };
  className?: string;
}) {
  const { t } = useTranslation();
  const [sheetOpen, setSheetOpen] = useState(false);
  const reducedMotion = usePrefersReducedMotion();
  const strip = presenceAvatars(audience);

  return (
    <div className={cn("relative h-full w-full bg-black", className)}>
      <HlsWatchPlayer
        src={hlsUrl}
        cameraSrc={cameraHlsUrl}
        cameraHasVideo={cameraHasVideo}
        cameraHasVoiceAudio={cameraHasVoiceAudio}
        delaySeconds={delaySeconds}
        mode={mode ? watchPlayerMode(mode) : undefined}
        partTargetMs={partTargetMs}
        mediaTitle={mediaTitle}
        communityName={communityName}
        coverUrl={coverUrl}
        className="h-full w-full"
        layout="cinema"
        onDoubleClick={fullscreen?.toggle}
        fullscreen={
          fullscreen
            ? { active: fullscreen.active, toggle: fullscreen.toggle }
            : undefined
        }
        chatOverlay={
          fullscreen?.active
            ? {
                active: fullscreen.chatOverlay,
                toggle: fullscreen.toggleChatOverlay,
              }
            : undefined
        }
        meta={
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex -space-x-1.5">
              {strip.map((person) => (
                <UserAvatar
                  key={person.key}
                  name={person.name}
                  avatarUrl={person.avatarUrl}
                  rounded="full"
                  className="h-5 w-5 ring-2 ring-black"
                />
              ))}
            </div>
            <p className="truncate text-[11px] font-medium text-paper/80">
              {t("voice.cinema.watching", { count: viewerCount })}
            </p>
          </div>
        }
        actions={
          canJoin ? (
            <button
              type="button"
              data-testid="cinema-stage-join"
              className="flex shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] border border-paper/20 px-2.5 py-1.5 text-xs font-medium text-paper/80 hover:bg-paper/15 hover:text-paper"
              onClick={onJoin}
            >
              <Phone className="h-3.5 w-3.5" />
              {t("voice.cinema.join")}
            </button>
          ) : null
        }
      />
      {stagePeople.length > 0 && (
        <button
          type="button"
          className={cn("absolute bottom-16 left-3 flex items-center -space-x-2", STAGE_LAYER.tileControls)}
          aria-label={t("voice.cinema.stage")}
          onClick={() => setSheetOpen(true)}
        >
          {stagePeople.slice(0, 5).map((person) => (
            <SpeakingFace
              key={person.key}
              person={person}
              className="relative block h-7 w-7 rounded-full ring-2 ring-black"
              speakingClassName={
                reducedMotion ? "ring-success" : "animate-pulse ring-success"
              }
            >
              <UserAvatar
                name={person.name}
                avatarUrl={person.avatarUrl}
                rounded="full"
                className="h-full w-full"
                drawnPx={28}
              />
              {person.isHost && (
                <Crown className="absolute -top-1.5 -right-1 h-3.5 w-3.5 text-warning" />
              )}
            </SpeakingFace>
          ))}
        </button>
      )}
      {sheetOpen && (
        <div
          className={cn("fixed inset-0 flex items-end justify-center bg-ink/60 sm:items-center", SHEET_SCRIM, STAGE_LAYER.menus)}
          onClick={() => setSheetOpen(false)}
        >
          <div
            className={cn(
              "w-full max-w-sm rounded-t-xl bg-ink-2 p-3 sm:rounded-xl",
              // A sheet on a phone; the card from `sm` up moves with `f-call`.
              SHEET_SURFACE_PHONE,
              // Clear of the home indicator on a phone, as the dialog footer
              // and the launcher already are.
              SHEET_SAFE_BOTTOM,
            )}
            onClick={(event) => event.stopPropagation()}
          >
            <p className="mb-2 px-1 text-sm font-semibold text-paper">
              {t("voice.cinema.stage")}
            </p>
            <ul className="max-h-64 space-y-1 overflow-y-auto">
              {stagePeople.map((person) => (
                <li
                  key={person.key}
                  className="flex items-center gap-2 rounded-md px-2 py-1.5"
                >
                  <SpeakingFace
                    person={person}
                    className="relative block h-8 w-8 rounded-full"
                    speakingClassName="ring-2 ring-success"
                  >
                    <UserAvatar
                      name={person.name}
                      avatarUrl={person.avatarUrl}
                      rounded="full"
                      className="h-full w-full"
                      drawnPx={32}
                    />
                  </SpeakingFace>
                  <span className="truncate text-sm text-paper">
                    {person.name}
                  </span>
                  {person.isHost && (
                    <Crown className="h-3.5 w-3.5 shrink-0 text-warning" />
                  )}
                </li>
              ))}
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
