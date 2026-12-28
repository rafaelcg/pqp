import { JAM_PUBLIC_ERRORS } from "@pqp/shared";
import { isEnabled } from "./flags.js";

/**
 * Public jams' switches and numbers (docs/JAM_PUBLIC.md). The flag is the
 * runtime flag `jam_public` (global, default off, `JAM_PUBLIC` as its
 * environment default), read per request so the operator's switch is answered
 * by the very next call on every machine (`lib/flags.ts`, "Caching and the
 * cluster"). The numbers are environment only and read per call, so a test
 * (or an operator restarting with a new value) never races an import.
 */
export function jamPublicEnabled(): boolean {
  return isEnabled("jam_public");
}

/**
 * Do a young account's first public jam and its takes wait for an operator?
 * The runtime flag `jam_public_new_account_review` (global, default ON,
 * `JAM_PUBLIC_NEW_ACCOUNT_REVIEW` as its environment default; only `false` /
 * `0` / `off` turns it off). Off, no account is "young" for public jams. Read
 * per request.
 */
export function jamPublicNewAccountReviewOn(): boolean {
  return isEnabled("jam_public_new_account_review");
}

/**
 * `announce` on `GET /api/jam-public/config`: the "A Jam abriu" corner card may
 * be offered (runtime flag `jam_announcement`, global, default off,
 * `JAM_ANNOUNCEMENT` as its environment default). Only ever true while
 * `jam_public` is on too: telling people a jam exists where nobody may open one
 * would send them to a door that is shut.
 */
export function jamAnnouncementEnabled(): boolean {
  return jamPublicEnabled() && isEnabled("jam_announcement");
}

/**
 * `teaser` on `GET /api/jam-public/config` and `GET /api/public/jams/config`:
 * the Jam beta list is open (runtime flag `jam_teaser`, global, default off,
 * `JAM_TEASER` as its environment default). NOT tied to `jam_public`: the list
 * exists to be joined while public jams are still closed, and the closed site
 * page draws it only then.
 */
export function jamTeaserEnabled(): boolean {
  return isEnabled("jam_teaser");
}

/**
 * The site's inbox: the badge, the line and "Tuas músicas" on `jam.pqp.gg`, the token that
 * feeds them, and the chrome-less Jam view for an account that came from the site (runtime flag
 * `jam_site_inbox`, global, default off, `JAM_SITE_INBOX` as its environment default). Rides on
 * `jam_public`, like `jam_announcement`: it can never point at a door that is shut. Served as
 * `inbox` on `GET /api/public/jams/config` and `siteInbox` on `GET /api/jam-public/config`.
 */
export function jamSiteInboxEnabled(): boolean {
  return jamPublicEnabled() && isEnabled("jam_site_inbox");
}

/**
 * `funnel` on `GET /api/jam-public/config`: the Jam funnel event log is on
 * (runtime flag `jam_funnel_events`, global, default off, `JAM_FUNNEL_EVENTS` as
 * its environment default). Read by the writers in `services/jam-funnel.ts` on
 * every write, and by the client through the config, so off stops both halves.
 */
export function jamFunnelEnabled(): boolean {
  return isEnabled("jam_funnel_events");
}

/**
 * `defaultInCommunities` on `GET /api/jam-public/config`: the start sheet's "Aparecer no jam.pqp.gg"
 * switch starts ON in a public community's channel (runtime flag `jam_public_default_in_communities`,
 * global, default off, `JAM_PUBLIC_DEFAULT_IN_COMMUNITIES` as its environment default). It only
 * changes the switch's starting position; the rule of WHERE it is offered and the publish rules are
 * the same with it off (`jamPublicChannelOffer`). Read per request.
 */
export function jamPublicDefaultInCommunitiesOn(): boolean {
  return isEnabled("jam_public_default_in_communities");
}

/** The `error` token of a write refused while the flag is off. */
export const JAM_PUBLIC_OFF = JAM_PUBLIC_ERRORS.off;

function envInt(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) {
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/**
 * Every tunable, with its default. Exported as one object so the doc, the
 * metrics and the tests read the same names.
 */
export const jamPublicLimits = {
  /** An account younger than this publishes and records through review. */
  minAccountAgeHours: () => envInt("JAM_PUBLIC_MIN_ACCOUNT_AGE_HOURS", 72, 0, 24 * 365),
  /** Songs a person may make public per 24 hours (first publishes only). */
  songsPerDay: () => envInt("JAM_PUBLIC_SONGS_PER_DAY", 5, 1, 1000),
  /** Takes a person may record on public songs per 24 hours. */
  takesPerDay: () => envInt("JAM_PUBLIC_TAKES_PER_DAY", 30, 1, 10_000),
  /** Likes (and unlikes) a person may send per minute. */
  likesPerMinute: () => envInt("JAM_PUBLIC_LIKES_PER_MINUTE", 30, 1, 10_000),
  /** Public jam reports a person may file per 24 hours. */
  reportsPerDay: () => envInt("JAM_PUBLIC_REPORTS_PER_DAY", 20, 1, 1000),
  /** Distinct reporters inside the window that hide a song until reviewed. */
  reportsToHide: () => envInt("JAM_PUBLIC_REPORTS_TO_HIDE", 3, 1, 1000),
  /** The auto-hide window, hours. */
  reportWindowHours: () => envInt("JAM_PUBLIC_REPORT_WINDOW_HOURS", 24, 1, 24 * 30),
};
