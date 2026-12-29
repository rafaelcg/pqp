import { yearRecapSeason } from "@pqp/shared";
import { memo, useState } from "react";
import { deferredPanel } from "@/components/deferred";
import { isHintSeen, rememberHint } from "@/lib/hints";
import { useYearRecapConfig } from "@/lib/year-recap";

const YearRecapCard = deferredPanel(() =>
  import("./year-recap-card").then((m) => ({ default: m.YearRecapCard })),
);

/**
 * The way in: a card on top of the Conversas list, while there is a year to
 * open and until it is put away. Outside December and January it asks the
 * server nothing.
 *
 * A year still running and the same year finished are two cards: putting the
 * first away in December must not hide the real one in January.
 */
export const YearRecapEntry = memo(function YearRecapEntry({
  viewerId,
  name,
  onOpen,
}: {
  viewerId: string;
  name: string;
  onOpen: () => void;
}) {
  const season = yearRecapSeason();
  const { config } = useYearRecapConfig(season.open ? viewerId : null);
  const [hidden, setHidden] = useState<string | null>(null);
  const key = `pqp:year-recap:${viewerId}:${season.year}${season.final ? "" : ":running"}`;
  if (
    !season.open ||
    !config?.available ||
    config.year !== season.year ||
    hidden === key ||
    isHintSeen(key)
  ) {
    return null;
  }
  return (
    <YearRecapCard
      name={name}
      year={config.year}
      lastDay={config.lastDay}
      running={!season.final}
      onOpen={onOpen}
      onHide={() => {
        rememberHint(key);
        setHidden(key);
      }}
    />
  );
});
