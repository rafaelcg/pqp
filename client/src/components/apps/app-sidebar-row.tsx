import { memo } from "react";
import type { Channel } from "@pqp/shared";
import { appGlyphFor } from "@/components/apps/app-icon";
import "@/components/apps/apps-strip.css";
import { Icon } from "@/components/ui/icon";
import { Tooltip } from "@/components/ui/tooltip";
import { UserAvatar } from "@/components/user/user-avatar";
import { useAppsConfig } from "@/hooks/use-apps-config";
import { useChannelNotificationLevel } from "@/hooks/use-notifications";
import { liveAppSession, requestAppOpen, useAppSessions } from "@/lib/apps/app-sessions-store";
import { sidebarAppRow, type SidebarAppRow } from "@/lib/apps/sidebar-model";
import { useTranslation } from "@/lib/i18n";
import { useRedesign } from "@/lib/redesign";
import { cn } from "@/lib/utils";

/**
 * A RUNNING APP, IN THE CHANNEL LIST (the new look only).
 *
 * The app runs in a channel, so it is a row under that channel: its icon, its
 * name, who is in, how many of how many. One press opens the channel and then
 * does what the live card's own button would do there: Entrar, Assistir when it
 * is full and can be watched, or back to the pane for somebody already in.
 * It never joins the channel's call.
 *
 * YELLOW, AND NOT THE MENTION'S YELLOW. In this list a mention is a red count at
 * the end of the channel's own row. An app is a separate, indented row with a
 * yellow icon tile and a name. Solid yellow is only the app YOU are in.
 *
 * The store holds the sessions of every channel of the open server this person
 * can view (the catch-up, then `channel-app` frames), so a channel nobody here
 * has opened has its row too.
 */

export type AppRowPerson = (userId: string) =>
  | { displayName: string; avatarUrl?: string | null }
  | undefined;

function useSidebarApp(channel: Channel, viewerId: string | null): SidebarAppRow | null {
  const { locale } = useTranslation();
  const redesign = useRedesign();
  const config = useAppsConfig(channel.serverId ?? null);
  const live = useAppSessions((state) => liveAppSession(state, channel.id));
  if (!redesign || !config.enabled || !live) {
    return null;
  }
  return sidebarAppRow({ live, apps: config.apps, viewerId, locale });
}

function useRowWords(row: SidebarAppRow | null, channelName: string) {
  const { t } = useTranslation();
  if (!row) {
    return { count: "", action: "", name: "" };
  }
  const count = row.max === null ? String(row.players) : t("apps.strip.countOf", { players: row.players, max: row.max });
  const spoken = row.max === null ? t("apps.strip.countOpen", { count: row.players }) : count;
  const action =
    row.action === "back"
      ? t("apps.card.backToApp")
      : row.action === "watch"
        ? t("apps.sidebar.watch")
        : row.action === "join"
          ? t("apps.sidebar.join")
          : t("apps.sidebar.see");
  return {
    count,
    action,
    name: `${t("apps.sidebar.running", { app: row.name, channel: channelName, size: spoken })}. ${action}`,
  };
}

export const AppSidebarRow = memo(function AppSidebarRow({
  channel,
  viewerId,
  person,
  onOpenChannel,
  folded = false,
}: {
  channel: Channel;
  viewerId: string | null;
  person: AppRowPerson;
  /** Selects the channel, and closes the drawer on a phone. */
  onOpenChannel: (channel: Channel) => void;
  /**
   * Its channel is hidden under a folded header: the row stands on its own
   * there, so it also says which channel. A muted channel keeps quiet.
   */
  folded?: boolean;
}) {
  const row = useSidebarApp(channel, viewerId);
  const words = useRowWords(row, channel.name);
  const muted = useChannelNotificationLevel(channel).level === "none";
  if (!row || (folded && muted && !row.seated)) {
    return null;
  }
  return (
    <div className={cn("app-row-in py-0.5", !folded && "pl-4")} data-channel-app={channel.id}>
      <Tooltip label={words.action} name={words.name} side="right">
        <button
          type="button"
          data-app-seated={row.seated ? "true" : undefined}
          onClick={() => {
            requestAppOpen(channel.id, row.sessionId);
            onOpenChannel(channel);
          }}
          className={cn(
            "flex min-h-[34px] w-full min-w-0 touch-manipulation items-center gap-2 rounded-[var(--radius-control)] py-[5px] pl-[5px] pr-2.5 text-left pointer-coarse:min-h-10",
            "transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[color:var(--list-row-ring)]",
            row.seated
              ? "bg-[color:var(--app-run-fill)] text-[color:var(--app-run-on)] hover:bg-[color:var(--app-run-fill-hover)] focus-visible:ring-[color:var(--app-run-on)]"
              : "bg-[color:var(--card-bg)] text-text hover:bg-[color:var(--card-row-hover)]",
            muted && !row.seated && "opacity-[var(--list-row-muted-opacity)]",
          )}
        >
          <span
            aria-hidden
            className={cn(
              "flex h-6 w-6 shrink-0 items-center justify-center rounded-[7px]",
              row.seated
                ? "bg-[color:var(--app-run-on)] text-[color:var(--app-run-fill)]"
                : "bg-[color:var(--app-run-fill)] text-[color:var(--app-run-on)]",
            )}
          >
            <Icon icon={appGlyphFor(row.icon)} size="sm" />
          </span>
          <span className={cn("flex min-w-0 items-baseline gap-1.5", folded && "flex-1")}>
            <span
              className={cn(
                "truncate text-sm font-semibold",
                // The app is the news; the channel's name gives way first.
                folded ? "max-w-[70%] shrink-0" : "min-w-0",
                !row.seated && "text-[color:var(--app-run-text)]",
              )}
            >
              {row.name}
            </span>
            {folded ? (
              <span
                className={cn(
                  "min-w-0 truncate text-xs",
                  !row.seated && "text-[color:var(--list-row-detail)]",
                )}
              >
                {channel.name}
              </span>
            ) : null}
          </span>
          {/* The name has the room first: the faces take what is left and the ones
              that do not fit wrap out of sight. */}
          {folded ? null : (
            <span
              aria-hidden
              className="flex h-5 min-w-0 flex-1 basis-0 flex-wrap items-center justify-end overflow-hidden"
            >
              {row.faces.map((userId, index) => {
                const known = person(userId);
                return known ? (
                  <UserAvatar
                    key={userId}
                    name={known.displayName}
                    avatarUrl={known.avatarUrl}
                    rounded="full"
                    className={cn("h-5 w-5", index > 0 && "-ml-1.5")}
                    fallbackClassName="bg-surface-3 text-[11px] text-text"
                  />
                ) : null;
              })}
            </span>
          )}
          <span className="shrink-0 text-xs font-medium tabular-nums">{words.count}</span>
        </button>
      </Tooltip>
    </div>
  );
});

/** The same row in the icons-only strip: a small tile under the channel's own. */
export const AppRailItem = memo(function AppRailItem({
  channel,
  viewerId,
  onOpenChannel,
}: {
  channel: Channel;
  viewerId: string | null;
  onOpenChannel: (channel: Channel) => void;
}) {
  const row = useSidebarApp(channel, viewerId);
  const words = useRowWords(row, channel.name);
  if (!row) {
    return null;
  }
  return (
    <Tooltip
      label={`${row.name}, ${words.count}`}
      detail={channel.name}
      name={words.name}
      side="right"
    >
      <button
        type="button"
        data-channel-app={channel.id}
        data-app-seated={row.seated ? "true" : undefined}
        onClick={() => {
          requestAppOpen(channel.id, row.sessionId);
          onOpenChannel(channel);
        }}
        className={cn(
          "app-row-in -mt-0.5 flex h-6 min-w-10 items-center justify-center gap-1 rounded-full px-1.5 text-[11px] font-semibold tabular-nums",
          "transition-colors duration-[var(--duration-fast)] motion-reduce:transition-none",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--list-row-ring)]",
          row.seated
            ? "bg-[color:var(--app-run-fill)] text-[color:var(--app-run-on)] hover:bg-[color:var(--app-run-fill-hover)]"
            : "bg-[color:var(--card-bg)] text-[color:var(--app-run-text)] hover:bg-[color:var(--card-row-hover)]",
        )}
      >
        <Icon icon={appGlyphFor(row.icon)} size="sm" className="h-3.5 w-3.5" />
        <span aria-hidden>{row.players}</span>
      </button>
    </Tooltip>
  );
});
