import type { MessageAppSession } from "@pqp/shared";
import { memo, useCallback, useMemo, useState, type KeyboardEvent } from "react";
import { AppSessionCard, AppSessionSystemLine } from "@/components/apps/app-session-card";
import { useNow } from "@/hooks/use-now";
import { useAppsConfig } from "@/hooks/use-apps-config";
import {
  endedSessionById,
  focusAppPane,
  leaveAppSession,
  liveSessionById,
  requestAppJoin,
  useAppSessions,
} from "@/lib/apps/app-sessions-store";
import { buildCardModel, type CardPerson } from "@/lib/apps/card-model";
import { NUDGE_FRESH_MS } from "@pqp/shared";
import { useTranslation } from "@/lib/i18n";

/**
 * What a timeline message of kind `app_session` draws: the system line and, once
 * this tab knows the server's apps and its live sessions, the card. Until then
 * (or with `apps` off for the server) only the line, which says what the plain
 * body says, so a conversation never shows a card it cannot back up.
 */

export interface AppSessionPeople {
  displayName?: string | null;
  username?: string | null;
  avatarUrl?: string | null;
}

export interface AppSessionTimelineRowProps {
  messageId: string;
  channelId: string;
  serverId: string | null;
  createdAt: string;
  authorName: string;
  /** The viewer started it. */
  mine?: boolean;
  /**
   * The session the message carries (`message.appSession`). `undefined` is a
   * message without the field (an API that predates it, a bubble this client
   * built): the line alone, no card. `null` is a session retained away.
   */
  appSession: MessageAppSession | null | undefined;
  viewerId: string | null;
  /** The server's roster, for names and pictures. */
  authors?: ReadonlyMap<string, AppSessionPeople>;
  registerRow?: (messageId: string, node: HTMLElement | null) => void;
  /** The transcript's one tab stop is on this row. */
  isActive?: boolean;
  onFocusRow?: () => void;
  /** The list's arrow keys: every row must pass them on or focus gets stuck. */
  onNavigate?: (event: KeyboardEvent<HTMLElement>, messageId: string) => void;
}

export const AppSessionTimelineRow = memo(function AppSessionTimelineRow({
  messageId,
  channelId,
  serverId,
  createdAt,
  authorName,
  mine = false,
  appSession,
  viewerId,
  authors,
  registerRow,
  isActive = false,
  onFocusRow,
  onNavigate,
}: AppSessionTimelineRowProps) {
  const { locale } = useTranslation();
  const config = useAppsConfig(serverId);
  const carriedId = appSession?.id ?? null;
  const live = useAppSessions((state) =>
    carriedId ? liveSessionById(state, channelId, carriedId) : undefined,
  );
  const ended = useAppSessions((state) =>
    carriedId ? endedSessionById(state, carriedId) : undefined,
  );
  const sessionId = live?.id ?? null;
  const join = useAppSessions((state) => (sessionId ? state.join.get(sessionId) : undefined));
  const online = useAppSessions((state) => state.online);
  const offlineSince = useAppSessions((state) => state.offlineSince);
  const loaded = useAppSessions((state) => (serverId ? state.loadedServers.has(serverId) : false));

  // A second for the handoff countdown, half a minute for "há N min", and
  // nothing for a card with nothing that counts.
  const now = useNow(live ? (live.handoff ? 1000 : 30_000) : null);

  const [fresh] = useState(() => {
    const age = Date.now() - Date.parse(createdAt);
    return Number.isFinite(age) && age >= -NUDGE_FRESH_MS && age < NUDGE_FRESH_MS;
  });

  const person = useCallback(
    (userId: string): CardPerson | undefined => {
      const known = authors?.get(userId);
      if (!known) {
        return undefined;
      }
      return {
        userId,
        displayName: known.displayName || known.username || "?",
        avatarUrl: known.avatarUrl ?? null,
      };
    },
    [authors],
  );

  const app = useMemo(
    () =>
      config.apps.find(
        (one) => one.id === (live?.appId ?? appSession?.appId ?? ended?.appId),
      ),
    [config.apps, live?.appId, appSession?.appId, ended?.appId],
  );

  const model = useMemo(
    () =>
      config.enabled && loaded && appSession !== undefined
        ? buildCardModel({
            message: { authorName, createdAt },
            session: appSession ?? null,
            live,
            ended,
            app,
            viewerId,
            person,
            join,
            online,
            offlineSince,
            now,
            locale,
          })
        : null,
    [
      config.enabled,
      loaded,
      appSession,
      authorName,
      createdAt,
      live,
      ended,
      app,
      viewerId,
      person,
      join,
      online,
      offlineSince,
      now,
      locale,
    ],
  );

  return (
    <div
      ref={(node) => registerRow?.(messageId, node)}
      data-message-id={messageId}
      data-testid="app-session-row"
      tabIndex={isActive ? 0 : -1}
      onFocus={onFocusRow}
      onKeyDown={(event) => onNavigate?.(event, messageId)}
      className="rounded-md px-5 pb-1 pt-3 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-signal/60 redesign:focus-visible:ring-accent"
    >
      <div className="flex flex-col gap-2 md:pl-12">
        <AppSessionSystemLine name={authorName} mine={mine} />
        {model ? (
          <AppSessionCard
            model={model}
            fresh={fresh}
            onJoin={
              sessionId
                ? (options) => requestAppJoin(sessionId, options)
                : undefined
            }
            onLeave={sessionId ? () => leaveAppSession(sessionId) : undefined}
            onFocusApp={sessionId ? () => focusAppPane(sessionId) : undefined}
          />
        ) : null}
      </div>
    </div>
  );
});
