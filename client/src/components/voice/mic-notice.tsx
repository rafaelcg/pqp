import { useEffect, useState } from "react";
import { CornerCard } from "@/components/layout/corner-card";
import { Button } from "@/components/ui/button";
import { requestSettingsSection } from "@/lib/settings-request";
import { useTranslation } from "@/lib/i18n";

type MicNoticeKind = "lost" | "muted-by-system";

/**
 * The card for a microphone that is not reaching the call and the call could
 * not fix by itself (`VoiceState.micNotice`, set by `recoverMic`):
 *
 * - `lost`: it stopped and reopening it failed. The person is silent while the
 *   mute button still reads "unmuted", so this has to be seen.
 * - `muted-by-system`: a reopened capture came back muted too, which is a
 *   headset switch, an OS privacy switch or a phone call, not a fault. Quiet,
 *   and says where to unmute; it goes away on its own when the source does.
 *
 * Drawn with the bar's other notices (`MicFallbackNotice`, `AudioHealthNotice`)
 * in the call bar's own row, so it shows on a collapsed stage and in an
 * audio-only call, where the stage's notice strip (`VoiceNoticeBar`) is never
 * drawn. Closing it is remembered per kind until the state clears.
 */
export function MicNotice({
  kind,
  visible = true,
}: {
  kind: MicNoticeKind | null;
  /** False while the call chrome is hidden (idle auto-hide). */
  visible?: boolean;
}) {
  const { t } = useTranslation();
  const [dismissed, setDismissed] = useState<MicNoticeKind | null>(null);
  // Held past `kind` going null so the exit animation keeps its sentence.
  const [shown, setShown] = useState(kind);
  useEffect(() => {
    if (kind) {
      setShown(kind);
    } else {
      // Gone: the next time it comes up it is a new problem and is shown.
      setDismissed(null);
    }
  }, [kind]);

  if (!shown) {
    return null;
  }
  const lost = shown === "lost";

  return (
    <CornerCard
      layout="inline"
      open={visible && kind !== null && dismissed !== kind}
      onClose={() => setDismissed(shown)}
      label={t(lost ? "voice.micNotice.lostTitle" : "voice.micNotice.mutedTitle")}
      dismissLabel={t("featureHint.dismiss")}
      dataAttribute="voice-mic-notice"
      title={t(lost ? "voice.micNotice.lostTitle" : "voice.micNotice.mutedTitle")}
      body={t(lost ? "voice.micNotice.lostBody" : "voice.micNotice.mutedBody")}
      footer={
        lost ? (
          <Button
            size="sm"
            variant="ghost"
            className="rounded-full px-4"
            onClick={() => requestSettingsSection("voice")}
          >
            {t("voice.notice.micFallbackSwitch")}
          </Button>
        ) : undefined
      }
    />
  );
}
