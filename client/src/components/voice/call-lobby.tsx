import type { VoiceParticipant } from "@pqp/shared";
import { Phone } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { CallDuration } from "@/components/voice/call-duration";
import { RoomCards, rosterCardEntry } from "@/components/voice/room-cards";
import { callStartKey, callStartedAt } from "@/components/dm/call-stage-state";
import type { VoiceState } from "@/hooks/use-voice";
import { onePerPerson } from "@/lib/phone-room";
import { absentNote, usePrivateCall } from "@/lib/private-call";
import { useTranslation, type MessageKey } from "@/lib/i18n";
import type { JoinMic } from "@/lib/join-muted";

const MIC_LINE: Record<JoinMic, MessageKey> = {
  open: "call.phone.micOpen",
  hold: "call.phone.micHold",
  muted: "call.phone.micMuted",
  listen: "call.phone.micListen",
};

/**
 * A voice room on a phone, before joining (`lib/phone-room.ts`): who is in
 * there, on the same cards the call has, and one wide button where the call's
 * bar will be. Joining moves nobody.
 */
export function CallLobby({
  people,
  serverMutedPeerIds,
  selfUserId,
  mic,
  onJoin,
}: {
  people: readonly VoiceParticipant[];
  serverMutedPeerIds: readonly string[];
  selfUserId: string;
  /** What the button does to the microphone, or null when that is not certain. */
  mic: JoinMic | null;
  onJoin: () => void;
}) {
  const { t } = useTranslation();
  // Our own account in here from another device is still somebody inside.
  const entries = people.map((person) => ({
    ...rosterCardEntry(person),
    serverMuted: serverMutedPeerIds.includes(person.peerId),
    isSelf: person.userId === selfUserId,
  }));
  return (
    <section
      data-testid="call-lobby"
      className="flex h-full min-h-0 w-full flex-col bg-[color:var(--call-stage-bg)]"
    >
      <div className="min-h-0 flex-1">
        {entries.length > 0 ? (
          <RoomCards
            people={entries}
            youLabel={t("voice.tile.you")}
            phone={{ joining: true }}
          />
        ) : (
          <div className="flex h-full items-center justify-center">
            <EmptyState
              mascot="hello"
              title={t("call.phone.emptyTitle")}
              body={t("call.phone.emptyBody")}
            />
          </div>
        )}
      </div>
      <div className="shrink-0 px-3 pb-3 pt-1">
        {mic && (
          <p
            id="call-lobby-mic"
            data-testid="call-lobby-mic"
            className="pb-2 text-center text-xs text-text-secondary"
          >
            {t(MIC_LINE[mic])}
          </p>
        )}
        <Button
          size="lg"
          data-testid="call-lobby-join"
          aria-describedby={mic ? "call-lobby-mic" : undefined}
          className="h-[52px] w-full text-base"
          onClick={onJoin}
        >
          <Icon icon={Phone} kind="object" size="md" />
          {t("voice.join")}
        </Button>
      </div>
    </section>
  );
}

/**
 * The same line for a private call. The clock while they are here; the page
 * itself says "Chamando", so before that the line is what the conversation
 * always says there, until the chat covers the page.
 */
export function PrivateCallLine({
  voiceState,
  channelId,
  invited,
  subtitle,
  chatOpen,
}: {
  voiceState: VoiceState;
  channelId: string;
  /** Everybody in the conversation but us. */
  invited: readonly string[];
  subtitle: string;
  chatOpen: boolean;
}) {
  const { t } = useTranslation();
  const call = usePrivateCall(voiceState, invited);
  const group = invited.length > 1;
  const startedAt = voiceState.peerId
    ? callStartedAt(callStartKey(channelId, voiceState.peerId))
    : null;
  if (call.phase !== "talking" || (startedAt === null && !group)) {
    // One line: where they are says more than that we are calling.
    const note =
      call.phase === "calling" && call.busy.length > 0
        ? "call.phone.busy"
        : absentNote({
            phase: call.phase,
            declined: call.phase === "declined",
            met: call.phase === "left",
          });
    return <>{chatOpen && !group ? t(note) : subtitle}</>;
  }
  return (
    <span className="tabular-nums">
      {group &&
        t("call.phone.inCall", {
          count: onePerPerson(voiceState.occupancy[channelId] ?? []).length,
        })}
      {group && startedAt !== null && " · "}
      <CallDuration running={startedAt !== null} startedAt={startedAt} />
    </span>
  );
}

/** The page header's second line for the room: how many, how long, and how. */
export function PhoneRoomLine({
  count,
  callKey,
  listening,
}: {
  count: number;
  /** Our seat, for its clock. Null before joining. */
  callKey: string | null;
  listening: boolean;
}) {
  const { t } = useTranslation();
  const startedAt = callKey ? callStartedAt(callKey) : null;
  return (
    <span className="tabular-nums">
      {count > 0 ? t("call.phone.inCall", { count }) : t("call.phone.nobody")}
      {startedAt !== null && (
        <>
          {" · "}
          <CallDuration running startedAt={startedAt} />
        </>
      )}
      {listening && ` · ${t("voice.bar.listenOnly")}`}
    </span>
  );
}
