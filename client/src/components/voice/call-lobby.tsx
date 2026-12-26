import type { VoiceParticipant } from "@pqp/shared";
import { Phone } from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { CallDuration, rosterCardEntry } from "@/components/voice/call-stage";
import { RoomCards } from "@/components/voice/room-cards";
import { callStartedAt } from "@/components/dm/call-stage-state";
import { useTranslation } from "@/lib/i18n";

/**
 * A voice room on a phone, before joining (`lib/phone-room.ts`): who is in
 * there, on the same cards the call has, and one wide button where the call's
 * bar will be. Joining moves nobody.
 */
export function CallLobby({
  people,
  serverMutedPeerIds,
  selfUserId,
  onJoin,
}: {
  people: readonly VoiceParticipant[];
  serverMutedPeerIds: readonly string[];
  selfUserId: string;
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
        <Button
          size="lg"
          data-testid="call-lobby-join"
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
