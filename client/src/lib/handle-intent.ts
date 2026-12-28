import {
  normalizeJoinRef,
  parseDiscordTemplateCode,
  WATCH_PARTY_WAITLIST_SOURCES,
  type WatchPartyWaitlistSource,
} from "@pqp/shared";
import { parseAppRoute } from "./app-route";

/**
 * Intentions that have to survive a sign-up. Three are described here; the
 * create intent (a `/vem` CTA, `?import=discord`) and the invite link's
 * `?ref=` tag, further down, are the same shape with their own reasons.
 *
 * THIS IS THE INVITE BUG AGAIN, in two new shapes. `signedOutRedirectPath`
 * already fixed the version where somebody clicks an invite link, signs up, and
 * lands on an empty hub with the code thrown away — see `lib/app-route.ts`, and
 * note that the fix there works because the intent is IN THE PATH and the path
 * is what Clerk is handed. Neither of these two is in the path:
 *
 *  - CLAIM. Somebody types `neymar` into `pqp.gg/garanta`, likes what they see,
 *    and hits sign-up. The word they typed exists only in a React state that a
 *    hosted auth round trip destroys. Without this they arrive at `/app` with an
 *    auto-generated handle and no memory of the name that brought them.
 *  - ADD. Somebody opens `pqp.gg/@rafa` and hits "Me adiciona no pqp". They have
 *    no account. After signing up they should end up connected to Rafa, which is
 *    the entire reason Rafa shared the link — and the reason this feature can
 *    grow at all.
 *  - JOIN. Somebody opens `pqp.gg/c/valorant-brasil` and hits "Entrar na
 *    comunidade". Same shape as ADD one level up: the thing they came for is a
 *    room, and landing them in an empty hub after they asked to walk into a
 *    specific one is the exact failure `signedOutRedirectPath` was written to
 *    fix for invites. A community slug cannot ride in the path — `/app/c/<slug>`
 *    is not a route this build has, and inventing one would put a public
 *    identifier into the app's own URL space — so it travels the same way the
 *    other two do.
 *
 * A SLUG IS NOT A HANDLE, and the storage does not care. All three values are
 * short opaque strings whose validity only the API can rule on; the TTL, the
 * consume-on-read and the storage-denied behaviour are identical, so they share
 * the machinery and differ only in their key.
 *
 * WHY LOCALSTORAGE. `sessionStorage` survives a same-tab redirect, but not every
 * Clerk configuration is a same-tab redirect: a modal is one tab, a hosted page
 * is a navigation, and an OAuth provider can hand the session back in a new one.
 * `localStorage` is the only store that covers all three.
 *
 * WHY A TTL. `localStorage` is forever, and forever is wrong for an intention.
 * Without an expiry, somebody who abandons a signup in March gets an unexplained
 * friend request sent on their behalf in July. An hour is longer than any signup
 * takes and shorter than anybody's memory of having started one.
 *
 * Every function tolerates storage being denied (Safari private mode, an
 * embedded webview) by doing nothing. Failing closed means the intent is lost,
 * which costs one extra click; failing open would mean acting on somebody's
 * behalf without a record of them asking.
 */

const CLAIM_KEY = "pqp:pending-handle-claim";
const ADD_KEY = "pqp:pending-handle-add";
const JOIN_KEY = "pqp:pending-community-join";

/** Long enough for a slow signup, short enough not to be a surprise later. */
export const HANDLE_INTENT_TTL_MS = 60 * 60 * 1000;

interface StoredIntent {
  handle: string;
  at: number;
}

type WritableStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function write(
  storage: WritableStorage | null,
  key: string,
  handle: string,
  now: number,
): void {
  if (!storage || !handle) {
    return;
  }
  try {
    storage.setItem(key, JSON.stringify({ handle, at: now } satisfies StoredIntent));
  } catch {
    // Storage denied. One extra click is the whole cost.
  }
}

/**
 * Read and CONSUME. Never a plain read: both of these cause an action, and an
 * intent that survives the action it caused is an action that repeats — a
 * friend request re-sent on every page load, a handle re-claimed on every
 * reload and spending the rename cooldown doing it.
 */
function take(
  storage: WritableStorage | null,
  key: string,
  now: number,
): string | null {
  if (!storage) {
    return null;
  }
  let raw: string | null;
  try {
    raw = storage.getItem(key);
    if (raw !== null) {
      storage.removeItem(key);
    }
  } catch {
    return null;
  }
  return parseStored(raw, now);
}

/**
 * Read WITHOUT consuming. Only for questions that cause nothing: "will the
 * app open the Discord paste after onboarding?" decides how many dots the age
 * gate draws, and asking it must not spend the intent it asks about.
 */
function peek(
  storage: Pick<Storage, "getItem"> | null,
  key: string,
  now: number,
): string | null {
  if (!storage) {
    return null;
  }
  try {
    return parseStored(storage.getItem(key), now);
  } catch {
    return null;
  }
}

function parseStored(raw: string | null, now: number): string | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== "object" ||
      typeof (parsed as StoredIntent).handle !== "string" ||
      typeof (parsed as StoredIntent).at !== "number"
    ) {
      return null;
    }
    const intent = parsed as StoredIntent;
    if (now - intent.at > HANDLE_INTENT_TTL_MS) {
      return null;
    }
    return intent.handle || null;
  } catch {
    // User-writable storage. Anything unreadable is "no intent".
    return null;
  }
}

export function stashHandleClaim(
  storage: WritableStorage | null,
  handle: string,
  now: number = Date.now(),
): void {
  write(storage, CLAIM_KEY, handle, now);
}

export function takeHandleClaim(
  storage: WritableStorage | null,
  now: number = Date.now(),
): string | null {
  return take(storage, CLAIM_KEY, now);
}

export function stashAddIntent(
  storage: WritableStorage | null,
  handle: string,
  now: number = Date.now(),
): void {
  write(storage, ADD_KEY, handle, now);
}

export function takeAddIntent(
  storage: WritableStorage | null,
  now: number = Date.now(),
): string | null {
  return take(storage, ADD_KEY, now);
}

/**
 * The community somebody asked to walk into, stashed before Clerk takes over.
 *
 * The value is a SLUG and never an id — the public page deliberately never had
 * one to give (see `publicCommunitySchema`), so the app resolves it behind auth
 * through `lookupCommunityBySlug` before it can join anything. That is not an
 * extra hop to optimise away later: it is what keeps a stranger from ever
 * holding an identifier the API would accept.
 */
export function stashJoinIntent(
  storage: WritableStorage | null,
  slug: string,
  now: number = Date.now(),
): void {
  write(storage, JOIN_KEY, slug, now);
}

export function takeJoinIntent(
  storage: WritableStorage | null,
  now: number = Date.now(),
): string | null {
  return take(storage, JOIN_KEY, now);
}

/**
 * The waiting community, WITHOUT spending it. For the first run's shape
 * only: somebody who came through a community's link already has a room to
 * go to, so the wizard must not open on "create your own server". Asking
 * must not use up the intent the arrival effect acts on.
 */
export function peekJoinIntent(
  storage: Pick<Storage, "getItem"> | null,
  now: number = Date.now(),
): string | null {
  return peek(storage, JOIN_KEY, now);
}

// ------------------------------------------------------- live channel

const LIVE_CHANNEL_KEY = "pqp:pending-live-channel";

const CHANNEL_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * LIVE CHANNEL. Somebody watched a community's watch party in the signed-out
 * live preview (`lib/live-preview.ts`) and tapped "create an account". The
 * JOIN intent (or the invite path) gets them into the community; this one
 * says WHICH channel to open once they are in, so they land back on the film
 * they were watching rather than wherever the server's landing would put
 * them. A channel id, because the preview had to hold one to play anything.
 *
 * Read with `peekLiveChannelIntent` when the landing is chosen, and spent with
 * `takeLiveChannelIntent` only once it has actually been used: a stash that
 * names a channel of a server the person has not joined yet must survive
 * until they have.
 */
export function stashLiveChannelIntent(
  storage: WritableStorage | null,
  channelId: string,
  now: number = Date.now(),
): void {
  if (CHANNEL_ID_PATTERN.test(channelId)) {
    write(storage, LIVE_CHANNEL_KEY, channelId.toLowerCase(), now);
  }
}

export function peekLiveChannelIntent(
  storage: Pick<Storage, "getItem"> | null,
  now: number = Date.now(),
): string | null {
  const stored = peek(storage, LIVE_CHANNEL_KEY, now);
  return stored && CHANNEL_ID_PATTERN.test(stored) ? stored : null;
}

export function takeLiveChannelIntent(
  storage: WritableStorage | null,
  now: number = Date.now(),
): string | null {
  const stored = take(storage, LIVE_CHANNEL_KEY, now);
  return stored && CHANNEL_ID_PATTERN.test(stored) ? stored : null;
}

/**
 * `?add=rafa` on any `/app` URL.
 *
 * The public profile's CTA sends people to `/app?add=<handle>` when they are
 * already signed in — no storage round trip needed for that case, and a URL is
 * the honest way to express "this navigation means something". Only the shape is
 * checked here; whether the handle exists is the API's answer.
 */
export function addIntentFromSearch(search: string): string | null {
  const raw = new URLSearchParams(search).get("add");
  if (!raw) {
    return null;
  }
  const handle = raw.replace(/^@+/, "").toLowerCase();
  return /^[a-z0-9][a-z0-9_.-]{1,18}[a-z0-9]$/.test(handle) ? handle : null;
}

/** The storage this module wants, or null where there is none. */
export function intentStorage(): WritableStorage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

// ------------------------------------------------------- create / import

/**
 * CREATE. The community somebody came to make, which is the fourth intention a
 * sign-up has to carry. `pqp.gg/vem` sells "paste your Discord template and the
 * room is born here", its buttons are sign-up buttons, and a campaign link can
 * say the same thing with `?import=discord`. What they came for lives inside
 * the create-server dialog after sign-up and after onboarding, three screens
 * that never mention it; without this the Discord import, the one thing the
 * page was about, is two menus away.
 *
 * ONE INTENT, TWO SPELLINGS IN THE URL, ONE STASH:
 *
 *  - `?import=discord` (also `1`, `true`) opens Create community on the
 *    Discord paste step and skips the onboarding's "create or join?" step.
 *    `?import=<code>` or `?import=discord.new/<code>` also pre-fills the paste
 *    box. This is what every CTA writes (`createIntentHref`).
 *  - `?create=discord` is the same intent, the spelling `/vem` shipped with
 *    first; still read so a link already shared keeps working.
 *  - `?create=new` opens it on the name field, and only when there is no
 *    onboarding to run: that step IS a name field.
 *
 * `source` is null when the intent is the door alone. When it is set it is a
 * `discord.new` link built from a code `parseDiscordTemplateCode` accepted, so
 * nothing the visitor typed into the URL reaches the paste box verbatim.
 * Anything else is no intent, because this string arrives from a URL anybody
 * can type.
 */
export interface CreateIntent {
  mode: "name" | "import";
  source: string | null;
}

const CREATE_KEY = "pqp:pending-create-community";

/** The stored value for `?create=new`. Too short to be a template code. */
const CREATE_NAME = "new";
/** The stored value for the import door with no template named. */
const CREATE_IMPORT_ANY = "discord";

/** The query parameters this intent is read from, for the URL clean-up. */
export const CREATE_INTENT_PARAMS = ["import", "create"] as const;

function importFromValue(raw: string | null): CreateIntent | null {
  const value = raw?.trim() ?? "";
  if (value === "") {
    return null;
  }
  if (["discord", "1", "true"].includes(value.toLowerCase())) {
    return { mode: "import", source: null };
  }
  const code = parseDiscordTemplateCode(value);
  return code
    ? { mode: "import", source: `https://discord.new/${code}` }
    : null;
}

function createFromValue(raw: string | null): CreateIntent | null {
  if (raw === CREATE_NAME) {
    return { mode: "name", source: null };
  }
  return raw === CREATE_IMPORT_ANY ? { mode: "import", source: null } : null;
}

/**
 * The intent on a URL: `?import=` first, then `?create=`. Null when neither
 * carries one that makes sense.
 */
export function createIntentFromSearch(search: string): CreateIntent | null {
  const params = new URLSearchParams(search);
  return importFromValue(params.get("import")) ?? createFromValue(params.get("create"));
}

/** The `/app` URL that carries `intent` through a sign-up. */
export function createIntentHref(intent: CreateIntent): string {
  if (intent.mode === "name") {
    return `/app?create=${CREATE_NAME}`;
  }
  const code = intent.source ? parseDiscordTemplateCode(intent.source) : null;
  return `/app?import=${code ?? CREATE_IMPORT_ANY}`;
}

export function stashCreateIntent(
  storage: WritableStorage | null,
  intent: CreateIntent,
  now: number = Date.now(),
): void {
  write(
    storage,
    CREATE_KEY,
    intent.mode === "name" ? CREATE_NAME : (intent.source ?? CREATE_IMPORT_ANY),
    now,
  );
}

/**
 * The waiting intent, WITHOUT spending it. For questions that cause nothing:
 * the age gate draws two dots or four depending on whether the Discord paste
 * opens after onboarding, and asking must not use up the intent it asks about.
 */
export function peekCreateIntent(
  storage: Pick<Storage, "getItem"> | null,
  now: number = Date.now(),
): CreateIntent | null {
  const stored = peek(storage, CREATE_KEY, now);
  if (!stored) {
    return null;
  }
  return createFromValue(stored) ?? importFromValue(stored);
}

export function takeCreateIntent(
  storage: WritableStorage | null,
  now: number = Date.now(),
): CreateIntent | null {
  const stored = take(storage, CREATE_KEY, now);
  if (!stored) {
    return null;
  }
  return createFromValue(stored) ?? importFromValue(stored);
}

/**
 * Stash the page's intent at boot, whatever the page. Runs before routing so
 * a campaign link to `/app?import=discord` survives the sign-in redirect,
 * which keeps the path and drops the query (`signedOutRedirectPath`).
 */
export function rememberCreateIntentFromLocation(
  storage: WritableStorage | null,
  location: Pick<Location, "search">,
  now: number = Date.now(),
): void {
  const intent = createIntentFromSearch(location.search);
  if (intent) {
    stashCreateIntent(storage, intent, now);
  }
}

// ------------------------------------------------------- invite link ?ref=

const INVITE_REF_KEY = "pqp:pending-invite-ref";

/**
 * REF. `/app/invite/<code>?ref=discord` tells the server which link brought a
 * join (see `shareInviteUrl`). Signed out, the sign-in redirect keeps the
 * invite path and drops the query, so the tag is stashed at boot together
 * with the code it came on, and read back only for that same code.
 * Consumed on read like every other intent here.
 */
export function rememberInviteRefFromLocation(
  storage: WritableStorage | null,
  location: Pick<Location, "search" | "pathname">,
  now: number = Date.now(),
): void {
  const target = parseAppRoute(location.pathname);
  if (target?.kind !== "invite") {
    return;
  }
  stashInviteRef(
    storage,
    target.code,
    new URLSearchParams(location.search).get("ref"),
    now,
  );
}

/**
 * Keep a tag for `code`. Also how a join that FAILED puts back the tag it
 * took, so the retry (the join panel, which the failure opens with the code in
 * it) still sends it.
 */
export function stashInviteRef(
  storage: WritableStorage | null,
  code: string,
  rawRef: string | null,
  now: number = Date.now(),
): void {
  const ref = normalizeJoinRef(rawRef);
  if (ref && code && !code.includes(" ")) {
    // A code is base64url and a ref is `[a-z0-9_-]`, so a space cannot
    // appear in either and splits them unambiguously.
    write(storage, INVITE_REF_KEY, `${code} ${ref}`, now);
  }
}

/**
 * The tag to send with a join through `code`: the URL's own `?ref=` first,
 * otherwise one stashed for this exact code. The stash is consumed either way.
 */
export function takeInviteRef(
  storage: WritableStorage | null,
  code: string,
  search: string,
  now: number = Date.now(),
): string | null {
  const stashed = take(storage, INVITE_REF_KEY, now);
  const fromUrl = normalizeJoinRef(new URLSearchParams(search).get("ref"));
  if (fromUrl) {
    return fromUrl;
  }
  if (!stashed) {
    return null;
  }
  const [stashedCode, stashedRef] = stashed.split(" ");
  return stashedCode === code ? normalizeJoinRef(stashedRef) : null;
}

// ------------------------------------------------- watch party waitlist

/**
 * WAITLIST. `pqp.gg/watch-party` sells watch parties and its button is a
 * sign-up button, so the thing the visitor came for (the waitlist) lives
 * behind an auth round trip and an onboarding that never mentions it. Same
 * shape as CREATE: `?intent=watch-party-waitlist` on the `/app` URL, stashed
 * at boot and on the click, consumed once the account exists and onboarding
 * is out of the way, which opens the waitlist dialog on the server the
 * person is looking at (or on the "no server yet" ending).
 *
 * `intent` is a parameter name chosen to carry more than one campaign later.
 * Only this exact value means anything; anything else is no intent.
 */
export const WATCH_PARTY_WAITLIST_INTENT = "watch-party-waitlist";
export const INTENT_PARAM = "intent";
const WAITLIST_KEY = "pqp:pending-watch-party-waitlist";

/** The `/app` URL every waitlist CTA points at. */
export const WATCH_PARTY_WAITLIST_HREF = `/app?${INTENT_PARAM}=${WATCH_PARTY_WAITLIST_INTENT}`;

/**
 * WHICH PAGE SENT IT. `pqp.gg/streamers` uses the same intent with one more
 * parameter, `&from=streamers`, so the row it ends in carries `source:
 * "streamers"` and the operator can tell a streamer's request from the
 * sidebar teaser's (`WATCH_PARTY_WAITLIST_SOURCES`). Not `src` or `ref`: those
 * name the link that brought somebody to the SITE (`lib/acquisition.ts`, an
 * outreach link's `?ref=`), and this names the page whose button they pressed.
 * A value the list does not name is no marker, never an error: the intent
 * still opens the dialog.
 */
export const WAITLIST_SOURCE_PARAM = "from";

/** The `/app` URL the streamers page's button points at. */
export const STREAMERS_WAITLIST_HREF = `${WATCH_PARTY_WAITLIST_HREF}&${WAITLIST_SOURCE_PARAM}=streamers`;

function waitlistSourceFrom(raw: string | null | undefined): WatchPartyWaitlistSource | null {
  return (WATCH_PARTY_WAITLIST_SOURCES as readonly string[]).includes(raw ?? "")
    ? (raw as WatchPartyWaitlistSource)
    : null;
}

export function waitlistIntentFromSearch(search: string): boolean {
  return (
    new URLSearchParams(search).get(INTENT_PARAM) === WATCH_PARTY_WAITLIST_INTENT
  );
}

/** The page marker on a waitlist intent URL, or null (also with no intent). */
export function waitlistSourceFromSearch(search: string): WatchPartyWaitlistSource | null {
  if (!waitlistIntentFromSearch(search)) {
    return null;
  }
  return waitlistSourceFrom(new URLSearchParams(search).get(WAITLIST_SOURCE_PARAM));
}

/**
 * The marker to send, once the app has both the URL and the stash in hand.
 * The URL, when it carries the intent, is the whole answer: a plain
 * `/watch-party` button must not inherit a streamer marker an earlier visit
 * left in the stash within the hour. Only a URL with no intent at all (the
 * sign-in redirect dropped the query) falls back to the stash.
 */
export function waitlistSourceFor(
  search: string,
  stashed: { source: WatchPartyWaitlistSource | null } | null,
): WatchPartyWaitlistSource | null {
  return waitlistIntentFromSearch(search)
    ? waitlistSourceFromSearch(search)
    : (stashed?.source ?? null);
}

/**
 * Stored as the intent's own value, with the marker after a colon when there
 * is one (`watch-party-waitlist:streamers`), so one key carries both and an
 * old stash with no marker reads exactly as it always did.
 */
export function stashWaitlistIntent(
  storage: WritableStorage | null,
  now: number = Date.now(),
  source: WatchPartyWaitlistSource | null = null,
): void {
  write(
    storage,
    WAITLIST_KEY,
    source ? `${WATCH_PARTY_WAITLIST_INTENT}:${source}` : WATCH_PARTY_WAITLIST_INTENT,
    now,
  );
}

/** The waiting intent and its marker, consumed; null when there is none. */
export function takeWaitlistIntentWithSource(
  storage: WritableStorage | null,
  now: number = Date.now(),
): { source: WatchPartyWaitlistSource | null } | null {
  const stored = take(storage, WAITLIST_KEY, now);
  if (stored === WATCH_PARTY_WAITLIST_INTENT) {
    return { source: null };
  }
  const prefix = `${WATCH_PARTY_WAITLIST_INTENT}:`;
  if (stored?.startsWith(prefix)) {
    return { source: waitlistSourceFrom(stored.slice(prefix.length)) };
  }
  return null;
}

export function takeWaitlistIntent(
  storage: WritableStorage | null,
  now: number = Date.now(),
): boolean {
  return takeWaitlistIntentWithSource(storage, now) !== null;
}

/** At boot, before routing: the sign-in redirect keeps the path, drops the query. */
export function rememberWaitlistIntentFromLocation(
  storage: WritableStorage | null,
  location: Pick<Location, "search">,
  now: number = Date.now(),
): void {
  if (waitlistIntentFromSearch(location.search)) {
    stashWaitlistIntent(storage, now, waitlistSourceFromSearch(location.search));
  }
}

// ------------------------------------------------------- Jam beta list

/**
 * JAM BETA. `jam.pqp.gg` while it is closed (and a clip's link) sells the beta,
 * and its button is a sign-up button, so the popup the visitor came for lives
 * behind an auth round trip and an onboarding that never mention it. Same
 * shape as the waitlist above: `?intent=jam-beta&ref=jam-teaser` on the `/app`
 * URL, stashed at boot and on the click, consumed once the account exists and
 * onboarding is out of the way, which opens the popup ("Entra no beta da Jam").
 *
 * The `ref` is the short tag of the door that sent the visitor (`jam-teaser`
 * from the site, `clip-teaser` from a clip, `jam-card` from the corner card).
 * It rides in the same stash value (`jam-beta:jam-teaser`), so a reload during
 * onboarding keeps it, and it is the tag the list row ends up with. A `ref`
 * that is not a short tag is no tag, never an error: the intent still opens
 * the popup.
 */
export const JAM_BETA_INTENT = "jam-beta";
const JAM_BETA_KEY = "pqp:pending-jam-beta";

export function jamBetaIntentFromSearch(search: string): boolean {
  return new URLSearchParams(search).get(INTENT_PARAM) === JAM_BETA_INTENT;
}

/** The tag on a jam-beta intent URL, or null (also with no intent). */
export function jamBetaRefFromSearch(search: string): string | null {
  if (!jamBetaIntentFromSearch(search)) {
    return null;
  }
  return normalizeJoinRef(new URLSearchParams(search).get("ref"));
}

/**
 * The tag to send, once the app has both the URL and the stash in hand. A URL
 * that carries the intent is the whole answer (a plain button must not inherit
 * a clip's tag an earlier visit left within the hour); only a URL with no
 * intent (the sign-in redirect dropped the query) falls back to the stash.
 */
export function jamBetaRefFor(
  search: string,
  stashed: { ref: string | null } | null,
): string | null {
  return jamBetaIntentFromSearch(search) ? jamBetaRefFromSearch(search) : (stashed?.ref ?? null);
}

export function stashJamBetaIntent(
  storage: WritableStorage | null,
  now: number = Date.now(),
  ref: string | null = null,
): void {
  write(storage, JAM_BETA_KEY, ref ? JAM_BETA_INTENT + ":" + ref : JAM_BETA_INTENT, now);
}

/** The waiting intent and its tag, consumed; null when there is none. */
export function takeJamBetaIntentWithRef(
  storage: WritableStorage | null,
  now: number = Date.now(),
): { ref: string | null } | null {
  const stored = take(storage, JAM_BETA_KEY, now);
  if (stored === JAM_BETA_INTENT) {
    return { ref: null };
  }
  const prefix = JAM_BETA_INTENT + ":";
  if (stored?.startsWith(prefix)) {
    return { ref: normalizeJoinRef(stored.slice(prefix.length)) };
  }
  return null;
}

export function takeJamBetaIntent(
  storage: WritableStorage | null,
  now: number = Date.now(),
): boolean {
  return takeJamBetaIntentWithRef(storage, now) !== null;
}

/** At boot, before routing: the sign-in redirect keeps the path, drops the query. */
export function rememberJamBetaIntentFromLocation(
  storage: WritableStorage | null,
  location: Pick<Location, "search">,
  now: number = Date.now(),
): void {
  if (jamBetaIntentFromSearch(location.search)) {
    stashJamBetaIntent(storage, now, jamBetaRefFromSearch(location.search));
  }
}
