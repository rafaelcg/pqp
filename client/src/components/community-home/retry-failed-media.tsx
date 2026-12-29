import {
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type SyntheticEvent,
} from "react";
import type { CommunityHomeMedia } from "@pqp/shared";

/**
 * Lets a Baú picture or video that failed to load try again when the feed
 * brings the post again.
 *
 * The server hands out the same address for hours, so a refreshed feed usually
 * carries the very one that failed, and an `<img>` or `<video>` given an equal
 * `src` does nothing. This mounts the media afresh instead, once per delivery
 * and only after a failure: a video that is playing is never touched.
 */
export function RetryFailedMedia({
  media,
  children,
}: {
  media: CommunityHomeMedia;
  children: ReactNode;
}) {
  const failed = useRef(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (failed.current) {
      failed.current = false;
      setAttempt((n) => n + 1);
    }
  }, [media]);

  // Capture: a media element's error does not bubble. A subtitle track's
  // failure arrives here too and is not a reason to restart the video.
  function onErrorCapture(event: SyntheticEvent) {
    if (
      event.target instanceof HTMLImageElement ||
      event.target instanceof HTMLVideoElement
    ) {
      failed.current = true;
    }
  }

  return (
    <div key={attempt} className="contents" onErrorCapture={onErrorCapture}>
      {children}
    </div>
  );
}
