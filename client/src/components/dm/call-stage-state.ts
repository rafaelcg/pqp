/**
 * The call stage's decisions, as pure functions.
 *
 * Everything here answers a stage or bookkeeping question without touching the
 * DOM, so the rules the stage lives by — whether it is worth expanding at all,
 * where the self-preview snaps, how long the call has run — can be pinned in a
 * Node test instead of only being observable through a browser.
 *
 * Who is large and who is a chip is the other half, and it lives in
 * `components/voice/stage-layout.ts`.
 */

/**
 * Whether the stage has a picture worth owning the room: a camera (ours or
 * someone else's) or a screen share. Voice-only occupancy is not a picture.
 * Music on the stage is also not this: it is a clip, and counting it here
 * swaps the composer dock for the overlay bar and listener strip.
 */
export function hasWatchableVideo(input: {
  localCameraOn: boolean;
  remoteHasCamera: boolean;
  screenShareCount: number;
}): boolean {
  return (
    input.localCameraOn ||
    input.remoteHasCamera ||
    input.screenShareCount > 0
  );
}

/**
 * The presenter's own share is a picture before the roster says so.
 * `screenSharePeerIds` is the server's list, and it arrives a frame later
 * than the local capture. Counting only that list left the stage collapsed
 * for the whole wait, so "You are presenting" never mounted.
 */
export function sharePeerIdsIncludingLocal(
  peerIds: readonly string[],
  localPeerId: string | null,
  localSharing: boolean,
): string[] {
  if (!localSharing || !localPeerId || peerIds.includes(localPeerId)) {
    return [...peerIds];
  }
  return [...peerIds, localPeerId];
}

/**
 * The expanded stage is for watching something, for an outgoing ring, or,
 * under the redesign, for the room itself (`showsRoomView`). Otherwise
 * voice-only occupancy stays a slim bar. Collapsing is a user choice
 * remembered for the session.
 *
 * `hasVideo` is live cameras and shares only (`hasWatchableVideo`). Do not
 * pass music: "Assistir na tela" keeps the composer dock.
 */
export function shouldShowExpandedStage(
  hasVideo: boolean,
  userCollapsed: boolean,
  ringing = false,
  roomView = false,
): boolean {
  return (hasVideo || ringing || roomView) && !userCollapsed;
}

/**
 * THE ROOM IS THE PICTURE, under the redesign. Joining a server voice channel
 * opens the stage with a card per person even when nobody publishes, the way
 * every other voice app draws a call: the old slim bar over the transcript
 * read as "the call has no screen" to people who came from Discord.
 *
 * Only where there is room and nothing else owns the stage. Not a DM or group
 * call (later), not a watch party's room, which has its own chrome, not under
 * a phone's width, where the slim bar is the call.
 *
 * The music clip on the stage is a picture like a share: the room keeps its
 * cards and its dock around it (`planRoomStage` counts the clip as a screen).
 * Only where there is no room view does the clip take the whole picture pane
 * (`isMusicPictureOnlyStage`).
 */
export function showsRoomView(input: {
  redesign: boolean;
  serverCall: boolean;
  watchParty: boolean;
  wide: boolean;
}): boolean {
  return input.redesign && input.serverCall && !input.watchParty && input.wide;
}

/**
 * Music on the stage with nobody publishing. The clip owns the picture
 * pane; mute, hang up and the faces stay in the composer dock. Cameras,
 * a share, an outgoing ring or a watch party still take the overlay chrome.
 */
export function isMusicPictureOnlyStage(input: {
  musicOnStage: boolean;
  hasLiveVideo: boolean;
  ringing?: boolean;
  watchPartyChrome?: boolean;
}): boolean {
  return (
    input.musicOnStage &&
    !input.hasLiveVideo &&
    !input.ringing &&
    !input.watchPartyChrome
  );
}

/**
 * HOW MUCH OF THE WINDOW A SELF-SIZED STAGE TAKES.
 *
 * Only for the case where nothing has dragged the divider: once the pane
 * owns the size, `clampSplit` does, and this is not consulted.
 *
 * Under the stage sit the music bar, the call dock and the message box,
 * about 300px of furniture that cannot shrink, because the call lives in
 * the composer. Two thirds of the window above that leaves no transcript at
 * all on a laptop and cuts the composer off at the bottom edge. A camera or
 * a screen share earns the room anyway. An album cover does not: it is a
 * square, it says the same thing in 38svh, and a picture-only stage is by
 * definition the case where nobody is publishing.
 *
 * The SHORT rule is capped so `STAGE_COLUMN_RESERVE_PX` of the window is
 * left for the header above and the composer below, because on a short
 * window that furniture cannot shrink and the message box went off the
 * bottom edge.
 *
 * The TALL rule keeps `68svh` for a camera or a share on any window 720px
 * tall or more: that is a product rule with its own e2e assertions behind
 * it (`call-split-layout.spec.ts` checks the stage is exactly 68svh of the
 * window before anybody drags the divider, and `dm-call-video-stage.spec.ts`
 * checks a 1:1 call gives the remote person at least half the viewport),
 * so it is not given the 300px reserve, which costs 12px of it at 900px.
 * It carries a smaller one, `STAGE_TALL_RESERVE_PX`: what sits outside the
 * stage while a picture is up (the channel header above it, the chat
 * header and the message box below it; the call controls are on the stage
 * itself), which is 32% of a 720px window and so never binds there. Below
 * that, a desktop window down to the shell's 600px minimum or a laptop
 * with a panel, the bare `68svh` put the message box off the bottom edge
 * during a screen share ("aparece tanta informação que o resto fica
 * cortado", a Linux desktop report, Oct 2026). Now the stage gives way and
 * the box stays on screen.
 */
/**
 * Written out rather than built, both of them, because Tailwind generates a
 * utility only for a class string it can SEE in the source. A rule assembled
 * from a template literal produces no CSS at all and the element falls back
 * to whatever it inherits, which here would be no height rule whatsoever.
 */
export const STAGE_HEIGHT_TALL =
  "h-[min(68svh,calc(100svh-230px))] min-h-[280px]";
const STAGE_HEIGHT_SHORT =
  "h-[min(38svh,calc(100svh-300px))] max-h-[420px] min-h-[220px]";

/** What the short rule keeps clear for the header above and the composer below. */
export const STAGE_COLUMN_RESERVE_PX = 300;

/**
 * What the tall rule keeps clear while a picture is up. Must stay at or under
 * 32% of 720px (230.4), so a window that tall or taller still gets a clean
 * `68svh`; the test holds it there.
 */
export const STAGE_TALL_RESERVE_PX = 230;

/**
 * The tall rule less the chat's music bar (`--chat-music-h`, set by the call
 * split), and never under half. For a phone held sideways with the controls
 * floating on the picture: the picture keeps its height and the chat takes
 * what is left, except that a playing track's bar would push the message
 * box off the screen.
 */
const STAGE_HEIGHT_TALL_LESS_MUSIC =
  "h-[max(calc(max(68svh,280px)_-_var(--chat-music-h,0px)),calc(max(68svh,280px)_/_2))]";

/**
 * A shared screen on an upright phone, under the redesign. The screen is wide
 * and the phone is not, so the tall rule was half black bars over a sliver of
 * chat; this fits the picture with its controls and gives the rest back.
 */
const STAGE_HEIGHT_PHONE_SHARE =
  "redesign:portrait:max-md:h-[40svh] redesign:portrait:max-md:min-h-[240px]";

export function stageHeightClass(input: {
  anyVideo: boolean;
  musicPictureOnly: boolean;
  /** The chat's music bar is under a sideways picture. */
  musicGivesWay?: boolean;
  /** A shared screen is what the stage is showing. */
  screenShare?: boolean;
}): string {
  if (!input.anyVideo || input.musicPictureOnly) {
    return STAGE_HEIGHT_SHORT;
  }
  if (input.musicGivesWay) {
    return STAGE_HEIGHT_TALL_LESS_MUSIC;
  }
  return input.screenShare
    ? `${STAGE_HEIGHT_TALL} ${STAGE_HEIGHT_PHONE_SHARE}`
    : STAGE_HEIGHT_TALL;
}

/** Prefix so a camera solo does not collide with that peer's screen share. */
export function cameraSoloId(personKey: string): string {
  return `camera:${personKey}`;
}

export function isCameraSoloId(soloId: string | null): boolean {
  return soloId !== null && soloId.startsWith("camera:");
}

export function personKeyFromCameraSoloId(soloId: string): string | null {
  return soloId.startsWith("camera:") ? soloId.slice("camera:".length) : null;
}

/** "0:07", "12:41", "1:05:09" — a call timer, never a timestamp. */
export function formatCallDuration(elapsedMs: number): string {
  const total = Math.max(0, Math.floor(elapsedMs / 1000));
  const seconds = total % 60;
  const minutes = Math.floor(total / 60) % 60;
  const hours = Math.floor(total / 3600);
  const two = (n: number) => String(n).padStart(2, "0");
  return hours > 0
    ? `${hours}:${two(minutes)}:${two(seconds)}`
    : `${minutes}:${two(seconds)}`;
}

export type PipCorner = "tl" | "tr" | "bl" | "br";

/**
 * Where a dragged self-preview should snap when released: whichever corner is
 * nearest to where the pointer let go, measured inside the stage's box.
 */
export function nearestCorner(
  x: number,
  y: number,
  width: number,
  height: number,
): PipCorner {
  const left = x < width / 2;
  const top = y < height / 2;
  if (top) {
    return left ? "tl" : "tr";
  }
  return left ? "bl" : "br";
}

/**
 * Whether the stage starts collapsed for a conversation — remembered for the
 * session, per conversation, so mid-call readers who tucked the call away once
 * are not asked to do it again every render or navigation.
 *
 * A module-level map rather than localStorage on purpose: "I want to read chat
 * during THIS call" is a session-length preference, not an account setting.
 */
const collapsedByConversation = new Map<string, boolean>();

export function isStageCollapsed(conversationId: string): boolean {
  return collapsedByConversation.get(conversationId) ?? false;
}

export function rememberStageCollapsed(
  conversationId: string,
  collapsed: boolean,
): void {
  collapsedByConversation.set(conversationId, collapsed);
}

/**
 * The pinned stage tile, session-scoped per channel the same way collapse is.
 *
 * The value is a tile id (`stage-layout.ts`), so a share and a camera can both
 * be pinned and the pin survives that person turning the other one on. Null is
 * the default: the grid treats every publisher equally until somebody says
 * otherwise.
 */
const pinnedByChannel = new Map<string, string | null>();

export function stagePinnedKey(channelId: string): string | null {
  return pinnedByChannel.get(channelId) ?? null;
}

export function rememberStagePinnedKey(
  channelId: string,
  key: string | null,
): void {
  pinnedByChannel.set(channelId, key);
}

/**
 * When this call started, keyed by the join (`channelId:peerId`) rather than by
 * the conversation: the server mints a fresh peer id per join, so a rejoined
 * call restarts its clock while collapse/expand and navigation — which remount
 * the component but not the call — keep it.
 */
const startedAt = new Map<string, number>();

export function callStartKey(channelId: string, peerId: string): string {
  return `${channelId}:${peerId}`;
}

export function markCallStarted(key: string, now: number): number {
  const existing = startedAt.get(key);
  if (existing !== undefined) {
    return existing;
  }
  // One live call per client: anything else in the map is a finished call's
  // stale entry. Dropping them here keeps the map from growing for the session.
  startedAt.clear();
  startedAt.set(key, now);
  return now;
}

export function callStartedAt(key: string): number | null {
  return startedAt.get(key) ?? null;
}
