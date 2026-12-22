import { hintDietHides } from "./hint-diet";

/**
 * One card at a time.
 *
 * QG, the Android/iOS beta invite, Novidades, and cargos
 * all pin to `right-4 bottom-4`. Showing two is a stack, not a queue: the
 * one underneath still records its impression, so the person never sees it.
 * First match in this list is the only one allowed to mount. Not every id
 * here draws in that corner — `voiceClean` renders inline above the user
 * bar (`components/voice/voice-clean-hint.tsx`) — but it shares this list
 * because "never two cards on screen at once" is a product rule, not a
 * layout one.
 *
 * Order is product, not recency:
 *  (A waiting build used to be 1 here, a card that beat every campaign. It is
 *  the quiet update indicator now and takes no corner at all.)
 *  2. communityHomePost — a live Baú publish in the open server; not a
 *     campaign, so it beats the first-run cards
 *  3. notifyOffer — a DM or mention reached a hidden tab and banners are off;
 *     a moment rather than a campaign (`lib/notifications.ts`, `NotifyOfferHint`)
 *  3a. jamTeaser: "Falta a tua parte", once per ACCOUNT, to anybody signed in
 *     while `jam_teaser` is on; the beta list's corner card, before the QG
 *     invite. It retires on its own when the account is on the list, is in a
 *     server where Jam is on, or `jam_announcement` is on (the launch card
 *     takes over). `lib/jam-beta.ts`, `docs/JAM_BETA.md`
 *  3c. jamBeta: "A Jam tá no {servidor}", once per server, to the members
 *     of a server in the Jam closed beta (`jam_beta_notice` beside
 *     `jam_channels`, `lib/jam-beta-notice.ts`). A per-server notice the
 *     operator turned on by hand, so it goes BEFORE the QG invite, the listing
 *     nudge and the forum news: a member who never dismissed the QG card must
 *     still see it. Never beside `jamTeaser` (it retires when the account is in
 *     a server where Jam is on) and never beside `jamNews` (while the public
 *     launch's `jam_announcement` is on this card does not want the corner)
 *  4. qg — the house, first-run
 *  4b. listingNudge: once, to the owner of a room with a public address
 *     that is not in the directory (`lib/community-listing-nudge.ts`)
 *  4c. forumNews: "O fórum abriu", once per server, to the members of a
 *     server where `forum_announcement` is on (`lib/forum-announcement.ts`).
 *     News about the server on screen, so it beats the year-round campaigns;
 *     it never wants the corner in a call, so it never meets voiceClean
 *  3b. jamNews: "A Jam abriu", once per browser, to anybody signed in while
 *     `jam_announcement` is on beside `jam_public` (`lib/jam-announcement.ts`).
 *     NEWS, so its audience is somebody who already knew pqp: for a member it
 *     goes BEFORE the QG invite (an invitation to a room, which a member who
 *     never joined it was being asked before hearing the news that brought
 *     them back: user test round 2, n9). For a NEW account (first run done
 *     within a week, or this session) there is nothing before it to be news
 *     against, and the first card is the house: QG first, the Jam card the
 *     moment the QG card is gone (`cornerOrder`)
 *  5. voiceClean — the one-time Voz limpa nudge, above the user bar; after
 *     the first-run cards, before the app-invite campaigns (`lib/voice-clean.ts`)
 *  6. seasonalLook: "the Halloween look is here", once per season; a short
 *     window, so it goes before the year-round campaigns (`lib/seasonal-looks.ts`)
 *  7. mobileBeta — phone browsers only; the campaign for the native apps
 *  8. whatsNew — Novidades now lives on the rail
 *  8b. appsNews — "Novo: apps no canal", once, only where the `apps` flag is on
 *     for the open server (`lib/apps/apps-hint.ts`)
 *  9. cargos — staff who can manage roles
 * 10. shortcuts — Cmd+/ map; last, and skipped while an attached feature
 *     hint is up (see `lib/feature-hints.ts`)
 */
export const CORNER_HINT_ORDER = [
  "communityHomePost",
  "notifyOffer",
  "jamTeaser",
  "jamNews",
  "jamBeta",
  "qg",
  "listingNudge",
  "forumNews",
  "voiceClean",
  "seasonalLook",
  "mobileBeta",
  "whatsNew",
  "appsNews",
  "cargos",
  "shortcuts",
] as const;
export type CornerHintId = (typeof CORNER_HINT_ORDER)[number];

/**
 * The order for this person: the same list, except that for a new account the
 * Jam announcement waits for the QG invite instead of passing it. One order per
 * person at a time, so the rule "one card at a time" is untouched: this only
 * decides who is first in line, never how many are drawn.
 */
export function cornerOrder(newcomer: boolean): readonly CornerHintId[] {
  if (!newcomer) {
    return CORNER_HINT_ORDER;
  }
  const rest = CORNER_HINT_ORDER.filter((id) => id !== "jamNews");
  const at = rest.indexOf("qg") + 1;
  return [...rest.slice(0, at), "jamNews", ...rest.slice(at)];
}

/**
 * A Baú publish and a missed-DM notification offer are things that happened,
 * not campaigns: a quiet context never holds them (`lib/hint-quiet.ts`).
 */
export const QUIET_EXEMPT_CORNER_IDS: ReadonlySet<CornerHintId> = new Set([
  "communityHomePost",
  "notifyOffer",
]);

/**
 * The cards the new look does not show (docs/redesign/LOG.md, Brand delta
 * item 6: no unsolicited hints). With the redesign toggle off every one of
 * them is offered exactly as before.
 */
export const REDESIGN_RETIRED_CORNER_IDS: ReadonlySet<CornerHintId> = new Set([
  "qg",
  "forumNews",
  "voiceClean",
  "seasonalLook",
  "mobileBeta",
  "whatsNew",
  "appsNews",
  "cargos",
  "shortcuts",
]);

/**
 * `newcomer`: the account finished first-run within the week, or in this
 * session (`cornerOrder`).
 * `redesign`: the ids in `REDESIGN_RETIRED_CORNER_IDS` are skipped.
 * `quiet`: unsolicited hints wait (a quiet context, or the hint switches have
 * not been read yet; see `lib/hint-quiet.ts`). The ids in
 * `QUIET_EXEMPT_CORNER_IDS` still win. A hidden-by-the-diet id
 * is skipped before anything else (`lib/hint-diet.ts`), so the next card in
 * line takes the corner and nothing is stored for the one skipped.
 */
export function winningCornerHint(
  wanting: Partial<Record<CornerHintId, boolean>>,
  options: { quiet?: boolean; newcomer?: boolean; redesign?: boolean } = {},
): CornerHintId | null {
  for (const id of cornerOrder(options.newcomer === true)) {
    if (!wanting[id] || hintDietHides(id)) {
      continue;
    }
    if (options.redesign && REDESIGN_RETIRED_CORNER_IDS.has(id)) {
      continue;
    }
    if (options.quiet && !QUIET_EXEMPT_CORNER_IDS.has(id)) {
      continue;
    }
    return id;
  }
  return null;
}
