import type { AppConfigEntry, AppSessionSummary } from "@pqp/shared";
import { isSeated } from "@/lib/apps/app-sessions-store";
import { APP_UNBOUNDED_PLAYERS, appText } from "@/lib/apps/card-model";

/** Faces drawn on a running app's row in the channel list. */
export const SIDEBAR_APP_FACES = 3;

/** What one press on the row does once its channel is open. */
export type AppOpenAction = "join" | "watch" | "back" | "see";

export interface SidebarAppRow {
  sessionId: string;
  name: string;
  icon: string;
  players: number;
  /** Null for an app with no ceiling: the row says how many are in, "of" nothing. */
  max: number | null;
  faces: string[];
  seated: boolean;
  action: AppOpenAction;
}

/** The same rule the strip and the card apply (`buildLiveStrip`). */
export function appOpenAction(
  live: AppSessionSummary,
  app: AppConfigEntry | undefined,
  viewerId: string | null,
): AppOpenAction {
  if (isSeated(live, viewerId)) {
    return "back";
  }
  if (live.players < (app?.players.max ?? APP_UNBOUNDED_PLAYERS)) {
    return "join";
  }
  return app?.players.spectators === true && app.shareAllowed === true ? "watch" : "see";
}

export function sidebarAppRow({
  live,
  apps,
  viewerId,
  locale,
}: {
  live: AppSessionSummary;
  apps: readonly AppConfigEntry[];
  viewerId: string | null;
  locale: string;
}): SidebarAppRow {
  const app = apps.find((one) => one.id === live.appId);
  const max = app?.players.max ?? APP_UNBOUNDED_PLAYERS;
  return {
    sessionId: live.id,
    name: app ? appText(app, locale, app.name) : live.appId,
    icon: app?.icon ?? "sparkles",
    players: live.players,
    max: max >= APP_UNBOUNDED_PLAYERS ? null : max,
    faces: live.participants.slice(0, SIDEBAR_APP_FACES).map((one) => one.userId),
    seated: isSeated(live, viewerId),
    action: appOpenAction(live, app, viewerId),
  };
}
