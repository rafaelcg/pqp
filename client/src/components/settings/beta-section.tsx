import { SettingsGroup, SettingsSwitchRow } from "@/components/settings/kit";
import { useTranslation } from "@/lib/i18n";
import {
  setRedesignChoice,
  useRedesign,
  useRedesignSwitchKind,
} from "@/lib/redesign";

/**
 * Configurações, Beta: switches for things still being tested, each one this
 * person's own choice on this device.
 *
 * Novo visual is the redesign toggle (`lib/redesign.ts`). It applies at once,
 * with no save step, like the theme does. Where the runtime flag gives everybody
 * the new layout, the same switch turns only the layout off and on, and is
 * named for that.
 */
export function BetaSection() {
  const { t } = useTranslation();
  const redesign = useRedesign();
  const kind = useRedesignSwitchKind();
  return (
    <div className="flex flex-col gap-6" data-testid="beta-settings">
      <SettingsGroup id="beta-switches">
        <SettingsSwitchRow
          id="beta-redesign"
          label={
            kind === "look"
              ? t("settings.beta.redesign.label")
              : t("settings.beta.layout.label")
          }
          description={
            kind === "look"
              ? t("settings.beta.redesign.description")
              : kind === "layout"
                ? t("settings.beta.layout.description")
                : t("settings.beta.layout.descriptionPqp")
          }
          checked={redesign}
          onCheckedChange={setRedesignChoice}
        />
      </SettingsGroup>
    </div>
  );
}
