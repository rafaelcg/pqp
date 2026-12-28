/**
 * The desktop shell's "my window is minimised or hidden", for the video
 * delivery rule (`remote-video-delivery.ts`).
 *
 * The shell runs with background throttling off, so `document.visibilityState`
 * never says "hidden" there. In a browser, or a shell from before this, there
 * is nothing to watch and nothing changes.
 *
 * THE FAILURE TO AVOID IS A FROZEN PICTURE, so "hidden" needs both the flag
 * (`desktop_hidden_video_pause`) and the shell's word, and anything the page
 * itself sees that means somebody is there (window focus, a pointer or key,
 * full screen, the document becoming visible) drops it until the shell reports
 * again. Unknown is never hidden.
 */
import { fetchShareConfig } from "./api";
import { onConfigRefresh } from "./config-refresh";
import { getDesktop } from "./desktop";

const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown"] as const;

export function watchShellWindowHidden(
  onChange: (hidden: boolean) => void,
): () => void {
  const desktop = getDesktop();
  if (!desktop?.onWindowHiddenChange || typeof window === "undefined") {
    return () => {};
  }

  let stopped = false;
  let enabled = false;
  let shellSays = false;
  /** Bumped by anything newer than the question asked on load. */
  let news = 0;
  let reported = false;

  function apply() {
    const hidden = !stopped && enabled && shellSays;
    if (hidden !== reported) {
      reported = hidden;
      onChange(hidden);
    }
  }

  function heard(hidden: boolean) {
    news += 1;
    shellSays = hidden;
    apply();
  }

  function someoneIsThere(event?: Event) {
    // A script's own events say nothing about the window.
    if (event && event.isTrusted === false) {
      return;
    }
    heard(false);
  }

  const onDocumentChange = () => {
    if (document.visibilityState === "visible") {
      heard(false);
    }
  };

  async function loadFlag() {
    try {
      const config = await fetchShareConfig();
      enabled = config.desktopHiddenVideoPause === true;
      apply();
    } catch {
      // An older API or a network blip: keep what was there.
    }
  }

  const unsubscribe = desktop.onWindowHiddenChange(heard);
  const asked = news;
  void desktop.getWindowHidden?.().then(
    (hidden) => {
      if (news === asked) {
        heard(hidden === true);
      }
    },
    () => {},
  );
  void loadFlag();
  const stopRefresh = onConfigRefresh(() => void loadFlag());

  // Not in the capture phase: only the window's own focus, not a field's.
  window.addEventListener("focus", someoneIsThere);
  for (const type of INPUT_EVENTS) {
    window.addEventListener(type, someoneIsThere, true);
  }
  document.addEventListener("fullscreenchange", someoneIsThere);
  document.addEventListener("visibilitychange", onDocumentChange);

  return () => {
    stopped = true;
    unsubscribe();
    stopRefresh();
    window.removeEventListener("focus", someoneIsThere);
    for (const type of INPUT_EVENTS) {
      window.removeEventListener(type, someoneIsThere, true);
    }
    document.removeEventListener("fullscreenchange", someoneIsThere);
    document.removeEventListener("visibilitychange", onDocumentChange);
  };
}
