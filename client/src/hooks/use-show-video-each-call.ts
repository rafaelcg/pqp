import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { CallSplitPreference } from "@/lib/call-split";

/**
 * "Hide video" ends with the call it was pressed in.
 *
 * `callKey` is the voice channel of the seat, or the channel being looked at
 * for somebody watching without one. A reconnect keeps the seat's channel, so
 * it keeps the video hidden; hanging up, joining or switching rooms changes it.
 * Nothing is written: `saveCallSplit` never stores a hidden video.
 */
export function useShowVideoEachCall(
  callKey: string,
  setPreference: Dispatch<SetStateAction<CallSplitPreference>>,
): void {
  useEffect(() => {
    setPreference((previous) =>
      previous.collapsed === "stage"
        ? { ...previous, collapsed: "none" }
        : previous,
    );
  }, [callKey, setPreference]);
}
