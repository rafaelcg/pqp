import type { FirstNightLiveCall } from "@pqp/shared";
import { Check, Copy, Share2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { StepView } from "@/components/onboarding/onboarding-flow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { updateServer } from "@/lib/api";
import { readFirstNight, type ActiveFirstNight } from "@/lib/first-night";
import { useTranslation } from "@/lib/i18n";
import { rememberInviteCode } from "@/lib/invite-paste-copy";
import { browserShareCapabilities } from "@/lib/share-handle";
import { shareInvite, shareInviteUrl } from "@/lib/share-invite";
import { track } from "@/lib/track";

/** Where the wizard is leaving for. */
export type FirstNightCall =
  | { kind: "own"; serverId: string; channelId: string }
  | { kind: "live"; serverId: string; channelId: string };

/** The count under the live call is a claim about now, so it is asked again. */
const LIVE_REFRESH_MS = 15_000;

/** A phone's share sheet is one tap from the group chat; a computer's is not. */
function sharesNatively(): boolean {
  return (
    typeof navigator.share === "function" &&
    (window.matchMedia?.("(pointer: coarse)").matches ?? false)
  );
}

/**
 * The first-night test's last screen (`docs/FIRST_NIGHT_TEST.md`): the room is
 * already there. One button sends its link, and once that is done the loud
 * button is the one into the call. A call with people in it shows underneath
 * only while there is one.
 */
export function useCrewStep({
  night,
  current,
  onEnterCall,
  onOther,
  onSkip,
}: {
  night: ActiveFirstNight | null;
  /** This step is the one on screen. */
  current: boolean;
  /** Rejects when the server could not be opened; the screen stays. */
  onEnterCall: (call: FirstNightCall) => Promise<void>;
  onOther: () => void;
  onSkip: () => void;
}): StepView {
  const { t, locale } = useTranslation();
  const room = night?.room ?? null;
  const [name, setName] = useState<string | null>(null);
  const savedName = useRef<string | null>(null);
  const [nameFailed, setNameFailed] = useState(false);
  const [sent, setSent] = useState<"copied" | "shared" | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [entering, setEntering] = useState<"own" | "live" | null>(null);
  const [openFailed, setOpenFailed] = useState(false);
  const [live, setLive] = useState<FirstNightLiveCall | null>(null);
  const [liveGone, setLiveGone] = useState(false);
  const [native] = useState(sharesNatively);

  useEffect(() => {
    if (!night) {
      return;
    }
    savedName.current = night.room.name;
    setName(night.room.name);
    setLive(night.liveCall);
    // The call's own "convidar" hands out this link too, not a second one.
    rememberInviteCode(
      night.room.serverId,
      night.room.inviteCode,
      Date.now(),
      night.room.voiceChannelId,
    );
  }, [night]);

  useEffect(() => {
    if (!current || !night) {
      return;
    }
    const timer = window.setInterval(() => {
      readFirstNight().then(
        (state) => {
          setLive(state?.liveCall ?? null);
          if (state?.liveCall) {
            setLiveGone(false);
          }
        },
        // Unknown is not "still there": a stale count is a made-up one.
        () => setLive(null),
      );
    }, LIVE_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [current, night]);

  async function saveName() {
    const next = name?.trim() ?? "";
    if (!room || next === savedName.current) {
      return;
    }
    if (next === "") {
      setName(savedName.current);
      return;
    }
    const before = savedName.current;
    savedName.current = next;
    setNameFailed(false);
    try {
      await updateServer(room.serverId, { name: next });
    } catch {
      savedName.current = before;
      setNameFailed(true);
    }
  }

  const url = room ? shareInviteUrl(window.location.origin, room.inviteCode, "onboarding") : "";

  async function send() {
    // First and with nothing awaited before it: Safari only lets a tap write
    // to the clipboard or open the sheet. Leaving the name field saves it.
    setCopyFailed(false);
    let outcome: "copied" | "shared" | "dismissed" | "failed";
    if (native) {
      outcome = await shareInvite("short", locale, url, browserShareCapabilities());
    } else {
      outcome = await navigator.clipboard.writeText(url).then(
        () => "copied" as const,
        () => "failed" as const,
      );
    }
    if (outcome === "copied" || outcome === "shared") {
      setSent(outcome);
      track("onboarding_invite_copied", { kind: outcome === "shared" ? "share" : "link" });
    } else if (outcome === "failed") {
      setCopyFailed(true);
    }
  }

  async function enter(call: FirstNightCall) {
    if (entering) {
      return;
    }
    setEntering(call.kind);
    setOpenFailed(false);
    try {
      await saveName();
      await onEnterCall(call);
      track("first_night_enter", { kind: call.kind });
    } catch {
      setOpenFailed(true);
      setEntering(null);
    }
  }

  async function enterLive() {
    if (!live || entering) {
      return;
    }
    setEntering("live");
    const now = await readFirstNight().then(
      (state) => state?.liveCall ?? null,
      () => live,
    );
    if (now?.channelId !== live.channelId) {
      // It emptied, or another room is the one with people now. Say what is
      // there and let them decide again.
      setLive(now);
      setLiveGone(now === null);
      setEntering(null);
      return;
    }
    setEntering(null);
    await enter({ kind: "live", serverId: now.serverId, channelId: now.channelId });
  }

  const busy = entering !== null;
  const SendIcon = native ? Share2 : Copy;

  return {
    eyebrow: t("onboarding.crew.eyebrow"),
    title: t("onboarding.crew.title"),
    description: t("onboarding.crew.description"),
    dismissible: !busy,
    onClose: onSkip,
    footer: (
      <>
        <Button variant="ghost" disabled={busy} data-crew-later="" onClick={onSkip}>
          {t("onboarding.crew.later")}
        </Button>
        <Button
          data-crew-enter=""
          variant={sent ? "default" : "secondary"}
          disabled={busy || !room}
          onClick={() =>
            room &&
            void enter({ kind: "own", serverId: room.serverId, channelId: room.voiceChannelId })
          }
        >
          {entering === "own" ? t("onboarding.you.entering") : t("onboarding.crew.enter")}
        </Button>
      </>
    ),
    body: (
      <div className="space-y-4 px-5 py-4">
        <div>
          <label className="block">
            <span className="mb-1.5 block text-xs font-medium text-text-secondary">
              {t("onboarding.crew.name")}
            </span>
            <Input
              data-crew-name=""
              value={name ?? ""}
              maxLength={100}
              disabled={busy}
              autoComplete="off"
              onChange={(event) => setName(event.target.value)}
              onBlur={() => void saveName()}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
            />
          </label>
          {nameFailed && (
            <p role="alert" className="mt-1.5 text-xs text-danger">
              {t("onboarding.crew.nameError")}
            </p>
          )}
        </div>

        <div>
          <Button
            data-crew-send=""
            variant={sent ? "secondary" : "default"}
            className="h-12 w-full text-base"
            disabled={busy || !room}
            onClick={() => void send()}
          >
            {sent ? (
              <Check key="sent" aria-hidden="true" className="animate-icon-swap h-4 w-4 text-success" />
            ) : (
              <SendIcon key="send" aria-hidden="true" className="h-4 w-4" />
            )}
            {sent
              ? t(sent === "copied" ? "onboarding.crew.copied" : "onboarding.crew.shared")
              : t(native ? "onboarding.crew.share" : "onboarding.crew.copy")}
          </Button>
          {/* Two lines kept, so nothing below moves when the sentence changes. */}
          <p
            aria-live="polite"
            className="mt-2 min-h-8 text-pretty text-xs leading-4 text-text-tertiary"
          >
            {sent
              ? t(sent === "copied" ? "onboarding.crew.copiedNote" : "onboarding.crew.sharedNote")
              : copyFailed
                ? t("onboarding.crew.copyFailed")
                : t("onboarding.crew.note")}
            {copyFailed && !sent && (
              <span className="mt-1 block select-all break-all font-mono text-text">{url}</span>
            )}
          </p>
        </div>

        {live && (
          <div
            data-crew-live={live.channelId}
            className="animate-door-reveal flex items-center gap-3 rounded-[calc(var(--radius-card)+4px)] border border-border bg-surface-1 px-3.5 py-3"
          >
            <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-success" />
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-text">
                {t("onboarding.crew.live.title")}
              </p>
              <p className="mt-0.5 truncate text-xs tabular-nums text-text-tertiary">
                {t("onboarding.crew.live.body", {
                  count: live.people,
                  channel: live.channelName,
                  server: live.serverName,
                })}
              </p>
            </div>
            <Button
              variant="secondary"
              data-crew-live-enter=""
              className="shrink-0"
              disabled={busy}
              onClick={() => void enterLive()}
            >
              {entering === "live"
                ? t("onboarding.you.entering")
                : t("onboarding.crew.live.action")}
            </Button>
          </div>
        )}
        {liveGone && !live && (
          <p role="status" className="text-xs text-text-tertiary">
            {t("onboarding.crew.live.gone")}
          </p>
        )}
        {openFailed && (
          <p role="alert" className="text-sm text-danger">
            {t("onboarding.ready.openError")}
          </p>
        )}

        <button
          type="button"
          data-crew-other=""
          disabled={busy}
          onClick={onOther}
          className="-mx-1 rounded-[var(--radius-control)] px-1 py-1 text-left text-xs text-text-secondary underline decoration-border-strong underline-offset-4 transition-colors hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
        >
          {t("onboarding.crew.other")}
        </button>
      </div>
    ),
  };
}
