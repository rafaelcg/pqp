import { useState } from "react";
import {
  SettingsGroup,
  SettingsInlineStatus,
  SettingsLinkRow,
  SettingsNotice,
  SettingsSwitchRow,
  useInlineSave,
} from "@/components/settings/kit";
import { Button } from "@/components/ui/button";
import { useTranslation } from "@/lib/i18n";
import { setYearRecapOptedOut, useYearRecapConfig } from "@/lib/year-recap";

/**
 * The Retrospectiva's switch. Here all year, in season or not: what it stops
 * is the counting, and that runs every day. While there is a year to open it
 * also opens it, for whoever put the card in Conversas away.
 */
export function YearRecapGroup({
  viewerId,
  onOpen,
}: {
  viewerId: string;
  onOpen?: () => void;
}) {
  const { t } = useTranslation();
  const { config, failed, retry } = useYearRecapConfig(viewerId);
  const save = useInlineSave();
  /** What was just asked for, shown until the server has answered the last press. */
  const [asked, setAsked] = useState<boolean | null>(null);
  const on = asked ?? (config ? !config.optedOut : false);

  async function choose(next: boolean) {
    setAsked(next);
    await save.run(
      () => setYearRecapOptedOut(viewerId, !next),
      t("settings.privacy.yearRecap.saveFailed"),
    );
    setAsked((now) => (now === next ? null : now));
  }

  return (
    <SettingsGroup
      id="year-recap"
      title={t("settings.privacy.yearRecap.title")}
      description={t("settings.privacy.yearRecap.description")}
    >
      {failed ? (
        <SettingsNotice
          tone="warning"
          inGroup
          action={
            <Button size="sm" variant="secondary" onClick={retry}>
              {t("yearRecap.retry")}
            </Button>
          }
        >
          {t("settings.privacy.yearRecap.loadFailed")}
        </SettingsNotice>
      ) : (
        <SettingsSwitchRow
          id="year-recap-count"
          label={t("settings.privacy.yearRecap.count.label")}
          description={t("settings.privacy.yearRecap.count.hint")}
          checked={on}
          disabled={!config}
          onCheckedChange={(next) => void choose(next)}
          status={
            save.state.kind === "idle" ? undefined : <SettingsInlineStatus state={save.state} />
          }
        />
      )}
      {config?.available && on && onOpen ? (
        <SettingsLinkRow
          id="year-recap-open"
          label={t("settings.privacy.yearRecap.open", { year: config.year })}
          onClick={onOpen}
        />
      ) : null}
    </SettingsGroup>
  );
}
