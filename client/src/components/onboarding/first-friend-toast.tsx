import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { TOAST_CLOSE, TOAST_SURFACE } from "@/components/ui/toast";
import { UserAvatar } from "@/components/user/user-avatar";
import { ApiError, fetchMembers, type ServerMember } from "@/lib/api";
import { browserStorage } from "@/lib/arrival";
import {
  awaitedRoom,
  firstFriend,
  friendCheckEvery,
  stopAwaiting,
  type AwaitedRoom,
} from "@/lib/first-night";
import { useTranslation } from "@/lib/i18n";
import { playCue } from "@/lib/sounds";
import { cn } from "@/lib/utils";

/** Counted from when the tab is looked at, not from when it was drawn. */
const SHOW_MS = 20_000;

/**
 * "Bia chegou na tua sala": once, for the room the first-night test made, when
 * the first person who is not its owner joins it. The DM toast's card and the
 * call's own join sound; no permission is asked for and nothing is pushed.
 *
 * The person who sent the link is usually in another window pasting it, so the
 * card waits for them: it only starts leaving once the tab is visible.
 */
export function FirstFriendToast({
  userId,
  inRoomCall,
  callOccupants,
  onEnterCall,
}: {
  userId: string;
  /** The voice channel this account is seated in, or null. */
  inRoomCall: string | null;
  /** People seated per voice channel: a new one is a reason to look now. */
  callOccupants: (channelId: string) => number;
  onEnterCall: (serverId: string, channelId: string) => void;
}) {
  const { t } = useTranslation();
  // Mounted when the wizard closes, so the room it just wrote down is there.
  const [room, setRoom] = useState<AwaitedRoom | null>(() =>
    awaitedRoom(browserStorage(), userId),
  );
  const [friend, setFriend] = useState<ServerMember | null>(null);
  const seated = useRef(inRoomCall);
  seated.current = inRoomCall;
  const occupants = room ? callOccupants(room.voiceChannelId) : 0;

  useEffect(() => {
    if (!room || friend) {
      return;
    }
    let stopped = false;
    let timer = 0;
    const look = async () => {
      try {
        const { members } = await fetchMembers(room.serverId);
        const first = firstFriend(members, userId);
        if (stopped) {
          return;
        }
        if (first) {
          setFriend(first);
          // In that call already, the join played it.
          if (seated.current !== room.voiceChannelId) {
            playCue("voiceJoin");
          }
          return;
        }
      } catch (error) {
        if (stopped) {
          return;
        }
        if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
          // The room is gone. Nobody is coming.
          stopAwaiting(browserStorage(), userId);
          setRoom(null);
          return;
        }
      }
      timer = window.setTimeout(() => void look(), friendCheckEvery(Date.now() - room.at));
    };
    void look();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [room, friend, userId, occupants]);

  useEffect(() => {
    if (!friend) {
      return;
    }
    let timer = 0;
    const seen = () => {
      if (document.visibilityState !== "visible" || timer) {
        return;
      }
      stopAwaiting(browserStorage(), userId);
      timer = window.setTimeout(() => setRoom(null), SHOW_MS);
    };
    seen();
    document.addEventListener("visibilitychange", seen);
    return () => {
      document.removeEventListener("visibilitychange", seen);
      window.clearTimeout(timer);
    };
  }, [friend, userId]);

  if (!room || !friend) {
    return null;
  }

  return (
    <div
      role="status"
      data-first-friend={friend.id}
      className={cn(
        TOAST_SURFACE,
        "animate-toast-in pointer-events-auto fixed inset-x-3 top-[calc(env(safe-area-inset-top)+64px)] z-40 flex items-center gap-3 p-3 sm:inset-x-auto sm:right-4 sm:top-[max(1rem,env(safe-area-inset-top))] sm:w-80",
      )}
    >
      <UserAvatar
        name={friend.displayName}
        avatarUrl={friend.avatarUrl}
        className="h-10 w-10 shrink-0"
        fallbackClassName="bg-accent text-sm text-on-accent"
        rounded="full"
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold text-text">
          {t("onboarding.crew.arrived.title", { name: friend.displayName })}
        </p>
        {inRoomCall !== room.voiceChannelId && (
          <Button
            size="sm"
            className="mt-2"
            data-first-friend-enter=""
            onClick={() => {
              onEnterCall(room.serverId, room.voiceChannelId);
              setRoom(null);
            }}
          >
            {t("onboarding.crew.arrived.cta")}
          </Button>
        )}
      </div>
      <button
        type="button"
        aria-label={t("dmToast.dismiss")}
        className={cn(TOAST_CLOSE, "self-start")}
        onClick={() => setRoom(null)}
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </button>
    </div>
  );
}
