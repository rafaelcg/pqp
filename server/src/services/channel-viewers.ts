/**
 * `channel_viewable` (schema.sql), answered for every member of a server at
 * once. The function asks for one person, so calling it per member cost
 * several hundred milliseconds on a large server; this reads members, roles
 * and overwrites once each and does the same bit arithmetic in an aggregate.
 *
 * THIS IS ACCESS CONTROL AND IT IS A SECOND COPY OF THE RULE.
 * `channel_viewable` stays the source of truth. A change to it, or to how
 * `channelVisibleSql` (services/users.ts) calls it, must change this query in
 * the same commit. `channel-viewers.test.ts` compares the two on real Postgres
 * and fails when the function's text changes.
 *
 * Every row below is a fact about one person and one channel, and nothing is
 * decided until they are summed. That shape is deliberate: it has no join
 * between members and their roles for the planner to get wrong on stale
 * statistics (a server that has just grown).
 *
 * `which` is a predicate on `channels c`, using the caller's parameters. The
 * result is one `user_id` column: the members who may see at least one of the
 * matching server channels.
 */
export function serverChannelViewersSql(which: string): string {
  // `ch`: the rows the rule is asked about. A thread is asked about its parent,
  // and one with no parent in the same server matches nothing (nobody sees it).
  // Channels of a server with identical overwrites have identical answers, so
  // only one of each is kept.
  return `
    WITH ch AS (
      SELECT DISTINCT ON (server_id, overwrites)
             channel_id, server_id, owner_id, everyone_id, everyone_permissions
      FROM (
        SELECT eff.id AS channel_id, s.id AS server_id, s.owner_id,
               e.id AS everyone_id, e.permissions AS everyone_permissions,
               ARRAY(
                 SELECT concat_ws(' ', o.target_type, o.target_id, o.allow, o.deny)
                 FROM channel_overwrites o
                 WHERE o.channel_id = eff.id
                 ORDER BY 1
               ) AS overwrites
        FROM channels c
        JOIN channels eff
          ON eff.id = CASE WHEN c.type = 'thread' THEN c.parent_id ELSE c.id END
         AND eff.kind = 'server'
         AND eff.server_id = c.server_id
        JOIN servers s ON s.id = eff.server_id
        LEFT JOIN roles e ON e.server_id = s.id AND e.is_everyone
        WHERE c.kind = 'server' AND (${which})
      ) asked
      ORDER BY server_id, overwrites
    ),
    facts AS (
      -- membership, ownership, and what @everyone gives and takes
      SELECT ch.channel_id, sm.user_id, TRUE AS member,
             sm.user_id = ch.owner_id AS owner,
             ch.everyone_id IS NOT NULL AS has_everyone,
             COALESCE(ch.everyone_permissions, 0) AS permissions,
             COALESCE(o.allow, 0) AS everyone_allow,
             COALESCE(o.deny, 0) AS everyone_deny,
             0::bigint AS role_allow, 0::bigint AS role_deny,
             0::bigint AS member_allow, 0::bigint AS member_deny
      FROM ch
      JOIN server_members sm ON sm.server_id = ch.server_id
      LEFT JOIN channel_overwrites o
        ON o.channel_id = ch.channel_id
       AND o.target_type = 'role'
       AND o.target_id = ch.everyone_id
      UNION ALL
      -- permissions of the roles held
      SELECT ch.channel_id, mr.user_id, FALSE, FALSE, FALSE,
             r.permissions, 0, 0, 0, 0, 0, 0
      FROM ch
      JOIN member_roles mr ON mr.server_id = ch.server_id
      JOIN roles r ON r.id = mr.role_id
      UNION ALL
      -- channel overwrites on the roles held, @everyone aside
      SELECT ch.channel_id, mr.user_id, FALSE, FALSE, FALSE,
             0, 0, 0, o.allow, o.deny, 0, 0
      FROM ch
      JOIN channel_overwrites o
        ON o.channel_id = ch.channel_id
       AND o.target_type = 'role'
       AND o.target_id IS DISTINCT FROM ch.everyone_id
      JOIN member_roles mr
        ON mr.server_id = ch.server_id AND mr.role_id = o.target_id
      UNION ALL
      -- the person's own overwrite
      SELECT ch.channel_id, o.target_id, FALSE, FALSE, FALSE,
             0, 0, 0, 0, 0, o.allow, o.deny
      FROM ch
      JOIN channel_overwrites o
        ON o.channel_id = ch.channel_id AND o.target_type = 'member'
    )
    SELECT DISTINCT user_id
    FROM facts
    GROUP BY channel_id, user_id
    -- 8 is ADMINISTRATOR, 64 is VIEW_CHANNEL, applied in channel_viewable's
    -- order: @everyone, then roles, then the member. Rows left behind by
    -- somebody who is no longer a member have no member fact and are dropped.
    HAVING bool_or(member) AND (
      bool_or(owner)
      OR (bool_or(has_everyone) AND (
        bit_or(permissions) & 8 <> 0
        OR (
          (
            (
              (bit_or(permissions) & ~bit_or(everyone_deny) | bit_or(everyone_allow))
              & ~bit_or(role_deny) | bit_or(role_allow)
            ) & ~bit_or(member_deny) | bit_or(member_allow)
          ) & 64
        ) <> 0
      ))
    )`;
}
