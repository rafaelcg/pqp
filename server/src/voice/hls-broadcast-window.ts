/**
 * THE RETENTION WINDOW BELONGS TO THE BROADCAST, NOT TO THE ROW. A broadcast
 * is every row sharing `(channel_id, started_at)`, and its parts stop at
 * different times: a camera switched off, a voice file, a dropped rung. Each
 * is held while any sibling ended inside the window, so the window counts from
 * the LATEST `ended_at` and nothing disappears mid-party. The sweep, the
 * history's "still available" and the "Manter gravação" switch all ask this.
 *
 * A sibling that never ended holds the broadcast only for
 * `OPEN_ROW_HOLDS_HOURS` after it started. Normally such a row is closed by
 * the boot reconcile (`reconcileStaleHlsSessions`, `adoptLlHlsSessions`) or by
 * the channel's next start (`endSupersededSessions`), but none of those is
 * guaranteed to run, and one lost row must not keep the rest for ever.
 */
export const OPEN_ROW_HOLDS_HOURS = 24;

/**
 * SQL, true while the broadcast of the current `hls_sessions` row is still
 * held. `window` is the interval expression. The outer query must read
 * `hls_sessions` without an alias.
 *
 * `held.cleaned_at IS NULL` is what lets the probe use the partial index
 * `idx_hls_sessions_channel_prefix`, so it costs the uncleaned rows of one
 * channel. It loses nothing: a row is only cleaned once every sibling's window
 * has passed.
 */
export function broadcastHeld(window: string): string {
  return `EXISTS (
    SELECT 1 FROM hls_sessions held
     WHERE held.channel_id = hls_sessions.channel_id
       AND held.started_at = hls_sessions.started_at
       AND held.cleaned_at IS NULL
       AND (held.ended_at >= NOW() - ${window}
         OR (held.ended_at IS NULL
             AND held.started_at > NOW() - INTERVAL '${OPEN_ROW_HOLDS_HOURS} hours'))
  )`;
}
