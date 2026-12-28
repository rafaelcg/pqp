import type { AcquisitionInput } from "@pqp/shared";
import { getPool } from "../db.js";
import { clampLimit } from "../lib/http.js";
import { jamSiteInboxEnabled } from "../lib/jam-public-config.js";
import { logEvent } from "../lib/log.js";

/**
 * First-touch acquisition: which link brought an account here.
 *
 * Two functions and nothing else. `recordAcquisition` is the one write, made by
 * the client once right after sign-up; `acquisitionReport` is the one read,
 * made by the operator. There is no per-user read anywhere: these columns never
 * ride in a user payload, so they cannot leak through a profile, a member list
 * or a presence frame. See the `acquisition` block in schema.sql for why the
 * data exists at all.
 */

/** Empty after trimming means "the parameter was not there". */
function orNull(value: string | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/** Longest value any acquisition log field may carry. The API schema already bounds every field to 200; this keeps the log line bounded on its own. */
const LOG_FIELD_MAX = 100;

/**
 * A value that is safe as one `key=value` token on a `[pqp]` log line: bounded,
 * and with whitespace, quotes and control characters folded to `_` so a value
 * can never split the line or smuggle in a second field. `logEvent` writes a
 * string as it is, with no quoting, so the folding has to happen here.
 */
function logToken(value: string | null | undefined): string | null {
  const text = orNull(value ?? undefined);
  if (text === null) {
    return null;
  }
  return text.replace(/[\s"'=\p{Cc}]+/gu, "_").slice(0, LOG_FIELD_MAX);
}

/** The path of a landing page, never its query string or fragment. */
function landingPath(landing: string | undefined): string | null {
  const text = orNull(landing);
  if (text === null) {
    return null;
  }
  // A landing is stored as a path, but it is client-written: if it is a full
  // URL, keep the path only, and either way cut at the first ? or #.
  const withoutOrigin = text.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "");
  return logToken(withoutOrigin.split(/[?#]/, 1)[0]);
}

/**
 * The one log line per signup that says which link brought the person.
 * `user.created` cannot carry this (the account exists before the client says
 * where it came from), and without it a signup surge can only be traced from
 * the production database. Only the first accepted touch logs, because only it
 * is returned from the guarded UPDATE. Fields are the labels the report groups
 * by, plus whether a gclid was present; never the gclid itself, and nothing
 * about the person's address, device or email.
 */
function logAcquired(userId: string, input: AcquisitionInput): void {
  logEvent("user.acquired", {
    userId,
    source: logToken(input.source),
    medium: logToken(input.medium),
    campaign: logToken(input.campaign),
    ref: logToken(input.ref),
    landing: landingPath(input.landing),
    gclid: orNull(input.gclid) !== null,
  });
}

/**
 * Write the acquisition onto the account, if the account has none.
 *
 * FIRST TOUCH IS ENFORCED IN THE WHERE CLAUSE, not by reading first: two tabs
 * bootstrapping at once both send, and only one of them can match
 * `acquisition_at IS NULL`. The age guard is the second rule: an account older
 * than a day that sends an acquisition is somebody who already had an account
 * clicking a campaign link on a fresh device, which is a visit and not an
 * acquisition. Counting it would credit the campaign with a signup it did not
 * produce, which is the exact number this exists to get right.
 *
 * Returns whether a row was written. Nothing upstream depends on the answer
 * today; it is returned so a test can tell the two refusals from a success.
 */
export async function recordAcquisition(
  userId: string,
  input: AcquisitionInput,
): Promise<boolean> {
  const values = [
    orNull(input.source),
    orNull(input.medium),
    orNull(input.campaign),
    orNull(input.gclid),
    orNull(input.ref),
    orNull(input.landing),
  ];
  // A duration the client measured, so it is clamped rather than trusted, and
  // rounded to 5 s here as well as there: this column is read as percentiles
  // and finer than that is a fingerprint of nothing useful.
  const signupSeconds =
    typeof input.signupSeconds === "number" && Number.isFinite(input.signupSeconds)
      ? Math.round(Math.min(Math.max(input.signupSeconds, 0), 3600) / 5) * 5
      : null;
  if (values.every((value) => value === null) && signupSeconds === null) {
    return false;
  }
  const result = await getPool().query(
    `UPDATE users SET
       acquisition_source = $2,
       acquisition_medium = $3,
       acquisition_campaign = $4,
       acquisition_gclid = $5,
       acquisition_ref = $6,
       acquisition_landing = $7,
       acquisition_signup_s = $8,
       jam_site_origin_at = CASE WHEN $9::boolean THEN now() END,
       acquisition_at = now()
     WHERE id = $1
       AND acquisition_at IS NULL
       AND created_at > now() - interval '1 day'`,
    [userId, ...values, signupSeconds, input.site === "jam" && jamSiteInboxEnabled()],
  );
  if ((result.rowCount ?? 0) > 0) {
    logAcquired(userId, input);
    return true;
  }
  // Two tabs boot together and only one of them holds the sign-up timing (the
  // client claims it across tabs), so the acquisition that arrived first may
  // have won without it. The duration alone may still fill its own gap, under
  // the same fresh-signup rule, and never overwrites one.
  if (signupSeconds !== null) {
    await getPool().query(
      `UPDATE users SET acquisition_signup_s = $2
        WHERE id = $1
          AND acquisition_signup_s IS NULL
          AND created_at > now() - interval '1 day'`,
      [userId, signupSeconds],
    );
  }
  return false;
}

export const ADMIN_ACQUISITION_PATH = "/api/admin/acquisition";

/**
 * The report's one query string, for the moderator's route and the machine
 * token's alike so they cannot drift: `?days=` (default 30, at most 90) and an
 * optional `?hours=` (1 to 168) that narrows the window for a surge.
 */
export function acquisitionQuery(query: URLSearchParams): {
  days: number;
  hours?: number;
} {
  const days = clampLimit(query.get("days"), 30, 90);
  return query.has("hours")
    ? { days, hours: clampLimit(query.get("hours"), 24, 168) }
    : { days };
}

export interface AcquisitionReportRow {
  source: string | null;
  medium: string | null;
  campaign: string | null;
  /**
   * pqp's own short-link parameter. Reported alongside the UTM trio rather
   * than folded into it: a `?ref=reddit` link is the readable form we hand to
   * humans, and if it did not appear here it would land in the report as an
   * unattributed signup, which is the exact hole this report exists to close.
   */
  ref: string | null;
  signups: number;
}

export interface AcquisitionReport {
  /** Inclusive lower bound of the window, ISO. */
  since: string;
  days: number;
  /** Present only when the report was asked for a window in hours. */
  hours?: number;
  /** Every account created in the window, attributed or not. */
  total: number;
  /** Attributed accounts, grouped; an all-null row is "no campaign parameters". */
  rows: AcquisitionReportRow[];
  /** The same window broken down by the page the person first landed on. */
  landings: AcquisitionLandingRow[];
  /**
   * How long sign-up took, modal open to account ready, as the browsers
   * clocked it. `measured` is how many accounts carry one (the rest signed up
   * across two visits, or on a client that predates it).
   */
  signup: { measured: number; p50Seconds: number | null; p90Seconds: number | null };
}

export interface AcquisitionLandingRow {
  landing: string | null;
  signups: number;
}

/**
 * Signups in the last `days` days, grouped by source/medium/campaign.
 *
 * Grouped by ACCOUNT CREATION DATE rather than by `acquisition_at`: the
 * question is "how many of the people who signed up this month came from X",
 * and the unattributed row is part of that answer, so it is kept rather than
 * filtered. Webhook pseudo-rows and the house cast are not signups and are
 * excluded. The gclid is not a grouping key (it is unique per click, which
 * would make every row a count of one); it is there for the day a campaign
 * needs to be reconciled against the ad platform by hand.
 */
export async function acquisitionReport(
  days: number,
  hours?: number,
): Promise<AcquisitionReport> {
  const pool = getPool();
  // `hours` narrows the window ("the last 3 hours of a surge"); without it the
  // window is `days` days and the output is exactly what it always was. The
  // queries count in hours either way, so there is one shape of statement.
  const windowHours = hours ?? days * 24;
  const [signup, grouped, total, landings] = await Promise.all([
    pool.query<{ measured: string; p50: number | null; p90: number | null }>(
      `SELECT COUNT(acquisition_signup_s)::text AS measured,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY acquisition_signup_s) AS p50,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY acquisition_signup_s) AS p90
         FROM users
        WHERE created_at >= now() - ($1::int * interval '1 hour')
          AND NOT is_webhook
          AND NOT is_character
          AND acquisition_signup_s IS NOT NULL`,
      [windowHours],
    ),
    pool.query<{
      source: string | null;
      medium: string | null;
      campaign: string | null;
      ref: string | null;
      signups: string;
    }>(
      `SELECT acquisition_source AS source,
              acquisition_medium AS medium,
              acquisition_campaign AS campaign,
              acquisition_ref AS ref,
              COUNT(*)::text AS signups
         FROM users
        WHERE created_at >= now() - ($1::int * interval '1 hour')
          AND NOT is_webhook
          AND NOT is_character
        GROUP BY 1, 2, 3, 4
        ORDER BY COUNT(*) DESC, 1 NULLS LAST, 2 NULLS LAST, 3 NULLS LAST, 4 NULLS LAST`,
      [windowHours],
    ),
    pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total
         FROM users
        WHERE created_at >= now() - ($1::int * interval '1 hour')
          AND NOT is_webhook
          AND NOT is_character`,
      [windowHours],
    ),
    pool.query<{ landing: string | null; signups: string }>(
      `SELECT acquisition_landing AS landing,
              COUNT(*)::text AS signups
         FROM users
        WHERE created_at >= now() - ($1::int * interval '1 hour')
          AND NOT is_webhook
          AND NOT is_character
          AND acquisition_landing IS NOT NULL
        GROUP BY 1
        ORDER BY COUNT(*) DESC, 1`,
      [windowHours],
    ),
  ]);
  const since = new Date(Date.now() - windowHours * 60 * 60 * 1000);
  return {
    since: since.toISOString(),
    days,
    ...(hours === undefined ? {} : { hours }),
    total: Number(total.rows[0]?.total ?? 0),
    rows: grouped.rows.map((row) => ({
      source: row.source,
      medium: row.medium,
      campaign: row.campaign,
      ref: row.ref,
      signups: Number(row.signups),
    })),
    landings: landings.rows.map((row) => ({
      landing: row.landing,
      signups: Number(row.signups),
    })),
    signup: {
      measured: Number(signup.rows[0]?.measured ?? 0),
      p50Seconds: signup.rows[0]?.p50 ?? null,
      p90Seconds: signup.rows[0]?.p90 ?? null,
    },
  };
}

export interface RetentionRow {
  /**
   * How a human would name the channel: the `ref` when there is one
   * ("reddit"), else `source / medium` ("google / cpc"), else null for the
   * unattributed majority. Deliberately coarser than `acquisitionReport`'s
   * four-column grouping, because a retention rate over a cohort of three is
   * noise and splitting by campaign manufactures cohorts of three.
   */
  channel: string | null;
  /** Cohort size: signups in the window that have had time to come back. */
  signups: number;
  /** How many of them sent a message in the activity window. */
  retained: number;
}

export interface RetentionReport {
  since: string;
  /** Cohort window, in days. */
  days: number;
  /** Activity window used to decide "came back", in days. */
  activeWindowDays: number;
  rows: RetentionRow[];
}

/**
 * Does a channel bring people who stay?
 *
 * THE QUESTION THIS ANSWERS. `acquisitionReport` says a campaign produced 74
 * signups. It cannot say whether those 74 are still here, and a channel whose
 * users leave immediately costs the same per signup while being worth nothing.
 * Comparing paid search against an organic referrer on signups alone is
 * therefore comparing the wrong number, which is how ad budgets outlive their
 * usefulness.
 *
 * WHAT "RETAINED" MEANS, AND WHAT IT DOES NOT. The same honest limit as
 * `returning7d`: a message is the only per-user activity this database
 * records, so somebody who reads every day and never posts counts as gone.
 * That biases every channel downward, which is fine for COMPARING channels and
 * wrong for quoting a retention rate on its own.
 *
 * WHY THE COHORT EXCLUDES THE LAST 24 HOURS. Somebody who signed up an hour
 * ago has not failed to return, they have not had the chance. Including them
 * makes a channel look worse the faster it is delivering, which would punish
 * exactly the campaign that is working.
 */
export async function retentionBySource(
  days: number,
  activeWindowDays = 7,
): Promise<RetentionReport> {
  const result = await getPool().query<{
    channel: string | null;
    signups: string;
    retained: string;
  }>(
    `WITH cohort AS (
       SELECT u.id,
              CASE
                WHEN u.acquisition_ref IS NOT NULL THEN u.acquisition_ref
                WHEN u.acquisition_source IS NOT NULL
                  THEN u.acquisition_source
                       || COALESCE(' / ' || u.acquisition_medium, '')
                ELSE NULL
              END AS channel
         FROM users u
        WHERE NOT u.is_webhook
          AND NOT u.is_character
          AND u.created_at >= now() - ($1::int * interval '1 day')
          AND u.created_at < now() - interval '24 hours'
     )
     SELECT c.channel,
            COUNT(*)::text AS signups,
            COUNT(*) FILTER (
              WHERE EXISTS (
                SELECT 1 FROM messages m
                 WHERE m.author_id = c.id
                   AND m.created_at >= now() - ($2::int * interval '1 day')
              )
            )::text AS retained
       FROM cohort c
      GROUP BY 1
      ORDER BY COUNT(*) DESC, 1 NULLS LAST`,
    [days, activeWindowDays],
  );
  return {
    since: new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString(),
    days,
    activeWindowDays,
    rows: result.rows.map((row) => ({
      channel: row.channel,
      signups: Number(row.signups),
      retained: Number(row.retained),
    })),
  };
}
