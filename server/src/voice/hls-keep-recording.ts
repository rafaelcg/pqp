import { flagServerOverrides, isEnabled } from "../lib/flags.js";

/**
 * What `hls_sessions.keep_replay` a NEW row gets. Recording is the host's
 * choice: a row is written FALSE unless the `watch_party_keep_recording` flag
 * is on for the channel's server.
 *
 * THE BROADCAST DECIDES BEFORE THE FLAG DOES. A broadcast is every row sharing
 * `(channel_id, started_at)`, and a later row (the camera coming on, the voice
 * archive, another process adding a run) takes the value the broadcast already
 * has, whether the flag wrote it or the host's switch did.
 *
 * It is an expression inside the INSERT rather than a read before it: no extra
 * round trip on the start path, and the flag is answered from the same
 * in-process snapshot, with the same precedence as `isEnabled`.
 *
 * The statement's `$1` must be the channel id and `$3` the broadcast's start in
 * epoch ms. `first` is the position of the first of `params`.
 */
export function keepRecordingValue(first: number): {
  sql: string;
  params: [string[], string[], boolean];
} {
  const overrides = [...flagServerOverrides("watch_party_keep_recording")];
  const on = overrides.filter(([, enabled]) => enabled).map(([id]) => id);
  const off = overrides.filter(([, enabled]) => !enabled).map(([id]) => id);
  return {
    sql: `COALESCE(
         (SELECT BOOL_OR(b.keep_replay) FROM hls_sessions b
           WHERE b.channel_id = $1 AND b.started_at = to_timestamp($3 / 1000.0)),
         (SELECT CASE
                   WHEN c.server_id = ANY($${first}::uuid[]) THEN TRUE
                   WHEN c.server_id = ANY($${first + 1}::uuid[]) THEN FALSE
                 END
            FROM channels c WHERE c.id = $1),
         $${first + 2}::boolean)`,
    params: [on, off, isEnabled("watch_party_keep_recording")],
  };
}
