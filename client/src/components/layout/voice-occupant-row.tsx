import { useRef, type DragEvent } from "react";
import { SpeakerHigh, SpeakerSlash } from "@phosphor-icons/react";
import { Volume2, VolumeX } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import type { VoiceParticipant } from "@pqp/shared";
import {
  ContextMenu,
  type ContextMenuItemDef,
} from "@/components/ui/context-menu";
import {
  PeerAudioMenu,
  usePeerAudioMenu,
  type PeerAudioTrack,
} from "@/components/voice/peer-audio-menu";
import { LiveVoiceAvatar } from "@/components/voice/voice-avatar";
import {
  SoundboardMutedMark,
  SoundboardOccupantMark,
  soundboardSoundLabel,
} from "@/components/voice/soundboard-float";
import { useTranslation } from "@/lib/i18n";
import { useAppPresenceLine } from "@/lib/apps/presence";
import { useSoundboardMark, useSoundboardUserMuted } from "@/lib/soundboard";
import { VOICE_OCCUPANT_DRAG_MIME } from "@/lib/voice-occupant-dnd";
import {
  voiceOccupantAudioAffordance,
  voiceOccupantAudioInMenu,
  voiceOccupantAudioSilenced,
} from "@/lib/voice-occupant-audio";
import { cn } from "@/lib/utils";
import { VoiceOccupantBadges } from "./voice-occupant-badges";

/**
 * One seated person under a voice channel. Draggable when Discord would allow
 * it (yourself, or someone else if you have Move Members). Right-click and
 * the context-menu key / Shift+F10 open the same menu.
 *
 * LEFT-CLICK OPENS THEIR SOUND. This row has been a `role="button"` with no
 * `onClick` since it was written: it announced itself as pressable and did
 * nothing when pressed. A moderator running a 510-member community went
 * looking for per-person volume by clicking the person under the voice
 * channel, which is where Discord puts it and the first thing anybody tries,
 * and concluded the feature did not exist. It did; it was hover-only, on the
 * call stage, on the other side of the window. Now the press does what the
 * role promised.
 *
 * AND NOW THE ROW SAYS SO. Making the press work was not enough: the same
 * community asked again for per-person volume with "acho que deve ter porém
 * não achei". A speaker glyph in the trailing slot is the affordance, on hover
 * and focus for everybody and permanently for anyone you have turned down
 * (`voiceOccupantAudioAffordance`), which is the deal the pin on a channel row
 * already offers. It is `aria-hidden` decoration, not a nested button: the row
 * itself is the control, and a second focus stop that does the identical thing
 * is noise on a screen reader.
 *
 * RIGHT CLICK REACHES IT TOO, as the row's first context-menu item, because
 * that is the gesture people bring from Discord. It is prepended here rather
 * than built with the rest in `channel-list.tsx` for the same reason the panel
 * cannot own its trigger: the open state is this row's. The moderation items
 * keep the menu they have always had.
 *
 * The speaking ring lives on `LiveVoiceAvatar`, which listens to this one
 * person, so somebody talking redraws a face and not the list. The drag ghost
 * is a clone of this row, taken at dragstart, so the ring is still on the
 * preview after the source fades.
 */
export function VoiceOccupantRow({
  person,
  channelId,
  handPosition = null,
  canDrag,
  isDragging = false,
  items,
  audio,
  onDragStart,
  onDragEnd,
}: {
  person: VoiceParticipant;
  channelId: string;
  /** Their place in the room's queue of raised hands (1-based), or null. */
  handPosition?: number | null;
  canDrag: boolean;
  isDragging?: boolean;
  items: ContextMenuItemDef[];
  /**
   * This person's voice and their share's sound, for whoever is in the call
   * with them. Absent for ourselves, and for anyone we are not listening to
   * (a channel we have not joined), where a volume knob would govern nothing.
   */
  audio?: {
    voice?: PeerAudioTrack;
    share?: PeerAudioTrack;
    /**
     * Whether this server's soundboard is on. The person's menu offers the
     * soundboard switch only then; their clips travel on the voice socket, so
     * a voice track that failed does not change it.
     */
    soundboard?: boolean;
  };
  onDragStart: (person: VoiceParticipant, channelId: string) => void;
  onDragEnd: () => void;
}) {
  const { t } = useTranslation();
  const appLine = useAppPresenceLine(person.userId, person.displayName, "short");
  const mark = useSoundboardMark(person.userId);
  const playing = mark ? soundboardSoundLabel(mark.soundId, t) : null;
  const [soundboardMuted] = useSoundboardUserMuted(person.userId);
  const rowRef = useRef<HTMLDivElement>(null);
  const ghostRef = useRef<HTMLElement | null>(null);
  const menu = usePeerAudioMenu<HTMLLIElement>();
  const hasAudio = Boolean(audio?.voice || audio?.share);
  const volumes = {
    voiceVolume: audio?.voice?.volume,
    shareVolume: audio?.share?.volume,
  };
  const affordance = voiceOccupantAudioAffordance({
    ...volumes,
    menuOpen: menu.open,
  });
  const silenced = voiceOccupantAudioSilenced(volumes);
  const audioLabel = t("voice.audio.title", { name: person.displayName });
  const menuItems = voiceOccupantAudioInMenu(affordance)
    ? ([
        {
          id: "peer-audio",
          label: audioLabel,
          icon: silenced ? VolumeX : Volume2,
          onSelect: () => menu.setOpen(true),
        },
        { id: "sep-peer-audio", label: "", separator: true },
        ...items,
      ] satisfies ContextMenuItemDef[])
    : items;

  const baseLabel = playing
    ? t("voice.occupant.rowPlaying", {
        name: person.displayName,
        sound: playing,
      })
    : t("voice.occupant.row", { name: person.displayName });
  // The muted glyph is inside a labelled button, so a screen reader never
  // reaches it: the row's own name carries the state.
  const mutedLabel = soundboardMuted
    ? `${baseLabel}. ${t("voice.audio.soundboardMarkMuted", { name: person.displayName })}`
    : baseLabel;
  const rowLabel = appLine ? `${mutedLabel}. ${appLine}` : mutedLabel;

  function clearGhost() {
    ghostRef.current?.remove();
    ghostRef.current = null;
  }

  function handleDragStart(event: DragEvent<HTMLDivElement>) {
    if (!canDrag) {
      event.preventDefault();
      return;
    }
    event.stopPropagation();
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      VOICE_OCCUPANT_DRAG_MIME,
      JSON.stringify({
        userId: person.userId,
        fromChannelId: channelId,
        displayName: person.displayName,
      }),
    );
    event.dataTransfer.setData("text/plain", person.displayName);
    const source = rowRef.current;
    if (source) {
      clearGhost();
      const ghost = source.cloneNode(true) as HTMLElement;
      ghost.setAttribute("aria-hidden", "true");
      ghost.style.position = "absolute";
      ghost.style.left = "-9999px";
      ghost.style.top = "0";
      ghost.style.width = `${Math.max(source.offsetWidth, 140)}px`;
      ghost.style.opacity = "1";
      ghost.style.pointerEvents = "none";
      document.body.appendChild(ghost);
      ghostRef.current = ghost;
      event.dataTransfer.setDragImage(ghost, 16, 16);
    }
    onDragStart(person, channelId);
  }

  return (
    <li ref={menu.rootRef} className="relative">
      <ContextMenu items={menuItems}>
        <div
          ref={rowRef}
          role="button"
          tabIndex={0}
          aria-haspopup={hasAudio ? "dialog" : undefined}
          aria-expanded={hasAudio ? menu.open : undefined}
          draggable={canDrag}
          onClick={hasAudio ? menu.toggle : undefined}
          onKeyDown={
            hasAudio
              ? (event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    menu.toggle();
                  }
                }
              : undefined
          }
          data-voice-occupant={person.userId}
          data-voice-occupant-channel={channelId}
          data-voice-occupant-draggable={canDrag ? "true" : "false"}
          aria-label={rowLabel}
          onDragStart={handleDragStart}
          onDragEnd={() => {
            clearGhost();
            onDragEnd();
          }}
          className={cn(
            "group flex min-h-8 w-full cursor-default items-center gap-1.5 rounded-md px-1.5 py-1 text-xs text-paper-muted",
            "hover:bg-ink-3 hover:text-paper",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-signal/60",
            hasAudio && "cursor-pointer",
            canDrag && "cursor-grab active:cursor-grabbing",
            isDragging && "opacity-40",
            // Under the redesign an occupant is a small list row: a 32px
            // pill, the row's text and hover roles, the channel row's inset ring.
            "redesign:gap-2 redesign:rounded-[var(--list-row-radius)] redesign:px-2 redesign:text-[13px] redesign:text-[color:var(--list-row-text)] redesign:hover:bg-[color:var(--list-row-hover)] redesign:hover:text-text redesign:focus-visible:ring-inset redesign:focus-visible:ring-[color:var(--list-row-ring)]",
          )}
        >
          <LiveVoiceAvatar
            // Muted or deafened, nobody hears them: the ring stays dark.
            peerId={person.muted || person.deafened ? null : person.peerId}
            name={person.displayName}
            avatarUrl={person.avatarUrl}
            muted={person.muted || person.deafened}
            size="sm"
          />
          {/* Under the new look the app sits beside the name, on the one line. */}
          <span className="flex min-w-0 flex-1 flex-col redesign:flex-row redesign:items-baseline redesign:gap-2">
            <span className="flex min-w-0 items-center gap-1.5">
              <span
                className={cn(
                  "truncate",
                  // Muted or deafened: the name a step quieter, beside the red glyph.
                  (person.muted || person.deafened) && "redesign:text-[color:var(--list-row-detail)]",
                )}
              >
                {person.displayName}
              </span>
              <SoundboardOccupantMark userId={person.userId} />
              <SoundboardMutedMark
                userId={person.userId}
                name={person.displayName}
              />
            </span>
            {appLine ? (
              <span
                className="block truncate text-[11px] leading-4 text-text-tertiary redesign:min-w-0 redesign:shrink-[2] redesign:text-xs redesign:text-[color:var(--app-run-text)]"
                data-voice-occupant-app={person.userId}
              >
                {appLine}
              </span>
            ) : null}
          </span>
          {/* The speaker slot sits BEFORE the badges, so the mute and deafen
              icons end at the row's right edge for everybody. After them, a
              hover-only slot that is invisible but still 18px wide pushed
              other people's mic icon left of your own row's, which never has
              the slot: nobody sets their own volume. */}
          {affordance !== "hidden" && (
            <span
              aria-hidden="true"
              data-voice-occupant-audio={affordance}
              title={audioLabel}
              className={cn(
                "shrink-0 transition-opacity duration-150 ease-out motion-reduce:transition-none",
                silenced ? "text-danger" : "text-paper-muted redesign:text-[color:var(--list-row-detail)]",
                affordance === "always"
                  ? "opacity-100"
                  : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
              )}
            >
              {silenced ? (
                <>
                  <VolumeX className="h-3 w-3 redesign:hidden" />
                  <Icon icon={SpeakerSlash} className="hidden h-3.5 w-3.5 redesign:block" />
                </>
              ) : (
                <>
                  <Volume2 className="h-3 w-3 redesign:hidden" />
                  <Icon icon={SpeakerHigh} className="hidden h-3.5 w-3.5 redesign:block" />
                </>
              )}
            </span>
          )}
          <VoiceOccupantBadges person={person} handPosition={handPosition} />
        </div>
      </ContextMenu>
      <PeerAudioMenu
        name={person.displayName}
        open={menu.open}
        voice={audio?.voice}
        share={audio?.share}
        soundboardUserId={audio?.soundboard ? person.userId : undefined}
        side="bottom"
        // Portalled beside the row, so Escape and Tab hand the focus back to
        // the row that opened it, and the sidebar's own scrolling cannot clip it.
        anchorRef={rowRef}
        panelRef={menu.panelRef}
        onClose={menu.close}
        className="w-[13.5rem]"
      />
    </li>
  );
}
