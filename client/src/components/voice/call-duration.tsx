import { useEffect, useState } from "react";
import { formatCallDuration } from "@/components/dm/call-stage-state";
import { useTranslation } from "@/lib/i18n";

/**
 * The call clock. It ticks in this component so a speaking or roster update
 * does not have to republish the whole dock just to advance "0:07".
 */
export function CallDuration({
  running,
  startedAt,
  className,
}: {
  running: boolean;
  startedAt: number | null;
  className?: string;
}) {
  const { t } = useTranslation();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running || startedAt === null) {
      return;
    }
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running, startedAt]);
  if (!running || startedAt === null) {
    return null;
  }
  return (
    <span className={className} aria-label={t("call.stage.duration")}>
      {formatCallDuration(now - startedAt)}
    </span>
  );
}
