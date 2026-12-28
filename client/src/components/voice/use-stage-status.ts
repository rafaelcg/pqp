import { useEffect, useState } from "react";
import type { VoiceState } from "@/hooks/use-voice";
import {
  callReconnect,
  socketIsDown,
  type CallReconnect,
} from "@/lib/call-reconnect";
import type { RealtimeStatus } from "@/lib/realtime";

/** True only once `value` has been true for `ms`; false at once. */
export function useSettled(value: boolean, ms: number): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!value) {
      setSettled(false);
      return;
    }
    const timer = window.setTimeout(() => setSettled(true), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return value && settled;
}

function useOnline(): boolean {
  const [online, setOnline] = useState(() => navigator.onLine !== false);
  useEffect(() => {
    const read = () => setOnline(navigator.onLine !== false);
    window.addEventListener("online", read);
    window.addEventListener("offline", read);
    return () => {
      window.removeEventListener("online", read);
      window.removeEventListener("offline", read);
    };
  }, []);
  return online;
}

/** `callReconnect` for the call on screen. No `connection`, no answer. */
export function useCallReconnect(
  voiceState: Pick<VoiceState, "status" | "remotePeers" | "usingSfu">,
  connection: RealtimeStatus | undefined,
): CallReconnect | null {
  const online = useOnline();
  const [dropped, setDropped] = useState(false);
  const down = connection !== undefined && socketIsDown(connection);
  const { status } = voiceState;
  useEffect(() => {
    if (status === "connected") {
      setDropped(down);
    } else if (status === "idle") {
      setDropped(false);
    }
  }, [status, down]);
  if (connection === undefined) {
    return null;
  }
  return callReconnect({
    connection,
    voiceStatus: status,
    dropped,
    peerStates: voiceState.remotePeers.map((peer) => peer.connectionState),
    usingSfu: voiceState.usingSfu,
    online,
  });
}
