import type { JamInstrument } from "@pqp/shared";
import { Check, Hash, Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { RadioGroup } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { fetchForwardDestinations } from "@/lib/api";
import { bidiClean } from "@/lib/bidi";
import { useTranslation, type MessageKey } from "@/lib/i18n";
import {
  chatInviteBody,
  chatInviteTextMax,
  pickChatInviteChannel,
  type ChatInvitePlace,
} from "@/lib/jam-chat-invite";
import { trackJamFunnel } from "@/lib/jam-funnel";
import { jamSongShareUrl } from "@/lib/jam-share";
import { sendShareMessage, type ShareResult } from "@/lib/jam-share-send";
import { cn } from "@/lib/utils";
import { SongLine, type JamInviteSubject } from "./jam-invite";
import "./jam.css";

/**
 * "Chama a galera", for a song started in a server's Jam channel.
 *
 * Shown once, right after the person sends the FIRST part of a NEW song there
 * (`jam-studio.tsx`, the "done" screen). The public songs of the Jam site get the
 * same title, picture and card from `JamInviteCard` (a public link to copy or hand
 * to the phone's share sheet); a channel song has no public page, so what this
 * offers instead is the thing that works for it: a line in the server's own chat,
 * with the song's link beside it, which the chat draws as the song's card
 * (`jam-link-card.tsx`) and anybody in the server opens in one tap.
 *
 * NOTHING IS POSTED WITHOUT THE TAP. The line is written for the person
 * ("Botei uma música na Jam: {title}. Falta a tua parte.") and is theirs to edit,
 * the channel is the server's main chat unless they change it (`pickChatInviteChannel`,
 * only channels they may write in), and "Avisar a galera" sends it through the same
 * socket frame as a message they typed (`sendShareMessage`), as THEIR message. "Agora
 * não" closes the card; the song stays open to everybody either way.
 *
 * Funnel (`lib/jam-funnel.ts`, flag-gated and fire-and-forget): `invite_shown` when it
 * is drawn, `invite_sent` when the message went.
 */

type Phase = "idle" | "sending" | "sent";

const ERROR_KEY: Record<Extract<ShareResult, { ok: false }>["reason"], MessageKey> = {
  offline: "jam.share.error.offline",
  timeout: "jam.share.error.timeout",
  "rate-limited": "jam.share.error.rateLimited",
  "slow-mode": "jam.share.error.slowMode",
  "no-access": "jam.share.error.noAccess",
  automod: "jam.share.error.automod",
  other: "jam.share.error.other",
};

export interface JamChatInviteSong {
  id: string;
  title: string;
  artist: string | null;
  joinMode: JamInviteSubject["joinMode"];
  wantedInstruments: readonly JamInstrument[];
  instruments: readonly JamInstrument[];
}

export function JamChatInviteCard({
  serverId,
  channelId,
  song,
  onDismiss,
  quiet = false,
  className,
}: {
  serverId: string;
  /** The Jam channel the song is in (the link names it). */
  channelId: string;
  song: JamChatInviteSong;
  /** "Agora não": the card is closed. */
  onDismiss: () => void;
  /** Another step is the screen's one primary button (`DoneOverlay`'s "another part"): this one is secondary. */
  quiet?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  const title = bidiClean(song.title);
  const url = useMemo(
    () =>
      jamSongShareUrl(typeof window === "undefined" ? "" : window.location.origin, {
        serverId,
        channelId,
        songId: song.id,
      }),
    [serverId, channelId, song.id],
  );
  const [text, setText] = useState(() => t("jam.chatInvite.text", { title }));
  const [places, setPlaces] = useState<ChatInvitePlace[] | null>(null);
  const [placeId, setPlaceId] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [failure, setFailure] = useState<Extract<ShareResult, { ok: false }>["reason"] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  const shown = useRef(false);
  useEffect(() => {
    if (!shown.current) {
      shown.current = true;
      trackJamFunnel("invite_shown", { serverId, props: { surface: "chat_invite" } });
    }
  }, [serverId]);

  useEffect(() => {
    let cancelled = false;
    fetchForwardDestinations(serverId).then(
      (answer) => {
        if (cancelled) {
          return;
        }
        const writable = answer.channels
          .filter((channel) => channel.type === "text")
          .map((channel) => ({ id: channel.id, name: channel.name }));
        setPlaces(writable);
        setPlaceId((before) => before ?? pickChatInviteChannel(writable)?.id ?? null);
      },
      () => {
        if (!cancelled) {
          setLoadFailed(true);
          setPlaces([]);
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [serverId]);

  const place = places?.find((one) => one.id === placeId) ?? null;
  const max = chatInviteTextMax(url);

  async function send() {
    if (!place || phase !== "idle") {
      return;
    }
    setPhase("sending");
    setFailure(null);
    const result = await sendShareMessage(place.id, chatInviteBody(text, url));
    if (result.ok) {
      setPhase("sent");
      trackJamFunnel("invite_sent", { serverId, props: { surface: "chat_invite" } });
    } else {
      setPhase("idle");
      setFailure(result.reason);
    }
  }

  return (
    <section
      aria-label={t("jam.invite.title")}
      data-jam-chat-invite=""
      data-phase={phase}
      className={cn(
        "jam-invite-in flex w-full flex-col gap-3 rounded-[var(--radius-panel)] border border-border bg-surface-1 p-4 text-left",
        className,
      )}
    >
      <div>
        <h3 className="font-display text-xl font-extrabold text-text">{t("jam.invite.title")}</h3>
        <p className="mt-0.5 text-[13px] text-text-secondary [text-wrap:pretty]">{t("jam.chatInvite.hint")}</p>
      </div>
      <SongLine
        subject={{
          id: song.id,
          title: song.title,
          coverUrl: null,
          artist: song.artist,
          joinMode: song.joinMode,
          wantedInstruments: song.wantedInstruments,
          instruments: song.instruments,
        }}
        kind="open"
        needs={[]}
      />

      {phase === "sent" ? (
        <p
          role="status"
          data-jam-chat-invite-sent=""
          className="flex items-center gap-2 rounded-[var(--radius-control)] bg-surface-2 px-3 py-2.5 text-sm font-semibold text-text"
        >
          <Check className="h-4 w-4 shrink-0 text-accent" strokeWidth={3} aria-hidden />
          {t("jam.chatInvite.sent", { channel: place?.name ?? "" })}
        </p>
      ) : (
        <>
          <label className="flex flex-col gap-1.5 text-xs font-semibold text-text-secondary">
            {t("jam.chatInvite.messageLabel")}
            <Textarea
              rows={3}
              value={text}
              maxLength={max}
              disabled={phase === "sending"}
              onChange={(event) => setText(event.target.value)}
              className="min-h-0 text-[15px] font-normal leading-snug"
              data-jam-chat-invite-text=""
            />
          </label>
          <p
            className="-mt-1 select-all break-all text-[13px] leading-snug text-text-secondary"
            data-jam-chat-invite-link=""
            aria-label={t("jam.invite.linkLabel")}
          >
            {url}
          </p>

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1" data-jam-chat-invite-where="">
            {places === null ? (
              <span className="flex items-center gap-2 text-sm text-text-secondary" role="status">
                <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" aria-hidden />
                {t("jam.chatInvite.loading")}
              </span>
            ) : place ? (
              <span className="flex min-w-0 items-center gap-1 text-sm text-text-secondary">
                {t("jam.chatInvite.in")}
                <span className="flex min-w-0 items-center gap-0.5 font-semibold text-text">
                  <Hash className="h-3.5 w-3.5 shrink-0" aria-hidden />
                  <span className="truncate" data-jam-chat-invite-channel="">
                    {place.name}
                  </span>
                </span>
              </span>
            ) : (
              <span className="text-sm text-text-secondary" role="status">
                {loadFailed ? t("jam.chatInvite.loadFailed") : t("jam.chatInvite.noPlace")}
              </span>
            )}
            {places !== null && places.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-9 rounded-full px-3"
                aria-expanded={choosing}
                onClick={() => setChoosing((open) => !open)}
                disabled={phase === "sending"}
                data-jam-chat-invite-change=""
              >
                {t("jam.chatInvite.change")}
              </Button>
            )}
          </div>

          {choosing && places !== null && (
            <div className="max-h-44 overflow-y-auto" data-jam-chat-invite-places="">
              <RadioGroup<string>
                label={t("jam.chatInvite.pick")}
                variant="list"
                value={placeId ?? ""}
                onValueChange={(next) => {
                  setPlaceId(next);
                  setFailure(null);
                  setChoosing(false);
                }}
                options={places.map((one) => ({ value: one.id, label: `#${one.name}` }))}
              />
            </div>
          )}

          {failure && (
            <p role="alert" className="text-[13px] font-semibold text-danger" data-jam-chat-invite-error="">
              {t(ERROR_KEY[failure])}
            </p>
          )}

          <Button
            variant={quiet ? "secondary" : "default"}
            className="h-12 gap-2 rounded-full text-base"
            onClick={() => void send()}
            disabled={!place || phase === "sending"}
            data-jam-chat-invite-send=""
          >
            {phase === "sending" && <Loader2 className="h-[18px] w-[18px] animate-spin motion-reduce:animate-none" aria-hidden />}
            {t("jam.chatInvite.send")}
          </Button>
          <Button
            variant="ghost"
            className="-mt-1 h-10 rounded-full text-text-secondary"
            onClick={onDismiss}
            disabled={phase === "sending"}
            data-jam-chat-invite-later=""
          >
            {t("jam.chatInvite.later")}
          </Button>
        </>
      )}
    </section>
  );
}
